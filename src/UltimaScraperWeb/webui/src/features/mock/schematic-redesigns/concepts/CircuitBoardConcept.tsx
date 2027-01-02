import * as THREE from 'three';
import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { breatheIdle, nodeHealth, pathsFromEdges, scene3D, syncRates, type Kit } from '../../../dashboard/schematic/kit';

const REGION_X: Record<string, number> = { 'cl-atlas-a': -6.5, 'cl-atlas-b': 3.2, 'cl-solo': 11.4 };
const TRACE_Y = 0.04;

/** Traces run at right angles: across, then down, staying flat on the board. */
function trace(a: THREE.Vector3, b: THREE.Vector3) {
  const mid = (a.x + b.x) / 2;
  return [a.clone().setY(TRACE_Y), new THREE.Vector3(mid, TRACE_Y, a.z), new THREE.Vector3(mid, TRACE_Y, b.z), b.clone().setY(TRACE_Y)];
}

const create = scene3D(
  { camera: 'ortho', position: [2.5, 40, 12], target: [2.5, 0, 0.6], minWidth: 39, minHeight: 25, packetSize: 0.2, packetSpeed: 6 },
  (kit: Kit, input) => {
    const { fleet } = input;
    const root = new THREE.Group();
    kit.scene.add(root);
    const anchors = new Map<string, THREE.Vector3>();
    const outlines = new Map<string, THREE.LineSegments>();
    const pins = new Map<string, THREE.Mesh>();
    const chip = (id: string, size: [number, number, number], at: [number, number], geometry: 'box' | 'cylinder' = 'box', fill = kit.mat.raised) => {
      const { outline } = kit.block(root, { size, at: [at[0], 0, at[1]], id, fill, geometry });
      outlines.set(id, outline);
      anchors.set(id, new THREE.Vector3(at[0], TRACE_Y, at[1]));
    };

    // The board itself.
    kit.block(root, { size: [37, 0.3, 22.5], at: [2.5, -0.3, 0.6], fill: kit.mat.base, edge: kit.mat.edge.structure });
    kit.label(root, 'ULTIMASCRAPER · REV 0.4.0', [-10, 0.1, 11.2], 0.55, 'accent');

    // Edge connectors: sites and proxies on the west edge, the WebUI header on the north edge.
    fleet.sites.forEach((s, i) => { chip(s.id, [1.4, 0.5, 1], [-15, -7 + i * 3.2], 'box', kit.mat.panel); kit.label(root, s.name, [-15, 0.8, -7.9 + i * 3.2], 0.42, 'text'); });
    fleet.proxies.forEach((p, i) => { chip(p.id, [0.9, 0.35, 0.9], [-12, -7 + i * 3.2]); kit.label(root, `PX ${p.code}`, [-12, 0.7, -7.8 + i * 3.2], 0.36); });
    chip('webui', [6, 0.5, 1.2], [2, -9.6], 'box', kit.mat.panel);
    kit.label(root, 'WEBUI HEADER', [2, 0.9, -9.6], 0.45, 'text');
    fleet.clients.forEach((c, i) => chip(c.id, [1, 0.3, 0.6], [-2 + i * 1.6, -11.4]));

    for (const cluster of fleet.clusters) {
      const x0 = REGION_X[cluster.id] ?? 0;
      const hosts = fleet.hosts.filter((h) => h.clusterId === cluster.id);
      // Region silkscreen.
      const region = kit.block(root, { size: [8.4, 0.02, 18], at: [x0 + 0.6, 0, 0.8], id: cluster.id, fill: kit.mat.base });
      outlines.set(cluster.id, region.outline);
      kit.label(root, cluster.name.toUpperCase(), [x0 - 1.8, 0.1, -7.6], 0.5, 'accent');

      // Host chips with worker pins down both sides, and an API chip beside each.
      hosts.forEach((h, i) => {
        const id = h.backend.backend_id;
        const z = -4.8 + i * 3.6;
        chip(id, [1.8, 0.35, 1.8 + Math.max(0, h.backend.workers.length - 8) * 0.1], [x0 - 1.6, z]);
        kit.label(root, h.backend.hostname, [x0 - 1.6, 0.8, z - 1.45], 0.32, 'text');
        h.backend.workers.forEach((w, k) => {
          const side = k % 2 ? 1 : -1;
          const pin = new THREE.Mesh(kit.geo.box, kit.mat.muted);
          pin.scale.set(0.34, 0.1, 0.16);
          pin.position.set(x0 - 1.6 + side * 1.08, 0.08, z - 0.75 + Math.floor(k / 2) * 0.36);
          root.add(pin);
          kit.register(pin, w.worker_id);
          pins.set(w.worker_id, pin);
        });
        chip(`api:${id}`, [0.6, 0.22, 0.6], [x0 + 0.1, z - 0.6]);
        chip(`${id}-staging`, [0.9, 0.2, 0.5], [x0 + 0.1, z + 0.4]);
        h.drives.forEach((d, k) => chip(d.id, [0.45, 0.25 + d.percent_used / 200, 0.8], [x0 - 1.9 + k * 0.6, 6.4 + i * 1.2]));
      });
      // Redis: a RAM module whose four banks are the streams.
      chip(cluster.redis.id, [0.7, 0.2, 4.6], [x0 + 2.2, -4.2], 'box', kit.mat.panel);
      cluster.redis.streams.forEach((stream, s) => chip(`${cluster.redis.id}:${stream.key}`, [0.55, 0.5, 0.95], [x0 + 2.2, -5.9 + s * 1.12]));
      kit.label(root, 'RAM · REDIS', [x0 + 2.2, 0.9, -7], 0.32);
      chip(cluster.writer.id, [1.2, 0.3, 1.2], [x0 + 2.2, 0.4]);
      kit.label(root, 'WRITER', [x0 + 2.2, 0.8, -0.5], 0.3);
      // Databases as capacitors.
      cluster.databases.forEach((db, k) => chip(`${cluster.id}-db-${db.site}`, [0.6, 0.4 + db.total_size_bytes / (120 * 1024 ** 3), 0.6], [x0 + 1.5 + (k % 2) * 1.2, 2.4 + Math.floor(k / 2) * 1.1], 'cylinder'));
    }

    const paths = pathsFromEdges(input, anchors, 0, trace);
    const traceLines = paths.map((p) => kit.polyline(root, p.points, kit.mat.edge.faint));

    kit.flows.setPaths(paths);
    return {
      frame(next, t) {
        const health = nodeHealth(next);
        breatheIdle(kit, next, t.elapsed);
        syncRates(paths, next);
        for (const [id, outline] of outlines) outline.material = kit.healthEdge(health.get(id)?.health ?? 'idle');
        for (const [id, pin] of pins) pin.material = kit.healthFill(health.get(id)?.health ?? 'idle');
        // Busy traces glow in their flow colour, quiet ones stay as dim copper.
        paths.forEach((p, i) => { traceLines[i].material = p.rate > 0.02 ? kit.mat.flow[p.kind] : kit.mat.edge.faint; });
      },
    };
  },
);

/** Concept 5: the system as a circuit board, with pulses along the traces. */
export function CircuitBoardConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Circuit board" />;
}
