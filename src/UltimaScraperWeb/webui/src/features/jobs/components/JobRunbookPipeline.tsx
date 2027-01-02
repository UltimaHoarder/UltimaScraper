import {
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';

import type { TaskDetail, TaskStats } from '../../../api/types/jobs';
import type { NetworkProxy } from '../../../api/types/network';
import type { WebSocketEvent } from '../../../hooks/useWebSocket';
import type { JobEtaResult } from '../lib/jobEta';
import { TaskEvidencePages } from './TaskEvidencePages';
import {
  getTaskDownloadErrorCount,
  streamTaskKey,
} from '../lib/jobUtils';
import {
  ACTIVE_TASK_STATES,
  asNumber,
  asString,
  currentSpeed,
  dependencyIds,
  unfinishedDependencies,
  downloadResults,
  fileName,
  formatRate,
  formatTransferBytes,
  mediaGlyph,
  mediaKind,
  mediaPreviewUrls,
  mediaThumbnailUrls,
  mediaProgress,
  normalizedMediaState,
  parseLiveTransfer,
  recordLiveTransfer,
  resultMetrics,
  RUNBOOK_STAGES,
  taskAttempt,
  taskDuration,
  taskEvidenceReport,
  taskFileCounts,
  taskHopUsed,
  taskIsGeoBlocked,
  taskMessage,
  taskPerformer,
  taskProgressPercent,
  taskStage,
  taskStatusTone,
  taskTitle,
  taskTypeStage,
  taskWorker,
  TERMINAL_TASK_STATES,
  type LiveTransferState,
  type RunbookMediaEntry,
  type RunbookStageId,
} from '../lib/runbookModel';
import {
  formatProxyHost,
  getTaskProxySummary,
} from '../lib/taskProxyUtils';
import { copyText } from '../../../utils/clipboard';
import { taskTypeFilterLabel } from '../lib/taskTypeFilter';
import { TaskSearchField } from './TaskSearchField';
import { formatNumber, useI18n } from '../../../i18n/i18n';
import { mediaStateLabel, taskStatusLabel } from '../../../i18n/statusLabels';

interface JobRunbookPipelineProps {
  jobId: string;
  tasks: TaskDetail[];
  taskStats?: TaskStats;
  networkProxies?: NetworkProxy[];
  workerId?: string | null;
  liveEvent?: WebSocketEvent | null;
  isStreaming: boolean;
  isLiveJob: boolean;
  canStreamTasks: boolean;
  streamMaxTotalTasks: number;
  emptyMessage: string;
  hasMoreTasks: boolean;
  isLoadingMoreTasks: boolean;
  onLoadMoreTasks: () => void;
  pipelineRef: RefObject<HTMLDivElement | null>;
  taskStateFilter: string;
  onTaskStateFilterChange: (value: string) => void;
  taskTypeFilter: string;
  onTaskTypeFilterChange: (value: string) => void;
  taskTypeOptions: string[];
  /** The server-side task search; the search box shows when onTaskSearchChange is given. */
  taskSearch?: string;
  onTaskSearchChange?: (value: string) => void;
  hopUsedMin: string;
  onHopUsedMinChange: (value: string) => void;
  hopUsedMax: string;
  onHopUsedMaxChange: (value: string) => void;
  geoBlockedFilter: boolean;
  onGeoBlockedFilterChange: (value: boolean) => void;
  errorOnlyFilter: boolean;
  onErrorOnlyFilterChange: (value: boolean) => void;
  taskStateFilters: Array<{ value: string; label: string }>;
  notices?: ReactNode;
  actions?: ReactNode;
  jobEta?: JobEtaResult | null;
}

function MediaPreview({
  entry,
  task,
  jobId,
}: {
  entry: RunbookMediaEntry;
  task: TaskDetail;
  jobId: string;
}) {
  const { t } = useI18n();
  const kind = mediaKind(entry.path || entry.url);
  const previewUrls = useMemo(
    () => mediaThumbnailUrls(entry, task, jobId),
    [entry, jobId, task],
  );
  const previewSetKey = `${entry.key}\n${previewUrls.join('\n')}`;
  const [previewState, setPreviewState] = useState({ key: previewSetKey, index: 0 });
  const previewIndex = previewState.key === previewSetKey ? previewState.index : 0;
  const previewUrl = previewUrls[previewIndex] ?? null;

  const useNextPreview = () => {
    setPreviewState((current) => {
      const currentIndex = current.key === previewSetKey ? current.index : 0;
      return {
        key: previewSetKey,
        index: currentIndex + 1 < previewUrls.length ? currentIndex + 1 : previewUrls.length,
      };
    });
  };

  return (
    <span className={`jdm-runbook-media-preview is-${kind}`}>
      <span className="jdm-runbook-media-preview-fallback" aria-hidden="true">
        {mediaGlyph(kind)}
      </span>
      {previewUrl ? (
        <img
          src={previewUrl}
          alt={kind === 'video' ? t('jobs.pipeline.previewOf', { name: fileName(entry.path || entry.url) || t('jobs.pipeline.downloadedVideo') }) : ''}
          loading="lazy"
          onError={useNextPreview}
        />
      ) : null}
    </span>
  );
}

/** "@performer · Download Posts", so tasks for different performers can be told apart. */
function taskLabel(task: TaskDetail): string {
  return [taskPerformer(task), taskTitle(task)].filter(Boolean).join(' · ');
}

function transferSizeLabel(entry: RunbookMediaEntry): string | null {
  if (entry.processedBytes === null && entry.expectedBytes === null) return null;
  if (entry.expectedBytes === null) return formatTransferBytes(entry.processedBytes);
  return `${formatTransferBytes(entry.processedBytes)} / ${formatTransferBytes(entry.expectedBytes)}`;
}

export function JobRunbookPipeline({
  jobId,
  tasks,
  taskStats,
  networkProxies,
  workerId,
  liveEvent,
  isStreaming,
  isLiveJob,
  canStreamTasks,
  streamMaxTotalTasks,
  emptyMessage,
  hasMoreTasks,
  isLoadingMoreTasks,
  onLoadMoreTasks,
  pipelineRef,
  taskStateFilter,
  onTaskStateFilterChange,
  taskTypeFilter,
  onTaskTypeFilterChange,
  taskTypeOptions,
  taskSearch = '',
  onTaskSearchChange,
  hopUsedMin,
  onHopUsedMinChange,
  hopUsedMax,
  onHopUsedMaxChange,
  geoBlockedFilter,
  onGeoBlockedFilterChange,
  errorOnlyFilter,
  onErrorOnlyFilterChange,
  taskStateFilters,
  notices,
  actions,
  jobEta,
}: JobRunbookPipelineProps) {
  const [selectedTaskKey, setSelectedTaskKey] = useState<string | null>(null);
  const { t } = useI18n();
  const [expandedMediaKey, setExpandedMediaKey] = useState<string | null>(null);
  const [requestedFocusTab, setRequestedFocusTab] = useState<'overview' | 'report'>('overview');
  // Events arrive for every task in turn; keep each task's latest one, so the
  // selected task's files and speed don't drop out whenever another reports.
  const [liveState, setLiveState] = useState<LiveTransferState>(() => {
    const empty: LiveTransferState = { transfers: {}, samples: {} };
    const transfer = parseLiveTransfer(liveEvent, jobId);
    return transfer ? recordLiveTransfer(empty, transfer) : empty;
  });
  const [seenLiveEvent, setSeenLiveEvent] = useState(liveEvent);
  if (liveEvent !== seenLiveEvent) {
    setSeenLiveEvent(liveEvent);
    const transfer = parseLiveTransfer(liveEvent, jobId);
    if (transfer) setLiveState((current) => recordLiveTransfer(current, transfer));
  }

  const filteredTasks = useMemo(
    () => tasks.filter((task) => {
      const hopUsed = taskHopUsed(task, networkProxies);
      const minimum = asNumber(hopUsedMin);
      const maximum = asNumber(hopUsedMax);
      if (minimum !== null && hopUsed < minimum) return false;
      if (maximum !== null && hopUsed > maximum) return false;
      if (geoBlockedFilter && !taskIsGeoBlocked(task, networkProxies)) return false;
      return true;
    }),
    [geoBlockedFilter, hopUsedMax, hopUsedMin, networkProxies, tasks],
  );

  const hopRangeActive = Boolean(hopUsedMin || hopUsedMax);
  const hasClientTaskFilters = hopRangeActive || geoBlockedFilter;
  // A search narrows the server's pages, so whole-job counts no longer apply.
  const countsLoadedTasksOnly = hasClientTaskFilters || Boolean(taskSearch);

  const defaultTask = useMemo(
    () =>
      filteredTasks.find((task) => ACTIVE_TASK_STATES.has(String(task.status).toLowerCase())) ??
      filteredTasks.find((task) => String(task.status).toLowerCase() === 'failed') ??
      filteredTasks.find((task) => taskStage(task) === 'download' && downloadResults(task).length > 0) ??
      filteredTasks.find((task) => taskStage(task) === 'download') ??
      filteredTasks[0] ??
      null,
    [filteredTasks],
  );

  const selectedTask = useMemo(
    () => filteredTasks.find((task) => streamTaskKey(task) === selectedTaskKey) ?? defaultTask,
    [defaultTask, filteredTasks, selectedTaskKey],
  );

  const selectedProxySummary = useMemo(
    () => (selectedTask ? getTaskProxySummary(selectedTask, networkProxies) : null),
    [selectedTask, networkProxies],
  );

  const stageGroups = useMemo(() => {
    const authoritativeCounts = Object.entries(taskStats?.task_type_counts ?? {}).reduce(
      (counts, [taskType, count]) => {
        const stage = taskTypeStage(taskType);
        counts[stage] += count;
        return counts;
      },
      { prepare: 0, scrape: 0, download: 0, finish: 0 } as Record<RunbookStageId, number>,
    );

    return RUNBOOK_STAGES.map((stage) => {
      const stageTasks = filteredTasks.filter((task) => taskStage(task) === stage.id);
      return {
        ...stage,
        tasks: stageTasks,
        total: countsLoadedTasksOnly ? stageTasks.length : Math.max(stageTasks.length, authoritativeCounts[stage.id]),
      };
    }).filter((stage) => stage.tasks.length > 0);
  }, [countsLoadedTasksOnly, filteredTasks, taskStats?.task_type_counts]);

  const selectedMetrics = resultMetrics(selectedTask);
  const activeFilterCount = [
    taskStateFilter,
    taskTypeFilter,
    hopRangeActive ? 'hop-range' : '',
    geoBlockedFilter ? 'geo-blocked' : '',
    errorOnlyFilter ? 'errors' : '',
  ].filter(Boolean).length;
  const selectedLiveTransfer =
    selectedTask?.task_id && ACTIVE_TASK_STATES.has(String(selectedTask.status).toLowerCase())
      ? (liveState.transfers[selectedTask.task_id] ?? null)
      : null;
  const dependencies = selectedTask ? dependencyIds(selectedTask) : [];
  const selectedProgress = selectedTask ? taskProgressPercent(selectedTask, selectedLiveTransfer) : 0;
  const evidenceReport = selectedTask ? taskEvidenceReport(selectedTask) : null;
  const focusTab = evidenceReport ? requestedFocusTab : 'overview';
  const selectedDownloadErrors = selectedTask ? getTaskDownloadErrorCount(selectedTask) : 0;
  const nowBps = selectedLiveTransfer ? currentSpeed(liveState.samples[selectedLiveTransfer.taskId]) : null;
  const latestBps = selectedLiveTransfer?.speedBps ?? asNumber(selectedMetrics.speed_bps);
  const averageBps = selectedLiveTransfer?.avgSpeedBps ?? asNumber(selectedMetrics.avg_speed_bps);
  const speedBps = nowBps ?? latestBps ?? averageBps;
  const inProgress = selectedLiveTransfer?.activeTransfers ?? [];
  const writtenBytes = selectedLiveTransfer?.processedBytes ?? asNumber(selectedMetrics.bytes_written);
  const expectedTaskBytes = selectedLiveTransfer?.expectedBytes ?? asNumber(selectedMetrics.total_bytes);
  const mediaEntries: RunbookMediaEntry[] = [];
  if (selectedTask) {
    for (const transfer of selectedLiveTransfer?.activeTransfers ?? []) {
      mediaEntries.push({
        key: `file-${transfer.mediaId || transfer.path}`,
        resultIndex: null,
        mediaId: transfer.mediaId,
        path: transfer.path,
        url: null,
        status: 'downloading',
        processedBytes: transfer.processedBytes,
        expectedBytes: transfer.expectedBytes,
        speedBps: null,
        isLive: true,
      });
    }

    if (selectedLiveTransfer && selectedLiveTransfer.activeTransfers.length === 0) {
      mediaEntries.push({
        key: `file-${selectedLiveTransfer.mediaId || selectedLiveTransfer.path || selectedLiveTransfer.taskId}`,
        resultIndex: null,
        mediaId: selectedLiveTransfer.mediaId,
        path: selectedLiveTransfer.path,
        url: selectedLiveTransfer.url,
        status: selectedLiveTransfer.status || 'downloading',
        // The file's own bytes: the task's totals are shown under Written.
        processedBytes: selectedLiveTransfer.mediaProcessedBytes,
        expectedBytes: selectedLiveTransfer.mediaExpectedBytes,
        speedBps: selectedLiveTransfer.speedBps,
        isLive: true,
      });
    }

    for (const [index, entry] of downloadResults(selectedTask).entries()) {
      const mediaId = entry.media_id == null ? null : String(entry.media_id);
      const path = asString(entry.path);
      const url = asString(entry.url);
      // Shared with the live entry so an open row stays open when its download finishes.
      const key = `file-${mediaId || path || url || index}`;
      const duplicatesLive = mediaEntries.some(
        (candidate) =>
          (mediaId && candidate.mediaId === mediaId) ||
          (path && candidate.path === path) ||
          (url && candidate.url === url),
      );
      if (duplicatesLive) continue;
      mediaEntries.push({
        key,
        resultIndex: index,
        mediaId,
        path,
        url,
        status: asString(entry.status) || 'complete',
        processedBytes: asNumber(entry.bytes_written ?? entry.processed_bytes ?? entry.size),
        expectedBytes: asNumber(entry.expected_bytes ?? entry.total_bytes ?? entry.file_size ?? entry.size),
        speedBps: asNumber(entry.speed_bps ?? entry.avg_speed_bps),
        isLive: false,
      });
    }
  }
  const activeMediaCount = mediaEntries.filter(
    (entry) => normalizedMediaState(entry.status, entry.isLive) === 'downloading',
  ).length;
  const queuedMediaCount = mediaEntries.filter(
    (entry) => normalizedMediaState(entry.status, entry.isLive) === 'queued',
  ).length;
  const completeMediaCount = mediaEntries.filter(
    (entry) => normalizedMediaState(entry.status, entry.isLive) === 'complete',
  ).length;
  const fileCounts = taskFileCounts(selectedMetrics, selectedLiveTransfer);
  const totalMediaCount = fileCounts?.total ?? mediaEntries.length;
  const shownMediaCount = Math.max(6, mediaEntries.filter((entry) => entry.isLive).length);
  const loadedCounts = useMemo(
    () =>
      tasks.reduce(
        (counts, task) => {
          const status = String(task.status || '').toLowerCase();
          if (ACTIVE_TASK_STATES.has(status)) counts.running += 1;
          if (status === 'pending' || status === 'ready') counts.ready += 1;
          if (status === 'blocked') counts.blocked += 1;
          if (status === 'deferred') counts.deferred += 1;
          if (status === 'completed') counts.completed += 1;
          if (status === 'failed') counts.failed += 1;
          if (TERMINAL_TASK_STATES.has(status)) counts.terminal += 1;
          return counts;
        },
        { running: 0, ready: 0, blocked: 0, deferred: 0, completed: 0, failed: 0, terminal: 0 },
      ),
    [tasks],
  );
  const loadedTasksCoverJob =
    tasks.length > 0 && (!taskStats || (taskStats.total > 0 && tasks.length >= taskStats.total));
  const runningCount = loadedTasksCoverJob ? loadedCounts.running : (taskStats?.inflight ?? 0);
  const readyCount = loadedTasksCoverJob ? loadedCounts.ready : (taskStats?.ready ?? 0);
  const blockedCount = loadedTasksCoverJob ? loadedCounts.blocked : (taskStats?.blocked ?? 0);
  const deferredCount = loadedTasksCoverJob ? loadedCounts.deferred : (taskStats?.deferred ?? 0);
  const completedCount = loadedTasksCoverJob ? loadedCounts.completed : (taskStats?.completed ?? 0);
  const failedCount = loadedTasksCoverJob ? loadedCounts.failed : (taskStats?.failed ?? 0);
  const terminalCount = loadedTasksCoverJob
    ? loadedCounts.terminal
    : taskStats
      ? taskStats.completed + taskStats.failed
      : loadedCounts.terminal;
  const totalCount = countsLoadedTasksOnly
    ? filteredTasks.length
    : loadedTasksCoverJob
      ? tasks.length
      : (taskStats?.total ?? tasks.length);

  return (
    <div className="jdm-runbook-shell">
      <div className="jdm-runbook-grid">
        <nav className="jdm-runbook-outline" aria-label={t('jobs.pipeline.outlineLabel')} ref={pipelineRef}>
          <div className="jdm-runbook-section-heading">
            <div>
              <span>{t('jobs.pipeline.executionPlan')}</span>
              <strong>
                {t('jobs.pipeline.orderedTasks', { count: totalCount })}
              </strong>
            </div>
            <details className="jdm-runbook-filters">
              <summary>{activeFilterCount > 0 ? t('jobs.pipeline.filterActive', { count: activeFilterCount }) : t('jobs.pipeline.filter')}</summary>
              <div className="jdm-runbook-filter-popover">
                <label className="jdm-pipeline-filter">
                  <span>{t('jobs.pipeline.state')}</span>
                  <select
                    aria-label={t('jobs.pipeline.stateFilter')}
                    value={taskStateFilter}
                    onChange={(event) => onTaskStateFilterChange(event.target.value)}
                  >
                    {taskStateFilters.map((option) => (
                      <option key={option.value || 'all'} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="jdm-pipeline-filter">
                  <span>{t('jobs.pipeline.taskType')}</span>
                  <select
                    aria-label={t('jobs.pipeline.taskTypeFilter')}
                    value={taskTypeFilter}
                    onChange={(event) => onTaskTypeFilterChange(event.target.value)}
                  >
                    <option value="">{t('jobs.pipeline.allTaskTypes')}</option>
                    {taskTypeOptions.map((taskType) => (
                      <option key={taskType} value={taskType}>
                        {taskTypeFilterLabel(t, taskType)}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="jdm-pipeline-filter jdm-pipeline-filter-range">
                  <span>{t('jobs.pipeline.hopsUsed')}</span>
                  <div>
                    <input
                      aria-label={t('jobs.pipeline.minHops')}
                      inputMode="numeric"
                      min="1"
                      placeholder={t('jobs.pipeline.min')}
                      type="number"
                      value={hopUsedMin}
                      onChange={(event) => onHopUsedMinChange(event.target.value)}
                    />
                    <input
                      aria-label={t('jobs.pipeline.maxHops')}
                      inputMode="numeric"
                      min="1"
                      placeholder={t('jobs.pipeline.max')}
                      type="number"
                      value={hopUsedMax}
                      onChange={(event) => onHopUsedMaxChange(event.target.value)}
                    />
                  </div>
                </div>
                <label className="jdm-pipeline-toggle">
                  <input
                    aria-label={t('jobs.pipeline.geoBlockedFilter')}
                    type="checkbox"
                    checked={geoBlockedFilter}
                    onChange={(event) => onGeoBlockedFilterChange(event.target.checked)}
                  />
                  <span>{t('jobs.pipeline.geoBlockedOnly')}</span>
                </label>
                <label className="jdm-pipeline-toggle">
                  <input
                    aria-label={t('jobs.pipeline.errorsFilter')}
                    type="checkbox"
                    checked={errorOnlyFilter}
                    onChange={(event) => onErrorOnlyFilterChange(event.target.checked)}
                  />
                  <span>{t('jobs.pipeline.errorsOnly')}</span>
                </label>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    className="jdm-runbook-filter-clear"
                    onClick={() => {
                      onTaskStateFilterChange('');
                      onTaskTypeFilterChange('');
                      onHopUsedMinChange('');
                      onHopUsedMaxChange('');
                      onGeoBlockedFilterChange(false);
                      onErrorOnlyFilterChange(false);
                    }}
                  >
                    {t('jobs.pipeline.clearAllFilters')}
                  </button>
                )}
                <div className="jdm-runbook-stream-meta">
                  <span className={isStreaming ? 'is-live' : ''}>
                    {isStreaming
                      ? t('jobs.pipeline.liveStream')
                      : isLiveJob && !canStreamTasks
                        ? t('jobs.pipeline.pagedAbove', { count: streamMaxTotalTasks })
                        : t('jobs.pipeline.pagedHistory')}
                  </span>
                  <small>{t('jobs.pipeline.streamCounts', { ready: readyCount, running: runningCount, completed: completedCount })}</small>
                </div>
              </div>
            </details>
          </div>
          {onTaskSearchChange && <TaskSearchField value={taskSearch} onChange={onTaskSearchChange} />}

          {filteredTasks.length === 0 ? (
            <div className="jdm-empty">
              {hasClientTaskFilters && tasks.length > 0 ? t('jobs.pipeline.noFilterMatches') : emptyMessage}
            </div>
          ) : (
            stageGroups.map((stage, stageIndex) => (
              <section key={stage.id} className="jdm-runbook-stage">
                <div className="jdm-runbook-stage-title">
                  <span>{stageIndex + 1}</span>
                  <strong>{t(`jobs.pipeline.stages.${stage.id}`)}</strong>
                  <small>
                    {stage.total > stage.tasks.length
                      ? t('jobs.pipeline.stageLoaded', { loaded: stage.tasks.length, total: stage.total })
                      : t('jobs.pipeline.stageTasks', { count: stage.total })}
                    {stage.id === 'download'
                      ? t('jobs.pipeline.stageFiles', { count: stage.tasks.reduce((count, task) => count + downloadResults(task).length, 0) })
                      : ''}
                  </small>
                </div>
                {stage.tasks.map((task) => {
                  const key = streamTaskKey(task);
                  const taskLiveTransfer =
                    task.task_id && ACTIVE_TASK_STATES.has(String(task.status).toLowerCase())
                      ? (liveState.transfers[task.task_id] ?? null)
                      : null;
                  const percent = taskProgressPercent(task, taskLiveTransfer);
                  const tone = taskStatusTone(String(task.status || 'pending'));
                  const taskProxy = getTaskProxySummary(task, networkProxies);
                  return (
                    <button
                      type="button"
                      key={key}
                      className={selectedTask && streamTaskKey(selectedTask) === key ? 'is-selected' : ''}
                      aria-pressed={selectedTask ? streamTaskKey(selectedTask) === key : false}
                      onClick={() => setSelectedTaskKey(key)}
                    >
                      <i className={`jdm-runbook-dot jdm-runbook-dot-${tone}`} aria-hidden="true" />
                      <span>
                        <strong>{taskLabel(task)}</strong>
                        <small>
                          {taskWorker(task)}
                          {taskProxy.badgeLabel ? ` · ${taskProxy.badgeLabel}` : ''} · {taskDuration(task)}
                        </small>
                      </span>
                      <b>{percent}%</b>
                    </button>
                  );
                })}
              </section>
            ))
          )}

          {!isStreaming && hasMoreTasks ? (
            <div className="jdm-runbook-load-more">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={isLoadingMoreTasks}
                onClick={onLoadMoreTasks}
              >
                {isLoadingMoreTasks ? t('jobs.pipeline.loadingMore') : t('jobs.pipeline.loadMore')}
              </button>
            </div>
          ) : null}
        </nav>

        <main className="jdm-runbook-focus" aria-label={t('jobs.pipeline.focusLabel')}>
          {selectedTask ? (
            <>
              <div className="jdm-runbook-focus-top">
                <span>{t('jobs.pipeline.currentStep', { stage: t(`jobs.pipeline.stages.${taskStage(selectedTask)}`) })}</span>
                <span className={`jdm-runbook-state jdm-runbook-state-${taskStatusTone(selectedTask.status)}`}>
                  <i aria-hidden="true" />
                  {taskStatusLabel(t, selectedTask.status)}
                </span>
              </div>
              <h3>{taskLabel(selectedTask)}</h3>
              <p>{taskMessage(selectedTask, selectedLiveTransfer, unfinishedDependencies(selectedTask, tasks))}</p>
              <div className="jdm-runbook-progress-row">
                <div
                  className="jdm-runbook-progress-track"
                  role="progressbar"
                  aria-label={t('jobs.pipeline.taskProgress', { name: taskTitle(selectedTask) })}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={selectedProgress}
                >
                  <span
                    className={`jdm-runbook-progress-fill jdm-runbook-progress-fill-${taskStatusTone(selectedTask.status)}`}
                    style={{ width: `${selectedProgress}%` }}
                  />
                </div>
                <strong>{selectedProgress}%</strong>
              </div>

              {evidenceReport ? (
                <div className="jdm-tabs jdm-runbook-focus-tabs" role="tablist" aria-label={t('jobs.pipeline.taskViewLabel')}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={focusTab === 'overview'}
                    className={`jdm-tab ${focusTab === 'overview' ? 'active' : ''}`}
                    onClick={() => setRequestedFocusTab('overview')}
                  >
                    {t('jobs.pipeline.overview')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={focusTab === 'report'}
                    className={`jdm-tab ${focusTab === 'report' ? 'active' : ''}`}
                    onClick={() => setRequestedFocusTab('report')}
                  >
                    {evidenceReport.kind === 'errors' ? t('jobs.pipeline.errorReport') : t('jobs.pipeline.fileReport')}
                  </button>
                </div>
              ) : null}

              {focusTab === 'report' ? <TaskEvidencePages jobId={jobId} task={selectedTask} /> : null}

              {focusTab === 'overview' && taskStage(selectedTask) === 'download' ? (
                <section
                  className="jdm-runbook-media"
                  aria-label={t('jobs.pipeline.mediaLabel', { name: taskTitle(selectedTask) })}
                >
                  <header className="jdm-runbook-media-heading">
                    <span>{t('jobs.pipeline.files')}</span>
                    <div className="jdm-runbook-media-summary">
                      <strong>{t('jobs.pipeline.fileCount', { count: totalMediaCount })}</strong>
                      {activeMediaCount > 0 ? <span>{t('jobs.pipeline.active', { count: activeMediaCount })}</span> : null}
                      {fileCounts ? (
                        <>
                          {fileCounts.downloaded > 0 ? <span>{t('jobs.pipeline.downloaded', { count: fileCounts.downloaded })}</span> : null}
                          {fileCounts.skipped > 0 ? <span>{t('jobs.pipeline.skipped', { count: fileCounts.skipped })}</span> : null}
                          {fileCounts.failed > 0 ? <span>{t('jobs.pipeline.failed', { count: fileCounts.failed })}</span> : null}
                        </>
                      ) : (
                        <>
                          {queuedMediaCount > 0 ? <span>{t('jobs.pipeline.queued', { count: queuedMediaCount })}</span> : null}
                          {completeMediaCount > 0 ? <span>{t('jobs.pipeline.complete', { count: completeMediaCount })}</span> : null}
                        </>
                      )}
                    </div>
                  </header>

                  {mediaEntries.length > 0 ? (
                    <div
                      className="jdm-runbook-media-results"
                      aria-label={t('jobs.pipeline.filesLabel', { name: taskTitle(selectedTask) })}
                    >
                      {mediaEntries.slice(0, shownMediaCount).map((entry) => {
                        const percent = mediaProgress(entry);
                        const state = normalizedMediaState(entry.status, entry.isLive);
                        const filename = fileName(entry.path || entry.url) || t('jobs.pipeline.mediaFallback', { id: entry.mediaId || t('jobs.pipeline.fileWord') });
                        const sizeLabel = transferSizeLabel(entry);
                        const isExpanded = expandedMediaKey === entry.key;
                        const mediaUrl = isExpanded ? (mediaPreviewUrls(entry, selectedTask, jobId)[0] ?? null) : null;
                        return (
                          <div key={entry.key} className={`jdm-runbook-file ${isExpanded ? 'is-expanded' : ''}`}>
                            <button
                              type="button"
                              className="jdm-runbook-file-row"
                              title={entry.path || undefined}
                              aria-expanded={isExpanded}
                              aria-label={t('jobs.pipeline.fileRow', { name: filename, state: mediaStateLabel(t, state), percent })}
                              onClick={() => setExpandedMediaKey(isExpanded ? null : entry.key)}
                            >
                              <MediaPreview entry={entry} task={selectedTask} jobId={jobId} />
                              <span className="jdm-runbook-file-body">
                                <span className="jdm-runbook-file-name">
                                  <strong>{filename}</strong>
                                  <b>{percent}%</b>
                                </span>
                                <span className="jdm-runbook-file-meta">
                                  <span className={`jdm-runbook-transfer-state is-${state}`}>
                                    <i aria-hidden="true" />
                                    {mediaStateLabel(t, state)}
                                  </span>
                                  {sizeLabel ? <span>{sizeLabel}</span> : null}
                                  {entry.speedBps ? <span>{formatRate(entry.speedBps)}</span> : null}
                                </span>
                                <span className={`jdm-runbook-media-progress is-${state}`} aria-hidden="true">
                                  <span style={{ width: `${percent}%` }} />
                                </span>
                              </span>
                            </button>
                            {isExpanded ? (
                              <div className="jdm-runbook-file-detail">
                                <span>
                                  {selectedTask.content_type || t('jobs.pipeline.allMedia')}
                                  {entry.mediaId ? ` · #${entry.mediaId}` : ''}
                                </span>
                                <code>{entry.path || entry.url || t('jobs.pipeline.destinationMissing')}</code>
                                <div className="jdm-runbook-media-actions">
                                  <button
                                    type="button"
                                    className="btn btn-secondary"
                                    disabled={!entry.path}
                                    onClick={() => {
                                      if (entry.path) void copyText(entry.path);
                                    }}
                                  >
                                    {t('jobs.pipeline.copyPath')}
                                  </button>
                                  {mediaUrl ? (
                                    <a className="btn btn-secondary" href={mediaUrl} target="_blank" rel="noreferrer">
                                      {t('jobs.pipeline.openMedia')}
                                    </a>
                                  ) : null}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                      {mediaEntries.length > shownMediaCount ? (
                        <small className="jdm-runbook-media-more">
                          {t('jobs.pipeline.moreResults', { count: mediaEntries.length - shownMediaCount })}
                        </small>
                      ) : null}
                    </div>
                  ) : (
                    <p className="jdm-runbook-media-empty">
                      {t('jobs.pipeline.telemetryPending')}
                    </p>
                  )}
                </section>
              ) : null}

              {selectedTask.error ? (
                <div className="jdm-runbook-decision">
                  <span>{t('jobs.pipeline.actionRequired')}</span>
                  <strong>{selectedTask.error}</strong>
                  <small>
                    {selectedDownloadErrors > 0
                      ? t('jobs.pipeline.transfersFailed', { count: selectedDownloadErrors })
                      : t('jobs.pipeline.reviewErrors')}
                  </small>
                </div>
              ) : null}

              {dependencies.length > 0 ? (
                <div className="jdm-runbook-dependencies">
                  <span>{t('jobs.pipeline.waitsFor')}</span>
                  {dependencies.map((dependency) => <code key={dependency}>{dependency}</code>)}
                </div>
              ) : null}
              {notices}
            </>
          ) : (
            <div className="jdm-empty">{emptyMessage}</div>
          )}
        </main>

        <aside className="jdm-runbook-summary" aria-label={t('jobs.pipeline.summaryLabel')}>
          <span className="jdm-runbook-eyebrow">{t('jobs.pipeline.summaryLabel')}</span>
          <div className="jdm-runbook-summary-state">
            <strong>{formatNumber(terminalCount)}</strong>
            <span>{t('jobs.pipeline.terminalTasks', { total: totalCount })}</span>
          </div>
          {isLiveJob && jobEta?.formattedRemaining ? (
            <div className="jdm-runbook-summary-eta">
              <span className="jdm-runbook-summary-eta-label">{t('jobs.pipeline.jobEta')}</span>
              <strong className="jdm-runbook-summary-eta-val">~{jobEta.formattedRemaining}</strong>
            </div>
          ) : null}
          <dl>
            <div><dt>{t('jobs.pipeline.running')}</dt><dd>{runningCount}</dd></div>
            <div><dt>{t('jobs.pipeline.ready')}</dt><dd>{readyCount}</dd></div>
            <div><dt>{t('jobs.pipeline.blocked')}</dt><dd>{blockedCount}</dd></div>
            <div><dt>{t('jobs.pipeline.deferred')}</dt><dd>{deferredCount}</dd></div>
            <div><dt>{t('jobs.pipeline.failedLabel')}</dt><dd>{failedCount}</dd></div>
          </dl>
          <div className="jdm-runbook-checkpoint">
            <span>{t('jobs.pipeline.checkpoint')}</span>
            <strong>{selectedTask ? taskLabel(selectedTask) : t('jobs.pipeline.noTaskSelected')}</strong>
            <small>{selectedTask ? `${taskStatusLabel(t, selectedTask.status)} · ${selectedProgress}%` : t('jobs.pipeline.waitingForTasks')}</small>
            {selectedTask ? (
              <>
                <dl className="jdm-runbook-numbers">
                  <div>
                    <dt>{t('jobs.pipeline.items')}</dt>
                    <dd>
                      <strong>{formatNumber(selectedTask.items_processed)}</strong>
                      <small>
                        {t('jobs.pipeline.itemsOf', { total: selectedTask.items_total ?? t('jobs.pipeline.unknown') })}
                        {inProgress.length > 0 ? ` · ${t('jobs.pipeline.inProgressCount', { count: inProgress.length })}` : ''}
                      </small>
                    </dd>
                  </div>
                  <div>
                    <dt>{t('jobs.pipeline.written')}</dt>
                    <dd>
                      <strong>{formatTransferBytes(writtenBytes)}</strong>
                      <small>{expectedTaskBytes ? t('jobs.pipeline.writtenOf', { total: formatTransferBytes(expectedTaskBytes) }) : t('jobs.pipeline.sizeUnknown')}</small>
                    </dd>
                  </div>
                  <div>
                    <dt>{t('jobs.pipeline.speed')}</dt>
                    <dd>
                      <strong>{formatRate(speedBps)}</strong>
                      <small>
                        {!speedBps
                          ? t('jobs.pipeline.notReported')
                          : nowBps !== null
                            ? t('jobs.pipeline.speedNow')
                            : latestBps
                              ? t('jobs.pipeline.speedLatest')
                              : t('jobs.pipeline.speedAverage')}
                        {averageBps && speedBps !== averageBps
                          ? ` · ${t('jobs.pipeline.speedAverageOf', { rate: formatRate(averageBps) })}`
                          : ''}
                      </small>
                    </dd>
                  </div>
                  <div>
                    <dt>{t('jobs.pipeline.worker')}</dt>
                    <dd>
                      <strong>{selectedLiveTransfer?.workerId || workerId || taskWorker(selectedTask)}</strong>
                      <small>
                        {t('jobs.pipeline.attempt', { current: taskAttempt(selectedTask).current, maximum: taskAttempt(selectedTask).maximum })}
                      </small>
                    </dd>
                  </div>
                  <div>
                    <dt>{t('jobs.pipeline.proxy')}</dt>
                    <dd>
                      <strong>
                        {selectedProxySummary?.flagEmoji ? `${selectedProxySummary.flagEmoji} ` : ''}
                        {selectedProxySummary?.activeHop?.is_direct
                          ? t('jobs.pipeline.direct')
                          : selectedProxySummary?.activeHop?.country ||
                            selectedProxySummary?.activeHop?.group ||
                            formatProxyHost(selectedProxySummary?.activeHop?.url)}
                      </strong>
                      <small>
                        {selectedProxySummary?.hasHops
                          ? selectedProxySummary.hopCount > 1
                            ? t('jobs.pipeline.hopOf', { current: selectedProxySummary.usedHopNumber || 1, total: selectedProxySummary.hopCount })
                            : t('jobs.pipeline.primaryRoute')
                          : t('jobs.pipeline.noProxy')}
                      </small>
                    </dd>
                  </div>
                </dl>

                {inProgress.length > 0 ? (
                  <section className="jdm-runbook-in-progress" aria-label={t('jobs.pipeline.inProgressLabel')}>
                    <span>{t('jobs.pipeline.inProgressLabel')}</span>
                    <ul>
                      {inProgress.slice(0, 8).map((transfer) => {
                        const name = fileName(transfer.path) || t('jobs.pipeline.mediaFallback', { id: transfer.mediaId || t('jobs.pipeline.fileWord') });
                        const percent =
                          transfer.processedBytes !== null && transfer.expectedBytes
                            ? Math.min(100, Math.round((transfer.processedBytes / transfer.expectedBytes) * 100))
                            : null;
                        return (
                          <li key={transfer.mediaId || transfer.path || name} title={transfer.path || undefined}>
                            <strong>{name}</strong>
                            <small>
                              {formatTransferBytes(transfer.processedBytes)}
                              {transfer.expectedBytes ? ` / ${formatTransferBytes(transfer.expectedBytes)}` : ''}
                              {percent !== null ? ` · ${percent}%` : ''}
                            </small>
                            <i aria-hidden="true"><b style={{ width: `${percent ?? 0}%` }} /></i>
                          </li>
                        );
                      })}
                    </ul>
                    {inProgress.length > 8 ? (
                      <small>{t('jobs.pipeline.inProgressMore', { count: inProgress.length - 8 })}</small>
                    ) : null}
                  </section>
                ) : null}

                {selectedProxySummary && selectedProxySummary.hasHops && (
                  <section
                    className="jdm-runbook-routes"
                    aria-label={t('jobs.pipeline.routesLabel')}
                  >
                    <span>{t('jobs.pipeline.route')}</span>
                    <ol>
                      {selectedProxySummary.hops.map((hop) => (
                        <li
                          key={hop.hop_number}
                          className={`is-${hop.status}`}
                          title={[t('jobs.pipeline.hop', { number: hop.hop_number }), hop.role_label, hop.country, hop.group, hop.masked_url].filter(Boolean).join(' · ')}
                        >
                          <i aria-hidden="true" />
                          {hop.flag_emoji ? <span>{hop.flag_emoji}</span> : null}
                          <strong>{hop.is_direct ? t('jobs.pipeline.direct') : formatProxyHost(hop.url)}</strong>
                          <small>{hop.status}</small>
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
              </>
            ) : null}
          </div>
          {actions ? <div className="jdm-runbook-summary-actions">{actions}</div> : null}
        </aside>
      </div>
    </div>
  );
}
