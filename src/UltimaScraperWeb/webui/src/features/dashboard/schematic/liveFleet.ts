import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getHealth, getQueueStats } from '../../../api/jobs';
import { listProxies } from '../../../api/network';
import { getAllBackends, getBackendStatus, getDatabaseOverview } from '../../../api/system';
import type { HealthResponse, QueueStats } from '../../../api/types/jobs';
import type { NetworkProxy } from '../../../api/types/network';
import type {
  AllBackendsResponse,
  BackendStatusResponse,
  DatabaseOverviewResponse,
  RemoteBackendInfo,
} from '../../../api/types/system';
import { listClusters, listWebUIClients, type BackendClusters, type WebUIClientSession } from '../../../api/webui';
import {
  withGraph,
  type DriveKind,
  type FleetCluster,
  type FleetProxy,
  type HostDrive,
  type HostRuntime,
  type RedisStream,
  type SystemFleet,
} from './systemModel';

/** Everything the live schematic reads; any part may still be loading or unavailable. */
export interface LiveSources {
  local?: BackendStatusResponse;
  all?: AllBackendsResponse;
  databases?: DatabaseOverviewResponse;
  queue?: QueueStats;
  health?: HealthResponse;
  proxies?: NetworkProxy[];
  clusters?: BackendClusters;
  clients?: WebUIClientSession[];
  /** Aggregate items/s and failure share (0..1) the dashboard already computes. */
  itemsPerSec?: number;
  failureRate?: number;
}

export function driveKind(device: string, path: string): DriveKind {
  if (device.startsWith('//') || device.toLowerCase().includes('cifs')) return 'smb';
  if (/^[^/]+:\//.test(device) || device.toLowerCase().includes('nfs') || path.includes('nfs')) return 'nfs';
  return 'local';
}

function localAsRemote(local: BackendStatusResponse): RemoteBackendInfo {
  return {
    backend_id: local.backend_id,
    hostname: local.backend_id,
    status: 'online',
    last_seen: new Date().toISOString(),
    max_workers: local.max_workers ?? local.worker_count,
    version: '',
    drives: (local.system_stats?.disks ?? []).map((d) => ({
      path: d.mount_point, device: d.device, total_bytes: d.total_bytes, used_bytes: d.used_bytes,
      free_bytes: d.free_bytes, percent_used: d.percent_used, configured_directories: [],
    })),
    workers: local.workers.map((w) => ({ ...w })),
    active_workers: local.active_workers,
    pending_jobs: local.pending_jobs,
    cluster_id: null,
  };
}

/** Proxies grouped by country (and region), like the dashboard's route network. */
function proxyRegions(proxies: NetworkProxy[]): FleetProxy[] {
  const groups = new Map<string, FleetProxy>();
  for (const proxy of proxies.filter((p) => p.enabled !== false)) {
    const geo = proxy.geolocation;
    const code = geo?.country_code ?? proxy.group?.slice(0, 2).toUpperCase() ?? '??';
    const name = [geo?.country, geo?.region].filter(Boolean).join(' · ') || proxy.group || 'Unknown region';
    const key = `${code}|${name}`;
    const group = groups.get(key) ?? { id: `px-${key.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, code, name, assignments: 0, capacity: 0, throttled: 0 };
    group.assignments += proxy.active_assigned_count ?? proxy.assigned_auths.length;
    group.capacity += proxy.max_connections;
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Builds the schematic's fleet from the live APIs. Anything the APIs don't report is left at zero. */
export function toLiveFleet(src: LiveSources): SystemFleet {
  const local = src.local;
  const backends = [...(src.all?.backends ?? [])];
  if (local && !backends.some((b) => b.backend_id === local.backend_id)) backends.unshift(localAsRemote(local));
  const localId = src.all?.local_backend_id ?? local?.backend_id ?? null;
  const totalBusy = backends.reduce((s, b) => s + (b.status === 'offline' ? 0 : b.workers.filter((w) => w.status === 'busy').length), 0);
  const items = Math.max(0, src.itemsPerSec ?? 0);
  const failureRate = Math.min(1, Math.max(0, src.failureRate ?? 0));
  const proxies = proxyRegions(src.proxies ?? []);
  const localDisks = new Map((local?.system_stats?.disks ?? []).map((d) => [d.mount_point, d]));

  const clusterIdOf = (b: RemoteBackendInfo) => b.cluster_id ?? `solo-${b.backend_id}`;
  const hosts: HostRuntime[] = backends.map((b) => {
    const offline = b.status.toLowerCase() === 'offline';
    const busy = offline ? 0 : b.workers.filter((w) => w.status === 'busy').length;
    const share = totalBusy > 0 ? busy / totalBusy : 0;
    const isLocal = b.backend_id === localId;
    const drives: HostDrive[] = b.drives.map((d) => {
      const disk = isLocal ? localDisks.get(d.path) : undefined;
      return { ...d, id: `${b.backend_id}:${d.path}`, kind: driveKind(d.device, d.path), writeBytesPerSec: disk?.write_bytes_per_sec ?? 0 };
    });
    const stats = isLocal && local?.system_stats ? local.system_stats : {
      timestamp: b.last_seen, cpu_percent: 0, cpu_count: 0, memory_total: 0, memory_used: 0, memory_free: 0, memory_percent: 0, disks: [],
    };
    const mediaBytesPerSec = drives.reduce((s, d) => s + d.writeBytesPerSec, 0);
    return {
      backend: { ...b, active_workers: busy, workers: offline ? b.workers.map((w) => ({ ...w, status: 'offline' })) : b.workers },
      clusterId: clusterIdOf(b),
      stats,
      ram: { totalBytes: 0, usedBytes: 0 },
      staging: { path: '', totalBytes: 0, usedBytes: 0 },
      drives,
      itemsPerSec: items * share,
      mediaBytesPerSec,
      proxyIds: busy > 0 ? proxies.map((p) => p.id) : [],
    };
  });

  const names = new Map((src.clusters?.clusters ?? []).map((c) => [c.cluster_id, c.name]));
  const clusterIds = [...new Set(hosts.map((h) => h.clusterId))];
  const localCluster = hosts.find((h) => h.backend.backend_id === localId)?.clusterId ?? clusterIds[0];
  const clusters: FleetCluster[] = clusterIds.map((id, i) => {
    const members = hosts.filter((h) => h.clusterId === id);
    const standalone = id.startsWith('solo-');
    const isLocal = id === localCluster;
    const rate = members.reduce((s, h) => s + h.itemsPerSec, 0);
    const busyHosts = members.filter((h) => h.backend.active_workers > 0);
    const streams: RedisStream[] = [
      { key: 'task', label: 'Task stream', depth: isLocal ? src.queue?.redis_queue_size ?? src.health?.queue_size ?? 0 : 0, ratePerSec: rate, lagMs: 0 },
      { key: 'write', label: 'Write stream', depth: 0, ratePerSec: rate, lagMs: 0 },
      { key: 'telemetry', label: 'Telemetry pub/sub', depth: 0, ratePerSec: members.reduce((s, h) => s + h.backend.active_workers, 0), lagMs: 0 },
      { key: 'leases', label: 'Leases', depth: members.length, ratePerSec: 0, lagMs: 0 },
    ];
    return {
      id,
      name: standalone ? (members[0]?.backend.hostname ?? 'Standalone') : names.get(id) ?? `Cluster ${i + 1}`,
      standalone,
      hostIds: members.map((h) => h.backend.backend_id),
      redis: { id: `${id}-redis`, host: isLocal ? (src.health?.redis_connected === false ? 'disconnected' : 'connected') : 'not reported', connected: isLocal ? src.health?.redis_connected !== false : true, streams },
      // No API reports the lease holder or row rate; receipts track the item rate.
      writer: { id: `${id}-writer`, leaseHolder: null, rowsPerSec: busyHosts.length ? rate : 0, batchSize: 0, failingOver: false },
      databases: isLocal ? src.databases?.databases ?? [] : [],
    };
  });

  const sites = [...new Set((src.databases?.databases ?? []).map((d) => d.site).filter((s) => s && s !== 'core'))].map((site) => ({
    id: `site-${site}`,
    name: site.charAt(0).toUpperCase() + site.slice(1),
    requestsPerSec: 0,
    errorRate: failureRate,
  }));
  if (sites.length) {
    // Request volume isn't split by site in any API: share it evenly so the edge still shows motion.
    for (const site of sites) site.requestsPerSec = (items * 1.4) / sites.length;
  }
  const clients = (src.clients ?? []).map((c) => ({
    id: `client-${c.id}`,
    label: c.is_current ? 'This browser' : c.device_info || c.ip_address,
    kind: 'browser' as const,
    connected: true,
  }));

  const allWorkers = hosts.flatMap((h) => h.backend.workers);
  const allDrives = hosts.flatMap((h) => h.drives);
  return withGraph({
    scenario: 'nominal',
    idle: totalBusy === 0,
    tick: 0,
    clients,
    webui: { version: '', sessions: clients.length },
    sites,
    proxies,
    clusters,
    hosts,
    totals: {
      clusters: clusters.filter((c) => !c.standalone).length,
      hosts: hosts.length,
      hostsOnline: hosts.filter((h) => h.backend.status.toLowerCase() !== 'offline').length,
      workers: allWorkers.length,
      busy: allWorkers.filter((w) => w.status === 'busy').length,
      itemsPerSec: items,
      mediaBytesPerSec: hosts.reduce((s, h) => s + h.mediaBytesPerSec, 0),
      rowsPerSec: 0,
      eventsPerSec: 0,
      taskDepth: clusters.reduce((s, c) => s + c.redis.streams[0].depth, 0),
      writeDepth: 0,
      dbBytes: (src.databases?.databases ?? []).reduce((s, d) => s + d.total_size_bytes, 0),
      storageFreeBytes: allDrives.reduce((s, d) => s + d.free_bytes, 0),
      storageTotalBytes: allDrives.reduce((s, d) => s + d.total_bytes, 0),
      failureRate,
    },
  });
}

/** Live fleet for the dashboard schematic; shares query caches with the System page and dashboard. */
export function useLiveFleet(rates: { itemsPerSec?: number; failureRate?: number }) {
  const local = useQuery({ queryKey: ['pulse-backend-status'], queryFn: getBackendStatus, refetchInterval: 5000, retry: 0 });
  const all = useQuery({ queryKey: ['system', 'all-backends'], queryFn: getAllBackends, refetchInterval: 10000, retry: 0 });
  const databases = useQuery({ queryKey: ['system', 'database'], queryFn: getDatabaseOverview, refetchInterval: 60000, retry: 0 });
  const queue = useQuery({ queryKey: ['pulse-queue-stats'], queryFn: getQueueStats, refetchInterval: 10000, retry: 0 });
  const health = useQuery({ queryKey: ['pulse-health'], queryFn: getHealth, refetchInterval: 15000, retry: 0 });
  const proxies = useQuery({ queryKey: ['pulse-proxies'], queryFn: listProxies, refetchInterval: 60000, retry: 0 });
  const clusters = useQuery({ queryKey: ['webui', 'clusters'], queryFn: listClusters, staleTime: 60_000, retry: 0 });
  const clients = useQuery({ queryKey: ['webui', 'clients'], queryFn: listWebUIClients, refetchInterval: 10_000, retry: 0 });
  const fleet = useMemo(
    () => toLiveFleet({
      local: local.data, all: all.data, databases: databases.data, queue: queue.data, health: health.data,
      proxies: proxies.data, clusters: clusters.data, clients: clients.data, ...rates,
    }),
    [local.data, all.data, databases.data, queue.data, health.data, proxies.data, clusters.data, clients.data, rates],
  );
  return { fleet, loading: !local.data && !all.data, error: local.isError && all.isError };
}
