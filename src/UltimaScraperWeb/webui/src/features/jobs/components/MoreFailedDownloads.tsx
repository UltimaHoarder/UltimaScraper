import { useState } from 'react';
import { getTaskMediaEvidence } from '../../../api/jobs';
import type { TaskDetail } from '../../../api/types/jobs';
import { unlistedFailedRows } from '../lib/downloadFailures';

export type LoadedFailedRows = Record<string, { rows: unknown[]; after: number | null }>;

function selectionId(task: TaskDetail): string | null {
  const output = task.result && typeof task.result === 'object'
    ? (task.result as { output?: unknown }).output
    : null;
  const evidence = output && typeof output === 'object'
    ? (output as { media_evidence?: unknown }).media_evidence
    : null;
  const id = evidence && typeof evidence === 'object'
    ? (evidence as { selection_id?: unknown }).selection_id
    : null;
  return typeof id === 'string' && id ? id : null;
}

/** Buttons that page in the failed files a task kept beyond its inline report. */
export function MoreFailedDownloads({ jobId, tasks, loaded, onLoaded }: {
  jobId: string;
  tasks: readonly TaskDetail[];
  loaded: LoadedFailedRows;
  onLoaded: (taskId: string, rows: unknown[], after: number | null) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const pending = tasks.flatMap((task) => {
    const taskId = task.task_id;
    const selection = selectionId(task);
    if (!taskId || !selection) return [];
    const kept = loaded[taskId];
    const output = (task.result as { output?: unknown } | null | undefined)?.output;
    const unlisted = unlistedFailedRows(output, kept ? { count: kept.rows.length, after: kept.after } : undefined);
    return unlisted ? [{ task, taskId, selection, ...unlisted }] : [];
  });
  if (!pending.length) return null;

  const load = async (taskId: string, selection: string, after: number) => {
    setBusy(taskId);
    setError('');
    try {
      const page = await getTaskMediaEvidence(jobId, taskId, selection, 'errors', after);
      onLoaded(taskId, page.items, page.next_cursor);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not load the failed files.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="jdm-error-more">
      {pending.map(({ task, taskId, selection, remaining, after }) => (
        <button
          key={taskId}
          type="button"
          className="jdm-recovery-load-more"
          disabled={busy !== null}
          onClick={() => void load(taskId, selection, after)}
        >
          {busy === taskId
            ? 'Loading failed files...'
            : `Load ${remaining} more failed ${remaining === 1 ? 'file' : 'files'} from ${task.username || taskId}`}
        </button>
      ))}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
