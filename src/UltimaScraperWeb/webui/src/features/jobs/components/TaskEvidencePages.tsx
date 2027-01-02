import { useEffect, useState } from 'react';
import { getTaskMediaEvidence, type TaskMediaEvidencePage } from '../../../api/jobs';
import { getJobTaskResultFileUrl } from '../../../api/media';
import type { TaskDetail } from '../../../api/types/jobs';
import {
  fileName,
  formatTransferBytes,
  resultMetrics,
  taskEvidenceReport,
  taskFileCounts,
} from '../lib/runbookModel';
import { formatNumber, t as translate, useI18n } from '../../../i18n/i18n';
import './TaskEvidencePages.css';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

type RowState = 'downloaded' | 'skipped' | 'failed' | 'other';

function rowState(status: string | null): RowState {
  const normalized = (status ?? '').toLowerCase();
  if (normalized.includes('skip')) return 'skipped';
  if (normalized.includes('fail') || normalized.includes('error')) return 'failed';
  if (normalized.includes('download') || normalized.includes('complete') || normalized.includes('success')) {
    return 'downloaded';
  }
  return 'other';
}

/** Why a file was skipped or failed: its first recorded reason, in words. */
function rowReason(entry: Record<string, unknown>): string | null {
  const errors = Array.isArray(entry.errors) ? entry.errors.map(record).filter(Boolean) : [];
  const first = errors[0];
  return (
    text(first?.message) ?? text(first?.reason) ?? text(entry.error) ?? text(entry.message) ?? text(entry.reason)
  );
}

function folder(path: string | null): string | null {
  if (!path) return null;
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut > 0 ? path.slice(0, cut) : null;
}

function EvidenceRow({ entry, ordinal, jobId, taskId }: {
  entry: Record<string, unknown>;
  ordinal: number;
  jobId: string;
  taskId: string;
}) {
  const { t } = useI18n();
  const path = text(entry.path);
  const status = text(entry.status);
  const state = rowState(status);
  const name = fileName(path ?? text(entry.url))
    ?? t('jobs.report.mediaFallback', { id: String(entry.media_id ?? ordinal + 1) });
  const bytes = typeof entry.bytes_written === 'number' ? entry.bytes_written : null;
  const reason = state === 'downloaded' ? null : rowReason(entry);
  const where = folder(path);

  return (
    <li className={`jdm-report-row is-${state}`}>
      <div className="jdm-report-row-main">
        <span className={`jdm-report-state is-${state}`}>
          {state === 'other' ? status ?? t('jobs.report.recorded') : t(`jobs.report.states.${state}`)}
        </span>
        <strong title={path ?? undefined}>{name}</strong>
        {bytes !== null && bytes > 0 ? <span className="jdm-report-size">{formatTransferBytes(bytes)}</span> : null}
        {path ? (
          <a href={getJobTaskResultFileUrl(jobId, taskId, ordinal)} target="_blank" rel="noreferrer">
            {t('jobs.report.openFile')}
          </a>
        ) : null}
      </div>
      {reason ? <p className="jdm-report-reason">{reason}</p> : null}
      <div className="jdm-report-row-meta">
        {where ? <code title={where}>{where}</code> : null}
        {entry.media_id != null ? <span>{t('jobs.report.mediaId', { id: String(entry.media_id) })}</span> : null}
        <details>
          <summary>{t('jobs.report.resultDetails')}</summary>
          <pre>{JSON.stringify(entry, null, 2)}</pre>
        </details>
      </div>
    </li>
  );
}

function EvidenceReader({ jobId, task, taskId, selectionId, kind }: {
  jobId: string;
  task: TaskDetail;
  taskId: string;
  selectionId: string;
  kind: 'download_results' | 'errors';
}) {
  const { t } = useI18n();
  const [after, setAfter] = useState(-1);
  const [page, setPage] = useState<TaskMediaEvidencePage | null>(null);
  const [error, setError] = useState('');

  // Clear the previous page whenever a different request starts.
  const requestKey = `${jobId}|${taskId}|${selectionId}|${kind}|${after}`;
  const [previousRequestKey, setPreviousRequestKey] = useState(requestKey);
  if (requestKey !== previousRequestKey) {
    setPreviousRequestKey(requestKey);
    setPage(null);
    setError('');
  }

  useEffect(() => {
    const abort = new AbortController();
    void getTaskMediaEvidence(jobId, taskId, selectionId, kind, after, abort.signal)
      .then((value) => { if (!abort.signal.aborted) setPage(value); })
      .catch((reason: unknown) => {
        if (!abort.signal.aborted) setError(reason instanceof Error ? reason.message : translate('jobs.report.loadFailed'));
      });
    return () => abort.abort();
  }, [after, jobId, taskId, selectionId, kind]);

  const counts = taskFileCounts(resultMetrics(task));
  const first = page?.ordinals[0];
  const last = page?.ordinals.at(-1);

  return (
    <div className="jdm-runbook-evidence">
      {counts ? (
        <div className="jdm-report-summary">
          <strong>{t('jobs.report.total', { count: formatNumber(counts.total) })}</strong>
          <span className="is-downloaded">{t('jobs.report.countDownloaded', { count: formatNumber(counts.downloaded) })}</span>
          <span className="is-skipped">{t('jobs.report.countSkipped', { count: formatNumber(counts.skipped) })}</span>
          <span className="is-failed">{t('jobs.report.countFailed', { count: formatNumber(counts.failed) })}</span>
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {!page && !error ? <p role="status">{t('jobs.report.loading')}</p> : null}
      {page?.items.length === 0 ? <p>{t('jobs.report.empty')}</p> : null}
      {page && page.items.length > 0 ? (
        <ul className="jdm-report-rows">
          {page.items.map((item, index) => {
            const entry = record(item);
            const ordinal = page.ordinals[index];
            return entry
              ? <EvidenceRow key={ordinal} entry={entry} ordinal={ordinal} jobId={jobId} taskId={taskId} />
              : <li key={ordinal} className="jdm-report-row">{String(item)}</li>;
          })}
        </ul>
      ) : null}
      <div className="jdm-report-pager">
        <span>
          {first !== undefined && last !== undefined
            ? t('jobs.report.showing', { from: formatNumber(first + 1), to: formatNumber(last + 1) })
            : ''}
        </span>
        <button type="button" className="btn btn-secondary" disabled={after === -1}
          onClick={() => setAfter(-1)}>{t('jobs.report.firstPage')}</button>
        <button type="button" className="btn btn-secondary" disabled={page?.next_cursor == null}
          onClick={() => { if (page?.next_cursor != null) setAfter(page.next_cursor); }}>{t('jobs.report.nextPage')}</button>
      </div>
    </div>
  );
}

export function TaskEvidencePages({ jobId, task }: { jobId: string; task: TaskDetail }) {
  const report = taskEvidenceReport(task);
  if (!report || !task.task_id) return null;
  return <EvidenceReader key={`${task.task_id}:${report.selectionId}`} jobId={jobId} task={task} taskId={task.task_id}
    selectionId={report.selectionId} kind={report.kind} />;
}
