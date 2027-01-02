import * as THREE from 'three';
import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import type { FlowKind } from '../systemModel';
import { breatheIdle, nodeHealth, pathsFromEdges, scene3D, syncRates, type Kit } from '../../../dashboard/schematic/kit';

const U = 0.5;
const TOP = 9;
const FRONT = 0.7;
const CABINET_X: Record<string, number> = { edge: -16.5, 'cl-atlas-a': -7.5, 'cl-atlas-b': 1.5, 'cl-solo': 10.5 };
const CABLE_LIFT: Record<FlowKind, number> = { control: 0.3, task: 0.6, media: 0.9, write: 1.2, telemetry: 1.5 };

const create = scene3D(
  { camera: 'ortho', position: [4, 9, 40], target: [-2, 5.6, 0], minWidth: 36, minHeight: 14.5, packetSize: 0.18, packetSpeed: 8 },
  (kit: Kit, input) => {
    const { fleet } = input;
    const root = new THREE.Group();
    kit.scene.add(root);
    const anchors = new Map<string, THREE.Vector3>();
    const outlines = new Map<string, THREE.LineSegments>();
    const leds = new Map<string, THREE.Mesh>();
    const bars = new Map<string, { mesh: THREE.Mesh; width: number; left: number; value: () => number }>();

    const cabinet = (key: string, title: string) => {
      const x = CABINET_X[key];
      kit.block(root, { size: [6, TOP + 0.4, 0.15], at: [x, -0.2, -0.75], fill: kit.mat.base, edge: kit.mat.edge.structure });
      const frame = new THREE.LineSegments(kit.edgesOf.box, kit.mat.edge.structure);
      frame.scale.set(6, TOP + 0.4, 1.6);
      frame.position.set(x, TOP / 2, 0);
      root.add(frame);
      kit.label(root, title, [x, TOP + 0.75, FRONT], 0.5, 'accent');
      let cursor = TOP - 0.2;
      /** Mount a unit `u` high; returns its vertical centre. */
      return (id: string | null, u: number, text: string) => {
        const h = u * U - 0.06;
        cursor -= u * U;
        const { outline } = kit.block(root, { size: [5.4, h, 1.3], at: [x, cursor, 0], id: id ?? undefined, fill: kit.mat.raised });
        if (id) { outlines.set(id, outline); anchors.set(id, new THREE.Vector3(x + 2.2, cursor + h / 2, FRONT)); }
        kit.label(root, text, [x - 2.55 + text.length * 0.085, cursor + h - 0.18, FRONT + 0.01], 0.24, 'dim');
        return { y: cursor + h / 2, x };
      };
    };
    const led = (id: string, x: number, y: number, w = 0.22) => {
      const mesh = new THREE.Mesh(kit.geo.box, kit.mat.muted);
      mesh.scale.set(w, 0.16, 0.06);
      mesh.position.set(x, y, FRONT + 0.02);
      root.add(mesh);
      kit.register(mesh, id);
      leds.set(id, mesh);
      anchors.set(id, mesh.position.clone());
    };
    const bar = (id: string, x: number, y: number, width: number, value: () => number) => {
      const track = new THREE.Mesh(kit.geo.box, kit.mat.base);
      track.scale.set(width, 0.14, 0.04);
      track.position.set(x, y, FRONT + 0.01);
      const fill = new THREE.Mesh(kit.geo.box, kit.mat.accent);
      root.add(track, fill);
      bars.set(id, { mesh: fill, width, left: x - width / 2, value });
      fill.position.set(x, y, FRONT + 0.03);
    };

    // Edge cabinet: WebUI, clients, proxy patch panels, site uplinks.
    const edge = cabinet('edge', 'EDGE');
    edge('webui', 3, 'WEBUI SERVER :21120');
    fleet.clients.forEach((c) => edge(c.id, 1, c.label.toUpperCase()));
    fleet.proxies.forEach((p) => {
      const { x, y } = edge(p.id, 1, `PATCH · PROXY ${p.code}`);
      bar(`${p.id}-load`, x + 1.2, y - 0.05, 2.2, () => p.assignments / p.capacity);
    });
    fleet.sites.forEach((s) => edge(s.id, 1, `UPLINK · ${s.name.toUpperCase()}`));

    for (const cluster of fleet.clusters) {
      const mount = cabinet(cluster.id, cluster.name.toUpperCase());
      const redis = mount(cluster.redis.id, 2, 'REDIS');
      cluster.redis.streams.forEach((stream, s) => led(`${cluster.redis.id}:${stream.key}`, redis.x - 0.6 + s * 0.75, redis.y - 0.1, 0.5));
      mount(cluster.writer.id, 1, `DB WRITER · LEASE ${cluster.writer.leaseHolder ?? '—'}`);
      const db = mount(null, 4, 'POSTGRESQL · SITE DATABASES');
      cluster.databases.forEach((d, k) => {
        const id = `${cluster.id}-db-${d.site}`;
        const bay = kit.block(root, { size: [0.72, 1.3, 0.1], at: [db.x - 2.1 + k * 0.84, db.y - 0.85, FRONT - 0.02], id, fill: kit.mat.base });
        outlines.set(id, bay.outline);
        anchors.set(id, new THREE.Vector3(db.x - 2.1 + k * 0.84, db.y, FRONT));
        bar(`${id}-size`, db.x - 2.1 + k * 0.84, db.y - 0.7, 0.6, () => d.total_size_bytes / (200 * 1024 ** 3));
      });
      for (const h of fleet.hosts.filter((x) => x.clusterId === cluster.id)) {
        const id = h.backend.backend_id;
        const unit = mount(id, 2, `${h.backend.hostname.toUpperCase()} · v${h.backend.version}`);
        h.backend.workers.forEach((w, k) => led(w.worker_id, unit.x - 2.4 + (k % 8) * 0.42, unit.y - 0.08 - Math.floor(k / 8) * 0.22));
        led(`api:${id}`, unit.x + 2.2, unit.y - 0.08, 0.5);
        const shelf = mount(`${id}-staging`, 1, `STORAGE · ${h.backend.hostname}`);
        h.drives.forEach((d, k) => {
          bar(d.id, shelf.x + 0.3 + k * 1.05 - 0.4, shelf.y - 0.06, 0.9, () => d.percent_used / 100);
          const hit = new THREE.Mesh(kit.geo.box, kit.mat.base);
          hit.scale.set(0.9, 0.18, 0.02);
          hit.position.set(shelf.x + 0.3 + k * 1.05 - 0.4, shelf.y - 0.06, FRONT);
          hit.visible = false;
          root.add(hit);
          kit.register(hit, d.id);
          anchors.set(d.id, hit.position.clone());
        });
      }
    }

    // Cables run out to each cabinet's right-hand gutter, up over the top, and back down.
    const paths = pathsFromEdges(input, anchors, 0).map((p) => {
      const a = p.points[0];
      const b = p.points[p.points.length - 1];
      const lift = TOP + CABLE_LIFT[p.kind];
      const z = FRONT + 0.5;
      p.points = [a, new THREE.Vector3(a.x, a.y, z), new THREE.Vector3(a.x + 2.9, a.y, z), new THREE.Vector3(a.x + 2.9, lift, z), new THREE.Vector3(b.x + 2.9, lift, z), new THREE.Vector3(b.x + 2.9, b.y, z), new THREE.Vector3(b.x, b.y, z), b];
      return p;
    });
    paths.forEach((p) => kit.polyline(root, p.points, kit.mat.edge.faint));
    kit.flows.setPaths(paths);

    return {
      frame(next, t) {
        const health = nodeHealth(next);
        breatheIdle(kit, next, t.elapsed);
        syncRates(paths, next);
        for (const [id, outline] of outlines) outline.material = kit.healthEdge(health.get(id)?.health ?? 'idle');
        for (const [id, mesh] of leds) mesh.material = kit.healthFill(health.get(id)?.health ?? 'idle');
        const drives = new Map(next.fleet.hosts.flatMap((h) => h.drives).map((d) => [d.id, d.percent_used / 100]));
        const proxies = new Map(next.fleet.proxies.map((p) => [`${p.id}-load`, p.assignments / p.capacity]));
        for (const [id, b] of bars) {
          const value = Math.min(1, Math.max(0.01, drives.get(id) ?? proxies.get(id) ?? b.value()));
          b.mesh.scale.set(b.width * value, 0.14, 0.04);
          b.mesh.position.x = b.left + (b.width * value) / 2;
          b.mesh.material = value >= 0.95 ? kit.mat.error : value >= 0.85 ? kit.mat.warning : kit.mat.accent;
        }
        if (t.moving) {
          const x = -2 + Math.sin(t.elapsed / 18000) * 2.5;
          kit.camera.position.set(x + 6, 9, 40);
          kit.camera.lookAt(x, 5.6, 0);
        }
      },
    };
  },
);

/** Concept 8: the hardware from the front, cabinet by cabinet, with lit cables between. */
export function RackElevationConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Rack elevation" />;
}
