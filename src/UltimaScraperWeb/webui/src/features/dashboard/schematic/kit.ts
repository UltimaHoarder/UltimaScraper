import * as THREE from 'three';
import { packetRate, type FlowKind, type NodeHealth } from './systemModel';
import type { SceneInput } from './SchematicStage';
import { createClock, readPalette, type SchematicFactory, type SchematicPalette } from './useSchematicLoop';

/** Flow colours: tasks in accent cyan, media in white, DB writes in green, telemetry dim. */
export function flowColours(palette: SchematicPalette): Record<FlowKind, string> {
  return { control: palette.lineStrong, task: palette.accent, media: palette.text, write: '#8fd6a0', telemetry: palette.dim };
}

export interface KitOptions {
  camera: 'ortho' | 'perspective';
  /** Ortho: the view always fits at least this many world units in each direction. */
  minWidth?: number;
  minHeight?: number;
  fov?: number;
  position: [number, number, number];
  target?: [number, number, number];
  /** Packet cube size and travel speed in world units (per second). */
  packetSize?: number;
  packetSpeed?: number;
}

export interface BlockOptions {
  size: [number, number, number];
  /** Bottom-centre position. */
  at: [number, number, number];
  fill?: THREE.Material;
  edge?: THREE.LineBasicMaterial;
  id?: string;
  geometry?: 'box' | 'cylinder';
}

export interface FlowPath { id: string; kind: FlowKind; points: THREE.Vector3[]; rate: number; }

const MAX_PACKETS = 420;

/** Everything a 3D concept needs, with one disposal path. */
export function createKit(host: HTMLElement, onLost: () => void, options: KitOptions) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'low-power' });
  const palette = readPalette(host);
  const colour = (value: string) => new THREE.Color(value);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.setClearColor(colour(palette.surface), 1);
  host.appendChild(renderer.domElement);
  const lost = (event: Event) => { event.preventDefault(); onLost(); };
  renderer.domElement.addEventListener('webglcontextlost', lost);

  const scene = new THREE.Scene();
  const camera: THREE.OrthographicCamera | THREE.PerspectiveCamera = options.camera === 'ortho'
    ? new THREE.OrthographicCamera(-10, 10, 5, -5, 0.1, 600)
    : new THREE.PerspectiveCamera(options.fov ?? 40, 2, 0.1, 400);
  const target = new THREE.Vector3(...(options.target ?? [0, 0, 0]));
  camera.position.set(...options.position);
  camera.lookAt(target);

  const disposables: Array<{ dispose(): void }> = [];
  const keep = <T extends { dispose(): void }>(item: T) => { disposables.push(item); return item; };
  const fill = (value: string) => keep(new THREE.MeshBasicMaterial({ color: colour(value) }));
  const line = (value: string, transparent = false) => keep(new THREE.LineBasicMaterial({ color: colour(value), transparent }));
  const flows = flowColours(palette);

  const mat = {
    surface: fill(palette.surface),
    base: fill(palette.base),
    raised: fill(palette.raised),
    panel: fill('#2f3738'),
    accent: fill(palette.accent),
    warning: fill(palette.warning),
    error: fill(palette.error),
    muted: fill(palette.muted),
    dim: fill('#46524f'),
    edge: {
      active: line(palette.accent),
      idle: line(palette.muted, true),
      warning: line(palette.warning),
      offline: line(palette.line),
      structure: line(palette.lineStrong),
      faint: line(palette.line),
      selected: line(palette.text),
    },
    flow: Object.fromEntries(Object.entries(flows).map(([k, v]) => [k, line(v)])) as Record<FlowKind, THREE.LineBasicMaterial>,
  };
  const healthFill = (health: NodeHealth) => (health === 'active' ? mat.accent : health === 'warning' ? mat.warning : health === 'idle' ? mat.muted : mat.dim);
  const healthEdge = (health: NodeHealth) => mat.edge[health === 'active' ? 'active' : health];

  const geo = {
    box: keep(new THREE.BoxGeometry(1, 1, 1)),
    cylinder: keep(new THREE.CylinderGeometry(0.5, 0.5, 1, 28)),
    sphere: keep(new THREE.SphereGeometry(0.5, 20, 14)),
    packet: keep(new THREE.BoxGeometry(1, 1, 1)),
  };
  const edgesOf = { box: keep(new THREE.EdgesGeometry(geo.box)), cylinder: keep(new THREE.EdgesGeometry(geo.cylinder, 30)), sphere: keep(new THREE.EdgesGeometry(geo.sphere, 30)) };
  const shared = new Set<THREE.BufferGeometry>(Object.values(edgesOf));

  /* ---- picking */
  const pickables: THREE.Object3D[] = [];
  const idOf = new Map<THREE.Object3D, string>();
  const objectOf = new Map<string, THREE.Object3D>();
  const register = (object: THREE.Object3D, id: string) => {
    pickables.push(object);
    idOf.set(object, id);
    if (!objectOf.has(id)) objectOf.set(id, object);
  };
  const raycaster = new THREE.Raycaster();
  const size = { width: 1, height: 1 };

  /* ---- builders */
  const block = (parent: THREE.Object3D, o: BlockOptions) => {
    const g = o.geometry === 'cylinder' ? geo.cylinder : geo.box;
    const mesh = new THREE.Mesh(g, o.fill ?? mat.raised);
    mesh.scale.set(...o.size);
    mesh.position.set(o.at[0], o.at[1] + o.size[1] / 2, o.at[2]);
    const outline = new THREE.LineSegments(o.geometry === 'cylinder' ? edgesOf.cylinder : edgesOf.box, o.edge ?? mat.edge.structure);
    outline.scale.copy(mesh.scale);
    outline.position.copy(mesh.position);
    parent.add(mesh, outline);
    if (o.id) register(mesh, o.id);
    return { mesh, outline };
  };

  const labelCache = new Map<string, THREE.SpriteMaterial>();
  const label = (parent: THREE.Object3D, text: string, at: [number, number, number], height = 0.4, tone: 'text' | 'dim' | 'accent' | 'warning' = 'dim') => {
    const key = `${tone}|${text}`;
    let material = labelCache.get(key);
    if (!material) {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const font = '500 40px "IBM Plex Mono", ui-monospace, monospace';
      if (ctx) ctx.font = font;
      const width = Math.ceil((ctx?.measureText(text).width ?? text.length * 24) + 16);
      canvas.width = width;
      canvas.height = 56;
      if (ctx) {
        ctx.font = font;
        ctx.fillStyle = tone === 'text' ? palette.text : tone === 'accent' ? palette.accent : tone === 'warning' ? palette.warning : palette.dim;
        ctx.textBaseline = 'middle';
        ctx.fillText(text, 8, 30);
      }
      const texture = keep(new THREE.CanvasTexture(canvas));
      texture.colorSpace = THREE.SRGBColorSpace;
      material = keep(new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false }));
      material.userData.aspect = width / 56;
      labelCache.set(key, material);
    }
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(height * (material.userData.aspect as number), height, 1);
    sprite.position.set(...at);
    sprite.renderOrder = 2;
    parent.add(sprite);
    return sprite;
  };

  const polyline = (parent: THREE.Object3D, points: THREE.Vector3[], material: THREE.LineBasicMaterial) => {
    const g = new THREE.BufferGeometry().setFromPoints(points);
    const l = new THREE.Line(g, material);
    parent.add(l);
    return l;
  };

  /* ---- packets: one instanced mesh, coloured per flow kind */
  const packetMaterial = keep(new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const packets = new THREE.InstancedMesh(geo.packet, packetMaterial, MAX_PACKETS);
  packets.count = 0;
  packets.frustumCulled = false;
  scene.add(packets);
  const kindColour = Object.fromEntries(Object.entries(flows).map(([k, v]) => [k, colour(v)])) as Record<FlowKind, THREE.Color>;
  interface Live { path: FlowPath; t: number; duration: number; }
  let live: Live[] = [];
  let paths: FlowPath[] = [];
  const debt = new Map<string, number>();
  const lengths = new Map<string, number>();
  const dummy = new THREE.Object3D();
  const scratch = new THREE.Vector3();
  const pathLength = (p: FlowPath) => {
    let total = 0;
    for (let i = 1; i < p.points.length; i++) total += p.points[i].distanceTo(p.points[i - 1]);
    return total;
  };
  const flowsApi = {
    setPaths(next: FlowPath[]) {
      paths = next;
      lengths.clear();
      for (const p of next) lengths.set(p.id, pathLength(p));
      const ids = new Set(next.map((p) => p.id));
      live = live.filter((l) => ids.has(l.path.id));
      live.forEach((l) => { l.path = next.find((p) => p.id === l.path.id) ?? l.path; });
    },
    update(deltaMs: number, speed = 4, packetSize = 0.16, maxPerPath = 6) {
      for (const p of paths) {
        const owed = (debt.get(p.id) ?? Math.random()) + (packetRate(p.rate, maxPerPath) * deltaMs) / 1000;
        let remaining = owed;
        while (remaining >= 1 && live.length < MAX_PACKETS) {
          live.push({ path: p, t: 0, duration: ((lengths.get(p.id) ?? 1) / speed) * 1000 });
          remaining -= 1;
        }
        debt.set(p.id, remaining % 1);
      }
      live = live.filter((l) => (l.t += deltaMs / Math.max(1, l.duration)) < 1 && l.path.rate > 0);
      live.forEach((l, i) => {
        const pts = l.path.points;
        const total = lengths.get(l.path.id) ?? 1;
        let along = l.t * total;
        let k = 1;
        while (k < pts.length - 1 && along > pts[k].distanceTo(pts[k - 1])) { along -= pts[k].distanceTo(pts[k - 1]); k++; }
        const seg = pts[k].distanceTo(pts[k - 1]) || 1;
        scratch.lerpVectors(pts[k - 1], pts[k], Math.min(1, along / seg));
        dummy.position.copy(scratch);
        dummy.scale.setScalar(packetSize);
        dummy.updateMatrix();
        packets.setMatrixAt(i, dummy.matrix);
        packets.setColorAt(i, kindColour[l.path.kind]);
      });
      packets.count = live.length;
      packets.instanceMatrix.needsUpdate = true;
      if (packets.instanceColor) packets.instanceColor.needsUpdate = true;
    },
    clear() { live = []; packets.count = 0; },
  };

  /* ---- selection outline */
  const selection = new THREE.LineSegments(edgesOf.box, mat.edge.selected);
  selection.visible = false;
  selection.renderOrder = 3;
  scene.add(selection);
  const box3 = new THREE.Box3();
  const highlight = (id: string | null, time: number) => {
    const object = id ? objectOf.get(id) : undefined;
    if (!object) { selection.visible = false; return; }
    box3.setFromObject(object);
    const pad = 0.12 + Math.sin(time / 220) * 0.04;
    box3.getCenter(selection.position);
    box3.getSize(scratch);
    selection.scale.set(scratch.x + pad, scratch.y + pad, scratch.z + pad);
    selection.visible = true;
  };

  const fitCamera = () => {
    const aspect = size.width / size.height;
    if (camera instanceof THREE.OrthographicCamera) {
      const height = Math.max(options.minHeight ?? 10, (options.minWidth ?? 20) / aspect);
      camera.left = (-height * aspect) / 2;
      camera.right = (height * aspect) / 2;
      camera.top = height / 2;
      camera.bottom = -height / 2;
    } else {
      camera.aspect = aspect;
    }
    camera.updateProjectionMatrix();
  };

  return {
    THREE,
    renderer, scene, camera, target, palette, colour, mat, geo, edgesOf, flows: flowsApi,
    healthFill, healthEdge, block, label, polyline, register, highlight, keep, shared,
    /** Removes everything a concept built under `group` from picking, ready for a rebuild. */
    clearPicking() { pickables.length = 0; idOf.clear(); objectOf.clear(); },
    resize(width: number, height: number) {
      size.width = width;
      size.height = height;
      renderer.setSize(width, height);
      fitCamera();
    },
    pick(x: number, y: number) {
      const ndc = new THREE.Vector2((x / size.width) * 2 - 1, -(y / size.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObjects(pickables, false)[0];
      return hit ? idOf.get(hit.object) ?? null : null;
    },
    /** Ortho only: aim at a box and size the view so all of it fits, keeping the viewing angle. */
    fitTo(root: THREE.Object3D, pad = 1.08) {
      const box = new THREE.Box3().setFromObject(root);
      if (!(camera instanceof THREE.OrthographicCamera) || box.isEmpty()) return;
      const direction = camera.position.clone().sub(target).normalize();
      box.getCenter(target);
      camera.position.copy(target).addScaledVector(direction, 120);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      // Project each object's own corners: one big box would frame the empty corners of an iso view.
      const view = new THREE.Box3();
      const part = new THREE.Box3();
      root.updateMatrixWorld(true);
      root.traverse((object) => {
        if (!(object instanceof THREE.Mesh || object instanceof THREE.Sprite)) return;
        part.setFromObject(object, false);
        for (const x of [part.min.x, part.max.x]) for (const y of [part.min.y, part.max.y]) for (const z of [part.min.z, part.max.z]) {
          view.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse));
        }
      });
      // Re-centre on the projected box, then size the frustum to it.
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      const shift = right.multiplyScalar((view.min.x + view.max.x) / 2).add(up.multiplyScalar((view.min.y + view.max.y) / 2));
      target.add(shift);
      camera.position.add(shift);
      camera.lookAt(target);
      options.minWidth = (view.max.x - view.min.x) * pad;
      options.minHeight = (view.max.y - view.min.y) * pad;
      fitCamera();
    },
    orbit(angle: number, radius: number, height: number) {
      camera.position.set(target.x + Math.sin(angle) * radius, height, target.z + Math.cos(angle) * radius);
      camera.lookAt(target);
    },
    render() { renderer.render(scene, camera); },
    dispose() {
      renderer.domElement.removeEventListener('webglcontextlost', lost);
      scene.traverse((object) => {
        if (object instanceof THREE.Line || object instanceof THREE.LineSegments) {
          if (!shared.has(object.geometry)) object.geometry.dispose();
        }
      });
      packets.dispose();
      disposables.forEach((item) => item.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

export type Kit = NonNullable<ReturnType<typeof createKit>>;

/** Remove and dispose a group's per-build line geometries (shared geometries stay). */
export function emptyGroup(kit: Kit, group: THREE.Group) {
  group.traverse((object) => {
    if (object instanceof THREE.Line && !kit.shared.has(object.geometry)) object.geometry.dispose();
  });
  group.clear();
  kit.clearPicking();
}

export interface FrameTime { elapsed: number; delta: number; moving: boolean; time: number; }
export interface Concept3D {
  frame(input: SceneInput, t: FrameTime): void;
  /** Return true to ignore a click (e.g. right after a drag). */
  blockPick?(): boolean;
  dispose?(): void;
}

/** Wraps a 3D concept: kit, clock, flow packets, selection outline, picking and disposal. */
export function scene3D(options: KitOptions, setup: (kit: Kit, input: SceneInput) => Concept3D): SchematicFactory<SceneInput> {
  return (host, onLost, getModel) => {
    const kit = createKit(host, onLost, options);
    const clock = createClock();
    let concept: Concept3D | null = null;
    return {
      resize: kit.resize,
      pick: (x, y) => (concept?.blockPick?.() ? null : kit.pick(x, y)),
      frame(time, moving) {
        const input = getModel();
        concept ??= setup(kit, input);
        const { elapsed, delta } = clock(time, moving);
        concept.frame(input, { elapsed, delta, moving, time });
        if (input.fleet.idle) kit.flows.clear();
        else kit.flows.update(delta, options.packetSpeed, options.packetSize);
        kit.highlight(input.selectedId, time);
        kit.render();
      },
      dispose() { concept?.dispose?.(); kit.dispose(); },
    };
  };
}

/** Rates of every edge by id, for keeping flow paths in step with the fleet. */
export function edgeRates(input: SceneInput) {
  return new Map(input.fleet.edges.map((e) => [e.id, e.rate]));
}

/** Health of every node by id. */
export function nodeHealth(input: SceneInput) {
  return new Map(input.fleet.nodes.map((n) => [n.id, n]));
}

/** Flow paths for every non-structural edge whose two ends have anchors. */
export function pathsFromEdges(
  input: SceneInput,
  anchors: Map<string, THREE.Vector3>,
  lift = 0.8,
  route?: (from: THREE.Vector3, to: THREE.Vector3) => THREE.Vector3[],
): FlowPath[] {
  const paths: FlowPath[] = [];
  for (const edge of input.fleet.edges) {
    if (edge.kind === 'control' && !edge.label) continue;
    const a = anchors.get(edge.from);
    const b = anchors.get(edge.to);
    if (!a || !b) continue;
    const points = route
      ? route(a, b)
      : lift > 0
        ? [a.clone(), a.clone().setY(Math.max(a.y, b.y) + lift), b.clone().setY(Math.max(a.y, b.y) + lift), b.clone()]
        : [a.clone(), b.clone()];
    paths.push({ id: edge.id, kind: edge.kind, points, rate: edge.rate });
  }
  return paths;
}

/** Keep each path's rate in step with the fleet. */
export function syncRates(paths: FlowPath[], input: SceneInput) {
  const rates = edgeRates(input);
  for (const path of paths) path.rate = rates.get(path.id) ?? 0;
}

/** Breathing opacity for idle outlines. */
export function breatheIdle(kit: Kit, input: SceneInput, elapsed: number) {
  kit.mat.edge.idle.opacity = input.fleet.idle ? 0.35 + (0.5 - Math.cos((elapsed / 4000) * Math.PI * 2) / 2) * 0.65 : 0.9;
}
