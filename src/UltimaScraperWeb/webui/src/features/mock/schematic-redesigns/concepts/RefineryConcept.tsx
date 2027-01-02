import * as THREE from 'three';
import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { breatheIdle, nodeHealth, pathsFromEdges, scene3D, syncRates, type Kit } from '../../../dashboard/schematic/kit';

const LANE_Z: Record<string, number> = { 'cl-atlas-a': -5.2, 'cl-atlas-b': 1, 'cl-solo': 6.6 };
const BELT_Y = 0.35;
const BIN: [number, number, number] = [-11, 0, 11];

/** Goods travel at belt height in straight runs with right-angle turns. */
function conveyor(a: THREE.Vector3, b: THREE.Vector3) {
  const mid = (a.x + b.x) / 2;
  return [a.clone(), new THREE.Vector3(a.x, BELT_Y, a.z), new THREE.Vector3(mid, BELT_Y, a.z), new THREE.Vector3(mid, BELT_Y, b.z), new THREE.Vector3(b.x, BELT_Y, b.z), b.clone()];
}

const create = scene3D(
  { camera: 'ortho', position: [18, 22, 24], target: [-1, 0, 0.5], minWidth: 47, minHeight: 21, packetSize: 0.24, packetSpeed: 5 },
  (kit: Kit, input) => {
    const { fleet } = input;
    const root = new THREE.Group();
    kit.scene.add(root);
    const anchors = new Map<string, THREE.Vector3>();
    const outlines = new Map<string, THREE.LineSegments>();
    const stations = new Map<string, THREE.Mesh>();
    const pistons: Array<{ mesh: THREE.Mesh; writerId: string }> = [];
    const put = (id: string, size: [number, number, number], at: [number, number, number], geometry: 'box' | 'cylinder' = 'box', anchorY = size[1]) => {
      const { outline } = kit.block(root, { size, at, id, fill: kit.mat.raised, geometry });
      outlines.set(id, outline);
      anchors.set(id, new THREE.Vector3(at[0], at[1] + anchorY, at[2]));
    };

    const grid = new THREE.GridHelper(52, 52, kit.colour(kit.palette.line), kit.colour(kit.palette.line));
    grid.position.y = -0.02;
    kit.keep(grid.geometry);
    kit.keep(grid.material as THREE.Material);
    root.add(grid);

    // Intake hoppers (sites) and proxy gates.
    fleet.sites.forEach((s, i) => { put(s.id, [1.6, 2.2, 1.6], [-19, 0, -7 + i * 3.6], 'cylinder', 0.4); kit.label(root, s.name, [-19, 2.7, -7 + i * 3.6], 0.45, 'text'); });
    fleet.proxies.forEach((p, i) => {
      const z = -7 + i * 3.6;
      kit.block(root, { size: [0.25, 2, 0.25], at: [-15, 0, z - 0.8], edge: kit.mat.edge.structure });
      kit.block(root, { size: [0.25, 2, 0.25], at: [-15, 0, z + 0.8], edge: kit.mat.edge.structure });
      put(p.id, [0.4, 0.35, 2], [-15, 2, z], 'box', -1.65);
      kit.label(root, `GATE ${p.code}`, [-15, 2.8, z], 0.38);
    });
    // Reject bin and the control room (WebUI + clients).
    kit.block(root, { size: [2.6, 1.2, 2.2], at: BIN, fill: kit.mat.base, edge: kit.mat.edge.warning });
    kit.label(root, 'REJECTS', [BIN[0], 1.8, BIN[2]], 0.45, 'warning');
    put('webui', [4, 1.6, 2], [-4, 0, -12.5]);
    kit.label(root, 'CONTROL ROOM · WEBUI', [-4, 2.3, -12.5], 0.45, 'text');
    fleet.clients.forEach((c, i) => put(c.id, [0.9, 0.7, 0.9], [-10 + i * 1.3, 0, -12.5]));

    for (const cluster of fleet.clusters) {
      const zc = LANE_Z[cluster.id] ?? 0;
      const hosts = fleet.hosts.filter((h) => h.clusterId === cluster.id);
      // The conveyor for this cluster.
      const belt = kit.block(root, { size: [13.5, 0.2, 1.3], at: [-3, 0.05, zc], id: cluster.id, fill: kit.mat.base });
      outlines.set(cluster.id, belt.outline);
      kit.label(root, `${cluster.name.toUpperCase()} LINE`, [-9.6, 0.6, zc - 1.2], 0.5, 'accent');
      // Gantries (hosts) with worker stations on both sides of the belt.
      hosts.forEach((h, i) => {
        const id = h.backend.backend_id;
        const x = -7.5 + i * 4;
        kit.block(root, { size: [0.2, 2.1, 0.2], at: [x, 0, zc - 1.25], edge: kit.mat.edge.structure });
        kit.block(root, { size: [0.2, 2.1, 0.2], at: [x, 0, zc + 1.25], edge: kit.mat.edge.structure });
        put(id, [0.5, 0.35, 2.7], [x, 2.1, zc], 'box', -1.75);
        put(`api:${id}`, [0.4, 0.3, 0.4], [x, 2.45, zc]);
        kit.label(root, h.backend.hostname, [x, 3.15, zc], 0.36, 'text');
        h.backend.workers.forEach((w, k) => {
          const station = new THREE.Mesh(kit.geo.box, kit.mat.muted);
          station.scale.set(0.34, 0.5, 0.34);
          station.position.set(x - 0.75 + Math.floor(k / 2) * 0.42, 0.25, zc + (k % 2 ? 1 : -1) * 0.95);
          root.add(station);
          kit.register(station, w.worker_id);
          stations.set(w.worker_id, station);
        });
        put(`${id}-staging`, [0.9, 0.6, 0.9], [5 + i * 1.1, 0, zc + 2]);
        h.drives.forEach((d, k) => put(d.id, [0.7, 0.4 + (d.percent_used / 100) * 1.4, 0.9], [15 + (i * 2 + k) * 0.85, 0, zc + 2]));
      });
      // Hopper (Redis), press (writer) and silos (databases).
      put(cluster.redis.id, [1.6, 2, 1.6], [5.6, 0, zc - 0.7], 'cylinder');
      cluster.redis.streams.forEach((stream, s) => put(`${cluster.redis.id}:${stream.key}`, [2, 0.1, 2], [5.6, 0.25 + s * 0.45, zc - 0.7], 'cylinder', 0));
      kit.label(root, 'HOPPER · REDIS', [5.6, 2.6, zc - 0.7], 0.36);
      put(cluster.writer.id, [1.3, 0.7, 1.3], [8.4, 0, zc - 0.7]);
      const piston = new THREE.Mesh(kit.geo.box, kit.mat.panel);
      piston.scale.set(0.7, 0.9, 0.7);
      root.add(piston);
      pistons.push({ mesh: piston, writerId: cluster.writer.id });
      kit.label(root, 'PRESS', [8.4, 2.6, zc - 0.7], 0.34);
      cluster.databases.forEach((db, k) => put(`${cluster.id}-db-${db.site}`, [0.9, 0.8 + db.total_size_bytes / (70 * 1024 ** 3), 0.9], [10.6 + (k % 3) * 1.1, 0, zc - 1.3 + Math.floor(k / 3) * 1.1], 'cylinder'));
    }

    const paths = pathsFromEdges(input, anchors, 0, conveyor);
    kit.flows.setPaths(paths);

    // Rejected items: red crates tumbling from the gates into the bin.
    const crates = Array.from({ length: 24 }, () => {
      const mesh = new THREE.Mesh(kit.geo.box, kit.mat.error);
      mesh.scale.setScalar(0.22);
      mesh.visible = false;
      root.add(mesh);
      return { mesh, t: 0, from: new THREE.Vector3() };
    });
    let crateDebt = 0;
    const bin = new THREE.Vector3(BIN[0], 1, BIN[2]);

    return {
      frame(next, t) {
        const health = nodeHealth(next);
        breatheIdle(kit, next, t.elapsed);
        syncRates(paths, next);
        for (const [id, outline] of outlines) outline.material = kit.healthEdge(health.get(id)?.health ?? 'idle');
        for (const [id, station] of stations) station.material = kit.healthFill(health.get(id)?.health ?? 'idle');
        for (const p of pistons) {
          const writer = next.fleet.clusters.find((c) => c.writer.id === p.writerId)?.writer;
          const working = (writer?.rowsPerSec ?? 0) > 0;
          const outline = outlines.get(p.writerId);
          p.mesh.position.set(outline?.position.x ?? 0, 1.2 + (working ? Math.abs(Math.sin(t.elapsed / 260)) * 0.6 : 0.6), outline?.position.z ?? 0);
        }
        crateDebt += next.fleet.totals.failureRate * 40 * (t.delta / 1000);
        for (const crate of crates) {
          if (!crate.mesh.visible && crateDebt >= 1) {
            crateDebt -= 1;
            const gate = next.fleet.proxies[Math.floor(Math.random() * next.fleet.proxies.length)];
            crate.from.copy(anchors.get(gate.id) ?? bin);
            crate.t = 0;
            crate.mesh.visible = true;
          }
          if (!crate.mesh.visible) continue;
          crate.t += t.delta / 1800;
          if (crate.t >= 1) { crate.mesh.visible = false; continue; }
          crate.mesh.position.lerpVectors(crate.from, bin, crate.t);
          crate.mesh.position.y = crate.from.y + Math.sin(crate.t * Math.PI) * 1.5 - crate.t * 0.5;
          crate.mesh.rotation.x += t.delta * 0.006;
        }
      },
    };
  },
);

/** Concept 7: the system as a factory floor, from intake hoppers to silos and warehouses. */
export function RefineryConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Refinery floor" />;
}
