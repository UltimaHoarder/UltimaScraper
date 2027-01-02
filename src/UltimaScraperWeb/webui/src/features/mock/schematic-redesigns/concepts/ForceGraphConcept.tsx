import * as THREE from 'three';
import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { noise, type NodeKind, type SystemFleet } from '../systemModel';
import { breatheIdle, nodeHealth, pathsFromEdges, scene3D, syncRates, type Kit } from '../../../dashboard/schematic/kit';

const RADIUS: Record<NodeKind, number> = {
  webui: 0.9, redis: 0.75, host: 0.6, writer: 0.5, database: 0.42, api: 0.3, stream: 0.28, staging: 0.32,
  drive: 0.32, worker: 0.17, proxy: 0.4, site: 0.55, client: 0.35, cluster: 0,
};
const CLUSTER_ANCHOR: Record<string, [number, number, number]> = { 'cl-atlas-a': [-7, 0, -3], 'cl-atlas-b': [6, 0, -4], 'cl-solo': [1, 0, 7] };

/** Deterministic 3D force layout: springs along edges, repulsion between all nodes, clusters held apart. */
function layout(fleet: SystemFleet) {
  const nodes = fleet.nodes.filter((n) => n.kind !== 'cluster');
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const pos = nodes.map((n) => {
    const anchor = n.clusterId ? CLUSTER_ANCHOR[n.clusterId] : [0, 0, 0];
    return new THREE.Vector3(anchor[0] + (noise(n.id, 1) - 0.5) * 6, (noise(n.id, 2) - 0.5) * 6 + (n.clusterId ? 0 : 5), anchor[2] + (noise(n.id, 3) - 0.5) * 6);
  });
  const springs = fleet.edges
    .map((e) => [index.get(e.from), index.get(e.to)] as const)
    .filter((pair): pair is readonly [number, number] => pair[0] !== undefined && pair[1] !== undefined);
  const force = nodes.map(() => new THREE.Vector3());
  const delta = new THREE.Vector3();
  for (let step = 0; step < 220; step++) {
    const cool = 1 - step / 240;
    force.forEach((f) => f.set(0, 0, 0));
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        delta.subVectors(pos[i], pos[j]);
        const d2 = Math.max(0.2, delta.lengthSq());
        delta.multiplyScalar(0.9 / d2);
        force[i].add(delta);
        force[j].sub(delta);
      }
    }
    for (const [a, b] of springs) {
      delta.subVectors(pos[b], pos[a]);
      const rest = nodes[b].kind === 'worker' || nodes[a].kind === 'worker' ? 1.1 : 2.6;
      delta.multiplyScalar((delta.length() - rest) * 0.06);
      force[a].add(delta);
      force[b].sub(delta);
    }
    nodes.forEach((n, i) => {
      const anchor = n.clusterId ? CLUSTER_ANCHOR[n.clusterId] : [0, 6, 0];
      force[i].x += (anchor[0] - pos[i].x) * 0.02;
      force[i].y += ((n.clusterId ? 0 : anchor[1]) - pos[i].y) * 0.02;
      force[i].z += (anchor[2] - pos[i].z) * 0.02;
      pos[i].addScaledVector(force[i].clampLength(0, 1.2), cool);
    });
  }
  return new Map(nodes.map((n, i) => [n.id, pos[i]]));
}

const create = scene3D(
  { camera: 'perspective', fov: 40, position: [0, 12, 30], target: [0, 1.5, 0], packetSize: 0.16, packetSpeed: 5 },
  (kit: Kit, input) => {
    const { fleet } = input;
    const root = new THREE.Group();
    kit.scene.add(root);
    const positions = layout(fleet);
    // Frame the camera on the layout itself.
    const bounds = new THREE.Sphere().setFromPoints([...positions.values()]);
    kit.target.copy(bounds.center);
    const radius = Math.max(12, bounds.radius * 1.75);
    const spheres = new Map<string, { mesh: THREE.Mesh; outline: THREE.LineSegments; worker: boolean }>();
    for (const node of fleet.nodes) {
      const p = positions.get(node.id);
      if (!p) continue;
      const worker = node.kind === 'worker';
      const mesh = new THREE.Mesh(worker ? kit.geo.box : kit.geo.sphere, worker ? kit.mat.muted : kit.mat.raised);
      mesh.scale.setScalar(RADIUS[node.kind] * 3.2);
      mesh.position.copy(p);
      const outline = new THREE.LineSegments(worker ? kit.edgesOf.box : kit.edgesOf.sphere, kit.mat.edge.structure);
      outline.scale.copy(mesh.scale);
      outline.position.copy(p);
      root.add(mesh, outline);
      kit.register(mesh, node.id);
      spheres.set(node.id, { mesh, outline, worker });
      if (['webui', 'redis', 'host', 'site', 'writer'].includes(node.kind)) {
        kit.label(root, node.label.replace(' · ', ' '), [p.x, p.y + RADIUS[node.kind] * 1.6 + 0.5, p.z], node.kind === 'host' || node.kind === 'webui' ? 0.6 : 0.48, node.kind === 'site' || node.kind === 'webui' ? 'text' : 'dim');
      }
    }
    // Every connection, faint; traffic rides on top as packets.
    for (const edge of fleet.edges) {
      const a = positions.get(edge.from);
      const b = positions.get(edge.to);
      if (a && b) kit.polyline(root, [a, b], kit.mat.edge.faint);
    }
    // Cluster hulls: an outlined box around each cluster's nodes.
    for (const cluster of fleet.clusters) {
      const box = new THREE.Box3();
      fleet.nodes.filter((n) => n.clusterId === cluster.id && positions.has(n.id)).forEach((n) => box.expandByPoint(positions.get(n.id) as THREE.Vector3));
      box.expandByScalar(1.2);
      const hull = new THREE.LineSegments(kit.edgesOf.box, kit.mat.edge.structure);
      box.getCenter(hull.position);
      box.getSize(hull.scale);
      root.add(hull);
      kit.label(root, cluster.name.toUpperCase(), [hull.position.x, box.max.y + 0.6, hull.position.z], 0.6, 'accent');
    }
    const paths = pathsFromEdges(input, positions, 0);
    kit.flows.setPaths(paths);

    // Drag to turn; a click right after a drag doesn't select.
    const canvas = kit.renderer.domElement;
    let yaw = 0.2;
    let pitch = 0.38;
    let dragging = false;
    let moved = 0;
    let lastDrag = 0;
    const down = (e: PointerEvent) => { dragging = true; moved = 0; canvas.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      moved += Math.abs(e.movementX) + Math.abs(e.movementY);
      yaw -= e.movementX * 0.008;
      pitch = Math.min(1.3, Math.max(-0.2, pitch + e.movementY * 0.006));
    };
    const up = (e: PointerEvent) => { dragging = false; if (moved > 4) lastDrag = performance.now(); canvas.releasePointerCapture(e.pointerId); };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);

    return {
      frame(next, t) {
        const health = nodeHealth(next);
        breatheIdle(kit, next, t.elapsed);
        syncRates(paths, next);
        for (const [id, s] of spheres) {
          const state = health.get(id)?.health ?? 'idle';
          if (s.worker) s.mesh.material = kit.healthFill(state);
          else s.outline.material = kit.healthEdge(state);
        }
        if (t.moving && !dragging) yaw += t.delta * 0.00004;
        const c = kit.target;
        kit.camera.position.set(c.x + Math.sin(yaw) * Math.cos(pitch) * radius, c.y + Math.sin(pitch) * radius, c.z + Math.cos(yaw) * Math.cos(pitch) * radius);
        kit.camera.lookAt(kit.target);
      },
      blockPick: () => performance.now() - lastDrag < 250,
      dispose() {
        canvas.removeEventListener('pointerdown', down);
        canvas.removeEventListener('pointermove', move);
        canvas.removeEventListener('pointerup', up);
      },
    };
  },
);

/** Concept 6: every node and connection as a 3D force-directed graph. */
export function ForceGraphConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Force graph" />;
}
