import type { TaskDetail } from '../../../api/types/jobs';
import { ACTIVE_TASK_STATES, asNumber, resultMetrics, taskStage } from './runbookModel';

export interface JobDownloadRate {
  /** Every running download task's latest reported speed, added up. */
  currentBps: number | null;
  /** All bytes written, over the time since the first download started. */
  averageBps: number | null;
  totalBytes: number;
  downloadingTasks: number;
}

function timeOf(value: string | null | undefined): number | null {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** The whole job's download rate, from its download tasks; null without any. */
export function jobDownloadRate(tasks: TaskDetail[], now: number): JobDownloadRate | null {
  const downloads = tasks.filter((task) => taskStage(task) === 'download');
  if (downloads.length === 0) return null;

  let totalBytes = 0;
  let currentBps = 0;
  let downloadingTasks = 0;
  let firstStart: number | null = null;
  let lastEnd: number | null = null;
  let anyRunning = false;
  for (const task of downloads) {
    const metrics = resultMetrics(task);
    totalBytes += Math.max(0, asNumber(metrics.bytes_written) ?? 0);
    const started = timeOf(task.started_at);
    if (started !== null) firstStart = firstStart === null ? started : Math.min(firstStart, started);
    const running = ACTIVE_TASK_STATES.has(String(task.status).toLowerCase());
    if (running) {
      anyRunning = true;
      downloadingTasks += 1;
      currentBps += Math.max(0, asNumber(metrics.speed_bps) ?? 0);
    } else {
      const ended = timeOf(task.completed_at);
      if (ended !== null) lastEnd = lastEnd === null ? ended : Math.max(lastEnd, ended);
    }
  }

  const end = anyRunning ? now : lastEnd;
  const seconds = firstStart !== null && end !== null ? (end - firstStart) / 1000 : 0;
  return {
    currentBps: anyRunning ? currentBps : null,
    averageBps: seconds > 0 && totalBytes > 0 ? totalBytes / seconds : null,
    totalBytes,
    downloadingTasks,
  };
}
