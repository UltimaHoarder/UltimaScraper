import { formatDuration } from './jobUtils';
import { getFormatLocale, t } from '../../../i18n/i18n';

export type JobEtaStatus = 'pending' | 'running' | 'wrapping_up' | 'completed' | 'stopped';

export interface JobEtaInput {
  status?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  progressPercent?: number | null;
  itemsProcessed?: number | null;
  itemsTotal?: number | null;
  currentTime?: number;
  smoothedTargetMs?: number | null;
}

export interface JobEtaResult {
  status: JobEtaStatus;
  elapsedSeconds: number | null;
  remainingSeconds: number | null;
  formattedElapsed: string | null;
  formattedRemaining: string | null;
  completionDate: Date | null;
  formattedCompletionTime: string | null;
  label: string;
  tooltip: string;
}

/**
 * Calculates live ETA, elapsed duration, and completion timestamp for a job.
 */
export function calculateJobEta({
  status,
  startedAt,
  completedAt,
  progressPercent,
  itemsProcessed,
  itemsTotal,
  currentTime = Date.now(),
  smoothedTargetMs = null,
}: JobEtaInput): JobEtaResult {
  const normStatus = String(status || '').toLowerCase();

  // If job is finished
  if (completedAt || normStatus === 'completed') {
    const startMs = startedAt ? new Date(startedAt).getTime() : NaN;
    const endMs = completedAt ? new Date(completedAt).getTime() : currentTime;
    const elapsed = !Number.isNaN(startMs)
      ? Math.max(0, Math.round((endMs - startMs) / 1000))
      : null;
    return {
      status: 'completed',
      elapsedSeconds: elapsed,
      remainingSeconds: 0,
      formattedElapsed: elapsed !== null ? formatDuration(elapsed) : null,
      formattedRemaining: t('eta.done'),
      completionDate: new Date(endMs),
      formattedCompletionTime: new Date(endMs).toLocaleTimeString(getFormatLocale(), {
        hour: '2-digit',
        minute: '2-digit',
      }),
      label: elapsed !== null ? t('eta.completedIn', { duration: formatDuration(elapsed) }) : t('eta.completed'),
      tooltip: elapsed !== null ? t('eta.finishedIn', { duration: formatDuration(elapsed) }) : t('eta.jobCompleted'),
    };
  }

  // If stopped / failed / cancelled
  if (
    normStatus === 'failed' ||
    normStatus === 'cancelled' ||
    normStatus === 'canceled'
  ) {
    const startMs = startedAt ? new Date(startedAt).getTime() : NaN;
    const elapsed = !Number.isNaN(startMs)
      ? Math.max(0, Math.round((currentTime - startMs) / 1000))
      : null;
    return {
      status: 'stopped',
      elapsedSeconds: elapsed,
      remainingSeconds: 0,
      formattedElapsed: elapsed !== null ? formatDuration(elapsed) : null,
      formattedRemaining: normStatus === 'failed' ? t('eta.failed') : t('eta.cancelled'),
      completionDate: null,
      formattedCompletionTime: null,
      label: elapsed !== null ? t('eta.stoppedAfter', { duration: formatDuration(elapsed) }) : t('eta.stopped'),
      tooltip: elapsed !== null ? t('eta.jobStoppedAfter', { duration: formatDuration(elapsed) }) : t('eta.jobStopped'),
    };
  }

  // If pending or queued
  if (normStatus === 'pending' || normStatus === 'queued') {
    return {
      status: 'pending',
      elapsedSeconds: null,
      remainingSeconds: null,
      formattedElapsed: null,
      formattedRemaining: t('eta.queued'),
      completionDate: null,
      formattedCompletionTime: null,
      label: t('eta.queued'),
      tooltip: t('eta.queuedTooltip'),
    };
  }

  // If claimed
  if (normStatus === 'claimed') {
    return {
      status: 'pending',
      elapsedSeconds: null,
      remainingSeconds: null,
      formattedElapsed: null,
      formattedRemaining: t('eta.starting'),
      completionDate: null,
      formattedCompletionTime: null,
      label: t('eta.starting'),
      tooltip: t('eta.startingTooltip'),
    };
  }

  // If live/running, but no start timestamp available or invalid
  const startMs = startedAt ? new Date(startedAt).getTime() : NaN;
  if (Number.isNaN(startMs)) {
    return {
      status: 'running',
      elapsedSeconds: null,
      remainingSeconds: null,
      formattedElapsed: null,
      formattedRemaining: t('eta.estimating'),
      completionDate: null,
      formattedCompletionTime: null,
      label: t('eta.estimatingLabel'),
      tooltip: t('eta.calculatingTooltip'),
    };
  }

  // Job is live/running with a valid start time
  const elapsed = Math.max(0, Math.floor((currentTime - startMs) / 1000));
  const effectiveElapsed = Math.max(1, elapsed);
  const progress =
    typeof progressPercent === 'number' && Number.isFinite(progressPercent)
      ? progressPercent
      : 0;

  if (progress >= 100) {
    return {
      status: 'wrapping_up',
      elapsedSeconds: elapsed,
      remainingSeconds: 0,
      formattedElapsed: formatDuration(elapsed),
      formattedRemaining: t('eta.underFive'),
      completionDate: new Date(currentTime),
      formattedCompletionTime: t('eta.soon'),
      label: t('eta.wrappingUp'),
      tooltip: t('eta.wrappingTooltip'),
    };
  }

  let remainingSec: number | null = null;

  // Use smoothed target timestamp if provided
  if (smoothedTargetMs !== null && smoothedTargetMs !== undefined) {
    const diffMs = smoothedTargetMs - currentTime;
    remainingSec = Math.max(0, Math.round(diffMs / 1000));
  } else if (progress > 0) {
    remainingSec = Math.max(
      0,
      Math.round((effectiveElapsed * (100 - progress)) / progress),
    );
  } else if (
    itemsTotal &&
    itemsProcessed &&
    itemsTotal > itemsProcessed &&
    itemsProcessed > 0
  ) {
    const p = itemsProcessed / itemsTotal;
    remainingSec = Math.max(0, Math.round((effectiveElapsed * (1 - p)) / p));
  }

  if (remainingSec === null) {
    return {
      status: 'running',
      elapsedSeconds: elapsed,
      remainingSeconds: null,
      formattedElapsed: formatDuration(elapsed),
      formattedRemaining: t('eta.estimating'),
      completionDate: null,
      formattedCompletionTime: null,
      label: t('eta.calculatingLabel'),
      tooltip: t('eta.calculatingTooltip'),
    };
  }

  const completionDate = new Date(currentTime + remainingSec * 1000);
  const formattedCompletionTime = completionDate.toLocaleTimeString(getFormatLocale(), {
    hour: '2-digit',
    minute: '2-digit',
  });
  const formattedRemaining =
    remainingSec === 0 ? t('eta.underFive') : formatDuration(remainingSec);

  return {
    status: 'running',
    elapsedSeconds: elapsed,
    remainingSeconds: remainingSec,
    formattedElapsed: formatDuration(elapsed),
    formattedRemaining,
    completionDate,
    formattedCompletionTime,
    label: t('eta.estFinish', { time: formattedCompletionTime }),
    tooltip: t('eta.estTooltip', { time: formattedCompletionTime, remaining: formattedRemaining }),
  };
}
