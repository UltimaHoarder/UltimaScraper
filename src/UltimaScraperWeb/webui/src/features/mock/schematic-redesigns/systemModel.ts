import { useEffect, useMemo, useState } from 'react';
import type { DatabaseOverview, RemoteBackendInfo, RemoteBackendWorker } from '../../../api/types/system';
import {
  formatBytes,
  noise,
  withGraph,
  type DriveKind,
  type FleetClient,
  type FleetCluster,
  type FleetProxy,
  type FleetScenario,
  type FleetSite,
  type HostDrive,
  type HostRuntime,
  type RedisStream,
  type StreamKey,
  type SystemFleet,
} from '../../dashboard/schematic/systemModel';

export * from '../../dashboard/schematic/systemModel';

/* A sample multi-cluster fleet for the design lab: deterministic for a scenario and tick. */

const GB = 1024 ** 3;
const TB = 1024 ** 4;
const MB = 1024 ** 2;

/* ------------------------------------------------------------------ static fleet layout */

interface HostSeed { id: string; hostname: string; cluster: string; workers: number; drives: Array<[string, DriveKind, number, number]>; proxies: string[]; }

const CLUSTERS: Array<{ id: string; name: string; standalone: boolean; redisHost: string }> = [
  { id: 'cl-atlas-a', name: 'Atlas-A', standalone: false, redisHost: 'redis.atlas-a:6379' },
  { id: 'cl-atlas-b', name: 'Atlas-B', standalone: false, redisHost: 'redis.atlas-b:6379' },
  { id: 'cl-solo', name: 'Standalone', standalone: true, redisHost: 'localhost:6379' },
];

const HOSTS: HostSeed[] = [
  { id: 'be-a1', hostname: 'atlas-a-01', cluster: 'cl-atlas-a', workers: 8, drives: [['/mnt/UltimaDrive1', 'local', 16, 0.62], ['/mnt/UltimaDrive2', 'local', 16, 0.81]], proxies: ['px-us', 'px-nl'] },
  { id: 'be-a2', hostname: 'atlas-a-02', cluster: 'cl-atlas-a', workers: 8, drives: [['/mnt/UltimaDrive3', 'local', 18, 0.55]], proxies: ['px-nl', 'px-de'] },
  { id: 'be-a3', hostname: 'atlas-a-03', cluster: 'cl-atlas-a', workers: 4, drives: [['/mnt/nas-archive', 'nfs', 96, 0.74], ['/mnt/cold', 'smb', 48, 0.42]], proxies: ['px-uk'] },
  { id: 'be-b1', hostname: 'atlas-b-01', cluster: 'cl-atlas-b', workers: 6, drives: [['/mnt/b-nfs', 'nfs', 64, 0.88]], proxies: ['px-us', 'px-sg'] },
  { id: 'be-b2', hostname: 'atlas-b-02', cluster: 'cl-atlas-b', workers: 4, drives: [['/mnt/b-local', 'local', 12, 0.37], ['/mnt/b-smb', 'smb', 24, 0.66]], proxies: ['px-de'] },
  { id: 'be-s1', hostname: 'datahoarders', cluster: 'cl-solo', workers: 4, drives: [['/mnt/Ultima_2', 'local', 14, 0.93]], proxies: ['px-us'] },
];

const SITES = ['OnlyFans', 'Fansly', 'LoyalFans', 'Privacy', 'DarkFans'];
const DB_SITES = ['onlyfans', 'fansly', 'loyalfans', 'privacy', 'darkfans', 'core'];
const PROXIES: Array<[string, string, string, number]> = [
  ['px-us', 'US', 'United States', 240], ['px-nl', 'NL', 'Netherlands', 180], ['px-de', 'DE', 'Germany', 160],
  ['px-uk', 'GB', 'United Kingdom', 100], ['px-sg', 'SG', 'Singapore', 70],
];

const STREAM_LABELS: Record<StreamKey, string> = { task: 'Task stream', write: 'Write stream', telemetry: 'Telemetry pub/sub', leases: 'Leases' };

/* ------------------------------------------------------------------ builder */

export function buildFleet(scenario: FleetScenario, tick = 0): SystemFleet {
  const idle = scenario === 'idle';
  const degraded = scenario === 'degraded';
  const surge = scenario === 'surge';
  const perWorker = surge ? 9.5 : degraded ? 4.2 : 6.5;
  const offlineHost = degraded ? 'be-a3' : null;

  const proxies: FleetProxy[] = PROXIES.map(([id, code, name, capacity]) => ({ id, code, name, capacity, assignments: 0, throttled: degraded && id === 'px-sg' ? 3 : 0 }));

  const hosts: HostRuntime[] = HOSTS.map((seed, hostIndex) => {
    const offline = seed.id === offlineHost;
    const workers: RemoteBackendWorker[] = Array.from({ length: seed.workers }, (_, i) => {
      const busy = !idle && !offline && (surge || noise(`${seed.id}-${i}`, Math.floor(tick / 5)) < (degraded ? 0.5 : 0.68));
      return {
        worker_id: `${seed.hostname}-w${String(i + 1).padStart(2, '0')}`,
        status: offline ? 'offline' : busy ? 'busy' : 'idle',
        current_job: busy ? `job-${(hostIndex * 37 + i * 11) % 900 + 100}` : null,
        jobs_completed: 400 + ((hostIndex * 131 + i * 53) % 2600) + tick,
      };
    });
    const busy = workers.filter((w) => w.status === 'busy').length;
    const itemsPerSec = busy * perWorker * (0.85 + noise(seed.id, tick) * 0.3);
    const mediaBytesPerSec = itemsPerSec * 1.7 * MB;
    const drives: HostDrive[] = seed.drives.map(([path, kind, sizeTb, fill], i) => {
      const nearlyFull = degraded && seed.id === 'be-b1' && kind === 'nfs';
      const percent = nearlyFull ? 0.96 : fill;
      const total = sizeTb * TB;
      return {
        id: `${seed.id}-d${i}`,
        path,
        device: kind === 'local' ? `/dev/sd${String.fromCharCode(97 + hostIndex + i)}1` : kind === 'nfs' ? `nas:${path}` : `//nas/${path.split('/').pop()}`,
        kind,
        total_bytes: total,
        used_bytes: total * percent,
        free_bytes: total * (1 - percent),
        percent_used: Math.round(percent * 1000) / 10,
        configured_directories: [`${path}/OnlyFans`, `${path}/Fansly`],
        writeBytesPerSec: mediaBytesPerSec / seed.drives.length,
      };
    });
    for (const id of seed.proxies) {
      const proxy = proxies.find((p) => p.id === id);
      if (proxy) proxy.assignments += Math.round(busy * 3.5);
    }
    const backend: RemoteBackendInfo = {
      backend_id: seed.id,
      hostname: seed.hostname,
      status: offline ? 'offline' : 'online',
      last_seen: offline ? '2026-11-29T15:20:00Z' : '2026-11-29T16:00:00Z',
      max_workers: seed.workers,
      version: seed.id === 'be-b2' ? '0.3.9' : '0.4.0',
      drives,
      workers,
      active_workers: busy,
      pending_jobs: idle ? 0 : Math.round(noise(`${seed.id}-p`, tick) * (surge ? 60 : 12)),
      cluster_id: seed.cluster === 'cl-solo' ? null : seed.cluster,
      api_url: `https://${seed.hostname}:8443`,
      address: `10.0.${hostIndex < 3 ? 1 : 2}.${11 + hostIndex}`,
    };
    const cpu = offline ? 0 : Math.min(99, 12 + busy * (surge ? 11 : 8) + noise(`${seed.id}-c`, tick) * 6);
    return {
      backend,
      clusterId: seed.cluster,
      stats: {
        timestamp: '2026-11-29T16:00:00Z',
        cpu_percent: Math.round(cpu * 10) / 10,
        cpu_count: seed.workers * 2,
        memory_total: 64 * GB,
        memory_used: offline ? 0 : (18 + busy * 2.4) * GB,
        memory_free: offline ? 64 * GB : (46 - busy * 2.4) * GB,
        memory_percent: offline ? 0 : Math.round(((18 + busy * 2.4) / 64) * 100),
        disks: drives.map((d) => ({ device: d.device, mount_point: d.path, total_bytes: d.total_bytes, used_bytes: d.used_bytes, free_bytes: d.free_bytes, percent_used: d.percent_used, read_bytes_per_sec: d.writeBytesPerSec * 0.1, write_bytes_per_sec: d.writeBytesPerSec })),
      },
      ram: { totalBytes: 8 * GB, usedBytes: idle || offline ? 0.2 * GB : Math.min(7.6, 1 + busy * 0.6) * GB },
      staging: { path: `/srv/staging/${seed.hostname}`, totalBytes: 512 * GB, usedBytes: idle ? 4 * GB : (40 + busy * 22) * GB },
      drives,
      itemsPerSec,
      mediaBytesPerSec,
      proxyIds: seed.proxies,
    };
  });

  const clusters: FleetCluster[] = CLUSTERS.map((c, ci) => {
    const members = hosts.filter((h) => h.clusterId === c.id);
    const items = members.reduce((s, h) => s + h.itemsPerSec, 0);
    const lagging = degraded && c.id === 'cl-atlas-a';
    const streams: RedisStream[] = [
      { key: 'task', label: STREAM_LABELS.task, depth: idle ? 0 : Math.round((surge ? 48000 : degraded ? 9000 : 1200) * (1 - ci * 0.3)), ratePerSec: items, lagMs: 3 },
      { key: 'write', label: STREAM_LABELS.write, depth: idle ? 0 : lagging ? 85000 : Math.round(items * 4), ratePerSec: items * 3, lagMs: lagging ? 4200 : 12 },
      { key: 'telemetry', label: STREAM_LABELS.telemetry, depth: 0, ratePerSec: idle ? 0.2 : members.reduce((s, h) => s + h.backend.active_workers * 2, 0), lagMs: 1 },
      { key: 'leases', label: STREAM_LABELS.leases, depth: members.length + 1, ratePerSec: 0.5, lagMs: 0 },
    ];
    const online = members.filter((h) => h.backend.status !== 'offline');
    const databases: DatabaseOverview[] = DB_SITES.map((site, si) => {
      const size = (site === 'onlyfans' ? 182 : site === 'core' ? 6 : 24 - si * 3) * GB * (1 - ci * 0.35);
      const bloat = degraded && ci === 0 && site === 'loyalfans' ? 38 : 2 + noise(`${c.id}-${site}`, 1) * 6;
      return {
        site,
        database_name: `ultima_${site}`,
        schema_name: 'public',
        host: c.standalone ? 'localhost' : `pg.${c.name.toLowerCase()}`,
        port: 5432,
        is_connected: true,
        status: bloat > 25 ? 'warning' : 'healthy',
        total_size_bytes: size,
        total_size_pretty: formatBytes(size),
        table_count: site === 'core' ? 22 : 41,
        total_live_tuples: Math.round(size / 900),
        row_counts_estimated: true,
        total_dead_tuples: Math.round((size / 900) * (bloat / 100)),
        bloat_percent: Math.round(bloat * 10) / 10,
        last_vacuum: bloat > 25 ? '2026-10-02T03:00:00Z' : '2026-11-28T03:00:00Z',
        last_analyze: '2026-11-29T03:00:00Z',
        tables: [],
      };
    });
    return {
      id: c.id,
      name: c.name,
      standalone: c.standalone,
      hostIds: members.map((h) => h.backend.backend_id),
      redis: { id: `${c.id}-redis`, host: c.redisHost, connected: true, streams },
      writer: {
        id: `${c.id}-writer`,
        leaseHolder: lagging ? null : online[0]?.backend.backend_id ?? null,
        rowsPerSec: idle ? 0 : lagging ? items * 0.8 : items * 3,
        batchSize: 500,
        failingOver: lagging,
      },
      databases,
    };
  });

  const totalItems = hosts.reduce((s, h) => s + h.itemsPerSec, 0);
  const failureRate = idle ? 0 : degraded ? 0.062 : surge ? 0.011 : 0.006;
  const sites: FleetSite[] = SITES.map((name, i) => ({
    id: `site-${name.toLowerCase()}`,
    name,
    requestsPerSec: idle ? 0 : totalItems * [0.48, 0.24, 0.14, 0.08, 0.06][i] * 1.4,
    errorRate: degraded && name === 'Fansly' ? 0.12 : failureRate,
  }));
  const clients: FleetClient[] = [
    { id: 'client-1', label: 'Browser · desktop', kind: 'browser', connected: true },
    { id: 'client-2', label: 'Browser · phone', kind: 'browser', connected: !idle },
    { id: 'client-3', label: 'Remote WebUI · office', kind: 'remote-webui', connected: true },
  ];

  const allWorkers = hosts.flatMap((h) => h.backend.workers);
  const allDrives = hosts.flatMap((h) => h.drives);
  const totals = {
    clusters: clusters.filter((c) => !c.standalone).length,
    hosts: hosts.length,
    hostsOnline: hosts.filter((h) => h.backend.status !== 'offline').length,
    workers: allWorkers.length,
    busy: allWorkers.filter((w) => w.status === 'busy').length,
    itemsPerSec: totalItems,
    mediaBytesPerSec: hosts.reduce((s, h) => s + h.mediaBytesPerSec, 0),
    rowsPerSec: clusters.reduce((s, c) => s + c.writer.rowsPerSec, 0),
    eventsPerSec: clusters.reduce((s, c) => s + (c.redis.streams.find((x) => x.key === 'telemetry')?.ratePerSec ?? 0), 0),
    taskDepth: clusters.reduce((s, c) => s + (c.redis.streams.find((x) => x.key === 'task')?.depth ?? 0), 0),
    writeDepth: clusters.reduce((s, c) => s + (c.redis.streams.find((x) => x.key === 'write')?.depth ?? 0), 0),
    dbBytes: clusters.reduce((s, c) => s + c.databases.reduce((d, db) => d + db.total_size_bytes, 0), 0),
    storageFreeBytes: allDrives.reduce((s, d) => s + d.free_bytes, 0),
    storageTotalBytes: allDrives.reduce((s, d) => s + d.total_bytes, 0),
    failureRate,
  };

  return withGraph({ scenario, idle, tick, clients, webui: { version: '0.4.0', sessions: clients.filter((c) => c.connected).length }, sites, proxies, clusters, hosts, totals });
}

/** The sample fleet, ticking every 2 s while `live`. */
export function useSystemFleet(scenario: FleetScenario, live: boolean) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!live) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), 2000);
    return () => window.clearInterval(timer);
  }, [live]);
  return useMemo(() => buildFleet(scenario, tick), [scenario, tick]);
}
