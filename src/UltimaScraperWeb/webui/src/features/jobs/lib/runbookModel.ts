import {
  getJobTaskResultFileUrl,
  getLocalThumbnailUrl, getMediaFileUrl,
  getMediaProxyUrl,
} from '../../../api/media';
import type { TaskDetail } from '../../../api/types/jobs';
import type { NetworkProxy } from '../../../api/types/network';
import type { WebSocketEvent } from '../../../hooks/useWebSocket';
import { formatDuration } from './jobUtils';
import { t } from '../../../i18n/i18n';
import { getTaskProxySummary } from './taskProxyUtils';

export type RunbookStageId = 'prepare' | 'scrape' | 'download' | 'finish';

interface RunbookStage {
  id: RunbookStageId;
  label: string;
}

interface ActiveTransfer {
  mediaId: string | null;
  path: string | null;
  processedBytes: number | null;
  expectedBytes: number | null;
}

export interface LiveTransfer {
  taskId: string;
  mediaId: string | null;
  path: string | null;
  url: string | null;
  status: string | null;
  contentType: string | null;
  workerId: string | null;
  /** The whole task's bytes, across every file it downloads. */
  processedBytes: number | null;
  expectedBytes: number | null;
  /** The file named by mediaId; null from workers that do not report it. */
  mediaProcessedBytes: number | null;
  mediaExpectedBytes: number | null;
  /** Every file moving bytes; empty from workers that do not report them. */
  activeTransfers: ActiveTransfer[];
  speedBps: number | null;
  /** The task's bytes over the whole time it has run. */
  avgSpeedBps: number | null;
  completed: number | null;
  failed: number | null;
  total: number | null;
  timestamp: string | null;
}

export interface RunbookMediaEntry {
  key: string;
  resultIndex: number | null;
  mediaId: string | null;
  path: string | null;
  url: string | null;
  status: string;
  processedBytes: number | null;
  expectedBytes: number | null;
  speedBps: number | null;
  isLive: boolean;
}

export const RUNBOOK_STAGES: RunbookStage[] = [
  { id: 'prepare', label: 'Prepare' },
  { id: 'scrape', label: 'Scrape' },
  { id: 'download', label: 'Download' },
  { id: 'finish', label: 'Finish' },
];

export const ACTIVE_TASK_STATES = new Set(['claimed', 'running', 'saving_db']);
export const TERMINAL_TASK_STATES = new Set(['completed', 'failed', 'cancelled']);
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function taskHopUsed(task: TaskDetail, networkProxies?: NetworkProxy[]): number {
  const summary = getTaskProxySummary(task, networkProxies);
  if (summary.usedHopNumber !== null) return summary.usedHopNumber;

  const result = asRecord(task.result);
  const output = asRecord(result?.output);
  const metrics = asRecord(result?.metrics);
  const attempted = output?.proxy_routes_attempted ?? metrics?.proxy_routes_attempted;
  if (Array.isArray(attempted)) {
    const attemptedIndexes = attempted
      .map((value) => asNumber(value))
      .filter((value): value is number => value !== null);
    if (attemptedIndexes.length > 0) return Math.max(...attemptedIndexes) + 1;
  }

  return summary.hasHops ? 1 : 0;
}

function hasGeoBlockedText(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /\bgeo(?:graphical)?[-_\s]?(?:block(?:ed|ing)?|restrict(?:ed|ion)?)\b/i.test(value);
}

export function taskIsGeoBlocked(task: TaskDetail, networkProxies?: NetworkProxy[]): boolean {
  const result = asRecord(task.result);
  const output = asRecord(result?.output);
  const metrics = asRecord(result?.metrics);
  const payload = asRecord(task.payload);
  const explicitFlags = [
    output?.geo_blocked,
    output?.geoblocked,
    metrics?.geo_blocked,
    metrics?.geoblocked,
    payload?.geo_blocked,
    payload?.geoblocked,
  ];
  if (explicitFlags.some((value) => value === true || hasGeoBlockedText(value))) return true;

  const messages = [
    task.error,
    result?.message,
    output?.message,
    output?.reason,
    output?.error,
    metrics?.message,
    metrics?.reason,
    metrics?.error,
  ];
  if (messages.some(hasGeoBlockedText)) return true;

  // Geo-diverse fallback is the persisted route-level evidence available for older tasks
  // that predate an explicit geo_blocked result flag.
  const summary = getTaskProxySummary(task, networkProxies);
  const activeCountry = summary.activeHop?.country_code;
  if (!activeCountry || summary.usedHopNumber === null || summary.usedHopNumber <= 1) return false;
  return summary.hops
    .slice(0, summary.usedHopNumber - 1)
    .some((hop) => hop.status === 'failed' && hop.country_code && hop.country_code !== activeCountry);
}

export function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

export function taskTypeStage(taskTypeValue: string): RunbookStageId {
  const taskType = taskTypeValue.toLowerCase();
  if (taskType.includes('download')) return 'download';
  if (taskType.includes('scrape')) return 'scrape';
  if (
    taskType.includes('refresh') ||
    taskType.includes('auth') ||
    taskType.includes('prepare') ||
    taskType.includes('resolve')
  ) {
    return 'prepare';
  }
  return 'finish';
}

export function taskStage(task: TaskDetail): RunbookStageId {
  return taskTypeStage(String(task.task_type || ''));
}

export function taskTypeLabel(taskType: string): string {
  return taskType.replace(/_/g, ' ');
}

export function taskTitle(task: TaskDetail): string {
  const label = taskTypeLabel(task.task_type || 'task');
  const contentType = task.content_type?.replace(/([a-z])([A-Z])/g, '$1 $2').trim();
  const normalized = label.toLowerCase();

  if (contentType && normalized.includes('download')) return t('jobs.pipeline.taskTitleDownload', { content: contentType });
  if (contentType && normalized.includes('scrape')) return t('jobs.pipeline.taskTitleScrape', { content: contentType });
  return label;
}

/** The performer a task works on, as "@name", or null for job-wide tasks. */
export function taskPerformer(task: TaskDetail): string | null {
  const payload = asRecord(task.payload);
  const name = asString(task.username) ?? asString(payload?.user_username) ?? asString(payload?.username);
  return name ? `@${name}` : null;
}

export function taskWorker(task: TaskDetail): string {
  const result = asRecord(task.result);
  const metrics = asRecord(result?.metrics);
  const payload = asRecord(task.payload);
  return (
    asString(task.worker_id) ??
    asString(result?.worker_id) ??
    asString(metrics?.worker_id) ??
    asString(payload?.worker_id) ??
    'unclaimed'
  );
}

export function taskAttempt(task: TaskDetail): { current: number; maximum: number } {
  const result = asRecord(task.result);
  const payload = asRecord(task.payload);
  return {
    current: Math.max(1, asNumber(result?.attempt ?? payload?.attempt) ?? 1),
    maximum: Math.max(1, asNumber(result?.max_attempts ?? payload?.max_attempts) ?? 3),
  };
}

export function taskAuthId(task: TaskDetail): number | null {
  const payload = asRecord(task.payload);
  return asNumber(payload?.auth_id);
}

function liveProcessedCounts(task: TaskDetail, liveTransfer?: LiveTransfer | null) {
  if (!liveTransfer) return null;
  const counts = taskFileCounts(resultMetrics(task), liveTransfer);
  const liveProcessed = counts ? counts.downloaded + counts.skipped + counts.failed : null;
  const effectiveTotal = Math.max(task.items_total ?? 0, counts?.total ?? 0, liveTransfer.total ?? 0);
  if (liveProcessed === null || effectiveTotal <= 0) return null;
  return {
    processed: Math.min(Math.max(task.items_processed ?? 0, liveProcessed), effectiveTotal),
    total: effectiveTotal,
    advanced: liveProcessed > (task.items_processed ?? 0),
  };
}

export function taskProgressPercent(task: TaskDetail, liveTransfer?: LiveTransfer | null): number {
  const live = liveProcessedCounts(task, liveTransfer);
  const livePercent = live?.advanced
    ? Math.min(100, Math.max(0, Math.round((live.processed / live.total) * 100)))
    : null;

  const rawProgress = asNumber(task.progress);
  const basePercent =
    rawProgress !== null && rawProgress > 0
      ? Math.min(100, Math.max(0, Math.round(rawProgress <= 1 ? rawProgress * 100 : rawProgress)))
      : task.items_total && task.items_total > 0
        ? Math.min(100, Math.max(0, Math.round((task.items_processed / task.items_total) * 100)))
        : String(task.status).toLowerCase() === 'completed'
          ? 100
          : 0;

  return livePercent !== null ? Math.max(basePercent, livePercent) : basePercent;
}

export function taskDuration(task: TaskDetail): string {
  if (!task.started_at) return t('jobs.pipeline.waiting');
  const start = new Date(task.started_at).getTime();
  const end = task.completed_at ? new Date(task.completed_at).getTime() : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return t('jobs.pipeline.inProgress');
  return formatDuration(Math.max(0, Math.round((end - start) / 1000)));
}

/** The loaded upstream tasks this one still waits on, so its message can name them. */
export function unfinishedDependencies(task: TaskDetail, tasks: readonly TaskDetail[]): TaskDetail[] {
  const ids = new Set(dependencyIds(task));
  if (ids.size === 0) return [];
  return tasks.filter(
    (other) =>
      other.task_id != null &&
      ids.has(other.task_id) &&
      !TERMINAL_TASK_STATES.has(String(other.status || '').toLowerCase()),
  );
}

export function taskMessage(
  task: TaskDetail,
  liveTransfer?: LiveTransfer | null,
  waitingOn: readonly TaskDetail[] = [],
): string {
  const result = asRecord(task.result);
  const message = asString(result?.message);
  if (task.error) return task.error;
  const live = liveProcessedCounts(task, liveTransfer);
  if (live?.advanced && (!message || message.startsWith('Download in progress'))) {
    return `Download in progress: ${live.processed}/${live.total}`;
  }
  if (message) return message;

  switch (String(task.status || '').toLowerCase()) {
    case 'completed':
      return t('jobs.pipeline.messages.completed');
    case 'failed':
      return t('jobs.pipeline.messages.failed');
    case 'saving_db':
      return t('jobs.pipeline.messages.saving');
    case 'running':
    case 'claimed':
      return t('jobs.pipeline.messages.running');
    case 'blocked':
    case 'deferred':
      return t('jobs.pipeline.messages.blocked');
    default:
      // A claimable task can still be held back by an upstream task that has
      // not finished, such as a download waiting for its scrape.
      if (waitingOn.length > 0) {
        return t('jobs.pipeline.messages.waitingFor', { tasks: waitingOn.map(taskTitle).join(', ') });
      }
      return t('jobs.pipeline.messages.waiting');
  }
}

export function resultMetrics(task: TaskDetail | null): Record<string, unknown> {
  const result = asRecord(task?.result);
  return asRecord(result?.metrics) ?? {};
}

/** The task's own file counts, which outlast the few results kept on it. */
export function taskFileCounts(
  metrics: Record<string, unknown>,
  liveTransfer?: LiveTransfer | null,
) {
  const total = asNumber(
    metrics.download_items_total ?? metrics.total_items ?? metrics.items_total ?? liveTransfer?.total,
  );
  if (!total) return null;
  const metricDownloaded =
    asNumber(metrics.downloads_completed ?? metrics.items_downloaded ?? metrics.success_count) ?? 0;
  const metricFailed = asNumber(metrics.failed ?? metrics.fail_count) ?? 0;
  return {
    total,
    downloaded:
      liveTransfer?.completed != null
        ? Math.max(metricDownloaded, liveTransfer.completed)
        : metricDownloaded,
    skipped: asNumber(metrics.skipped ?? metrics.skip_count) ?? 0,
    failed:
      liveTransfer?.failed != null
        ? Math.max(metricFailed, liveTransfer.failed)
        : metricFailed,
  };
}

export function downloadResults(task: TaskDetail | null): Array<Record<string, unknown>> {
  const result = asRecord(task?.result);
  const output = asRecord(result?.output);
  const rawResults = output?.download_results;
  if (!Array.isArray(rawResults)) return [];
  return rawResults.map(asRecord).filter((entry): entry is Record<string, unknown> => !!entry);
}

export function dependencyIds(task: TaskDetail): string[] {
  if (Array.isArray(task.depends_on) && task.depends_on.length > 0) {
    return task.depends_on.map((value) => String(value)).filter(Boolean);
  }
  const payload = asRecord(task.payload);
  const raw = payload?.depends_on ?? payload?.dependencies;
  if (Array.isArray(raw)) {
    return raw.map((value) => String(value)).filter(Boolean);
  }
  const single = asString(raw);
  return single ? [single] : [];
}

export function formatTransferBytes(value: number | null): string {
  if (value === null || value < 0) return '—';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let amount = value / 1024;
  let unitIndex = 0;
  while (amount >= 1024 && unitIndex < units.length - 1) {
    amount /= 1024;
    unitIndex += 1;
  }
  return `${amount >= 100 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unitIndex]}`;
}

export function taskEvidenceReport(
  task: TaskDetail,
): { selectionId: string; kind: 'download_results' | 'errors' } | null {
  const output = asRecord(asRecord(task.result)?.output);
  const download = asRecord(output?.media_evidence);
  const selectionId = (download ?? asRecord(output?.media_selection))?.selection_id;
  if (typeof selectionId !== 'string' || !task.task_id) return null;
  return { selectionId, kind: download ? 'download_results' : 'errors' };
}

export function formatRate(value: number | null): string {
  return value !== null && value > 0 ? `${formatTransferBytes(value)}/s` : '—';
}

export function fileName(value: string | null): string | null {
  if (!value) return null;
  const withoutQuery = value.split('?')[0];
  const segments = withoutQuery.split(/[\\/]/).filter(Boolean);
  const raw = segments.at(-1) ?? null;
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function mediaKind(path: string | null): 'video' | 'audio' | 'image' | 'file' {
  const extension = (path?.split('.').at(-1) ?? '').toLowerCase();
  if (['mp4', 'mkv', 'mov', 'webm', 'm4v'].includes(extension)) return 'video';
  if (['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg'].includes(extension)) return 'audio';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'].includes(extension)) return 'image';
  return 'file';
}

export function mediaGlyph(kind: ReturnType<typeof mediaKind>): string {
  if (kind === 'video') return '▶';
  if (kind === 'audio') return '≋';
  if (kind === 'image') return '◇';
  return '□';
}

export function normalizedMediaState(status: string, isLive: boolean): string {
  const normalized = status.toLowerCase();
  if (
    normalized.includes('complete') ||
    normalized.includes('downloaded') ||
    normalized.includes('success')
  ) return 'complete';
  if (isLive || normalized.includes('progress') || normalized.includes('downloading')) return 'downloading';
  if (normalized.includes('queue') || normalized.includes('pending')) return 'queued';
  if (normalized.includes('fail') || normalized.includes('error') || normalized.includes('retry')) return 'retrying';
  if (normalized.includes('skip')) return 'skipped';
  return 'complete';
}

export function mediaProgress(entry: RunbookMediaEntry): number {
  if (entry.processedBytes !== null && entry.expectedBytes !== null && entry.expectedBytes > 0) {
    return Math.min(100, Math.max(0, Math.round((entry.processedBytes / entry.expectedBytes) * 100)));
  }
  return normalizedMediaState(entry.status, entry.isLive) === 'complete' ? 100 : 0;
}

export function mediaPreviewUrls(
  entry: RunbookMediaEntry,
  task: TaskDetail,
  jobId: string,
): string[] {
  const site = task.site?.toLowerCase() || 'onlyfans';
  const candidates: Array<string | null> = [];
  if (entry.isLive && entry.url) {
    candidates.push(getMediaProxyUrl(entry.url, site, taskAuthId(task)));
  } else {
    if (entry.resultIndex !== null && task.task_id) {
      candidates.push(getJobTaskResultFileUrl(jobId, task.task_id, entry.resultIndex));
    }

    const isProfileTask = String(task.content_type || '').toLowerCase() === 'profile';
    if (isProfileTask && entry.url) {
      candidates.push(getMediaProxyUrl(entry.url, site, taskAuthId(task)));
    }

    const numericMediaId = entry.mediaId ? Number(entry.mediaId) : Number.NaN;
    if (Number.isFinite(numericMediaId)) {
      candidates.push(getMediaFileUrl(site, numericMediaId));
    }

    if (!isProfileTask && entry.url) {
      candidates.push(getMediaProxyUrl(entry.url, site, taskAuthId(task)));
    }
  }

  return [...new Set(candidates.filter((candidate): candidate is string => Boolean(candidate)))];
}

/**
 * The pictures to try for a file's small preview. A video gets a still of the
 * saved file, and nothing while it downloads: a player here would stream every
 * video in flight a second time, through the same proxy as the download.
 */
export function mediaThumbnailUrls(
  entry: RunbookMediaEntry,
  task: TaskDetail,
  jobId: string,
): string[] {
  const kind = mediaKind(entry.path || entry.url);
  if (kind === 'image') return mediaPreviewUrls(entry, task, jobId);
  const mediaId = Number(entry.mediaId || Number.NaN);
  if (kind !== 'video' || entry.isLive || !Number.isFinite(mediaId)) return [];
  return [getLocalThumbnailUrl(task.site?.toLowerCase() || 'onlyfans', mediaId)];
}

export function parseLiveTransfer(event: WebSocketEvent | null | undefined, jobId: string): LiveTransfer | null {
  if (!event) return null;
  const eventJobId = asString(event.job_id ?? event.id);
  if (eventJobId !== jobId) return null;

  const eventName = asString(event.event) ?? asString(event.type);
  const transportType = asString(event.type);
  const isDownloadEvent =
    eventName === 'download_progress' ||
    transportType === 'download_status' ||
    Boolean(eventName?.startsWith('download_'));
  if (!isDownloadEvent) return null;

  const taskId = asString(event.task_id);
  if (!taskId) return null;

  return {
    taskId,
    mediaId: event.media_id == null ? null : String(event.media_id),
    path: asString(event.path),
    url: asString(event.url),
    status: asString(event.status) ?? eventName,
    contentType: asString(event.content_type),
    workerId: asString(event.worker_id),
    processedBytes: asNumber(event.processed_bytes ?? event.total_bytes),
    expectedBytes: asNumber(event.expected_bytes),
    mediaProcessedBytes: asNumber(event.media_processed_bytes),
    mediaExpectedBytes: asNumber(event.media_expected_bytes),
    activeTransfers: (Array.isArray(event.active_transfers) ? event.active_transfers : []).flatMap((value) => {
      const transfer = asRecord(value);
      if (!transfer) return [];
      return [{
        mediaId: transfer.media_id == null ? null : String(transfer.media_id),
        path: asString(transfer.path),
        processedBytes: asNumber(transfer.processed_bytes),
        expectedBytes: asNumber(transfer.expected_bytes),
      }];
    }),
    speedBps: asNumber(event.speed_bps),
    avgSpeedBps: asNumber(event.avg_speed_bps),
    completed: asNumber(event.completed),
    failed: asNumber(event.failed),
    total: asNumber(event.total),
    timestamp: asString(event.timestamp),
  };
}

export function taskStatusTone(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized === 'completed') return 'complete';
  if (ACTIVE_TASK_STATES.has(normalized)) return 'live';
  if (normalized === 'failed' || normalized === 'cancelled') return 'failed';
  if (normalized === 'blocked' || normalized === 'deferred') return 'blocked';
  return 'queued';
}

/** Each task's latest live transfer and its recent byte counts, for a current speed. */
export interface LiveTransferState {
  transfers: Record<string, LiveTransfer>;
  samples: Record<string, Array<{ at: number; bytes: number }>>;
}

export const SPEED_WINDOW_MS = 15_000;

export function recordLiveTransfer(state: LiveTransferState, transfer: LiveTransfer): LiveTransferState {
  const previous = state.transfers[transfer.taskId];
  const merged: LiveTransfer = previous
    ? {
        ...transfer,
        processedBytes: transfer.processedBytes ?? previous.processedBytes,
        expectedBytes: transfer.expectedBytes ?? previous.expectedBytes,
        speedBps: transfer.speedBps ?? previous.speedBps,
        avgSpeedBps: transfer.avgSpeedBps ?? previous.avgSpeedBps,
        completed: transfer.completed ?? previous.completed,
        failed: transfer.failed ?? previous.failed,
        total: transfer.total ?? previous.total,
      }
    : transfer;
  const at = merged.timestamp ? Date.parse(merged.timestamp) : Number.NaN;
  const samples = state.samples[merged.taskId] ?? [];
  const nextSamples =
    Number.isFinite(at) && merged.processedBytes !== null
      ? [...samples, { at, bytes: merged.processedBytes }].filter((sample) => at - sample.at <= SPEED_WINDOW_MS)
      : samples;
  return {
    transfers: { ...state.transfers, [merged.taskId]: merged },
    samples: { ...state.samples, [merged.taskId]: nextSamples },
  };
}

/** Bytes per second over the last few seconds of a task's reports, once they span two seconds. */
export function currentSpeed(samples: Array<{ at: number; bytes: number }> | undefined): number | null {
  if (!samples || samples.length < 2) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const seconds = (last.at - first.at) / 1000;
  if (seconds < 2) return null;
  return Math.max(0, (last.bytes - first.bytes) / seconds);
}
