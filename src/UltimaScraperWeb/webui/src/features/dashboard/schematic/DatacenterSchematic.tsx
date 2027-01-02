import * as THREE from 'three';
import { SchematicStage, type ConceptProps, type SceneInput } from './SchematicStage';
import type { NodeHealth, SystemFleet } from './systemModel';
import { breatheIdle, emptyGroup, nodeHealth, pathsFromEdges, scene3D, syncRates, type FlowPath, type Kit } from './kit';

type Part = { outline?: THREE.LineSegments; fill?: THREE.Mesh; kind: 'edge' | 'led' | 'drive'; base?: THREE.LineBasicMaterial };

const STREAM_COLOURS = ['task', 'write', 'telemetry', 'control'] as const;
const RACK_STEP = 2.1;
const CLUSTER_GAP = 1.8;
const DB_COLUMNS = 3;
const DRIVE_COLUMNS = 3;

/** Everything whose appearance changes the layout; a change triggers a rebuild. */
function topology(fleet: SystemFleet) {
  return [
    fleet.clients.map((c) => c.id), fleet.sites.map((s) => s.id), fleet.proxies.map((p) => p.id),
    fleet.clusters.map((c) => `${c.id}:${c.hostIds.join(',')}:${c.databases.length}`),
    fleet.hosts.map((h) => `${h.backend.backend_id}:${h.backend.workers.length}:${h.drives.map((d) => d.id).join(',')}`),
  ].join('|');
}

/** Lays the whole fleet out as cluster platforms of racks with Redis, writer, databases and storage. */
function build(kit: Kit, root: THREE.Group, input: SceneInput) {
  const { fleet } = input;
  const anchors = new Map<string, THREE.Vector3>();
  const parts = new Map<string, Part>();
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  // Size each cluster first so platforms stack along z without overlapping.
  const plans = fleet.clusters.map((cluster) => {
    const hosts = cluster.hostIds.map((id) => fleet.hosts.find((h) => h.backend.backend_id === id)).filter((h): h is NonNullable<typeof h> => Boolean(h));
    const maxDriveLevels = Math.max(1, ...hosts.map((h) => Math.ceil(h.drives.length / DRIVE_COLUMNS)));
    const dbRows = Math.ceil(cluster.databases.length / DB_COLUMNS);
    const depth = Math.max(5, dbRows * 1.4 + 1.6);
    const racksWidth = Math.max(1, hosts.length) * RACK_STEP;
    const redisX = racksWidth + 0.4;
    const writerX = redisX + 2.3;
    const dbX = writerX + 2.2;
    const width = (cluster.databases.length ? dbX + DB_COLUMNS * 1.25 : writerX + 1) + 1.2;
    return { cluster, hosts, depth, redisX, writerX, dbX, width, maxDriveLevels };
  });
  let z = 0;
  const placed = plans.map((plan) => {
    const zc = z + plan.depth / 2;
    z += plan.depth + CLUSTER_GAP;
    return { ...plan, zc };
  });
  const zSpan = Math.max(6, z - CLUSTER_GAP);
  const X0 = 0;

  // Edge: sites (antennas) and proxy gates to the west, spread over the clusters' depth.
  const spread = (count: number, i: number) => (count <= 1 ? zSpan / 2 : (i / (count - 1)) * zSpan);
  fleet.sites.forEach((site, i) => {
    const zz = spread(fleet.sites.length, i);
    const { outline } = kit.block(root, { size: [0.5, 1.6, 0.5], at: [X0 - 10, -0.3, zz], id: site.id });
    parts.set(site.id, { outline, kind: 'edge' });
    kit.label(root, site.name, [X0 - 10, 1.7, zz], 0.42, 'text');
    anchors.set(site.id, v(X0 - 10, 1.2, zz));
  });
  fleet.proxies.forEach((proxy, i) => {
    const zz = spread(fleet.proxies.length, i);
    const { outline } = kit.block(root, { size: [0.35, 1.2, Math.min(1.4, zSpan / Math.max(1, fleet.proxies.length) - 0.2)], at: [X0 - 6, -0.3, zz], id: proxy.id, fill: kit.mat.panel });
    parts.set(proxy.id, { outline, kind: 'edge' });
    kit.label(root, `PX ${proxy.code}`, [X0 - 6, 1.2, zz], 0.34);
    anchors.set(proxy.id, v(X0 - 6, 0.8, zz));
  });
  // Control plane: clients and the WebUI behind the first cluster.
  const backZ = -3.4;
  fleet.clients.forEach((client, i) => {
    const x = X0 + i * 1.8;
    const { outline } = kit.block(root, { size: [1.2, 0.8, 0.2], at: [x, -0.3, backZ - 0.2], id: client.id, fill: kit.mat.panel });
    parts.set(client.id, { outline, kind: 'edge' });
    anchors.set(client.id, v(x, 0.4, backZ - 0.2));
  });
  if (fleet.clients.length) kit.label(root, 'CLIENTS', [X0, 1, backZ - 0.2], 0.34);
  const webuiX = X0 + Math.max(3, fleet.clients.length * 1.8 + 1.5);
  {
    const { outline } = kit.block(root, { size: [3, 0.9, 1.2], at: [webuiX, -0.3, backZ], id: 'webui', fill: kit.mat.raised });
    parts.set('webui', { outline, kind: 'edge' });
    kit.label(root, 'WEBUI', [webuiX, 1.1, backZ], 0.4, 'text');
    anchors.set('webui', v(webuiX, 0.6, backZ));
  }

  for (const plan of placed) {
    const { cluster, hosts, zc, depth } = plan;
    const platform = kit.block(root, { size: [plan.width, 0.22, depth], at: [X0 + plan.width / 2 - 1.2, -0.3, zc], id: cluster.id, fill: kit.mat.base });
    parts.set(cluster.id, { outline: platform.outline, kind: 'edge' });
    kit.label(root, cluster.name.toUpperCase(), [X0 - 0.4 + cluster.name.length * 0.13, 0.25, zc + depth / 2 - 0.3], 0.5, 'accent');

    hosts.forEach((host, i) => {
      const hostId = host.backend.backend_id;
      const x = X0 + i * RACK_STEP;
      const rz = zc - 1.1;
      const workers = host.backend.workers;
      const rows = Math.ceil(workers.length / 2);
      const height = 0.5 + rows * 0.24;
      const rack = kit.block(root, { size: [1.3, height, 1], at: [x, -0.08, rz], id: hostId });
      parts.set(hostId, { outline: rack.outline, kind: 'edge' });
      workers.forEach((w, k) => {
        const led = new THREE.Mesh(kit.geo.box, kit.mat.muted);
        led.scale.set(0.36, 0.13, 0.05);
        led.position.set(x - 0.28 + (k % 2) * 0.56, 0.18 + Math.floor(k / 2) * 0.24, rz + 0.52);
        root.add(led);
        kit.register(led, w.worker_id);
        parts.set(w.worker_id, { fill: led, kind: 'led' });
      });
      const api = kit.block(root, { size: [1.1, 0.14, 0.8], at: [x, -0.08 + height, rz], id: `api:${hostId}`, fill: kit.mat.panel });
      parts.set(`api:${hostId}`, { outline: api.outline, kind: 'edge' });
      anchors.set(hostId, v(x, height * 0.6, rz + 0.5));
      anchors.set(`api:${hostId}`, v(x, height + 0.1, rz));
      kit.label(root, host.backend.hostname, [x, height + 0.45, rz], 0.32, 'text');

      // Storage shelf: staging, then drives stacked three wide.
      const sz = zc + 1.3;
      const staging = kit.block(root, { size: [1.6, 0.3, 0.9], at: [x, -0.08, sz], id: `${hostId}-staging`, fill: kit.mat.panel });
      parts.set(`${hostId}-staging`, { outline: staging.outline, kind: 'edge' });
      anchors.set(`${hostId}-staging`, v(x, 0.25, sz));
      host.drives.forEach((drive, d) => {
        const dx = x - 0.5 + (d % DRIVE_COLUMNS) * 0.5;
        const dy = 0.22 + Math.floor(d / DRIVE_COLUMNS) * 0.66;
        const shell = kit.block(root, { size: [0.4, 0.6, 0.7], at: [dx, dy, sz], id: drive.id, fill: kit.mat.base });
        const level = new THREE.Mesh(kit.geo.box, kit.mat.accent);
        level.userData.floor = dy;
        root.add(level);
        parts.set(drive.id, { outline: shell.outline, fill: level, kind: 'drive' });
        anchors.set(drive.id, v(dx, dy + 0.63, sz));
      });
    });

    // Redis tower with its streams as rings.
    const redisX = X0 + plan.redisX;
    const tower = kit.block(root, { size: [1, 2.4, 1], at: [redisX, -0.08, zc], id: cluster.redis.id, geometry: 'cylinder' });
    parts.set(cluster.redis.id, { outline: tower.outline, kind: 'edge' });
    kit.label(root, 'REDIS', [redisX, 2.75, zc], 0.38, 'text');
    cluster.redis.streams.forEach((stream, s) => {
      const ring = new THREE.Mesh(kit.geo.cylinder, kit.mat.panel);
      ring.scale.set(1.45, 0.12, 1.45);
      ring.position.set(redisX, 0.35 + s * 0.55, zc);
      const flow = kit.mat.flow[STREAM_COLOURS[s] ?? 'control'];
      const edge = new THREE.LineSegments(kit.edgesOf.cylinder, flow);
      edge.scale.copy(ring.scale);
      edge.position.copy(ring.position);
      root.add(ring, edge);
      const id = `${cluster.redis.id}:${stream.key}`;
      kit.register(ring, id);
      parts.set(id, { outline: edge, kind: 'edge', base: flow });
      anchors.set(id, v(redisX + (stream.key === 'write' ? 0.8 : -0.8), 0.35 + s * 0.55, zc));
    });

    // Leased writer, then the site databases.
    const writerX = X0 + plan.writerX;
    const writer = kit.block(root, { size: [1, 1, 1], at: [writerX, -0.08, zc], id: cluster.writer.id });
    parts.set(cluster.writer.id, { outline: writer.outline, kind: 'edge' });
    kit.label(root, 'WRITER', [writerX, 1.3, zc], 0.32);
    anchors.set(cluster.writer.id, v(writerX, 0.6, zc));
    const largest = Math.max(1, ...cluster.databases.map((d) => d.total_size_bytes));
    cluster.databases.forEach((db, k) => {
      const x = X0 + plan.dbX + (k % DB_COLUMNS) * 1.25;
      const dz = zc - depth / 2 + 1.2 + Math.floor(k / DB_COLUMNS) * 1.4;
      const height = 0.35 + (db.total_size_bytes / largest) * 2.2;
      const id = `${cluster.id}-db-${db.site}`;
      const cylinder = kit.block(root, { size: [0.85, height, 0.85], at: [x, -0.08, dz], id, geometry: 'cylinder' });
      parts.set(id, { outline: cylinder.outline, kind: 'edge' });
      anchors.set(id, v(x, height, dz));
      kit.label(root, db.site, [x, height + 0.3, dz], 0.26);
    });
    if (cluster.databases.length) kit.label(root, 'POSTGRESQL', [X0 + plan.dbX + 1.25, 0.3, zc + depth / 2 - 0.4], 0.32);
  }

  // Fit the view to what was built, before the (much larger) floor grid goes in.
  kit.fitTo(root);
  const bounds = new THREE.Box3().setFromObject(root);
  const grid = new THREE.GridHelper(120, 120, kit.colour(kit.palette.line), kit.colour(kit.palette.line));
  kit.keep(grid.material as THREE.Material);
  grid.position.set(Math.round((bounds.min.x + bounds.max.x) / 2), -0.32, Math.round((bounds.min.z + bounds.max.z) / 2));
  root.add(grid);

  const paths = pathsFromEdges(input, anchors, 1.3);
  kit.flows.setPaths(paths);
  return { parts, paths };
}

const create = scene3D(
  { camera: 'ortho', position: [22, 20, 22], target: [0, 0, 0], packetSize: 0.16 },
  (kit: Kit) => {
    const root = new THREE.Group();
    kit.scene.add(root);
    let shape = '';
    let parts = new Map<string, Part>();
    let paths: FlowPath[] = [];
    const rebuild = (next: SceneInput) => {
      emptyGroup(kit, root);
      kit.flows.clear();
      const built = build(kit, root, next);
      parts = built.parts;
      paths = built.paths;
    };

    return {
      frame(next, t) {
        const nextShape = topology(next.fleet);
        if (nextShape !== shape) { shape = nextShape; rebuild(next); }
        const health = nodeHealth(next);
        const drives = new Map(next.fleet.hosts.flatMap((h) => h.drives).map((d) => [d.id, d.percent_used / 100]));
        breatheIdle(kit, next, t.elapsed);
        syncRates(paths, next);
        for (const [id, part] of parts) {
          const state: NodeHealth = health.get(id)?.health ?? 'idle';
          if (part.outline) part.outline.material = part.base && (state === 'active' || state === 'idle') ? part.base : kit.healthEdge(state);
          if (part.kind === 'led' && part.fill) part.fill.material = kit.healthFill(state);
          if (part.kind === 'drive' && part.fill && part.outline) {
            const pct = drives.get(id) ?? 0;
            const floor = part.fill.userData.floor as number;
            part.fill.scale.set(0.3, Math.max(0.02, 0.56 * pct), 0.6);
            part.fill.position.set(part.outline.position.x, floor + 0.02 + (0.56 * pct) / 2, part.outline.position.z);
            part.fill.material = pct >= 0.95 ? kit.mat.error : pct >= 0.85 ? kit.mat.warning : kit.mat.accent;
          }
        }
      },
    };
  },
);

/** The whole system as an isometric datacenter: clusters, racks, Redis, writer, databases, storage. */
export function DatacenterSchematic(props: ConceptProps & { label?: string }) {
  return <SchematicStage {...props} create={create} label={props.label ?? 'Isometric datacenter'} />;
}
