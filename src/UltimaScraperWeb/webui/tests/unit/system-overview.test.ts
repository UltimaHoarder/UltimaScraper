import { describe, expect, it } from 'vitest';

import type { DatabaseOverview } from '../../src/api/types/system';
import { buildAttentionItems, buildServiceHealth, type OverviewInput } from '../../src/features/system/lib/systemOverview';
import type { RegisterBackend, RegisterMount } from '../../src/features/system/systemFleetRegisterData';

function mount(overrides: Partial<RegisterMount> = {}): RegisterMount {
  return {
    id: 'local:/mnt/data',
    backendId: 'local',
    path: '/mnt/data',
    device: '/dev/sda1',
    totalBytes: 1000,
    usedBytes: 500,
    freeBytes: 500,
    percentUsed: 50,
    configuredDirectories: [],
    isAvailable: true,
    isConfigured: false,
    ...overrides,
  };
}

function backend(overrides: Partial<RegisterBackend> = {}): RegisterBackend {
  return {
    backendId: 'local',
    label: 'devbox',
    hostname: 'devbox',
    status: 'online',
    version: '1.2.3',
    maxWorkers: 4,
    activeWorkers: 1,
    pendingJobs: 0,
    lastSeen: new Date().toISOString(),
    heartbeatAge: 1,
    health: 'healthy',
    isLocal: true,
    workers: [
      { workerId: 'w1', status: 'running', currentJob: 'job-1', jobsCompleted: 3 },
      { workerId: 'w2', status: 'idle', currentJob: null, jobsCompleted: 0 },
    ],
    mounts: [mount()],
    ...overrides,
  };
}

function database(overrides: Partial<DatabaseOverview> = {}): DatabaseOverview {
  return {
    site: 'onlyfans',
    database_name: 'ultima_archive',
    schema_name: 'onlyfans',
    host: 'db',
    port: 5432,
    is_connected: true,
    status: 'healthy',
    total_size_bytes: 1000,
    total_size_pretty: '1 kB',
    table_count: 4,
    total_live_tuples: 100,
    total_dead_tuples: 0,
    bloat_percent: 1,
    last_vacuum: null,
    last_analyze: null,
    tables: [],
    ...overrides,
  };
}

function input(overrides: Partial<OverviewInput> = {}): OverviewInput {
  return {
    backends: [backend()],
    databases: [database()],
    apiUnreachable: false,
    redisConnected: true,
    databaseUnreachable: false,
    databaseLoaded: true,
    localDrives: 'loaded',
    serverVersion: 'PostgreSQL 18.1 on x86_64',
    ...overrides,
  };
}

describe('buildAttentionItems', () => {
  it('reports nothing for a healthy fleet', () => {
    expect(buildAttentionItems(input())).toEqual([]);
  });

  it('flags a disconnected Redis as down and points at Clusters', () => {
    expect(buildAttentionItems(input({ redisConnected: false }))).toEqual([
      expect.objectContaining({ id: 'redis', state: 'offline', tab: 'cluster' }),
    ]);
  });

  it('flags a nearly full mount once, however many hosts mount it', () => {
    const full = { device: 'nas:/mnt/Main/DHS', percentUsed: 95 };
    const items = buildAttentionItems(input({
      backends: [
        backend({ mounts: [mount({ ...full, id: 'local:/mnt/DHS', path: '/mnt/DHS' })] }),
        backend({ backendId: 'pi', label: 'pi', isLocal: false, mounts: [mount({ ...full, id: 'pi:/media/DHS', backendId: 'pi', path: '/media/DHS', percentUsed: 94 })] }),
      ],
    }));
    expect(items).toEqual([
      expect.objectContaining({ id: 'mount:local:/mnt/DHS', state: 'warning', title: '/mnt/DHS is 95% full', tab: 'mounts', filter: 'attention' }),
    ]);
  });

  it('groups unavailable mounts into one item per backend', () => {
    const unavailable = (path: string) => mount({ id: `local:${path}`, path, device: 'Mount unavailable', isAvailable: false, totalBytes: 0, percentUsed: 0 });
    const items = buildAttentionItems(input({
      backends: [backend({ mounts: ['/mnt/a', '/mnt/b', '/mnt/c', '/mnt/d', '/mnt/e'].map(unavailable) })],
    }));
    expect(items).toEqual([
      expect.objectContaining({
        id: 'mounts-unavailable:local',
        state: 'offline',
        title: '5 mounts are unavailable on devbox',
        detail: '/mnt/a, /mnt/b, /mnt/c and 2 more.',
        tab: 'mounts',
      }),
    ]);
  });

  it('does not call local mounts unavailable while their drives are still being read', () => {
    const unread = mount({ device: 'Mount unavailable', isAvailable: false, totalBytes: 0, percentUsed: 0 });
    expect(buildAttentionItems(input({ localDrives: 'loading', backends: [backend({ mounts: [unread] })] }))).toEqual([]);
    expect(buildAttentionItems(input({ localDrives: 'failed', backends: [backend({ mounts: [unread] })] }))).toEqual([
      expect.objectContaining({ id: 'drives', state: 'offline', tab: 'mounts' }),
    ]);
  });

  it('flags database bloat as maintenance on the database tab', () => {
    const items = buildAttentionItems(input({ databases: [database({ bloat_percent: 24 })] }));
    expect(items).toEqual([
      expect.objectContaining({ id: 'database:onlyfans', state: 'warning', tab: 'database' }),
    ]);
  });

  it('lists an offline backend once, not again for each of its mounts', () => {
    const items = buildAttentionItems(input({
      backends: [backend(), backend({ backendId: 'pi', label: 'pi', isLocal: false, health: 'offline', mounts: [mount({ id: 'pi:/x', backendId: 'pi', device: '/dev/sdb' })] })],
    }));
    expect(items.map((item) => item.id)).toEqual(['backend:pi']);
  });

  it('puts down services before warnings', () => {
    const items = buildAttentionItems(input({
      redisConnected: false,
      databases: [database({ bloat_percent: 30 })],
      backends: [backend({ mounts: [mount({ percentUsed: 99 })] })],
    }));
    expect(items.map((item) => item.state)).toEqual(['offline', 'warning', 'warning']);
    expect(items[0].id).toBe('redis');
  });
});

describe('buildServiceHealth', () => {
  it('summarizes each service', () => {
    const services = buildServiceHealth(input());
    expect(services.map((service) => [service.id, service.state, service.value])).toEqual([
      ['api', 'healthy', 'Responding'],
      ['redis', 'healthy', 'Connected'],
      ['postgres', 'healthy', '1 / 1 connected'],
      ['workers', 'healthy', '1 / 2 busy'],
    ]);
    expect(services[2].detail).toBe('PostgreSQL 18.1 · 1 database');
  });

  it('marks the API and Redis down when status requests fail', () => {
    const services = buildServiceHealth(input({ apiUnreachable: true, redisConnected: undefined }));
    expect(services[0]).toMatchObject({ state: 'offline', value: 'Unreachable' });
    expect(services[1]).toMatchObject({ state: 'offline', value: 'Unknown' });
  });

  it('waits for the first answers instead of guessing', () => {
    const services = buildServiceHealth(input({ backends: [], redisConnected: undefined, databaseLoaded: false, databases: [] }));
    expect(services.map((service) => service.state)).toEqual(['unknown', 'unknown', 'unknown', 'unknown']);
  });
});
