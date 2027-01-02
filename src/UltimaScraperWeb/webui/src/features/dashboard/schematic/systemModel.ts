import type {
  BackendSystemStats,
  DatabaseOverview,
  RemoteBackendDrive,
  RemoteBackendInfo,
} from '../../../api/types/system';

/* ---------------------------------------------------------------------------------------------
 * The whole UltimaScraper system in the real API shapes, plus the node/edge graph every schematic
 * draws from. `withGraph` derives the graph; the live adapter and the design-lab sample both use it.
 * ------------------------------------------------------------------------------------------- */

export type FleetScenario = 'nominal' | 'surge' | 'degraded' | 'idle';
export type NodeKind =
  | 'client' | 'webui' | 'api' | 'site' | 'proxy' | 'cluster' | 'host' | 'worker'
  | 'redis' | 'stream' | 'writer' | 'database' | 'staging' | 'drive';
export type NodeHealth = 'active' | 'idle' | 'warning' | 'offline';
export type FlowKind = 'control' | 'task' | 'media' | 'write' | 'telemetry';
export type StreamKey = 'task' | 'write' | 'telemetry' | 'leases';
export type DriveKind = 'local' | 'nfs' | 'smb';

export interface RedisStream { key: StreamKey; label: string; depth: number; ratePerSec: number; lagMs: number; }
export interface RedisInfo { id: string; host: string; connected: boolean; streams: RedisStream[]; }
export interface WriterInfo { id: string; leaseHolder: string | null; rowsPerSec: number; batchSize: number; failingOver: boolean; }
export interface HostDrive extends RemoteBackendDrive { id: string; kind: DriveKind; writeBytesPerSec: number; }
export interface HostRuntime {
  backend: RemoteBackendInfo;
  clusterId: string;
  stats: BackendSystemStats;
  ram: { totalBytes: number; usedBytes: number };
  staging: { path: string; totalBytes: number; usedBytes: number };
  drives: HostDrive[];
  itemsPerSec: number;
  mediaBytesPerSec: number;
  /** Proxy regions this host's workers go out through. */
  proxyIds: string[];
}
export interface FleetCluster {
  id: string;
  name: string;
  standalone: boolean;
  hostIds: string[];
  redis: RedisInfo;
  writer: WriterInfo;
  databases: DatabaseOverview[];
}
export interface FleetSite { id: string; name: string; requestsPerSec: number; errorRate: number; }
export interface FleetProxy { id: string; code: string; name: string; assignments: number; capacity: number; throttled: number; }
export interface FleetClient { id: string; label: string; kind: 'browser' | 'remote-webui'; connected: boolean; }

export interface SystemNode {
  id: string;
  kind: NodeKind;
  label: string;
  clusterId: string | null;
  hostId: string | null;
  health: NodeHealth;
  /** 0..1, drives sizes, heights and glow. */
  load: number;
  /** Inspector rows. */
  facts: Array<[string, string]>;
}
export interface SystemEdge { id: string; from: string; to: string; kind: FlowKind; /** 0..1 within its kind. */ rate: number; label: string; }

export interface SystemFleet {
  scenario: FleetScenario;
  idle: boolean;
  tick: number;
  clients: FleetClient[];
  webui: { version: string; sessions: number };
  sites: FleetSite[];
  proxies: FleetProxy[];
  clusters: FleetCluster[];
  hosts: HostRuntime[];
  totals: {
    clusters: number; hosts: number; hostsOnline: number; workers: number; busy: number;
    itemsPerSec: number; mediaBytesPerSec: number; rowsPerSec: number; eventsPerSec: number;
    taskDepth: number; writeDepth: number; dbBytes: number; storageFreeBytes: number; storageTotalBytes: number;
    failureRate: number;
  };
  nodes: SystemNode[];
  edges: SystemEdge[];
}

/* ------------------------------------------------------------------ helpers */

const GB = 1024 ** 3;

/** Deterministic 0..1 noise for a key at a tick. */
export function noise(key: string, tick: number) {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  const x = Math.sin((hash % 100000) * 12.9898 + tick * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function formatBytes(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}
export const formatRate = (value: number, unit: string) => `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}/s`;

/* ------------------------------------------------------------------ graph */

/** Adds the node/edge graph to a fleet description. */
export function withGraph(base: Omit<SystemFleet, 'nodes' | 'edges'>): SystemFleet {
  const fleet: SystemFleet = { ...base, nodes: [], edges: [] };
  const graph = buildGraph(fleet);
  fleet.nodes = graph.nodes;
  fleet.edges = graph.edges;
  return fleet;
}

function buildGraph(fleet: SystemFleet) {
  const nodes: SystemNode[] = [];
  const edges: SystemEdge[] = [];
  const raw: Array<Omit<SystemEdge, 'rate' | 'label'> & { value: number; unit: string }> = [];
  const add = (node: SystemNode) => { nodes.push(node); return node.id; };
  const link = (from: string, to: string, kind: FlowKind, value: number, unit: string) => {
    raw.push({ id: `${from}>${to}`, from, to, kind, value, unit });
  };
  const { idle } = fleet;
  // Hosts on a different version from most of the fleet are flagged.
  const versions = new Map<string, number>();
  for (const h of fleet.hosts) if (h.backend.version) versions.set(h.backend.version, (versions.get(h.backend.version) ?? 0) + 1);
  const commonVersion = [...versions.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];

  fleet.clients.forEach((c) => add({ id: c.id, kind: 'client', label: c.label, clusterId: null, hostId: null, health: c.connected ? 'active' : 'idle', load: c.connected ? 0.4 : 0, facts: [['Kind', c.kind === 'browser' ? 'Browser session' : 'Remote WebUI'], ['Connected', c.connected ? 'yes' : 'no']] }));
  add({ id: 'webui', kind: 'webui', label: 'WebUI server', clusterId: null, hostId: null, health: 'active', load: 0.5, facts: [['Port', '21120'], ['Version', fleet.webui.version], ['Sessions', String(fleet.webui.sessions)], ['Role', 'Auth, proxy to backends, SSH tunnels']] });
  fleet.clients.forEach((c) => c.connected && link(c.id, 'webui', 'control', 1, 'session'));

  fleet.sites.forEach((s) => add({ id: s.id, kind: 'site', label: s.name, clusterId: null, hostId: null, health: idle ? 'idle' : s.errorRate > 0.05 ? 'warning' : 'active', load: Math.min(1, s.requestsPerSec / 150), facts: [['Requests', formatRate(s.requestsPerSec, 'req')], ['Errors', `${(s.errorRate * 100).toFixed(1)}%`]] }));
  fleet.proxies.forEach((p) => {
    add({ id: p.id, kind: 'proxy', label: `Proxy ${p.code}`, clusterId: null, hostId: null, health: p.assignments === 0 ? 'idle' : p.throttled > 0 ? 'warning' : 'active', load: Math.min(1, p.assignments / p.capacity), facts: [['Region', p.name], ['Assignments', `${p.assignments}/${p.capacity}`], ['Throttled', String(p.throttled)]] });
    const share = p.assignments / Math.max(1, fleet.proxies.reduce((sum, x) => sum + x.assignments, 0));
    fleet.sites.forEach((s) => p.assignments > 0 && link(p.id, s.id, 'task', s.requestsPerSec * share, 'req'));
  });

  for (const cluster of fleet.clusters) {
    const members = fleet.hosts.filter((h) => h.clusterId === cluster.id);
    const items = members.reduce((s, h) => s + h.itemsPerSec, 0);
    add({ id: cluster.id, kind: 'cluster', label: cluster.name, clusterId: cluster.id, hostId: null, health: members.some((h) => h.backend.status === 'offline') || cluster.writer.failingOver ? 'warning' : items > 0 ? 'active' : 'idle', load: Math.min(1, items / 200), facts: [['Hosts', String(members.length)], ['Workers', String(members.reduce((s, h) => s + h.backend.workers.length, 0))], ['Mode', cluster.standalone ? 'Standalone (local)' : 'Distributed']] });
    const redis = cluster.redis;
    const writeStream = redis.streams.find((s) => s.key === 'write');
    add({ id: redis.id, kind: 'redis', label: `Redis · ${cluster.name}`, clusterId: cluster.id, hostId: null, health: (writeStream?.lagMs ?? 0) > 1000 ? 'warning' : idle ? 'idle' : 'active', load: Math.min(1, (redis.streams[0].depth + (writeStream?.depth ?? 0)) / 60000), facts: [['Address', redis.host], ...redis.streams.map((s): [string, string] => [s.label, `${s.depth.toLocaleString()} deep · ${formatRate(s.ratePerSec, 'msg')}`])] });
    for (const stream of redis.streams) {
      const id = `${redis.id}:${stream.key}`;
      add({ id, kind: 'stream', label: `${stream.label} · ${cluster.name}`, clusterId: cluster.id, hostId: null, health: stream.lagMs > 1000 ? 'warning' : stream.ratePerSec > 0.5 ? 'active' : 'idle', load: Math.min(1, stream.depth / 50000), facts: [['Depth', stream.depth.toLocaleString()], ['Rate', formatRate(stream.ratePerSec, 'msg')], ['Lag', `${stream.lagMs} ms`]] });
      link(redis.id, id, 'control', 0, '');
    }
    const writer = cluster.writer;
    add({ id: writer.id, kind: 'writer', label: `DB writer · ${cluster.name}`, clusterId: cluster.id, hostId: writer.leaseHolder, health: writer.failingOver ? 'warning' : writer.rowsPerSec > 0 ? 'active' : 'idle', load: Math.min(1, writer.rowsPerSec / 600), facts: [['Lease holder', writer.failingOver ? 'failing over…' : writer.leaseHolder ?? 'not reported'], ['Rows', formatRate(writer.rowsPerSec, 'row')], ['Batch', String(writer.batchSize)]] });
    link(`${redis.id}:write`, writer.id, 'write', writer.rowsPerSec, 'row');
    link(`${redis.id}:leases`, writer.id, 'control', 1, 'lease');
    for (const db of cluster.databases) {
      const id = `${cluster.id}-db-${db.site}`;
      add({ id, kind: 'database', label: `${db.database_name} · ${cluster.name}`, clusterId: cluster.id, hostId: null, health: db.status === 'warning' ? 'warning' : writer.rowsPerSec > 0 ? 'active' : 'idle', load: Math.min(1, db.total_size_bytes / (200 * GB)), facts: [['Host', `${db.host}:${db.port}`], ['Size', db.total_size_pretty], ['Bloat', `${db.bloat_percent}%`], ['Last vacuum', db.last_vacuum?.slice(0, 10) ?? 'never'], ['Tables', String(db.table_count)]] });
      link(writer.id, id, 'write', writer.rowsPerSec * (db.site === 'onlyfans' ? 0.5 : 0.1), 'row');
    }

    for (const host of members) {
      const b = host.backend;
      const offline = b.status === 'offline';
      const hostId = b.backend_id;
      add({ id: hostId, kind: 'host', label: b.hostname, clusterId: cluster.id, hostId, health: offline ? 'offline' : commonVersion && b.version && b.version !== commonVersion ? 'warning' : b.active_workers > 0 ? 'active' : 'idle', load: offline ? 0 : host.stats.cpu_percent / 100, facts: [['Backend', hostId], ['Address', b.address ?? '—'], ['Version', b.version || 'not reported'], ['Status', b.status], ['Workers', `${b.active_workers}/${b.max_workers} busy`], ['CPU', `${host.stats.cpu_percent}%`], ['Memory', `${host.stats.memory_percent}%`], ['Items', formatRate(host.itemsPerSec, 'item')]] });
      const apiId = `api:${hostId}`;
      add({ id: apiId, kind: 'api', label: `API · ${b.hostname}`, clusterId: cluster.id, hostId, health: offline ? 'offline' : 'active', load: offline ? 0 : 0.3, facts: [['URL', b.api_url ?? '—'], ['Pending jobs', String(b.pending_jobs)]] });
      link('webui', apiId, 'control', offline ? 0 : 1, 'proxy');
      link(apiId, `${redis.id}:task`, 'task', offline ? 0 : b.pending_jobs + 1, 'job');
      link(`${redis.id}:task`, hostId, 'task', host.itemsPerSec, 'item');
      for (const w of b.workers) {
        add({ id: w.worker_id, kind: 'worker', label: w.worker_id, clusterId: cluster.id, hostId, health: w.status === 'busy' ? 'active' : w.status === 'offline' ? 'offline' : 'idle', load: w.status === 'busy' ? 0.8 : 0, facts: [['Host', b.hostname], ['Status', w.status], ['Job', w.current_job ?? '—'], ['Completed', w.jobs_completed.toLocaleString()]] });
        link(hostId, w.worker_id, 'control', 0, '');
      }
      host.proxyIds.forEach((pid) => link(hostId, pid, 'task', host.itemsPerSec / host.proxyIds.length * 1.4, 'req'));
      const stagingId = `${hostId}-staging`;
      add({ id: stagingId, kind: 'staging', label: `Staging · ${b.hostname}`, clusterId: cluster.id, hostId, health: offline ? 'offline' : host.mediaBytesPerSec > 0 ? 'active' : 'idle', load: host.ram.totalBytes > 0 ? host.ram.usedBytes / host.ram.totalBytes : 0, facts: host.staging.totalBytes > 0
        ? [['RAM staging', `${formatBytes(host.ram.usedBytes)} / ${formatBytes(host.ram.totalBytes)}`], ['Staging dir', host.staging.path], ['Staged', `${formatBytes(host.staging.usedBytes)} / ${formatBytes(host.staging.totalBytes)}`]]
        : [['Media in', `${formatBytes(host.mediaBytesPerSec)}/s`], ['Staging', 'not reported']] });
      link(hostId, stagingId, 'media', host.mediaBytesPerSec, 'B');
      for (const d of host.drives) {
        add({ id: d.id, kind: 'drive', label: d.path, clusterId: cluster.id, hostId, health: offline ? 'offline' : d.percent_used >= 95 ? 'warning' : d.writeBytesPerSec > 0 ? 'active' : 'idle', load: d.percent_used / 100, facts: [['Type', d.kind.toUpperCase()], ['Device', d.device], ['Used', `${formatBytes(d.used_bytes)} / ${formatBytes(d.total_bytes)} (${d.percent_used}%)`], ['Writes', `${formatBytes(d.writeBytesPerSec)}/s`]] });
        link(stagingId, d.id, 'media', d.writeBytesPerSec, 'B');
      }
      link(hostId, `${redis.id}:write`, 'write', host.itemsPerSec, 'item');
      link(hostId, `${redis.id}:telemetry`, 'telemetry', b.active_workers * 2, 'evt');
    }
    link(`${redis.id}:telemetry`, 'webui', 'telemetry', redis.streams.find((s) => s.key === 'telemetry')?.ratePerSec ?? 0, 'evt');
  }

  const max: Partial<Record<FlowKind, number>> = {};
  for (const e of raw) max[e.kind] = Math.max(max[e.kind] ?? 0, e.value);
  for (const e of raw) {
    const top = max[e.kind] ?? 0;
    edges.push({
      id: e.id, from: e.from, to: e.to, kind: e.kind,
      rate: idle && e.kind !== 'control' ? 0 : top > 0 ? e.value / top : 0,
      label: !e.unit ? '' : e.unit === 'B' ? `${formatBytes(e.value)}/s` : formatRate(e.value, e.unit),
    });
  }
  return { nodes, edges };
}

/* ------------------------------------------------------------------ selectors */

export const nodesOfKind = (fleet: SystemFleet, kind: NodeKind) => fleet.nodes.filter((n) => n.kind === kind);
export const nodeById = (fleet: SystemFleet, id: string | null) => (id ? fleet.nodes.find((n) => n.id === id) ?? null : null);
export const hostsInCluster = (fleet: SystemFleet, clusterId: string) => fleet.hosts.filter((h) => h.clusterId === clusterId);

/** Packets per second a flow shows for a 0..1 rate: visible but never a blizzard. */
export function packetRate(rate: number, max = 6) {
  return rate <= 0 ? 0 : Math.min(max, 0.4 + rate * max);
}

/** Slow 0..1 breathing value used for the idle glow. */
export function breathe(timeMs: number, periodMs = 4000) {
  return 0.5 - Math.cos((timeMs / periodMs) * Math.PI * 2) / 2;
}

/** Flow colours, keyed to the theme: one colour per kind of traffic. */
export const FLOW_LABELS: Record<FlowKind, string> = { control: 'Control', task: 'Tasks & requests', media: 'Media bytes', write: 'DB writes', telemetry: 'Telemetry' };

