import { SchematicStage, type ConceptProps } from '../../../dashboard/schematic/SchematicStage';
import { scene2D } from '../canvas2d';
import { formatRate, type SystemFleet } from '../systemModel';

interface SNode { id: string; pickId: string | null; label: string; column: number; value: number; y: number; h: number; inY: number; outY: number; tone: 'accent' | 'write' | 'error' | 'dim'; }
interface SLink { from: string; to: string; value: number; colour: string; }

const COLUMN_TITLES = ['SITES', 'PROXY REGIONS', 'CLUSTERS', 'HOSTS', 'OUTCOME'];
const OUTCOMES = [
  { id: 'out-local', label: 'Stored · local', kind: 'local' },
  { id: 'out-nfs', label: 'Stored · NFS', kind: 'nfs' },
  { id: 'out-smb', label: 'Stored · SMB', kind: 'smb' },
  { id: 'out-failed', label: 'Failed', kind: 'failed' },
] as const;

/** Volume (requests/s) between each pair of columns, from sites to where the results land. */
function flows(fleet: SystemFleet) {
  const links: SLink[] = [];
  const f = fleet.totals.failureRate;
  const totalAssignments = Math.max(1, fleet.proxies.reduce((s, p) => s + p.assignments, 0));
  for (const site of fleet.sites) {
    for (const proxy of fleet.proxies) links.push({ from: site.id, to: proxy.id, value: site.requestsPerSec * (proxy.assignments / totalAssignments), colour: '#1d4f59' });
  }
  for (const proxy of fleet.proxies) {
    for (const cluster of fleet.clusters) {
      const value = fleet.hosts
        .filter((h) => h.clusterId === cluster.id && h.proxyIds.includes(proxy.id))
        .reduce((s, h) => s + (h.itemsPerSec * 1.4) / h.proxyIds.length, 0);
      links.push({ from: proxy.id, to: cluster.id, value, colour: '#1d4f59' });
    }
  }
  for (const host of fleet.hosts) {
    const volume = host.itemsPerSec * 1.4;
    links.push({ from: host.clusterId, to: host.backend.backend_id, value: volume, colour: '#24525c' });
    const written = host.drives.reduce((s, d) => s + d.writeBytesPerSec, 0) || 1;
    for (const outcome of OUTCOMES) {
      const value = outcome.kind === 'failed'
        ? volume * f
        : volume * (1 - f) * (host.drives.filter((d) => d.kind === outcome.kind).reduce((s, d) => s + d.writeBytesPerSec, 0) / written);
      links.push({ from: host.backend.backend_id, to: outcome.id, value, colour: outcome.kind === 'failed' ? '#5c1f2b' : '#2c5a3f' });
    }
  }
  return links.filter((l) => l.value > 0);
}

const create = scene2D((ctx, palette) => {
  let nodes: SNode[] = [];
  return {
    frame(input, t) {
      const { fleet, selectedId } = input;
      const links = flows(fleet);
      const columns: SNode[][] = [
        fleet.sites.map((s) => ({ id: s.id, pickId: s.id, label: s.name })),
        fleet.proxies.map((p) => ({ id: p.id, pickId: p.id, label: `Proxy ${p.code}` })),
        fleet.clusters.map((c) => ({ id: c.id, pickId: c.id, label: c.name })),
        fleet.hosts.map((h) => ({ id: h.backend.backend_id, pickId: h.backend.backend_id, label: h.backend.hostname })),
        OUTCOMES.map((o) => ({ id: o.id, pickId: null, label: o.label })),
      ].map((list, column) => list.map((n) => {
        const inValue = links.filter((l) => l.to === n.id).reduce((s, l) => s + l.value, 0);
        const outValue = links.filter((l) => l.from === n.id).reduce((s, l) => s + l.value, 0);
        const tone: SNode['tone'] = n.id === 'out-failed' ? 'error' : column === 4 ? 'write' : 'accent';
        return { ...n, column, value: Math.max(inValue, outValue), y: 0, h: 0, inY: 0, outY: 0, tone };
      }));

      const top = 34;
      const bottom = t.height - 16;
      const left = 16;
      const narrow = t.width < 560;
      const right = t.width - (narrow ? 64 : 150);
      const nodeWidth = narrow ? 8 : 12;
      const gap = 10;
      const maxTotal = Math.max(1, ...columns.map((c) => c.reduce((s, n) => s + n.value, 0)));
      const usable = bottom - top - gap * Math.max(...columns.map((c) => c.length - 1));
      const k = usable / maxTotal;
      columns.forEach((list, column) => {
        const total = list.reduce((s, n) => s + Math.max(3, n.value * k), 0) + gap * (list.length - 1);
        let y = top + (bottom - top - total) / 2;
        for (const n of list) {
          n.h = Math.max(3, n.value * k);
          n.y = y;
          n.inY = y;
          n.outY = y;
          y += n.h + gap;
        }
        const x = left + (column / 4) * (right - left);
        ctx.fillStyle = palette.dim;
        ctx.font = '10px "IBM Plex Mono", monospace';
        ctx.textAlign = column === 4 ? 'left' : column === 0 ? 'left' : 'center';
        ctx.fillText(COLUMN_TITLES[column], column === 0 ? x : x + (column === 4 ? 0 : nodeWidth / 2), 18);
      });
      nodes = columns.flat();
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const xOf = (n: SNode) => left + (n.column / 4) * (right - left);

      // Bands, solid colours; anything touching the selection lights up.
      const dashes: Array<{ path: [number, number, number, number, number, number, number, number]; w: number }> = [];
      for (const link of links) {
        const a = byId.get(link.from);
        const b = byId.get(link.to);
        if (!a || !b) continue;
        const w = link.value * k;
        const x0 = xOf(a) + nodeWidth;
        const x1 = xOf(b);
        const y0 = a.outY;
        const y1 = b.inY;
        a.outY += w;
        b.inY += w;
        const mx = (x0 + x1) / 2;
        const lit = selectedId !== null && (link.from === selectedId || link.to === selectedId);
        ctx.fillStyle = lit ? palette.accent : link.colour;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(mx, y0, mx, y1, x1, y1);
        ctx.lineTo(x1, y1 + w);
        ctx.bezierCurveTo(mx, y1 + w, mx, y0 + w, x0, y0 + w);
        ctx.closePath();
        ctx.fill();
        if (w > 2.5) dashes.push({ path: [x0, y0 + w / 2, mx, y0 + w / 2, mx, y1 + w / 2, x1, y1 + w / 2], w });
      }
      // Moving dashes show direction and speed.
      ctx.strokeStyle = palette.muted;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 9]);
      ctx.lineDashOffset = -t.elapsed / 40;
      for (const d of dashes) {
        const [x0, y0, c1x, c1y, c2x, c2y, x1, y1] = d.path;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Nodes and labels.
      const health = new Map(fleet.nodes.map((n) => [n.id, n.health]));
      ctx.font = `${narrow ? 9 : 11}px Arial, sans-serif`;
      for (const n of nodes) {
        const x = xOf(n);
        const state = n.pickId ? health.get(n.pickId) : undefined;
        ctx.fillStyle = state === 'offline' ? palette.lineStrong : state === 'warning' ? palette.warning : n.tone === 'error' ? palette.error : n.tone === 'write' ? '#8fd6a0' : palette.accent;
        ctx.fillRect(x, n.y, nodeWidth, n.h);
        if (selectedId && n.pickId === selectedId) {
          ctx.strokeStyle = palette.text;
          ctx.lineWidth = 2;
          ctx.strokeRect(x - 3, n.y - 3, nodeWidth + 6, n.h + 6);
        }
        const labelRight = n.column < 4;
        ctx.textAlign = labelRight ? 'left' : 'left';
        ctx.fillStyle = state === 'offline' ? palette.dim : palette.text;
        const lx = x + nodeWidth + 5;
        ctx.fillText(narrow ? n.label.replace('Proxy ', '').replace('Stored · ', '') : n.label, lx, n.y + Math.min(n.h, 26) / 2 + 1);
        ctx.fillStyle = palette.dim;
        ctx.font = '9px "IBM Plex Mono", monospace';
        if (!narrow) ctx.fillText(state === 'offline' ? 'offline' : formatRate(n.value, 'req'), lx, n.y + Math.min(n.h, 26) / 2 + 12);
        ctx.font = `${narrow ? 9 : 11}px Arial, sans-serif`;
      }
      if (fleet.idle) {
        ctx.fillStyle = palette.dim;
        ctx.textAlign = 'center';
        ctx.fillText('No volume: the fleet is idle.', t.width / 2, t.height / 2);
      }
    },
    pick(x, y) {
      const width = ctx.canvas.clientWidth || ctx.canvas.width;
      const left = 16;
      const right = width - (width < 560 ? 64 : 150);
      for (const n of nodes) {
        const nx = left + (n.column / 4) * (right - left);
        if (n.pickId && x >= nx - 4 && x <= nx + 90 && y >= n.y - 4 && y <= n.y + Math.max(n.h, 24) + 4) return n.pickId;
      }
      return null;
    },
  };
});

/** Concept 10: where the volume goes, from sites to storage or failure. */
export function SankeyConcept(props: ConceptProps) {
  return <SchematicStage {...props} create={create} label="Volume sankey" />;
}
