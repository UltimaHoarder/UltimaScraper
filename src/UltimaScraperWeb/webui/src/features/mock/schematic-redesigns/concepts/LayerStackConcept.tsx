import * as THREE from 'three';
import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { breatheIdle, nodeHealth, pathsFromEdges, scene3D, syncRates, type Kit } from '../../../dashboard/schematic/kit';

const LAYERS = [
  { name: 'EDGE · clients, WebUI, proxies, sites', y: 12 },
  { name: 'CONTROL · backend APIs', y: 9 },
  { name: 'COORDINATION · Redis streams & leases', y: 6 },
  { name: 'EXECUTION · hosts & workers', y: 3 },
  { name: 'PERSISTENCE · writer, PostgreSQL, storage', y: 0 },
];
const CLUSTER_X: Record<string, number> = { 'cl-atlas-a': -7.5, 'cl-atlas-b': 1.5, 'cl-solo': 8.5 };

const create = scene3D(
  { camera: 'perspective', fov: 34, position: [24, 14, 28], target: [0, 5.8, 0] },
  (kit: Kit, input) => {
    const { fleet } = input;
    const root = new THREE.Group();
    kit.scene.add(root);
    const anchors = new Map<string, THREE.Vector3>();
    const outlines = new Map<string, THREE.LineSegments>();
    const fills = new Map<string, THREE.Mesh>();
    const put = (id: string, size: [number, number, number], at: [number, number, number], geometry: 'box' | 'cylinder' = 'box') => {
      const { outline } = kit.block(root, { size, at, id, fill: kit.mat.raised, geometry });
      outlines.set(id, outline);
      anchors.set(id, new THREE.Vector3(at[0], at[1] + size[1] / 2, at[2]));
    };

    LAYERS.forEach((layer) => {
      // Frames, not solid slabs, so every layer stays visible from above.
      const frame = new THREE.LineSegments(kit.edgesOf.box, kit.mat.edge.structure);
      frame.scale.set(27, 0.05, 15);
      frame.position.set(0.5, layer.y - 0.1, 0);
      root.add(frame);
      kit.label(root, layer.name, [-12.6 + layer.name.length * 0.11, layer.y + 0.25, 7.2], 0.42, 'accent');
    });

    // Edge layer.
    const top = LAYERS[0].y;
    fleet.clients.forEach((c, i) => put(c.id, [1.1, 0.5, 0.7], [-11 + i * 1.6, top, -5]));
    put('webui', [3, 0.8, 1.4], [-2, top, -5]);
    kit.label(root, 'WEBUI', [-2, top + 1.3, -5], 0.42, 'text');
    fleet.proxies.forEach((p, i) => { put(p.id, [1.2, 0.5, 0.6], [-8 + i * 4, top, 1]); kit.label(root, `PX ${p.code}`, [-8 + i * 4, top + 0.9, 1], 0.32); });
    fleet.sites.forEach((s, i) => { put(s.id, [1.6, 0.9, 0.9], [-8 + i * 4, top, 4.6]); kit.label(root, s.name, [-8 + i * 4, top + 1.3, 4.6], 0.36, 'text'); });

    for (const cluster of fleet.clusters) {
      const xc = CLUSTER_X[cluster.id] ?? 0;
      const hosts = fleet.hosts.filter((h) => h.clusterId === cluster.id);
      const hostX = (i: number) => xc + (i - (hosts.length - 1) / 2) * 2.4;
      kit.label(root, cluster.name.toUpperCase(), [xc, LAYERS[3].y + 2.1, -6.2], 0.46, 'text');
      // Control: one API per host.
      hosts.forEach((h, i) => put(`api:${h.backend.backend_id}`, [1.6, 0.5, 1], [hostX(i), LAYERS[1].y, 0]));
      // Coordination: Redis and its four streams.
      put(cluster.redis.id, [1.6, 1.4, 1.6], [xc, LAYERS[2].y, -2.5], 'cylinder');
      cluster.redis.streams.forEach((stream, s) => put(`${cluster.redis.id}:${stream.key}`, [0.6, 0.4 + Math.min(1.6, stream.depth / 20000), 0.6], [xc - 1.8 + s * 1.2, LAYERS[2].y, 1.5]));
      // Execution: hosts with their workers on top.
      hosts.forEach((h, i) => {
        const id = h.backend.backend_id;
        const x = hostX(i);
        put(id, [2, 0.4, 3.2], [x, LAYERS[3].y, 0]);
        kit.label(root, h.backend.hostname, [x, LAYERS[3].y + 1.5, 1.9], 0.3);
        h.backend.workers.forEach((w, k) => {
          const cube = new THREE.Mesh(kit.geo.box, kit.mat.muted);
          cube.scale.setScalar(0.34);
          cube.position.set(x - 0.55 + (k % 3) * 0.55, LAYERS[3].y + 0.6, -1.2 + Math.floor(k / 3) * 0.55);
          root.add(cube);
          kit.register(cube, w.worker_id);
          fills.set(w.worker_id, cube);
        });
      });
      // Persistence: writer, databases, staging and drives.
      put(cluster.writer.id, [1.3, 0.8, 1.3], [xc, LAYERS[4].y, -5]);
      cluster.databases.forEach((db, k) => put(`${cluster.id}-db-${db.site}`, [0.7, 0.3 + db.total_size_bytes / (100 * 1024 ** 3), 0.7], [xc - 2.5 + k, LAYERS[4].y, -2.4], 'cylinder'));
      hosts.forEach((h, i) => {
        const x = hostX(i);
        put(`${h.backend.backend_id}-staging`, [1.6, 0.3, 0.8], [x, LAYERS[4].y, 1.8]);
        h.drives.forEach((d, k) => put(d.id, [0.6, 0.3 + d.percent_used / 100, 0.8], [x - 0.6 + k * 0.7, LAYERS[4].y, 4.2]));
      });
    }

    const paths = pathsFromEdges(input, anchors, 0);
    paths.forEach((p) => kit.polyline(root, p.points, kit.mat.edge.faint));
    kit.flows.setPaths(paths);

    return {
      frame(next, t) {
        const health = nodeHealth(next);
        breatheIdle(kit, next, t.elapsed);
        syncRates(paths, next);
        for (const [id, outline] of outlines) outline.material = kit.healthEdge(health.get(id)?.health ?? 'idle');
        for (const [id, fill] of fills) fill.material = kit.healthFill(health.get(id)?.health ?? 'idle');
        if (t.moving) kit.orbit(0.75 + Math.sin(t.elapsed / 14000) * 0.45, 34, 15);
      },
    };
  },
);

/** Concept 2: the architecture as five stacked layers, with traffic as beams between them. */
export function LayerStackConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Exploded layer stack" />;
}
