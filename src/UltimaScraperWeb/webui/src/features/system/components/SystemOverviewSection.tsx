import { useState, type ReactNode } from 'react';
import type { BackendSystemStats, DatabaseActiveOperation, DatabaseOverview } from '../../../api/types/system';
import { readStorage, writeStorage } from '../../../shared/lib/browserStorage';
import { formatBytes } from '../../../shared/lib/format';
import { summarizeStoragePool } from '../lib/storagePool';
import {
  buildAttentionItems,
  buildServiceHealth,
  databaseNeedsMaintenance,
  distinctMounts,
  MOUNT_FULL_PERCENT,
  type OverviewInput,
  type RegisterFilter,
  type RegisterTab,
} from '../lib/systemOverview';
import { LoadMeter, StateBadge } from './RegisterStatus';
import './SystemOverviewSection.css';

export interface SystemOverviewSectionProps extends OverviewInput {
  pendingJobs: number;
  totalDatabaseBytes: number;
  activeOperations: DatabaseActiveOperation[];
  localStats?: BackendSystemStats | null;
  now: number;
  onNavigate: (tab: RegisterTab, filter?: RegisterFilter) => void;
  onOpenRegister: () => void;
  fleet: FleetCounts;
}

export interface FleetCounts {
  clusterId: string | null;
  clusterNodes: number;
  clusters: number;
  backends: number;
  workers: number;
  clients: number;
  mounts: number;
  databases: number;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

const TAB_LABELS: Record<RegisterTab, string> = {
  overview: 'Overview',
  cluster: 'Clusters',
  backends: 'Backends',
  workers: 'Workers',
  clients: 'Clients',
  mounts: 'Mounts',
  database: 'Database',
};

function lastRun(value: string | null, now: number): string {
  if (!value) return 'never';
  const days = Math.floor((now - new Date(value).getTime()) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? '1 day ago' : `${days} days ago`;
}

/** The database that has gone longest without a vacuum; never beats any date. */
function stalestVacuum(databases: DatabaseOverview[]): DatabaseOverview | null {
  let stalest: DatabaseOverview | null = null;
  for (const database of databases) {
    if (!stalest) stalest = database;
    else if (!database.last_vacuum) { if (stalest.last_vacuum) stalest = database; }
    else if (stalest.last_vacuum && database.last_vacuum < stalest.last_vacuum) stalest = database;
  }
  return stalest;
}

const ATTENTION_COLLAPSED_KEY = 'usr.system.overview.attention-collapsed';

interface OverviewPanelProps {
  id: string;
  kicker: string;
  title: string;
  meta?: string;
  metaTone?: 'warning' | 'offline';
  /** One-line header without the kicker. */
  slim?: boolean;
  /** Given with onToggle, the title becomes a button that hides the body. */
  collapsed?: boolean;
  onToggle?: () => void;
  children: ReactNode;
}

function OverviewPanel({ id, kicker, title, meta, metaTone, slim = false, collapsed = false, onToggle, children }: OverviewPanelProps) {
  const headingId = `system-overview-${id}`;
  const bodyId = `${headingId}-body`;
  return (
    <section
      className={`fleet-register-panel system-overview-panel system-overview-panel--${id}${collapsed ? ' is-collapsed' : ''}`}
      aria-labelledby={headingId}
    >
      <header className={`fleet-register-panel-header${onToggle ? ' system-overview-panel-header--toggle' : ''}${slim ? ' system-overview-panel-header--slim' : ''}`}>
        <div>
          {slim ? null : <span className="fleet-register-kicker">{kicker}</span>}
          <h2 id={headingId}>
            {onToggle ? (
              <button type="button" className="system-overview-toggle" aria-expanded={!collapsed} aria-controls={bodyId} onClick={onToggle}>
                <span className="system-overview-toggle-icon" aria-hidden="true">{collapsed ? '+' : '−'}</span>
                {title}
              </button>
            ) : title}
          </h2>
        </div>
        {meta ? <span className={`fleet-register-panel-meta${metaTone ? ` system-overview-meta--${metaTone}` : ''}`}>{meta}</span> : null}
      </header>
      <div id={bodyId} hidden={collapsed}>
        {children}
      </div>
    </section>
  );
}

/** One screen that says what is wrong and how full the fleet is, linking to the tab with the details. */
export function SystemOverviewSection(props: SystemOverviewSectionProps) {
  const { backends, databases, pendingJobs, totalDatabaseBytes, activeOperations, localStats, serverVersion, now, onNavigate, onOpenRegister, fleet } = props;
  const attention = buildAttentionItems(props);
  const [attentionCollapsed, setAttentionCollapsed] = useState(() => readStorage(ATTENTION_COLLAPSED_KEY) !== '0');
  const toggleAttention = () => {
    const next = !attentionCollapsed;
    setAttentionCollapsed(next);
    writeStorage(ATTENTION_COLLAPSED_KEY, next ? '1' : '0');
  };
  const services = buildServiceHealth(props);

  const workers = backends.flatMap((backend) => backend.workers);
  const busyWorkers = workers.filter((worker) => worker.status === 'running').length;
  const mounts = backends.flatMap((backend) => backend.mounts);
  // Capacity that matters is where downloads go: mounts holding configured directories.
  const configuredMounts = mounts.filter((mount) => mount.isConfigured && mount.isAvailable);
  const storageMounts = configuredMounts.length > 0 ? configuredMounts : mounts;
  const storage = summarizeStoragePool(storageMounts);
  const storagePercent = storage.totalBytes > 0 ? (storage.usedBytes / storage.totalBytes) * 100 : 0;
  const fullest = distinctMounts(mounts).sort((left, right) => right.percentUsed - left.percentUsed).slice(0, 3);

  const worstBloat = databases.reduce<DatabaseOverview | null>((worst, database) => (!worst || database.bloat_percent > worst.bloat_percent ? database : worst), null);
  const stalest = stalestVacuum(databases);
  const running = activeOperations.filter((operation) => operation.status === 'running');

  return (
    <div className="system-overview" aria-label="System overview">
      <div className="system-overview-fleet" aria-label="Fleet">
        {fleet.clusterId ? (
          <button
            type="button"
            className="fleet-register-cluster-pill"
            aria-label="Inspect cluster topology"
            aria-haspopup="dialog"
            onClick={() => onNavigate('cluster')}
            title="Inspect cluster topology & infrastructure"
          >
            <span className="cluster-icon" aria-hidden="true">⬡</span>
            <strong>{fleet.clusters === 1 ? 'Cluster' : `Clusters (${fleet.clusters})`}</strong>
            <code>{fleet.clusterId.slice(0, 8)}…</code>
            <span className="fleet-cluster-count">{plural(fleet.clusterNodes, 'node')}</span>
          </button>
        ) : null}
        <span className="system-overview-fleet-counts">
          {[
            plural(fleet.backends, 'backend'),
            plural(fleet.workers, 'worker'),
            plural(fleet.clients, 'client'),
            plural(fleet.mounts, 'mount'),
            plural(fleet.databases, 'database'),
          ].join(' · ')}
        </span>
        <button type="button" className="fleet-register-button system-overview-open-register" aria-haspopup="dialog" onClick={onOpenRegister}>
          Open resource register ↗
        </button>
      </div>

      <OverviewPanel
        id="attention"
        kicker="Right now"
        slim
        title="Needs attention"
        meta={attention.length === 0 ? 'All clear' : `${attention.length} ${attention.length === 1 ? 'issue' : 'issues'}`}
        metaTone={attention[0]?.state}
        collapsed={attentionCollapsed}
        onToggle={toggleAttention}
      >
        {attention.length === 0 ? (
          <p className="system-overview-clear"><StateBadge state="healthy" label="Everything is healthy" /></p>
        ) : (
          <ul className="system-overview-attention" aria-label="Issues needing attention">
            {attention.map((item) => (
              <li key={item.id} className={`system-overview-attention-item system-overview-attention-item--${item.state}`}>
                <StateBadge state={item.state} label={item.state === 'offline' ? 'Down' : 'Warning'} />
                <div>
                  <strong>{item.title}</strong>
                  <small>{item.detail}</small>
                </div>
                <button type="button" className="fleet-register-link" onClick={() => onNavigate(item.tab, item.filter)}>
                  Open {TAB_LABELS[item.tab]} ↗
                </button>
              </li>
            ))}
          </ul>
        )}
      </OverviewPanel>

      <div className="system-overview-grid">
        <OverviewPanel id="services" kicker="Runtime" title="Services">
          <ul className="system-overview-services">
            {services.map((service) => (
              <li key={service.id}>
                <button type="button" className="system-overview-service" onClick={() => onNavigate(service.tab)} aria-label={`${service.label}: ${service.value}. Open ${TAB_LABELS[service.tab]}`}>
                  <span className="system-overview-service-name">{service.label}</span>
                  <StateBadge state={service.state === 'unknown' ? 'idle' : service.state} label={service.value} />
                  <small>{service.detail}</small>
                </button>
              </li>
            ))}
          </ul>
        </OverviewPanel>

        <OverviewPanel id="capacity" kicker="Load" title="Capacity">
          <div className="system-overview-metrics">
            <div className="system-overview-metric">
              <span>Workers busy</span>
              <strong>{busyWorkers}<small> / {workers.length}</small></strong>
              <LoadMeter value={workers.length > 0 ? (busyWorkers / workers.length) * 100 : 0} label="Workers busy" />
            </div>
            <div className="system-overview-metric">
              <span>Pending jobs</span>
              <strong>{pendingJobs.toLocaleString()}</strong>
              <small>shared queue</small>
            </div>
            <div className="system-overview-metric">
              <span>{configuredMounts.length > 0 ? 'Download storage' : 'Storage used'}</span>
              {storage.totalBytes > 0 ? (
                <>
                  <strong className="system-overview-metric-wrap">{formatBytes(storage.usedBytes)}<small> / {formatBytes(storage.totalBytes)}</small></strong>
                  <LoadMeter value={storagePercent} label="Storage used" />
                  <small>
                    {formatBytes(storage.freeBytes)} free · {configuredMounts.length > 0
                      ? `${configuredMounts.length} ${configuredMounts.length === 1 ? 'mount' : 'mounts'} with directories`
                      : `${storageMounts.length} mounts`}
                  </small>
                </>
              ) : (
                <>
                  <strong>—</strong>
                  <small>
                    {props.localDrives === 'loading'
                      ? 'Reading drives…'
                      : props.localDrives === 'failed'
                        ? 'Drive inventory unavailable'
                        : mounts.length > 0
                          ? `None of ${mounts.length} mounts readable`
                          : 'No mounts reported'}
                  </small>
                </>
              )}
            </div>
            {localStats ? (
              <div className="system-overview-metric">
                <span>Local CPU · memory</span>
                <strong>{Math.round(localStats.cpu_percent)}%<small> · {Math.round(localStats.memory_percent)}%</small></strong>
                <small>{localStats.cpu_count} cores · {formatBytes(localStats.memory_total)}</small>
              </div>
            ) : null}
            {(localStats?.gpus ?? []).map((gpu) => (
              <div key={`gpu-${gpu.index}`} className="system-overview-metric">
                <span>GPU {gpu.index} · encoder</span>
                <strong>
                  {gpu.utilization_percent === null ? '—' : `${Math.round(gpu.utilization_percent)}%`}
                  <small> · {gpu.encoder_percent === null ? '—' : `${Math.round(gpu.encoder_percent)}%`}</small>
                </strong>
                <small>
                  {gpu.name}
                  {gpu.memory_total_bytes ? ` · ${formatBytes(gpu.memory_used_bytes ?? 0)} / ${formatBytes(gpu.memory_total_bytes)} VRAM` : ''}
                  {gpu.encode_sessions ? ` · ${gpu.encode_sessions} encoding` : ''}
                </small>
              </div>
            ))}
          </div>
          {fullest.length > 0 ? (
            <div className="system-overview-fullest">
              <span className="fleet-register-kicker">Fullest storage</span>
              <ul>
                {fullest.map((mount) => (
                  <li key={mount.id} className={mount.percentUsed >= MOUNT_FULL_PERCENT ? 'is-full' : undefined}>
                    <code title={mount.device}>{mount.path}</code>
                    <LoadMeter value={mount.percentUsed} label={`${mount.path} used`} />
                    <span>{Math.round(mount.percentUsed)}% · {formatBytes(mount.freeBytes)} free</span>
                  </li>
                ))}
              </ul>
              <button type="button" className="fleet-register-link" onClick={() => onNavigate('mounts')}>All {mounts.length} mounts ↗</button>
            </div>
          ) : null}
        </OverviewPanel>

        <OverviewPanel id="database" kicker="PostgreSQL" title="Database" meta={serverVersion ? serverVersion.split(' ').slice(0, 2).join(' ') : undefined}>
          <div className="system-overview-metrics">
            <div className="system-overview-metric">
              <span>Total size</span>
              <strong>{formatBytes(totalDatabaseBytes)}</strong>
              <small>{databases.length} {databases.length === 1 ? 'database' : 'databases'}</small>
            </div>
            <div className="system-overview-metric">
              <span>Most bloat</span>
              <strong className={worstBloat && databaseNeedsMaintenance(worstBloat) ? 'is-warning' : undefined}>{worstBloat ? `${worstBloat.bloat_percent}%` : '—'}</strong>
              <small>{worstBloat ? worstBloat.site : 'No databases'}</small>
            </div>
            <div className="system-overview-metric">
              <span>Oldest vacuum</span>
              <strong>{stalest ? lastRun(stalest.last_vacuum, now) : '—'}</strong>
              <small>{stalest ? `${stalest.site} · analyzed ${lastRun(stalest.last_analyze, now)}` : 'No databases'}</small>
            </div>
          </div>
          {running.length > 0 ? (
            <ul className="system-overview-operations">
              {running.map((operation) => (
                <li key={operation.id}>
                  <StateBadge state="running" label={`${operation.operation_type} · ${operation.site}`} />
                  <span>
                    {operation.current_table ?? operation.table_name ?? 'all tables'}
                    {typeof operation.progress_percent === 'number' ? ` · ${operation.progress_percent.toFixed(1)}%` : ''}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <button type="button" className="fleet-register-link system-overview-footer-link" onClick={() => onNavigate('database')}>Inspect tables and maintenance ↗</button>
        </OverviewPanel>
      </div>
    </div>
  );
}
