import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { along, scene2D } from '../canvas2d';
import { breathe, packetRate, type FlowKind, type SystemFleet } from '../systemModel';
import { flowColours } from '../../../dashboard/schematic/kit';

type Pt = [number, number];
interface Station { id: string; at: Pt; label: string; side: 'left' | 'right' | 'below'; major?: boolean; }

const VIEW_W = 1000;
const VIEW_H = 540;
const CLUSTER_Y: Record<string, number> = { 'cl-atlas-a': 80, 'cl-atlas-b': 258, 'cl-solo': 420 };
const KIND_OFFSET: Record<FlowKind, number> = { control: -6, task: -2, media: 2, write: 6, telemetry: 10 };

/** Station positions on the virtual map. */
function stations(fleet: SystemFleet) {
  const list: Station[] = [];
  fleet.clients.forEach((c, i) => list.push({ id: c.id, at: [40, 40 + i * 34], label: c.label, side: 'right' }));
  list.push({ id: 'webui', at: [170, 74], label: 'WebUI', side: 'below', major: true });
  fleet.sites.forEach((s, i) => list.push({ id: s.id, at: [40, 200 + i * 70], label: s.name, side: 'right' }));
  fleet.proxies.forEach((p, i) => list.push({ id: p.id, at: [170, 200 + i * 70], label: `Proxy ${p.code}`, side: 'right' }));
  for (const cluster of fleet.clusters) {
    const yc = CLUSTER_Y[cluster.id] ?? 0;
    const hosts = fleet.hosts.filter((h) => h.clusterId === cluster.id);
    hosts.forEach((h, i) => {
      const y = yc - 35 + i * 35;
      const id = h.backend.backend_id;
      list.push({ id: `api:${id}`, at: [310, y], label: `API ${h.backend.hostname}`, side: 'below' });
      list.push({ id, at: [560, y], label: h.backend.hostname, side: 'below', major: true });
      list.push({ id: `${id}-staging`, at: [680, y], label: 'staging', side: 'below' });
      h.drives.forEach((d, k) => list.push({ id: d.id, at: [770 + k * 70, y], label: d.path.split('/').pop() ?? d.path, side: 'below' }));
    });
    cluster.redis.streams.forEach((stream, s) => list.push({ id: `${cluster.redis.id}:${stream.key}`, at: [440, yc - 33 + s * 22], label: stream.key, side: 'left' }));
    list.push({ id: cluster.writer.id, at: [560, yc + 70], label: 'writer', side: 'below', major: true });
    cluster.databases.forEach((db, k) => list.push({ id: `${cluster.id}-db-${db.site}`, at: [650 + k * 56, yc + 70], label: db.site, side: 'below' }));
  }
  return new Map(list.map((s) => [s.id, s]));
}

/** Metro-style routing: straight, then a 45° bend into the destination. */
function octilinear(a: Pt, b: Pt, offset: number): Pt[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const o = offset;
  if (Math.abs(dx) >= Math.abs(dy)) {
    const bend = b[0] - Math.sign(dx) * Math.abs(dy);
    return [[a[0], a[1] + o], [bend, a[1] + o], [b[0], b[1] + o]];
  }
  const bend = b[1] - Math.sign(dy) * Math.abs(dx);
  return [[a[0] + o, a[1]], [a[0] + o, bend], [b[0] + o, b[1]]];
}

const create = scene2D((ctx, palette) => {
  const colours = flowColours(palette);
  let map: Map<string, Station> | null = null;
  let scale = 1;
  let ox = 0;
  let oy = 0;
  const trains = new Map<string, number[]>();
  const debt = new Map<string, number>();
  const toScreen = (p: Pt): Pt => [ox + p[0] * scale, oy + p[1] * scale];

  return {
    frame(input, t) {
      const { fleet, selectedId } = input;
      map ??= stations(fleet);
      scale = Math.min(t.width / (VIEW_W + 40), t.height / (VIEW_H + 20));
      ox = (t.width - VIEW_W * scale) / 2;
      oy = (t.height - VIEW_H * scale) / 2 + 6;
      const glow = breathe(t.elapsed);

      // Cluster zones.
      ctx.font = `600 ${Math.max(9, 11 * scale)}px "IBM Plex Mono", monospace`;
      for (const cluster of fleet.clusters) {
        const yc = CLUSTER_Y[cluster.id] ?? 0;
        const [x, y] = toScreen([270, yc - 62]);
        ctx.fillStyle = palette.base;
        ctx.fillRect(x, y, 720 * scale, 150 * scale);
        ctx.strokeStyle = palette.line;
        ctx.strokeRect(x + 0.5, y + 0.5, 720 * scale, 150 * scale);
        ctx.fillStyle = palette.accent;
        ctx.textAlign = 'left';
        ctx.fillText(cluster.name.toUpperCase(), x + 6, y + 13 * scale);
        // Redis interchange.
        const [ix, iy] = toScreen([428, yc - 45]);
        ctx.fillStyle = palette.raised;
        ctx.strokeStyle = selectedId === cluster.redis.id ? palette.text : palette.lineStrong;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(ix, iy, 24 * scale, 90 * scale, 12 * scale);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = palette.dim;
        ctx.fillText('REDIS', ix - 6 * scale, iy - 5 * scale);
      }

      // Lines.
      const routes: Array<{ id: string; kind: FlowKind; points: Pt[]; rate: number }> = [];
      for (const edge of fleet.edges) {
        if (edge.kind === 'control' && !edge.label) continue;
        const a = map.get(edge.from);
        const b = map.get(edge.to);
        if (!a || !b) continue;
        const points = octilinear(a.at, b.at, KIND_OFFSET[edge.kind] * 0.6).map(toScreen);
        routes.push({ id: edge.id, kind: edge.kind, points, rate: edge.rate });
        ctx.strokeStyle = edge.rate > 0.01 ? colours[edge.kind] : palette.line;
        ctx.lineWidth = Math.max(1.5, (1.5 + edge.rate * 3.5) * scale);
        ctx.lineJoin = 'round';
        ctx.setLineDash(edge.kind === 'telemetry' ? [4, 4] : []);
        ctx.beginPath();
        points.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Trains.
      for (const route of routes) {
        const list = trains.get(route.id) ?? [];
        const owed = (debt.get(route.id) ?? Math.random()) + (packetRate(route.rate, 1.6) * t.delta) / 1000;
        if (owed >= 1 && !fleet.idle) list.push(0);
        debt.set(route.id, owed % 1);
        const next = list.map((p) => p + t.delta / 3200).filter((p) => p < 1 && !fleet.idle);
        trains.set(route.id, next);
        ctx.fillStyle = colours[route.kind];
        for (const p of next) {
          const [x, y] = along(route.points, p);
          ctx.fillRect(x - 4 * scale, y - 2.5 * scale, 8 * scale, 5 * scale);
        }
      }

      // Stations.
      const health = new Map(fleet.nodes.map((n) => [n.id, n.health]));
      ctx.font = `${Math.max(8, 9.5 * scale)}px "IBM Plex Mono", monospace`;
      for (const station of map.values()) {
        const [x, y] = toScreen(station.at);
        const state = health.get(station.id) ?? 'idle';
        const r = (station.major ? 7 : 5) * scale;
        ctx.fillStyle = state === 'offline' ? palette.base : palette.text;
        ctx.strokeStyle = state === 'warning' ? palette.warning : state === 'active' ? palette.accent : state === 'offline' ? palette.lineStrong : palette.surface;
        ctx.lineWidth = (station.major ? 3 : 2) * scale;
        ctx.globalAlpha = fleet.idle && state === 'idle' ? 0.55 + glow * 0.45 : 1;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.globalAlpha = 1;
        if (selectedId === station.id) {
          ctx.strokeStyle = palette.text;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(x, y, r + 5, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.fillStyle = station.major ? palette.text : palette.dim;
        ctx.textAlign = station.side === 'left' ? 'right' : station.side === 'below' ? 'center' : 'left';
        const lx = station.side === 'left' ? x - r - 4 : station.side === 'right' ? x + r + 4 : x;
        const ly = station.side === 'below' ? y + r + 11 * scale : y + 3;
        ctx.fillText(station.label, lx, ly);
      }
    },
    pick(x, y) {
      if (!map) return null;
      let best: string | null = null;
      let bestDistance = 12;
      for (const station of map.values()) {
        const [sx, sy] = toScreen(station.at);
        const d = Math.hypot(sx - x, sy - y);
        if (d < bestDistance) { best = station.id; bestDistance = d; }
      }
      return best;
    },
  };
});

/** Concept 9: the flows as a metro map, with Redis as each cluster's interchange. */
export function TransitMapConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Transit map" />;
}
