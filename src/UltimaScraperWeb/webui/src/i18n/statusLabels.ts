import type { Job } from '../api/types/jobs';
import type { t as translate } from './i18n';

type Translate = typeof translate;

const WORKER_STATUSES = new Set(['busy', 'idle', 'offline']);

/** A job status in the current language; `pending` reads as "queued". */
export function jobStatusLabel(t: Translate, status: Job['status']): string {
  return t(`jobStatus.${status}`);
}

/** A worker status in the current language; unknown states from the backend show as sent. */
export function workerStatusLabel(t: Translate, status: string): string {
  return WORKER_STATUSES.has(status) ? t(`workerStatus.${status as 'busy' | 'idle' | 'offline'}`) : status;
}

const TASK_STATUSES = new Set([
  'pending', 'ready', 'claimed', 'running', 'saving_db', 'completed', 'failed', 'blocked', 'deferred', 'cancelled',
]);
const MEDIA_STATES = new Set(['downloading', 'queued', 'complete', 'retrying', 'skipped']);

/** A task status in the current language; unknown states show as sent, underscores spaced. */
export function taskStatusLabel(t: Translate, status: string): string {
  const normalized = status.toLowerCase();
  return TASK_STATUSES.has(normalized)
    ? t(`taskStatus.${normalized as 'pending'}`)
    : status.replace(/_/g, ' ');
}

/** A file transfer state (see normalizedMediaState) in the current language. */
export function mediaStateLabel(t: Translate, state: string): string {
  return MEDIA_STATES.has(state) ? t(`mediaState.${state as 'downloading'}`) : state;
}
