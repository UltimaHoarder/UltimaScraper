import {
  memo,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import { connectionScopedKey, getWebSocketBaseUrl } from '../../api/http';
import { getActiveTasks, getHealth, getJobs, getQueueStats } from '../../api/jobs';
import { listProxies } from '../../api/network';
import { getBackendStatus } from '../../api/system';
import type { Job } from '../../api/types/jobs';
import type { NetworkProxy } from '../../api/types/network';
import type { WorkerInfo } from '../../api/types/system';
import { useWebSocket, type WebSocketEvent } from '../../hooks/useWebSocket';
import {
  buildActiveTaskState,
  buildJobCompletionSamples,
  formatBytesPerSecond,
  type ActiveTaskState,
  type JobCompletionSample,
} from './lib/dashboardUtils';
import { chartPath } from './lib/dashboardChartUtils';
import { formatNumber, getFormatLocale, t, useI18n } from '../../i18n/i18n';
import { jobStatusLabel, workerStatusLabel } from '../../i18n/statusLabels';
import './SystemPulseDashboard.css';

const JobDetailsModal = lazy(() =>
  import('../jobs/components/JobDetailsModal').then((module) => ({
    default: module.JobDetailsModal,
  })),
);

type PulseRange = '15 min' | '1 hour' | '24 hours';
type PulseTone = 'accent' | 'info' | 'warning' | 'danger' | 'neutral';
type PulseSeverity = 'critical' | 'warning' | 'info' | 'success';

interface PulseSample {
  timestamp: number;
  activeJobs: number;
  queuedJobs: number;
  itemRate: number;
  successRate: number;
  workerLoad: number;
  writeRate: number;
}

interface PulseEvent {
  id: string;
  timestamp: number;
  severity: PulseSeverity;
  source: string;
  title: string;
  detail: string;
}

interface ProxyRegion {
  name: string;
  routes: number;
  assignments: number;
  capacity: number;
}

interface PulseMetric {
  label: string;
  value: string;
  detail: string;
  tone: PulseTone;
  samples: number[];
}

const RANGE_OPTIONS: PulseRange[] = ['15 min', '1 hour', '24 hours'];
const RANGE_DURATION: Record<PulseRange, number> = {
  '15 min': 15 * 60 * 1000,
  '1 hour': 60 * 60 * 1000,
  '24 hours': 24 * 60 * 60 * 1000,
};
const RANGE_LABEL_KEYS = { '15 min': 'dashboard.ranges.m15', '1 hour': 'dashboard.ranges.h1', '24 hours': 'dashboard.ranges.h24' } as const;
const SAVED_RANGE_KEY = 'usr_system_pulse_range';
const HISTORY_RETENTION_MS = RANGE_DURATION['24 hours'];
const HISTORY_STORAGE_KEY = 'usr_system_pulse_samples';
const SAMPLE_BUCKET_MS = 15 * 1000;
const MAX_STORED_SAMPLES = Math.ceil(HISTORY_RETENTION_MS / SAMPLE_BUCKET_MS) + 1;
const MAX_RENDER_SAMPLES = 360;

function clamp(value: number, minimum = 0, maximum = 100): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function isPulseSample(value: unknown): value is PulseSample {
  if (!value || typeof value !== 'object') return false;
  const sample = value as Partial<PulseSample>;
  return (
    Number.isFinite(sample.timestamp) &&
    Number.isFinite(sample.activeJobs) &&
    Number.isFinite(sample.queuedJobs) &&
    Number.isFinite(sample.itemRate) &&
    Number.isFinite(sample.successRate) &&
    Number.isFinite(sample.workerLoad) &&
    Number.isFinite(sample.writeRate)
  );
}

function readStoredSamples(): PulseSample[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(connectionScopedKey(HISTORY_STORAGE_KEY));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - HISTORY_RETENTION_MS;
    return parsed
      .filter(isPulseSample)
      .filter((sample) => sample.timestamp >= cutoff)
      .sort((left, right) => left.timestamp - right.timestamp)
      .slice(-MAX_STORED_SAMPLES);
  } catch {
    return [];
  }
}

function mergePulseSample(previous: PulseSample[], sample: PulseSample): PulseSample[] {
  const cutoff = sample.timestamp - HISTORY_RETENTION_MS;
  const retained = previous.filter((candidate) => candidate.timestamp >= cutoff);
  const bucketTimestamp = Math.floor(sample.timestamp / SAMPLE_BUCKET_MS) * SAMPLE_BUCKET_MS;
  const existingIndex = retained.findIndex(
    (candidate) => candidate.timestamp === bucketTimestamp,
  );

  if (existingIndex >= 0) {
    const existing = retained[existingIndex];
    retained[existingIndex] = {
      ...sample,
      timestamp: bucketTimestamp,
      // Preserve short-lived bursts between dashboard polls.
      itemRate: Math.max(existing.itemRate, sample.itemRate),
      writeRate: Math.max(existing.writeRate, sample.writeRate),
    };
  } else {
    retained.push({ ...sample, timestamp: bucketTimestamp });
  }

  return retained
    .sort((left, right) => left.timestamp - right.timestamp)
    .slice(-MAX_STORED_SAMPLES);
}

function downsamplePulseSamples(
  source: PulseSample[],
  maximum = MAX_RENDER_SAMPLES,
): PulseSample[] {
  if (source.length <= maximum) return source;

  return Array.from({ length: maximum }, (_, index) => {
    const start = Math.floor((index * source.length) / maximum);
    const end = Math.max(start + 1, Math.floor(((index + 1) * source.length) / maximum));
    const bucket = source.slice(start, end);
    const latest = bucket.at(-1) ?? source[start];
    return {
      ...latest,
      // Preserve short-lived rate/error peaks when reducing a long history.
      itemRate: Math.max(...bucket.map((sample) => sample.itemRate)),
      successRate: Math.min(...bucket.map((sample) => sample.successRate)),
      writeRate: Math.max(...bucket.map((sample) => sample.writeRate)),
    };
  });
}

function throughputAxisBounds(values: number[]): { minimum: number; maximum: number } {
  const finiteValues = values.filter((value) => Number.isFinite(value));
  if (finiteValues.length === 0) return { minimum: 0, maximum: 1 };

  const dataMinimum = Math.min(...finiteValues);
  const dataMaximum = Math.max(...finiteValues);
  const spread = Math.max(dataMaximum - dataMinimum, 1);
  const includesIdlePeriod = dataMinimum <= 0 || dataMinimum <= dataMaximum * 0.2;
  const minimum = includesIdlePeriod
    ? 0
    : Math.max(0, dataMinimum - spread * 0.1);
  const maximum = Math.max(minimum + 1, dataMaximum + spread * 0.1);
  return { minimum, maximum };
}

function readSavedRange(): PulseRange {
  if (typeof window === 'undefined') return '1 hour';
  try {
    const value = window.localStorage.getItem(SAVED_RANGE_KEY);
    return RANGE_OPTIONS.includes(value as PulseRange) ? (value as PulseRange) : '1 hour';
  } catch {
    return '1 hour';
  }
}

function jobProgress(job: Job): number {
  if (job.task_count <= 0) return job.status === 'completed' ? 100 : 0;
  return clamp(((job.completed_tasks + job.failed_tasks) / job.task_count) * 100);
}


function formatCompactRate(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}k`;
  if (value >= 100) return value.toFixed(0);
  if (value >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value >= 99.95) return '100%';
  return `${value.toFixed(value >= 10 ? 1 : 2)}%`;
}

function formatClock(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '—';
  return new Intl.DateTimeFormat(getFormatLocale(), {
    hour: '2-digit',
    minute: '2-digit',
  }).format(timestamp);
}

function miniTrendPoints(values: number[]): string {
  const series = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0];
  const minimum = Math.min(...series);
  const maximum = Math.max(...series);
  const span = maximum - minimum;
  return series
    .map((value, index) => {
      const x = (index / Math.max(series.length - 1, 1)) * 120;
      const normalized = span > 0 ? (value - minimum) / span : 0.5;
      const y = 28 - normalized * 22;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function humanizeEventName(value: string): string {
  return value
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function eventString(event: WebSocketEvent, key: string): string | null {
  const value = event[key];
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function eventSeverity(eventName: string, level: string | null): PulseSeverity {
  const normalized = `${eventName} ${level ?? ''}`.toLowerCase();
  if (/critical|fatal|error|failed|failure|cancelled/.test(normalized)) return 'critical';
  if (/warn|degraded|retry|timeout|transition/.test(normalized)) return 'warning';
  if (/complete|completed|success|ready|connected/.test(normalized)) return 'success';
  return 'info';
}

function mapWebSocketEvent(event: WebSocketEvent): PulseEvent | null {
  const eventName = eventString(event, 'event') ?? eventString(event, 'type');
  if (!eventName || eventName === 'pong' || eventName === 'ack') return null;

  const timestampText = eventString(event, 'timestamp');
  const parsedTimestamp = timestampText ? Date.parse(timestampText) : Number.NaN;
  const timestamp = Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now();
  const level = eventString(event, 'level');
  const source =
    eventString(event, 'source') ??
    eventString(event, 'worker_id') ??
    eventString(event, 'job_id') ??
    eventString(event, 'category') ??
    'system';

  if (eventName === 'log') {
    const message = eventString(event, 'message');
    if (!message) return null;
    const category = eventString(event, 'category') ?? 'system';
    const origin = eventString(event, 'function') ?? eventString(event, 'module');
    return {
      id: `${timestamp}:${source}:${message}`,
      timestamp,
      severity: eventSeverity(eventName, level),
      source,
      title: message,
      detail: origin ? `${category} · ${origin}` : category,
    };
  }

  const message = eventString(event, 'message');
  const taskType = eventString(event, 'task_type');
  const username = eventString(event, 'username');
  const detail = [message, taskType && humanizeEventName(taskType), username && `@${username}`]
    .filter(Boolean)
    .join(' · ');
  return {
    id: `${timestamp}:${source}:${eventName}:${detail}`,
    timestamp,
    severity: eventSeverity(eventName, level),
    source,
    title: humanizeEventName(eventName),
    detail: detail || t('dashboard.events.liveEvent'),
  };
}

function proxyRegionName(proxy: NetworkProxy): string {
  const location = proxy.geolocation;
  if (location?.country && location.region) return `${location.country} · ${location.region}`;
  // An empty name is shown as "Unresolved region" in the current language.
  return location?.country ?? location?.continent ?? '';
}

function groupProxyRegions(proxies: NetworkProxy[]): ProxyRegion[] {
  const regions = new Map<string, ProxyRegion>();
  for (const proxy of proxies) {
    const name = proxyRegionName(proxy);
    const region = regions.get(name) ?? {
      name,
      routes: 0,
      assignments: 0,
      capacity: 0,
    };
    region.routes += 1;
    region.assignments += proxy.assigned_auths.length;
    region.capacity += Math.max(0, proxy.max_connections);
    regions.set(name, region);
  }
  return [...regions.values()].sort(
    (left, right) => right.capacity - left.capacity || right.routes - left.routes,
  );
}

function SectionHeading({
  eyebrow,
  title,
  aside,
}: {
  eyebrow: string;
  title: string;
  aside?: ReactNode;
}) {
  return (
    <header className="system-pulse__section-heading">
      <div>
        <span>{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      {aside}
    </header>
  );
}

const MiniTrend = memo(function MiniTrend({
  values,
  tone,
}: {
  values: number[];
  tone: PulseTone;
}) {
  const points = miniTrendPoints(values);
  return (
    <svg
      className={`system-pulse__mini-trend is-${tone}`}
      viewBox="0 0 120 32"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`system-pulse-trend-${tone}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity=".24" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon
        points={`0,32 ${points} 120,32`}
        fill={`url(#system-pulse-trend-${tone})`}
      />
      <polyline points={points} fill="none" vectorEffect="non-scaling-stroke" />
    </svg>
  );
});

function StatusPill({ tone, children, title }: { tone: PulseTone; children: ReactNode; title?: string }) {
  return <span className={`system-pulse__status is-${tone}`} title={title}>{children}</span>;
}

function EmptyState({ children }: { children: ReactNode }) {
  return <p className="system-pulse__empty">{children}</p>;
}

function WorkerRow({ worker }: { worker: WorkerInfo }) {
  const { t } = useI18n();
  const statusValue = worker.status === 'busy' ? 100 : 0;
  return (
    <Link to="/system" className="system-pulse__worker-row">
      <span>
        <b>{worker.worker_id}</b>
        <small>{worker.current_job ?? t('dashboard.workers.noActiveJob')}</small>
      </span>
      <div>
        <i aria-hidden="true">
          <em
            className={`is-${worker.status}`}
            style={{ width: `${statusValue}%` } as CSSProperties}
          />
        </i>
        <small>{workerStatusLabel(t, worker.status)}</small>
      </div>
      <strong>
        {formatNumber(worker.jobs_completed)}
        <small>{t('dashboard.workers.done')}</small>
      </strong>
    </Link>
  );
}

export interface DashboardPipelineProps {
  backendId?: string;
  workers?: number;
  activeWorkers?: number;
  routes?: number;
  distributed?: boolean;
  redisConnected?: boolean;
  /** Aggregate items/s and failure share (0..1), for the system schematic's flows. */
  itemsPerSec?: number;
  failureRate?: number;
}

/** Theme-supplied parts that switch the dashboard to its Atlas presentation. */
export interface AtlasDashboardParts {
  Overview: ComponentType;
  Pipeline: ComponentType<DashboardPipelineProps>;
  WorkerArray: ComponentType<{ workers: WorkerInfo[] }>;
}

export function SystemPulseDashboard({ atlasParts }: { atlasParts?: AtlasDashboardParts }) {
  const atlas = atlasParts !== undefined;
  // Shadows the module `t`: this one changes with the language, so memos recompute.
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const [range, setRange] = useState<PulseRange>(readSavedRange);
  const [now, setNow] = useState(() => Date.now());
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [eventsPaused, setEventsPaused] = useState(false);
  const [events, setEvents] = useState<PulseEvent[]>([]);
  const [samples, setSamples] = useState<PulseSample[]>(readStoredSamples);
  const [mpsCompletionSamples, setMpsCompletionSamples] = useState<
    Record<string, JobCompletionSample>
  >({});
  const [activeTaskState, setActiveTaskState] = useState<ActiveTaskState>({
    activeTasks: [],
    stageSpeedSamples: {},
  });
  const eventsPausedRef = useRef(false);
  const refreshTimerRef = useRef<number | null>(null);
  const pendingRefreshesRef = useRef<Set<string>>(new Set());
  const persistedHistorySignatureRef = useRef<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selectedJob) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        setSelectedJob(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedJob]);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
    };
  }, []);

  const scheduleRefresh = useCallback(
    (...keys: string[]) => {
      for (const key of keys) pendingRefreshesRef.current.add(key);
      if (refreshTimerRef.current) return;
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        const pendingKeys = [...pendingRefreshesRef.current];
        pendingRefreshesRef.current.clear();
        for (const key of pendingKeys) {
          void queryClient.invalidateQueries({ queryKey: [key] });
        }
      }, 500);
    },
    [queryClient],
  );

  const handleWebSocketMessage = useCallback(
    (event: WebSocketEvent) => {
      const eventName = eventString(event, 'event') ?? eventString(event, 'type') ?? '';
      if (/progress/.test(eventName)) {
        scheduleRefresh('pulse-active-tasks');
      } else if (/job|task|worker|queue|settings/.test(eventName)) {
        scheduleRefresh(
          'pulse-active-tasks',
          'pulse-jobs',
          'pulse-queue-stats',
          'pulse-backend-status',
        );
      }

      if (eventsPausedRef.current) return;
      const mapped = mapWebSocketEvent(event);
      if (!mapped) return;
      setEvents((previous) => {
        if (previous.some((candidate) => candidate.id === mapped.id)) return previous;
        return [mapped, ...previous].slice(0, 40);
      });
    },
    [scheduleRefresh],
  );

  const { isConnected: wsConnected } = useWebSocket({
    url: `${getWebSocketBaseUrl()}/ws/events`,
    topics: ['jobs', 'system'],
    onMessage: handleWebSocketMessage,
  });

  const queueQuery = useQuery({
    queryKey: ['pulse-queue-stats'],
    queryFn: getQueueStats,
    refetchInterval: 10000,
    retry: 0,
  });
  const healthQuery = useQuery({
    queryKey: ['pulse-health'],
    queryFn: getHealth,
    refetchInterval: 15000,
    retry: 0,
  });
  const backendQuery = useQuery({
    queryKey: ['pulse-backend-status'],
    queryFn: getBackendStatus,
    refetchInterval: 5000,
    retry: 0,
  });
  const jobsQuery = useQuery({
    queryKey: ['pulse-jobs'],
    queryFn: () => getJobs(undefined, 1, 200, undefined, false),
    refetchInterval: wsConnected ? 6000 : 4000,
    refetchIntervalInBackground: true,
    retry: 0,
  });

  const allJobs = useMemo(() => jobsQuery.data?.jobs ?? [], [jobsQuery.data?.jobs]);
  const mpsJobs = useMemo(
    () => allJobs.filter((job) => job.created_by === 'webui_mps'),
    [allJobs],
  );
  const mpsJobIds = useMemo(() => new Set(mpsJobs.map((job) => job.job_id)), [mpsJobs]);

  useEffect(() => {
    if (jobsQuery.dataUpdatedAt <= 0) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setMpsCompletionSamples((previous) =>
        buildJobCompletionSamples(mpsJobs, jobsQuery.dataUpdatedAt, previous),
      );
    });
    return () => {
      active = false;
    };
  }, [mpsJobs, jobsQuery.dataUpdatedAt]);

  const persistedActiveJobs = useMemo(
    () =>
      allJobs
        .filter((job) => job.status === 'running' || job.status === 'pending')
        .filter((job) => {
          const id = job.job_id.toLowerCase();
          return id !== 'api' && !id.startsWith('api-') && !id.startsWith('test-');
        })
        .sort((left, right) => {
          if (left.status === 'running' && right.status !== 'running') return -1;
          if (right.status === 'running' && left.status !== 'running') return 1;
          return Date.parse(right.created_at) - Date.parse(left.created_at);
        }),
    [allJobs],
  );
  const heavyQueue = (queueQuery.data?.redis_queue_size ?? 0) >= 50000;
  const activeTasksQuery = useQuery({
    queryKey: ['pulse-active-tasks', heavyQueue],
    queryFn: () => getActiveTasks(heavyQueue ? 60 : 120, heavyQueue ? 120 : 250),
    refetchInterval: persistedActiveJobs.length > 0 ? (wsConnected ? 4000 : 2500) : 10000,
    refetchIntervalInBackground: true,
    retry: 0,
  });
  const proxiesQuery = useQuery({
    queryKey: ['pulse-proxies'],
    queryFn: listProxies,
    refetchInterval: 60000,
    retry: 0,
  });

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setActiveTaskState((previous) =>
        buildActiveTaskState(
          activeTasksQuery.data?.tasks ?? [],
          activeTasksQuery.dataUpdatedAt,
          previous.stageSpeedSamples,
        ),
      );
    });
    return () => {
      active = false;
    };
  }, [activeTasksQuery.data?.tasks, activeTasksQuery.dataUpdatedAt]);

  const activeTasks = activeTaskState.activeTasks;
  const activeTaskSnapshotTimestamp = activeTasksQuery.dataUpdatedAt || now;
  const activeJobs = useMemo(() => {
    const knownJobIds = new Set(allJobs.map((job) => job.job_id));
    const virtualJobs = new Map<string, Job>();

    for (const task of activeTasks) {
      if (knownJobIds.has(task.job_id)) continue;
      const jobId = task.job_id.toLowerCase();
      if (jobId === 'api' || jobId.startsWith('api-') || jobId.startsWith('test-')) {
        continue;
      }

      const status = (task.job_status ?? task.status).toLowerCase();
      if (status !== 'running' && status !== 'pending') continue;
      const hintedTaskCount =
        typeof task.job_total_tasks === 'number' && task.job_total_tasks > 0
          ? task.job_total_tasks
          : null;
      const existing = virtualJobs.get(task.job_id);
      if (existing) {
        existing.status =
          existing.status === 'running' || status === 'running' ? 'running' : 'pending';
        existing.task_count = hintedTaskCount
          ? Math.max(existing.task_count, hintedTaskCount)
          : existing.task_count + 1;
        if (task.status.toLowerCase() === 'completed') existing.completed_tasks += 1;
        if (task.status.toLowerCase() === 'failed') existing.failed_tasks += 1;
        continue;
      }

      virtualJobs.set(task.job_id, {
        job_id: task.job_id,
        job_name: task.job_name || task.job_id,
        status: status === 'running' ? 'running' : 'pending',
        created_at:
          task.started_at ??
          new Date(activeTaskSnapshotTimestamp).toISOString(),
        updated_at: null,
        task_count: hintedTaskCount ?? 1,
        completed_tasks: task.status.toLowerCase() === 'completed' ? 1 : 0,
        failed_tasks: task.status.toLowerCase() === 'failed' ? 1 : 0,
        tasks: [],
      });
    }

    return [...persistedActiveJobs, ...virtualJobs.values()].sort((left, right) => {
      if (left.status === 'running' && right.status !== 'running') return -1;
      if (right.status === 'running' && left.status !== 'running') return 1;
      return Date.parse(right.created_at) - Date.parse(left.created_at);
    });
  }, [activeTaskSnapshotTimestamp, activeTasks, allJobs, persistedActiveJobs]);
  const runningJobCount = activeJobs.filter((job) => job.status === 'running').length;
  const runningTasks = activeTasks.filter((task) => task.status === 'running').length;
  // Each MPS completion represents one profile check, including not-found
  // profiles. Active-task polling can miss the entire lifetime of that check.
  const itemRate = mpsJobs.reduce(
    (total, job) => total + (mpsCompletionSamples[job.job_id]?.rate ?? 0),
    0,
  ) + activeTasks.reduce(
    (total, task) => total + (mpsJobIds.has(task.job_id) ? 0 : finiteNumber(task.speed)),
    0,
  );
  const completedTasks = allJobs.reduce(
    (total, job) => total + Math.max(0, finiteNumber(job.completed_tasks)),
    0,
  );
  const failedTasks = allJobs.reduce(
    (total, job) => total + Math.max(0, finiteNumber(job.failed_tasks)),
    0,
  );
  const terminalTasks = completedTasks + failedTasks;
  const successRate = terminalTasks > 0 ? (completedTasks / terminalTasks) * 100 : 100;
  const workerCount = backendQuery.data?.worker_count ?? 0;
  const activeWorkers = backendQuery.data?.active_workers ?? 0;
  const workerLoad = workerCount > 0 ? clamp((activeWorkers / workerCount) * 100) : 0;
  const writeRate = (() => {
    const disks = backendQuery.data?.system_stats?.disks ?? [];
    const seenDevices = new Set<string>();
    return disks.reduce((total, disk) => {
      if (seenDevices.has(disk.device)) return total;
      seenDevices.add(disk.device);
      return total + Math.max(0, finiteNumber(disk.write_bytes_per_sec));
    }, 0);
  })();
  const queuedJobs =
    backendQuery.data?.pending_jobs ?? allJobs.filter((job) => job.status === 'pending').length;
  const sampleTimestamp = Math.max(
    queueQuery.dataUpdatedAt,
    backendQuery.dataUpdatedAt,
    jobsQuery.dataUpdatedAt,
    activeTasksQuery.dataUpdatedAt,
  );

  useEffect(() => {
    if (sampleTimestamp <= 0) return;
    const sample: PulseSample = {
      timestamp: sampleTimestamp,
      activeJobs: runningJobCount,
      queuedJobs,
      itemRate,
      successRate,
      workerLoad,
      writeRate,
    };
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setSamples((previous) => {
        return mergePulseSample(previous, sample);
      });
    });
    return () => {
      active = false;
    };
  }, [
    runningJobCount,
    itemRate,
    queuedJobs,
    sampleTimestamp,
    successRate,
    workerLoad,
    writeRate,
  ]);

  useEffect(() => {
    const newestTimestamp = samples.at(-1)?.timestamp ?? 0;
    const signature = `${samples.length}:${newestTimestamp}`;
    if (persistedHistorySignatureRef.current === signature) return;
    persistedHistorySignatureRef.current = signature;
    try {
      window.localStorage.setItem(connectionScopedKey(HISTORY_STORAGE_KEY), JSON.stringify(samples));
    } catch {
      // Historical telemetry is best-effort and must not affect the dashboard.
    }
  }, [samples]);

  const effectiveSelectedJobId =
    selectedJob && activeJobs.some((job) => job.job_id === selectedJob.job_id)
      ? selectedJob.job_id
      : activeJobs[0]?.job_id ?? null;
  const selectedJobDetails = selectedJob
    ? allJobs.find((job) => job.job_id === selectedJob.job_id)
      ?? activeJobs.find((job) => job.job_id === selectedJob.job_id)
      ?? selectedJob
    : null;

  const historyNow = Math.floor(now / SAMPLE_BUCKET_MS) * SAMPLE_BUCKET_MS;
  const rangeSamples = useMemo(() => {
    const cutoff = historyNow - RANGE_DURATION[range];
    return samples.filter((sample) => sample.timestamp >= cutoff);
  }, [historyNow, range, samples]);
  const visibleRangeSamples = useMemo(
    () => downsamplePulseSamples(rangeSamples),
    [rangeSamples],
  );
  const activeQueueType = queueQuery.data?.active_queue_type;
  const hasSystemStats = Boolean(backendQuery.data?.system_stats);
  const hasJobs = Boolean(jobsQuery.data || activeTasksQuery.data);
  const hasRateSources = Boolean(jobsQuery.data && activeTasksQuery.data);

  const metrics = useMemo<PulseMetric[]>(() => [
    {
      label: t('dashboard.metrics.activeJobs'),
      value: atlas && !hasJobs ? '--' : `${runningJobCount}`,
      detail: t('dashboard.metrics.tasks', { count: runningTasks }),
      tone: runningJobCount > 0 ? 'info' : 'neutral',
      samples: visibleRangeSamples.map((sample) => sample.activeJobs),
    },
    {
      label: t('dashboard.metrics.queuedJobs'),
      value: atlas && !backendQuery.data && !jobsQuery.data ? '--' : `${queuedJobs}`,
      detail: activeQueueType || t('dashboard.metrics.pending'),
      tone: queuedJobs > 0 ? 'warning' : 'accent',
      samples: visibleRangeSamples.map((sample) => sample.queuedJobs),
    },
    {
      label: t('dashboard.metrics.itemsPerSec'),
      value: atlas && !hasRateSources ? '--' : formatCompactRate(itemRate),
      detail: t('dashboard.metrics.aggregate'),
      tone: 'accent',
      samples: visibleRangeSamples.map((sample) => sample.itemRate),
    },
    {
      label: t('dashboard.metrics.successRate'),
      value: atlas && !jobsQuery.data ? '--' : formatPercent(successRate),
      detail: t('dashboard.metrics.failed', { count: failedTasks }),
      tone: successRate < 95 ? 'danger' : successRate < 99 ? 'warning' : 'accent',
      samples: visibleRangeSamples.map((sample) => sample.successRate),
    },
    {
      label: t('dashboard.metrics.workerLoad'),
      value: workerCount > 0 ? formatPercent(workerLoad) : '—',
      detail: t('dashboard.metrics.busyOf', { busy: activeWorkers, total: workerCount }),
      tone: workerCount === 0 ? 'warning' : workerLoad >= 90 ? 'warning' : 'info',
      samples: visibleRangeSamples.map((sample) => sample.workerLoad),
    },
    {
      label: t('dashboard.metrics.writeThroughput'),
      value: hasSystemStats ? formatBytesPerSecond(writeRate) : '—',
      detail: hasSystemStats ? t('dashboard.metrics.diskIo') : t('dashboard.metrics.pending'),
      tone: hasSystemStats ? 'accent' : 'neutral',
      samples: visibleRangeSamples.map((sample) => sample.writeRate),
    },
  ], [
    atlas,
    t,
    hasJobs,
    hasRateSources,
    backendQuery.data,
    jobsQuery.data,
    activeQueueType,
    activeWorkers,
    failedTasks,
    hasSystemStats,
    itemRate,
    queuedJobs,
    runningJobCount,
    runningTasks,
    successRate,
    visibleRangeSamples,
    workerCount,
    workerLoad,
    writeRate,
  ]);

  const proxyRegions = useMemo(
    () => groupProxyRegions(proxiesQuery.data ?? []),
    [proxiesQuery.data],
  );
  const totalProxyCapacity = proxyRegions.reduce((total, region) => total + region.capacity, 0);
  const totalProxyAssignments = proxyRegions.reduce(
    (total, region) => total + region.assignments,
    0,
  );

  const derivedJobEvents = useMemo<PulseEvent[]>(
    () =>
      [...allJobs]
        .sort((left, right) => {
          const leftTime = Date.parse(left.updated_at ?? left.created_at);
          const rightTime = Date.parse(right.updated_at ?? right.created_at);
          return rightTime - leftTime;
        })
        .slice(0, 8)
        .map((job) => {
          const timestamp = Date.parse(job.updated_at ?? job.created_at);
          const severity: PulseSeverity =
            job.status === 'failed' || job.status === 'cancelled'
              ? 'critical'
              : job.status === 'completed'
                ? 'success'
                : job.status === 'pending'
                  ? 'warning'
                  : 'info';
          return {
            id: `job:${job.job_id}:${job.status}:${timestamp}`,
            timestamp: Number.isFinite(timestamp) ? timestamp : 0,
            severity,
            source: job.job_id,
            title: t('dashboard.events.jobTitle', { name: job.job_name || job.job_id, status: jobStatusLabel(t, job.status) }),
            detail: t('dashboard.events.jobDetail', {
              completed: job.completed_tasks,
              failed: job.failed_tasks,
              total: job.task_count,
            }),
          };
        }),
    [allJobs, t],
  );
  const visibleEvents = useMemo(
    () => [...events, ...derivedJobEvents].sort((a, b) => b.timestamp - a.timestamp).slice(0, 4),
    [derivedJobEvents, events],
  );

  const attentionSignals = useMemo(() => {
    const signals: string[] = [];
    if (queueQuery.data?.transitioning) signals.push(t('dashboard.signals.queueTransition'));
    if (
      backendQuery.data?.distributed_mode &&
      backendQuery.data.redis_connected === false
    ) {
      signals.push(t('dashboard.signals.redisDisconnected'));
    }
    if (runningJobCount > 0 && backendQuery.data && workerCount === 0) {
      signals.push(t('dashboard.signals.noWorkers'));
    }
    if (healthQuery.data && !['healthy', 'ok'].includes(healthQuery.data.status.toLowerCase())) {
      signals.push(t('dashboard.signals.backendStatus', { status: healthQuery.data.status }));
    }
    const failedJobs = allJobs.filter((job) => job.status === 'failed').length;
    if (failedJobs > 0) {
      signals.push(t('dashboard.signals.failedJobs', { count: failedJobs }));
    }
    if (queueQuery.isError || backendQuery.isError || jobsQuery.isError) {
      signals.push(t('dashboard.signals.dashboardUnavailable'));
    }
    if (atlas && (healthQuery.isError || activeTasksQuery.isError || proxiesQuery.isError)) {
      signals.push(t('dashboard.signals.telemetryUnavailable'));
    }
    return signals;
  }, [
    atlas,
    t,
    healthQuery.isError,
    activeTasksQuery.isError,
    proxiesQuery.isError,
    runningJobCount,
    allJobs,
    backendQuery.data,
    backendQuery.isError,
    healthQuery.data,
    jobsQuery.isError,
    queueQuery.data?.transitioning,
    queueQuery.isError,
    workerCount,
  ]);

  const latestUpdate = Math.max(
    queueQuery.dataUpdatedAt,
    healthQuery.dataUpdatedAt,
    backendQuery.dataUpdatedAt,
    jobsQuery.dataUpdatedAt,
    activeTasksQuery.dataUpdatedAt,
    proxiesQuery.dataUpdatedAt,
  );
  const updateAgeSeconds = latestUpdate > 0 ? Math.max(0, Math.floor((now - latestUpdate) / 1000)) : null;
  const chartNow = historyNow;
  const throughputValues = rangeSamples.map((sample) => sample.itemRate);
  const throughputAxis = throughputAxisBounds(throughputValues);
  const chartStart = chartNow - RANGE_DURATION[range];
  const throughputLine = chartPath(
    visibleRangeSamples.map((sample) => ({ timestamp: sample.timestamp, value: sample.itemRate })),
    640,
    180,
    throughputAxis.maximum,
    chartStart,
    chartNow,
    throughputAxis.minimum,
  );
  const errorLine = chartPath(
    visibleRangeSamples.map((sample) => ({
      timestamp: sample.timestamp,
      value: Math.max(0, 100 - sample.successRate),
    })),
    640,
    180,
    100,
    chartStart,
    chartNow,
  );
  const chartLabels = Array.from({ length: 5 }, (_, index) => {
    const timestamp = now - RANGE_DURATION[range] + (RANGE_DURATION[range] * index) / 4;
    return new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(timestamp);
  });
  const systemCpu = backendQuery.data?.system_stats?.cpu_percent;
  const systemMemory = backendQuery.data?.system_stats?.memory_percent;

  // The chosen range is remembered as soon as it is picked.
  const chooseRange = (option: PulseRange) => {
    setRange(option);
    try {
      window.localStorage.setItem(SAVED_RANGE_KEY, option);
    } catch {
      // Storage can be unavailable (private mode); the range still applies for this visit.
    }
  };

  const toggleEvents = () => {
    setEventsPaused((previous) => {
      const next = !previous;
      eventsPausedRef.current = next;
      return next;
    });
  };

  return (
    <section
      className={`system-pulse${atlas ? ' atlas-dashboard' : ''}`}
      data-pulse-range={range}
      aria-labelledby="system-pulse-title"
    >
      {atlasParts && <atlasParts.Overview />}
      <header className="system-pulse__topbar">
        <div className="system-pulse__title">
          <span>{atlas ? t('dashboard.pulse.eyebrowAtlas') : t('dashboard.pulse.eyebrow')}</span>
          {atlas ? <h2 id="system-pulse-title">{t('dashboard.pulse.titleAtlas')}</h2> : <h1 id="system-pulse-title">{t('dashboard.pulse.title')}</h1>}
          <small>
            {wsConnected ? t('dashboard.pulse.liveStream') : t('dashboard.pulse.polling')} ·{' '}
            {updateAgeSeconds == null ? t('dashboard.pulse.waiting') : t('dashboard.pulse.updated', { seconds: updateAgeSeconds })}
          </small>
        </div>
        <div className="system-pulse__ranges" role="group" aria-label={t('dashboard.pulse.rangeLabel')}>
          {RANGE_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              className={range === option ? 'is-active' : ''}
              aria-pressed={range === option}
              onClick={() => chooseRange(option)}
            >
              {t(RANGE_LABEL_KEYS[option])}
            </button>
          ))}
        </div>
        <div className="system-pulse__topbar-actions">
          <StatusPill
            tone={attentionSignals.length > 0 ? 'warning' : atlas && !healthQuery.data ? 'neutral' : 'accent'}
            title={attentionSignals.join(' / ') || undefined}
          >
            {attentionSignals.length > 0
              ? t('dashboard.pulse.alerts', { count: attentionSignals.length })
              : atlas && !healthQuery.data ? t('dashboard.pulse.awaitingHealth') : t('dashboard.pulse.nominal')}
          </StatusPill>
        </div>
      </header>

      {atlas && attentionSignals.length > 0 && <aside className="atlas-incidents" aria-label={t('dashboard.pulse.attentionLabel')}>
        <strong>{t('dashboard.pulse.attention')}</strong><span>{attentionSignals.join(' / ')}</span><Link to="/logs">{t('dashboard.pulse.systemRecord')}</Link>
      </aside>}

      <section className="system-pulse__kpis" aria-label={t('dashboard.pulse.kpisLabel')}>
        {metrics.map((metric) => (
          <article key={metric.label} className={`is-${metric.tone}`}>
            <header>
              <span>{metric.label}</span>
              <b>{metric.detail}</b>
            </header>
            <strong>{metric.value}</strong>
            <MiniTrend values={metric.samples} tone={metric.tone} />
          </article>
        ))}
      </section>

      <div className="system-pulse__grid">
        <section className="system-pulse__panel system-pulse__throughput">
          <SectionHeading
            eyebrow={t('dashboard.throughput.eyebrow', { range: t(RANGE_LABEL_KEYS[range]) })}
            title={t('dashboard.throughput.title')}
            aside={
              <div className="system-pulse__legend" aria-label={t('dashboard.throughput.legend')}>
                <span className="is-primary">{t('dashboard.throughput.itemsPerSecond')}</span>
                <span className="is-error">{t('dashboard.throughput.failurePercent')}</span>
              </div>
            }
          />
          <div className="system-pulse__chart-wrap">
            <div className="system-pulse__chart-axis" aria-hidden="true">
              <span>{formatCompactRate(throughputAxis.maximum)}</span>
              <span>{formatCompactRate(throughputAxis.minimum + (throughputAxis.maximum - throughputAxis.minimum) * 0.66)}</span>
              <span>{formatCompactRate(throughputAxis.minimum + (throughputAxis.maximum - throughputAxis.minimum) * 0.33)}</span>
              <span>{formatCompactRate(throughputAxis.minimum)}</span>
            </div>
            <div className="system-pulse__chart-canvas">
              <svg
                className="system-pulse__chart"
                viewBox="0 0 640 180"
                preserveAspectRatio="none"
                role="img"
                aria-label={t('dashboard.throughput.chartLabel', { range: t(RANGE_LABEL_KEYS[range]) })}
              >
                <defs>
                  <linearGradient id="system-pulse-area" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0" stopColor={atlas ? '#24aac3' : '#67e6b1'} stopOpacity=".27" />
                    <stop offset="1" stopColor={atlas ? '#24aac3' : '#67e6b1'} stopOpacity="0" />
                  </linearGradient>
                </defs>
                <g className="grid">
                  <path d="M0 20H640M0 60H640M0 100H640M0 140H640M80 0V180M160 0V180M240 0V180M320 0V180M400 0V180M480 0V180M560 0V180" />
                </g>
                <path className="area" d={`${throughputLine} L640 180 L0 180Z`} />
                <path className="line" d={throughputLine} />
                <path className="errors" d={errorLine} />
              </svg>
              {rangeSamples.length < 2 && (
                <p>
                  {itemRate > 0
                    ? t('dashboard.throughput.building')
                    : t('dashboard.throughput.noActivity')}
                </p>
              )}
            </div>
          </div>
          <footer>{chartLabels.map((label, index) => <span key={`${label}-${index}`}>{label}</span>)}</footer>
        </section>

        {atlasParts && <atlasParts.Pipeline
          backendId={backendQuery.data?.backend_id}
          workers={backendQuery.data?.worker_count}
          activeWorkers={backendQuery.data?.active_workers}
          routes={proxiesQuery.data?.length}
          distributed={backendQuery.data?.distributed_mode}
          redisConnected={backendQuery.data?.redis_connected}
          itemsPerSec={itemRate}
          failureRate={Math.max(0, 100 - successRate) / 100}
        />}

        <section
          className="system-pulse__panel system-pulse__jobs"
        >
          <SectionHeading
            eyebrow={t('dashboard.jobs.eyebrow', {
              running: activeJobs.filter((job) => job.status === 'running').length,
              queued: queuedJobs,
            })}
            title={t('dashboard.jobs.title')}
            aside={<Link to="/jobs">{t('dashboard.jobs.viewAll')}</Link>}
          />
          <div className="system-pulse__job-list">
            {activeJobs.length === 0 ? (
              <EmptyState>{t('dashboard.jobs.empty')}</EmptyState>
            ) : (
              activeJobs.slice(0, 4).map((job) => {
                const progress = jobProgress(job);
                const selected = effectiveSelectedJobId === job.job_id;
                return (
                  <button
                    type="button"
                    className={`system-pulse__job ${selected ? 'is-selected' : ''}`}
                    aria-pressed={selected}
                    aria-haspopup="dialog"
                    key={job.job_id}
                    onClick={() => setSelectedJob(job)}
                  >
                    <span className="system-pulse__job-topline">
                      <StatusPill tone={job.status === 'pending' ? 'warning' : 'info'}>
                        {jobStatusLabel(t, job.status)}
                      </StatusPill>
                      <code>{job.job_id}</code>
                      <time dateTime={job.created_at}>
                        {formatClock(job.created_at)}
                      </time>
                    </span>
                    <span className="system-pulse__job-title">
                      <b>{job.job_name || job.job_id}</b>
                      <small>{job.site || job.job_type || t('dashboard.jobs.generalWorkload')}</small>
                    </span>
                    <span
                      className="system-pulse__meter"
                      role="progressbar"
                      aria-label={t('dashboard.jobs.progress', { name: job.job_name || job.job_id })}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(progress)}
                    >
                      <i style={{ width: `${progress}%` }} />
                      <em>{Math.round(progress)}%</em>
                    </span>
                    <span className="system-pulse__job-meta">
                      <small>{t('dashboard.jobs.completed', { count: job.completed_tasks })}</small>
                      <small>{t('dashboard.jobs.failed', { count: job.failed_tasks })}</small>
                      <small>{job.worker_id || t('dashboard.jobs.awaitingWorker')}</small>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        <section className="system-pulse__panel system-pulse__workers">
          <SectionHeading
            eyebrow={t('dashboard.workers.eyebrow', { busy: activeWorkers, available: Math.max(workerCount - activeWorkers, 0) })}
            title={atlas ? t('dashboard.workers.titleAtlas') : t('dashboard.workers.title')}
            aside={
              <span>
                {t('dashboard.workers.usage', {
                  cpu: systemCpu == null ? '—' : formatPercent(systemCpu),
                  memory: systemMemory == null ? '—' : formatPercent(systemMemory),
                })}
              </span>
            }
          />
          <div className="system-pulse__worker-list">
            {(backendQuery.data?.workers ?? []).length === 0 ? (
              <EmptyState>{t('dashboard.workers.empty')}</EmptyState>
            ) : atlasParts ? <atlasParts.WorkerArray workers={backendQuery.data?.workers ?? []} /> : (
              (backendQuery.data?.workers ?? []).slice(0, 8).map((worker) => (
                <WorkerRow key={worker.worker_id} worker={worker} />
              ))
            )}
          </div>
        </section>

        <section className="system-pulse__panel system-pulse__network">
          <SectionHeading
            eyebrow={t('dashboard.network.eyebrow', { routes: (proxiesQuery.data ?? []).length, assignments: totalProxyAssignments })}
            title={atlas ? t('dashboard.network.titleAtlas') : t('dashboard.network.title')}
            aside={atlas ? <Link to="/network">{t('dashboard.network.manage')}</Link> : <span>{t('dashboard.network.slots', { count: totalProxyCapacity })}</span>}
          />
          <div className="system-pulse__network-list">
            {proxiesQuery.isError ? (
              <EmptyState>{t('dashboard.network.unavailable')}</EmptyState>
            ) : proxyRegions.length === 0 ? (
              <EmptyState>{t('dashboard.network.empty')}</EmptyState>
            ) : (
              proxyRegions.slice(0, 6).map((region) => {
                const share = totalProxyCapacity > 0
                  ? (region.capacity / totalProxyCapacity) * 100
                  : (region.routes / Math.max(proxiesQuery.data?.length ?? 1, 1)) * 100;
                const regionName = region.name || t('dashboard.network.unresolved');
                return (
                  <div key={region.name}>
                    <span>
                      <b>{regionName}</b>
                      <small>{t('dashboard.network.slots', { count: region.capacity })}</small>
                    </span>
                    <span
                      className="system-pulse__proxy-meter"
                      role="progressbar"
                      aria-label={t('dashboard.network.share', { region: regionName })}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(share)}
                    >
                      <i style={{ width: `${clamp(share)}%` }} />
                    </span>
                    <em>
                      {region.routes}
                      <small>+{region.assignments}</small>
                    </em>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <section className="system-pulse__panel system-pulse__events">
          <SectionHeading
            eyebrow={eventsPaused ? t('dashboard.events.eyebrowPaused') : t('dashboard.events.eyebrow')}
            title={t('dashboard.events.title')}
            aside={
              <button type="button" onClick={toggleEvents}>
                {eventsPaused ? t('dashboard.events.resume') : t('dashboard.events.pause')}
              </button>
            }
          />
          <div className="system-pulse__event-list">
            {visibleEvents.length === 0 ? (
              <EmptyState>{t('dashboard.events.empty')}</EmptyState>
            ) : (
              visibleEvents.map((event) => (
                <article key={event.id}>
                  <time dateTime={new Date(event.timestamp).toISOString()}>
                    {new Intl.DateTimeFormat(locale, {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    }).format(event.timestamp)}
                  </time>
                  <i className={`is-${event.severity}`} aria-hidden="true" />
                  <span>
                    <b>{event.title}</b>
                    <small>{event.source} · {event.detail}</small>
                  </span>
                </article>
              ))
            )}
          </div>
        </section>
      </div>
      {selectedJobDetails && createPortal(
        <Suspense fallback={null}>
          <JobDetailsModal
            key={selectedJobDetails.job_id}
            job={selectedJobDetails}
            onClose={() => setSelectedJob(null)}
          />
        </Suspense>,
        document.body,
      )}
    </section>
  );
}
