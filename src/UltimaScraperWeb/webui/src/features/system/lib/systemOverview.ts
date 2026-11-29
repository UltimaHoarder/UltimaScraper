import type { DatabaseOverview } from '../../../api/types/system';
import type { RegisterBackend, RegisterHealth, RegisterMount, RegisterWorker, RegisterWorkerState } from '../systemFleetRegisterData';

export type RegisterTab = 'overview' | 'cluster' | 'backends' | 'workers' | 'clients' | 'mounts' | 'database';
export type RegisterFilter = 'all' | 'attention' | 'healthy' | 'warning' | 'offline' | 'running' | 'idle';

/** A mount this full needs attention. */
export const MOUNT_FULL_PERCENT = 90;
const DATABASE_BLOAT_PERCENT = 10;
const DATABASE_DEAD_TUPLES = 10_000;

export function stateLabel(state: RegisterHealth | RegisterWorkerState): string {
  return state === 'healthy' ? 'Healthy'
    : state === 'running' ? 'Running'
      : state === 'idle' ? 'Idle'
        : state === 'warning' ? 'Needs attention'
          : 'Offline';
}

export function mountHealth(mount: RegisterMount, ownerHealth: RegisterHealth): RegisterHealth {
  if (!mount.isAvailable || ownerHealth === 'offline') return 'offline';
  return mount.percentUsed >= MOUNT_FULL_PERCENT ? 'warning' : 'healthy';
}

export function databaseNeedsMaintenance(database: DatabaseOverview): boolean {
  return database.bloat_percent > DATABASE_BLOAT_PERCENT || database.total_dead_tuples > DATABASE_DEAD_TUPLES;
}

export interface AttentionItem {
  id: string;
  state: 'warning' | 'offline';
  title: string;
  detail: string;
  tab: RegisterTab;
  filter?: RegisterFilter;
}

export interface OverviewInput {
  backends: RegisterBackend[];
  databases: DatabaseOverview[];
  /** The local backend's status request failed. */
  apiUnreachable: boolean;
  /** Undefined until the local backend has answered. */
  redisConnected: boolean | undefined;
  databaseUnreachable: boolean;
  databaseLoaded: boolean;
  serverVersion?: string | null;
  /**
   * The local drive inventory. It can take half a minute on slow network
   * mounts; until it arrives every configured local mount looks unavailable.
   */
  localDrives: 'loading' | 'loaded' | 'failed';
}

/**
 * The same storage can be mounted on several hosts or paths; list it once,
 * under whichever mount is fullest. Only readable mounts are listed: an
 * unavailable one reports a placeholder device and no capacity.
 */
export function distinctMounts(mounts: RegisterMount[]): RegisterMount[] {
  const byDevice = new Map<string, RegisterMount>();
  for (const mount of mounts) {
    if (!mount.isAvailable) continue;
    const key = mount.device || `${mount.backendId}:${mount.path}`;
    const seen = byDevice.get(key);
    if (!seen || mount.percentUsed > seen.percentUsed) byDevice.set(key, mount);
  }
  return [...byDevice.values()];
}

function percent(value: number): string {
  return `${Math.round(value)}%`;
}

export function buildAttentionItems(input: OverviewInput): AttentionItem[] {
  const items: AttentionItem[] = [];

  if (input.apiUnreachable) {
    items.push({
      id: 'api',
      state: 'offline',
      title: 'Local API unreachable',
      detail: 'The backend this page talks to is not answering status requests.',
      tab: 'backends',
      filter: 'attention',
    });
  }

  if (input.redisConnected === false) {
    items.push({
      id: 'redis',
      state: 'offline',
      title: 'Redis disconnected',
      detail: 'The database writer, job queue and config events need Redis.',
      tab: 'cluster',
    });
  }

  const healthByBackend = new Map(input.backends.map((backend) => [backend.backendId, backend.health]));
  for (const backend of input.backends) {
    if (backend.health === 'healthy' || (backend.isLocal && input.apiUnreachable)) continue;
    items.push({
      id: `backend:${backend.backendId}`,
      state: backend.health,
      title: backend.health === 'offline' ? `${backend.label} is offline` : `${backend.label} needs attention`,
      detail: backend.health === 'offline' ? `No heartbeat from ${backend.backendId}.` : `Status reported as "${backend.status}".`,
      tab: 'backends',
      filter: 'attention',
    });
  }

  if (input.localDrives === 'failed') {
    items.push({
      id: 'drives',
      state: 'offline',
      title: 'Drive inventory unavailable',
      detail: 'The local backend could not list its drives, so mount capacity is unknown.',
      tab: 'mounts',
    });
  }
  for (const backend of input.backends) {
    // An offline backend is already listed; its mounts would only repeat it.
    if (backend.health === 'offline') continue;
    // Not read yet, or already reported as a failed inventory.
    if (backend.isLocal && input.localDrives !== 'loaded') continue;
    const unavailable = backend.mounts.filter((mount) => !mount.isAvailable);
    if (unavailable.length === 0) continue;
    const shown = unavailable.slice(0, 3).map((mount) => mount.path).join(', ');
    items.push({
      id: `mounts-unavailable:${backend.backendId}`,
      state: 'offline',
      title: unavailable.length === 1
        ? `${unavailable[0].path} is unavailable on ${backend.label}`
        : `${unavailable.length} mounts are unavailable on ${backend.label}`,
      detail: unavailable.length === 1
        ? 'The backend cannot read this mount.'
        : `${shown}${unavailable.length > 3 ? ` and ${unavailable.length - 3} more` : ''}.`,
      tab: 'mounts',
      filter: 'attention',
    });
  }

  const labelByBackend = new Map(input.backends.map((backend) => [backend.backendId, backend.label]));
  for (const mount of distinctMounts(input.backends.flatMap((backend) => backend.mounts))) {
    const ownerHealth = healthByBackend.get(mount.backendId) ?? 'offline';
    if (ownerHealth === 'offline' || mountHealth(mount, ownerHealth) === 'healthy') continue;
    items.push({
      id: `mount:${mount.id}`,
      state: 'warning',
      title: `${mount.path} is ${percent(mount.percentUsed)} full`,
      detail: `${mount.device} on ${labelByBackend.get(mount.backendId) ?? mount.backendId}.`,
      tab: 'mounts',
      filter: 'attention',
    });
  }

  if (input.databaseUnreachable) {
    items.push({
      id: 'database',
      state: 'offline',
      title: 'Database status unavailable',
      detail: 'The backend could not read the PostgreSQL overview.',
      tab: 'database',
    });
  }
  for (const database of input.databases) {
    const offline = !database.is_connected || database.status === 'offline';
    const maintenance = databaseNeedsMaintenance(database);
    if (!offline && !maintenance && database.status === 'healthy') continue;
    items.push({
      id: `database:${database.site}`,
      state: offline ? 'offline' : 'warning',
      title: offline ? `${database.site} database is offline` : `${database.site} database needs maintenance`,
      detail: offline
        ? `${database.database_name} on ${database.host} is not connected.`
        : `${database.bloat_percent}% bloat · ${database.total_dead_tuples.toLocaleString()} dead tuples.`,
      tab: 'database',
      filter: 'attention',
    });
  }

  return items.sort((left, right) => (left.state === right.state ? 0 : left.state === 'offline' ? -1 : 1));
}

export type ServiceState = RegisterHealth | 'unknown';

export interface ServiceHealth {
  id: 'api' | 'redis' | 'postgres' | 'workers';
  label: string;
  state: ServiceState;
  value: string;
  detail: string;
  tab: RegisterTab;
}

function workerCounts(workers: RegisterWorker[]) {
  return {
    total: workers.length,
    running: workers.filter((worker) => worker.status === 'running').length,
    offline: workers.filter((worker) => worker.status === 'offline').length,
  };
}

export function buildServiceHealth(input: OverviewInput): ServiceHealth[] {
  const local = input.backends.find((backend) => backend.isLocal);
  const workers = workerCounts(input.backends.flatMap((backend) => backend.workers));
  const maxWorkers = input.backends.reduce((sum, backend) => sum + backend.maxWorkers, 0);
  const connectedDatabases = input.databases.filter((database) => database.is_connected).length;

  const api: ServiceHealth = input.apiUnreachable
    ? { id: 'api', label: 'API', state: 'offline', value: 'Unreachable', detail: 'Status requests are failing', tab: 'backends' }
    : local
      ? { id: 'api', label: 'API', state: 'healthy', value: 'Responding', detail: local.version ? `Version ${local.version}` : local.backendId, tab: 'backends' }
      : { id: 'api', label: 'API', state: 'unknown', value: 'Checking', detail: 'Waiting for the first status', tab: 'backends' };

  const redis: ServiceHealth =
    input.redisConnected === undefined
      ? { id: 'redis', label: 'Redis', state: input.apiUnreachable ? 'offline' : 'unknown', value: input.apiUnreachable ? 'Unknown' : 'Checking', detail: 'Reported by the local API', tab: 'cluster' }
      : input.redisConnected
        ? { id: 'redis', label: 'Redis', state: 'healthy', value: 'Connected', detail: 'Queue and config events', tab: 'cluster' }
        : { id: 'redis', label: 'Redis', state: 'offline', value: 'Disconnected', detail: 'Queue and config events stop', tab: 'cluster' };

  const postgresDetail = [
    input.serverVersion ? input.serverVersion.split(' ').slice(0, 2).join(' ') : null,
    `${input.databases.length} ${input.databases.length === 1 ? 'database' : 'databases'}`,
  ].filter(Boolean).join(' · ');
  const postgres: ServiceHealth = input.databaseUnreachable
    ? { id: 'postgres', label: 'PostgreSQL', state: 'offline', value: 'Unavailable', detail: 'Overview request failed', tab: 'database' }
    : !input.databaseLoaded
      ? { id: 'postgres', label: 'PostgreSQL', state: 'unknown', value: 'Checking', detail: 'Reading database overview', tab: 'database' }
      : {
          id: 'postgres',
          label: 'PostgreSQL',
          state: connectedDatabases === input.databases.length ? 'healthy' : connectedDatabases === 0 ? 'offline' : 'warning',
          value: `${connectedDatabases} / ${input.databases.length} connected`,
          detail: postgresDetail,
          tab: 'database',
        };

  const workerPool: ServiceHealth =
    workers.total === 0
      ? { id: 'workers', label: 'Worker pool', state: input.backends.length === 0 ? 'unknown' : 'warning', value: 'No workers', detail: 'No backend reports a worker', tab: 'workers' }
      : {
          id: 'workers',
          label: 'Worker pool',
          state: workers.offline === workers.total ? 'offline' : workers.offline > 0 ? 'warning' : 'healthy',
          value: `${workers.running} / ${workers.total} busy`,
          detail: workers.offline > 0 ? `${workers.offline} offline · up to ${maxWorkers}` : `Up to ${maxWorkers} across ${input.backends.length} ${input.backends.length === 1 ? 'backend' : 'backends'}`,
          tab: 'workers',
        };

  return [api, redis, postgres, workerPool];
}
