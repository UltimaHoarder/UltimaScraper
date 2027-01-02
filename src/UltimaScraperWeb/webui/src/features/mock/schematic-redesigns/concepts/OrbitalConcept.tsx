import * as THREE from 'three';
import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { breatheIdle, nodeHealth, pathsFromEdges, scene3D, type Kit } from '../../../dashboard/schematic/kit';

interface Body { id: string; mesh: THREE.Mesh; outline: THREE.LineSegments; place: (elapsed: number) => THREE.Vector3; health: 'fill' | 'edge'; }

const PLANET_ORBITS: Record<string, { radius: number; speed: number; phase: number }> = {
  'cl-atlas-a': { radius: 6.5, speed: 1 / 90000, phase: 0.4 },
  'cl-atlas-b': { radius: 10.5, speed: 1 / 130000, phase: 2.6 },
  'cl-solo': { radius: 14, speed: 1 / 170000, phase: 4.6 },
};

const create = scene3D(
  { camera: 'perspective', fov: 38, position: [0, 20, 21], target: [2, 0, 0], packetSize: 0.2, packetSpeed: 7 },
  (kit: Kit, input) => {
    const { fleet } = input;
    const root = new THREE.Group();
    kit.scene.add(root);
    const bodies: Body[] = [];
    const tags: Array<{ sprite: THREE.Sprite; place: (elapsed: number) => THREE.Vector3 }> = [];
    const add = (id: string, radius: number, place: Body['place'], geometry: 'sphere' | 'box' | 'cylinder' = 'sphere', health: Body['health'] = 'edge') => {
      const mesh = new THREE.Mesh(kit.geo[geometry], health === 'fill' ? kit.mat.muted : kit.mat.raised);
      mesh.scale.setScalar(radius * 2);
      const outline = new THREE.LineSegments(kit.edgesOf[geometry], kit.mat.edge.structure);
      outline.scale.copy(mesh.scale);
      root.add(mesh, outline);
      kit.register(mesh, id);
      bodies.push({ id, mesh, outline, place, health });
    };
    const ring = (radius: number, y = 0) => {
      const points = Array.from({ length: 97 }, (_, i) => new THREE.Vector3(Math.cos((i / 96) * Math.PI * 2) * radius, y, Math.sin((i / 96) * Math.PI * 2) * radius));
      kit.polyline(root, points, kit.mat.edge.faint);
    };
    const polar = (r: number, a: number, y = 0) => new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);

    // The WebUI is the sun; clients sit close in.
    add('webui', 1.3, () => new THREE.Vector3(0, 0, 0));
    kit.label(root, 'WEBUI', [0, 2, 0], 0.6, 'text');
    fleet.clients.forEach((c, i) => add(c.id, 0.3, () => polar(3, (i / 3) * Math.PI * 2 + 0.5, 0.6), 'box'));

    // Outer beacons: proxies, then sites.
    ring(17.5);
    ring(20);
    fleet.proxies.forEach((p, i) => { const a = -0.6 + i * 0.3; add(p.id, 0.45, () => polar(17.5, a), 'box'); kit.label(root, `PX ${p.code}`, [Math.cos(a) * 17.5, 1, Math.sin(a) * 17.5], 0.45); });
    fleet.sites.forEach((s, i) => { const a = -0.7 + i * 0.35; add(s.id, 0.6, () => polar(20, a), 'cylinder'); kit.label(root, s.name, [Math.cos(a) * 20, 1.3, Math.sin(a) * 20], 0.55, 'text'); });

    // Planets: each cluster's Redis, with hosts as moons, workers as satellites and databases on a ring.
    for (const cluster of fleet.clusters) {
      const orbit = PLANET_ORBITS[cluster.id];
      ring(orbit.radius);
      const planet = (elapsed: number) => polar(orbit.radius, orbit.phase + elapsed * orbit.speed * Math.PI * 2);
      add(cluster.redis.id, 0.95, planet);
      tags.push({ sprite: kit.label(root, `${cluster.name.toUpperCase()} · REDIS`, [0, 0, 0], 0.55, 'accent'), place: (e) => planet(e).add(new THREE.Vector3(0, 2.1, 0)) });
      cluster.redis.streams.forEach((stream, s) => add(`${cluster.redis.id}:${stream.key}`, 0.16, (e) => planet(e).add(new THREE.Vector3(-1.2 + s * 0.8, 1.3, 0)), 'box'));
      add(cluster.writer.id, 0.32, (e) => planet(e).add(new THREE.Vector3(0, -0.1, 1.6)), 'box');
      cluster.databases.forEach((db, k) => {
        const a = (k / cluster.databases.length) * Math.PI * 2;
        add(`${cluster.id}-db-${db.site}`, 0.2 + db.total_size_bytes / (900 * 1024 ** 3), (e) => planet(e).add(polar(2.2, a + e / 20000, -0.4)), 'cylinder');
      });
      const hosts = fleet.hosts.filter((h) => h.clusterId === cluster.id);
      hosts.forEach((h, i) => {
        const id = h.backend.backend_id;
        const base = (i / hosts.length) * Math.PI * 2;
        const moon = (e: number) => planet(e).add(polar(3, base + e / 11000, 0.2));
        add(id, 0.48, moon);
        tags.push({ sprite: kit.label(root, h.backend.hostname, [0, 0, 0], 0.36, 'text'), place: (e) => moon(e).add(new THREE.Vector3(0, 1.15, 0)) });
        add(`api:${id}`, 0.12, (e) => moon(e).add(new THREE.Vector3(0, 0.75, 0)), 'box');
        add(`${id}-staging`, 0.18, (e) => moon(e).add(new THREE.Vector3(0.7, -0.4, 0.4)), 'box');
        h.drives.forEach((d, k) => add(d.id, 0.15, (e) => moon(e).add(new THREE.Vector3(1 + k * 0.35, -0.6, 0.6)), 'box'));
        h.backend.workers.forEach((w, k) => {
          const a = (k / h.backend.workers.length) * Math.PI * 2;
          add(w.worker_id, 0.09, (e) => moon(e).add(polar(0.95, a + e / 2400, Math.sin(a * 3) * 0.2)), 'box', 'fill');
        });
      });
    }

    const anchors = new Map<string, THREE.Vector3>();
    return {
      frame(next, t) {
        const health = nodeHealth(next);
        breatheIdle(kit, next, t.elapsed);
        for (const body of bodies) {
          const position = body.place(t.elapsed);
          body.mesh.position.copy(position);
          body.outline.position.copy(position);
          anchors.set(body.id, position);
          const state = health.get(body.id)?.health ?? 'idle';
          if (body.health === 'fill') body.mesh.material = kit.healthFill(state);
          else body.outline.material = kit.healthEdge(state);
        }
        for (const tag of tags) tag.sprite.position.copy(tag.place(t.elapsed));
        // Bodies move, so flow paths follow them every frame.
        kit.flows.setPaths(pathsFromEdges(next, anchors, 0));
        if (t.moving) kit.orbit(0.35 + Math.sin(t.elapsed / 25000) * 0.4, 24, 19);
      },
    };
  },
);

/** Concept 4: the WebUI as the sun, clusters as planets, hosts as moons, workers as satellites. */
export function OrbitalConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Orbital system" />;
}
