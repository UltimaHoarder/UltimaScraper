import * as THREE from 'three';
import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { breatheIdle, nodeHealth, pathsFromEdges, scene3D, syncRates, type Kit } from '../../../dashboard/schematic/kit';

const DISTRICT_X: Record<string, number> = { 'cl-atlas-a': -9, 'cl-atlas-b': 3.5, 'cl-solo': 13 };
const ROAD_Y = 0.12;
const AVENUE_Z = 0.4;

/** Cars keep to the roads: out to the avenue, along it, and in to the destination. */
function road(a: THREE.Vector3, b: THREE.Vector3) {
  const lane = AVENUE_Z + (a.x < b.x ? -0.25 : 0.25);
  return [a.clone().setY(ROAD_Y), new THREE.Vector3(a.x, ROAD_Y, lane), new THREE.Vector3(b.x, ROAD_Y, lane), b.clone().setY(ROAD_Y)];
}

const create = scene3D(
  { camera: 'perspective', fov: 36, position: [10, 26, 34], target: [1, 0, 0], packetSize: 0.3, packetSpeed: 6 },
  (kit: Kit, input) => {
    const { fleet } = input;
    const root = new THREE.Group();
    kit.scene.add(root);
    const anchors = new Map<string, THREE.Vector3>();
    const outlines = new Map<string, THREE.LineSegments>();
    const windows = new Map<string, THREE.Mesh>();
    const put = (id: string, size: [number, number, number], at: [number, number, number], geometry: 'box' | 'cylinder' = 'box', fill = kit.mat.raised) => {
      const { outline } = kit.block(root, { size, at, id, fill, geometry });
      outlines.set(id, outline);
      anchors.set(id, new THREE.Vector3(at[0], 0, at[2] + (at[2] < AVENUE_Z ? size[2] / 2 : -size[2] / 2)));
    };

    const grid = new THREE.GridHelper(60, 60, kit.colour(kit.palette.line), kit.colour(kit.palette.line));
    grid.position.y = -0.02;
    kit.keep(grid.geometry);
    kit.keep(grid.material as THREE.Material);
    root.add(grid);
    // Main avenue.
    kit.block(root, { size: [48, 0.04, 1.3], at: [0, 0, AVENUE_Z], fill: kit.mat.base, edge: kit.mat.edge.faint });

    // Edge: site towers and proxy toll booths to the west, city hall (WebUI) to the south.
    fleet.sites.forEach((s, i) => { put(s.id, [0.9, 3 + i * 0.4, 0.9], [-22, 0, -7 + i * 3.5]); kit.label(root, s.name, [-22, 4.3 + i * 0.4, -7 + i * 3.5], 0.5, 'text'); anchors.set(s.id, new THREE.Vector3(-22, 0, -7 + i * 3.5)); });
    fleet.proxies.forEach((p, i) => { put(p.id, [1, 1, 1], [-17.5, 0, -6 + i * 3]); kit.label(root, `PX ${p.code}`, [-17.5, 1.6, -6 + i * 3], 0.4); anchors.set(p.id, new THREE.Vector3(-17.5, 0, -6 + i * 3)); });
    put('webui', [4, 2.4, 2.4], [-13, 0, 9]);
    kit.label(root, 'CITY HALL · WEBUI', [-13, 3.2, 9], 0.5, 'text');
    fleet.clients.forEach((c, i) => put(c.id, [0.8, 0.6, 0.8], [-18 + i * 1.4, 0, 12]));

    for (const cluster of fleet.clusters) {
      const xc = DISTRICT_X[cluster.id] ?? 0;
      const hosts = fleet.hosts.filter((h) => h.clusterId === cluster.id);
      const width = Math.max(7, hosts.length * 3 + 1);
      const district = kit.block(root, { size: [width, 0.06, 17], at: [xc, 0, 0], id: cluster.id, fill: kit.mat.base });
      outlines.set(cluster.id, district.outline);
      kit.label(root, `${cluster.name.toUpperCase()} DISTRICT`, [xc, 0.4, -8.2], 0.55, 'accent');

      // Buildings: height = worker capacity, one lit window per worker, API mast on the roof.
      hosts.forEach((h, i) => {
        const id = h.backend.backend_id;
        const x = xc + (i - (hosts.length - 1) / 2) * 3;
        const height = 1.6 + h.backend.workers.length * 0.42;
        put(id, [2, height, 2], [x, 0, -2.6]);
        kit.label(root, h.backend.hostname, [x, height + 0.9, -2.6], 0.4, 'text');
        h.backend.workers.forEach((w, k) => {
          const pane = new THREE.Mesh(kit.geo.box, kit.mat.muted);
          pane.scale.set(0.55, 0.26, 0.05);
          pane.position.set(x - 0.42 + (k % 2) * 0.84, 0.5 + Math.floor(k / 2) * 0.42 * 2, -1.58);
          root.add(pane);
          kit.register(pane, w.worker_id);
          windows.set(w.worker_id, pane);
        });
        put(`api:${id}`, [0.14, 1, 0.14], [x + 0.6, height, -2.6], 'cylinder');
        // Warehouses: staging and drives behind each building.
        put(`${id}-staging`, [2.2, 0.5, 1], [x, 0, -6]);
        h.drives.forEach((d, k) => put(d.id, [0.65, 0.4 + (d.percent_used / 100) * 1.2, 0.9], [x - 0.75 + k * 0.75, 0, -7.4]));
      });
      // Redis plaza: a square with four stream towers.
      const plaza = kit.block(root, { size: [4.4, 0.1, 4.4], at: [xc, 0, 4], id: cluster.redis.id, fill: kit.mat.panel, geometry: 'cylinder' });
      outlines.set(cluster.redis.id, plaza.outline);
      anchors.set(cluster.redis.id, new THREE.Vector3(xc, 0, 2));
      kit.label(root, 'REDIS PLAZA', [xc, 0.5, 6.6], 0.4);
      cluster.redis.streams.forEach((stream, s) => {
        const angle = (s / 4) * Math.PI * 2 + Math.PI / 4;
        put(`${cluster.redis.id}:${stream.key}`, [0.6, 0.5 + Math.min(2.5, stream.depth / 15000), 0.6], [xc + Math.cos(angle) * 1.4, 0, 4 + Math.sin(angle) * 1.4], 'cylinder');
      });
      put(cluster.writer.id, [1.2, 1.2, 1.2], [xc + 2.9, 0, 3.4]);
      // Vaults: the site databases.
      cluster.databases.forEach((db, k) => put(`${cluster.id}-db-${db.site}`, [0.9, 0.5 + db.total_size_bytes / (60 * 1024 ** 3), 0.9], [xc - 2.5 + k, 0, 7.6], 'cylinder'));
    }

    const paths = pathsFromEdges(input, anchors, 0, road);
    kit.flows.setPaths(paths);

    return {
      frame(next, t) {
        const health = nodeHealth(next);
        breatheIdle(kit, next, t.elapsed);
        syncRates(paths, next);
        for (const [id, outline] of outlines) outline.material = kit.healthEdge(health.get(id)?.health ?? 'idle');
        for (const [id, pane] of windows) pane.material = kit.healthFill(health.get(id)?.health ?? 'idle');
        if (t.moving) kit.orbit(0.3 + Math.sin(t.elapsed / 16000) * 0.35, 31, 19);
      },
    };
  },
);

/** Concept 3: clusters as districts, hosts as buildings, tasks as traffic. */
export function DataCityConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Data city" />;
}
