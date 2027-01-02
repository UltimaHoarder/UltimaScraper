import { describe, expect, it } from 'vitest';
import type { NetworkProxy } from '../../src/api/types/network';
import type { BackendStatusResponse, RemoteBackendInfo } from '../../src/api/types/system';
import { driveKind, toLiveFleet } from '../../src/features/dashboard/schematic/liveFleet';

const backend = (id: string, overrides: Partial<RemoteBackendInfo> = {}): RemoteBackendInfo => ({
  backend_id: id,
  hostname: `host-${id}`,
  status: 'online',
  last_seen: '2026-11-29T16:00:00Z',
  max_workers: 2,
  version: '0.4.0',
  drives: [{ path: `/mnt/${id}`, device: 'sda1', total_bytes: 100, used_bytes: 96, free_bytes: 4, percent_used: 96, configured_directories: [] }],
  workers: [
    { worker_id: `${id}-w1`, status: 'busy', current_job: 'j1', jobs_completed: 1 },
    { worker_id: `${id}-w2`, status: 'idle', current_job: null, jobs_completed: 1 },
  ],
  active_workers: 1,
  pending_jobs: 0,
  cluster_id: 'cl-1',
  ...overrides,
});

const local: BackendStatusResponse = {
  backend_id: 'a',
  distributed_mode: true,
  redis_connected: true,
  worker_count: 2,
  active_workers: 1,
  pending_jobs: 0,
  workers: [],
  system_stats: {
    timestamp: '', cpu_percent: 10, cpu_count: 4, memory_total: 1, memory_used: 0, memory_free: 1, memory_percent: 0,
    disks: [{ device: 'sda1', mount_point: '/mnt/a', total_bytes: 100, used_bytes: 96, free_bytes: 4, percent_used: 96, read_bytes_per_sec: 0, write_bytes_per_sec: 5_000_000 }],
  },
};

const proxy = (id: string, country: string, count: number): NetworkProxy => ({
  id, url: `http://${id}`, username: null, max_connections: 10, assigned_auths: [], active_assigned_count: count,
  geolocation: { ip: '1.1.1.1', success: true, country, country_code: country.slice(0, 2).toUpperCase() },
});

describe('toLiveFleet', () => {
  const fleet = toLiveFleet({
    local,
    all: {
      success: true,
      local_backend_id: 'a',
      local_hostname: 'host-a',
      total_backends: 3,
      backends: [backend('a'), backend('b', { version: '0.3.9' }), backend('c', { cluster_id: null, status: 'offline' })],
    },
    databases: {
      success: true, backend_id: 'a', total_databases: 2, total_size_bytes: 3,
      databases: [
        { site: 'onlyfans', database_name: 'of', schema_name: 'public', host: 'pg', port: 5432, is_connected: true, status: 'healthy', total_size_bytes: 2, total_size_pretty: '2 B', table_count: 1, total_live_tuples: 1, total_dead_tuples: 0, bloat_percent: 1, last_vacuum: null, last_analyze: null, tables: [] },
        { site: 'core', database_name: 'core', schema_name: 'public', host: 'pg', port: 5432, is_connected: true, status: 'healthy', total_size_bytes: 1, total_size_pretty: '1 B', table_count: 1, total_live_tuples: 1, total_dead_tuples: 0, bloat_percent: 1, last_vacuum: null, last_analyze: null, tables: [] },
      ],
    } as never,
    queue: { instance_id: 'a', distributed_mode: true, transitioning: false, local_queue_size: 0, redis_queue_size: 1234, active_queue_type: 'redis', recovery_interval: 0, next_recovery_seconds: null, last_recovery_at: null },
    proxies: [proxy('p1', 'Germany', 2), proxy('p2', 'Germany', 3), proxy('p3', 'Japan', 0)],
    clusters: { members: [], clusters: [{ cluster_id: 'cl-1', name: 'Main', connection_ids: [], suggestions: [], conflicting_backend_ids: [] }] },
    itemsPerSec: 40,
    failureRate: 0.02,
  });

  it('groups hosts into named clusters, with standalone backends on their own', () => {
    expect(fleet.clusters.map((c) => [c.name, c.hostIds])).toEqual([['Main', ['a', 'b']], ['host-c', ['c']]]);
    expect(fleet.clusters[1].standalone).toBe(true);
  });

  it('shares the item rate by busy workers and marks offline hosts', () => {
    const [a, b, c] = fleet.hosts;
    expect(a.itemsPerSec).toBe(20);
    expect(b.itemsPerSec).toBe(20);
    expect(c.itemsPerSec).toBe(0);
    expect(c.backend.workers.every((w) => w.status === 'offline')).toBe(true);
    expect(fleet.totals.hostsOnline).toBe(2);
  });

  it('puts the local databases and queue depth on the local cluster only', () => {
    expect(fleet.clusters[0].databases).toHaveLength(2);
    expect(fleet.clusters[1].databases).toHaveLength(0);
    expect(fleet.clusters[0].redis.streams[0].depth).toBe(1234);
    expect(fleet.sites.map((s) => s.name)).toEqual(['Onlyfans']);
  });

  it('uses the local disk write rate and flags full drives and version drift', () => {
    expect(fleet.hosts[0].drives[0].writeBytesPerSec).toBe(5_000_000);
    const health = new Map(fleet.nodes.map((n) => [n.id, n.health]));
    expect(health.get('a:/mnt/a')).toBe('warning');
    expect(health.get('b')).toBe('warning');
    expect(health.get('c')).toBe('offline');
  });

  it('groups proxies by country', () => {
    expect(fleet.proxies.map((p) => [p.name, p.assignments, p.capacity])).toEqual([['Germany', 5, 20], ['Japan', 0, 10]]);
  });

  it('never reports a writer lease it cannot see', () => {
    const writer = fleet.nodes.find((n) => n.id === 'cl-1-writer');
    expect(writer?.facts).toContainEqual(['Lease holder', 'not reported']);
  });

  it('builds an empty but valid fleet before anything loads', () => {
    const empty = toLiveFleet({});
    expect(empty.hosts).toEqual([]);
    expect(empty.idle).toBe(true);
  });

  it('classifies drive types', () => {
    expect(driveKind('//nas/share', '/mnt/x')).toBe('smb');
    expect(driveKind('nas:/export', '/mnt/x')).toBe('nfs');
    expect(driveKind('sdb1', '/mnt/x')).toBe('local');
  });
});
