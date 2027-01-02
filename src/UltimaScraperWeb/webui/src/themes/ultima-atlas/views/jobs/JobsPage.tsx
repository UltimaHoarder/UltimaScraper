// Canonical jobs ledger for the WebUI. Queue behavior, API contracts, and
// recovery actions live in one implementation so registered themes cannot drift.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { getWebSocketBaseUrl } from '../../../../api/http';
import { cancelJob, deleteJobs, getJobs, pauseJob, prioritizeJob, resumeJob, retryJob } from '../../../../api/jobs';
import type { DeleteJobsRequest, JobListResponse } from '../../../../api/types/jobs';
import { JobCreator } from '../../../../components/jobs/JobCreator';
import { JobDetailsModal } from '../../../../features/jobs/components/JobDetailsModal';
import { JobsOperationsLedger } from '../../../../features/jobs/components/JobsOperationsLedger';
import {
  getNonOverlappingRefetchInterval,
  isJobLifecycleRefreshEvent,
  JOBS_LIST_POLL_INTERVAL_MS,
} from '../../../../features/jobs/lib/jobLiveRefresh';
import { getJobActionErrorMessage } from '../../../../features/jobs/lib/jobUtils';
import { ConfirmDialog } from '../../../../shared/ui/ConfirmDialog';
import { ToastPortal, type ToastPortalState } from '../../../../shared/ui/ToastPortal';
import { WorkspacePageHeader } from '../../../../shared/ui/WorkspacePageHeader';
import { OperationsNotice } from '../../../../shared/ui/operations/OperationsChrome';
import { isTypingTarget } from '../../../../shared/lib/keyboard';
import { useWebSocket, type WebSocketEvent } from '../../../../hooks/useWebSocket';
import { t, useI18n } from '../../../../i18n/i18n';
import './JobsPage.css';

interface JobsPageProps {
  showCreator?: boolean;
}

type JobEventType =
  | 'task_claimed'
  | 'task_started'
  | 'task_progress'
  | 'task_completed'
  | 'task_failed'
  | 'job_created'
  | 'job_started'
  | 'job_claimed'
  | 'job_tasks_routed'
  | 'job_materialized'
  | 'job_progress'
  | 'job_completed'
  | 'job_failed'
  | 'job_cancelled'
  | 'download_progress'
  | 'scrape_progress';

interface JobEvent {
  event?: JobEventType | string;
  type?: string;
  job_id?: string;
  id?: string;
}

const JOB_QUERY_REFRESH_COALESCE_MS = 500;

function positiveIntegerParam(value: string | null, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function pageSizeParam(value: string | null): number {
  const parsed = positiveIntegerParam(value, 50);
  return [25, 50, 100, 200].includes(parsed) ? parsed : 50;
}

const LEDGER_STATUSES = new Set([
  'all',
  'running',
  'pending',
  'failed',
  'completed',
  'cancelled',
]);

type DeleteTarget =
  | { kind: 'selected'; jobIds: string[] }
  | { kind: 'older'; hours: number };

function deleteTargetRequest(target: DeleteTarget): DeleteJobsRequest {
  return target.kind === 'selected'
    ? { job_ids: target.jobIds }
    : { older_than_hours: target.hours };
}

function deleteTargetLabel(target: DeleteTarget): string {
  if (target.kind === 'selected') {
    return t('jobs.page.selectedJobs', { count: target.jobIds.length });
  }
  if (target.hours === 24) return t('jobs.page.olderThanDay');
  return t('jobs.page.olderThanDays', { days: target.hours / 24 });
}

export function JobsPage({ showCreator = false }: JobsPageProps) {
  const i18n = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const [isCreatorOpen, setIsCreatorOpen] = useState(
    () => showCreator || searchParams.get('creator') === '1'
  );
  const [selectedJobId, setSelectedJobId] = useState<string | null>(
    () => searchParams.get('job') || null
  );
  const [statusFilter, setStatusFilter] = useState<string>(
    () => {
      const requestedStatus = searchParams.get('status') || 'all';
      return LEDGER_STATUSES.has(requestedStatus) ? requestedStatus : 'all';
    }
  );
  const [ownerFilter, setOwnerFilter] = useState<string>(() => searchParams.get('owner') || 'all');
  const [typeFilter, setTypeFilter] = useState<string>(() => searchParams.get('type') || 'all');
  const [scheduleFilter, setScheduleFilter] = useState<'all' | 'scheduled' | 'manual'>(() => {
    const raw = searchParams.get('schedule');
    return raw === 'scheduled' || raw === 'manual' ? raw : 'all';
  });
  const [showApiCommands, setShowApiCommands] = useState(false);
  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('q') || '');
  const [queueNotice, setQueueNotice] = useState<ToastPortalState | null>(null);
  const [page, setPage] = useState(() => positiveIntegerParam(searchParams.get('page'), 1));
  const [pageSize, setPageSize] = useState(() => pageSizeParam(searchParams.get('rows')));
  const [cancelTargetJobIds, setCancelTargetJobIds] = useState<string[]>([]);
  const [deleteProgress, setDeleteProgress] = useState<{ completed: number; total: number; failed: number; rows?: number; table?: string }>({ completed: 0, total: 0, failed: 0 });
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [latestDownloadEvents, setLatestDownloadEvents] = useState<Record<string, WebSocketEvent>>({});
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRefreshJobIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (queueNotice?.type !== 'success') return;
    const timer = window.setTimeout(() => setQueueNotice(null), 8_000);
    return () => window.clearTimeout(timer);
  }, [queueNotice]);

  const statusQueryFilter = statusFilter === 'all' ? undefined : statusFilter;
  const trimmedSearchQuery = searchQuery.trim();

  const refreshJobs = useCallback(() => {
    return queryClient.invalidateQueries(
      { queryKey: ['jobs'], refetchType: 'active' },
      { cancelRefetch: false },
    );
  }, [queryClient]);

  const scheduleJobQueryRefresh = useCallback(
    (jobId: string) => {
      pendingRefreshJobIdsRef.current.add(jobId);
      if (refreshTimerRef.current) return;

      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null;
        const jobIds = [...pendingRefreshJobIdsRef.current];
        pendingRefreshJobIdsRef.current.clear();

        void refreshJobs();
        for (const pendingJobId of jobIds) {
          void queryClient.invalidateQueries(
            { queryKey: ['jobDetails', pendingJobId], refetchType: 'active' },
            { cancelRefetch: false },
          );
          void queryClient.invalidateQueries(
            { queryKey: ['jobTaskPage', pendingJobId], refetchType: 'active' },
            { cancelRefetch: false },
          );
        }
      }, JOB_QUERY_REFRESH_COALESCE_MS);
    },
    [queryClient, refreshJobs],
  );

  useEffect(() => {
    const pendingRefreshJobIds = pendingRefreshJobIdsRef.current;
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
      pendingRefreshJobIds.clear();
    };
  }, []);

  const handleWebSocketMessage = useCallback(
    (wsEvent: WebSocketEvent) => {
      const event = wsEvent as unknown as JobEvent;
      const eventName = (event.event ?? event.type ?? '').toString();
      if (eventName === 'job_resync') {
        // Reconnected: events may have been missed while offline.
        void refreshJobs();
        return;
      }
      const jobId = event.job_id ?? event.id;
      if (!eventName || !jobId) return;

      const jobIdLower = jobId.toLowerCase();
      if (jobIdLower === 'api' || jobIdLower.startsWith('test-') || jobIdLower.startsWith('api-')) {
        return;
      }
      const transportType = String(event.type ?? '');
      if (
        eventName === 'download_progress' ||
        transportType === 'download_status' ||
        eventName.startsWith('download_')
      ) {
        if (jobId === selectedJobId) {
          setLatestDownloadEvents({ [jobId]: wsEvent });
        }
      }
      if (!isJobLifecycleRefreshEvent(eventName)) return;

      scheduleJobQueryRefresh(jobId);
    },
    [refreshJobs, scheduleJobQueryRefresh, selectedJobId]
  );

  useWebSocket({
    url: `${getWebSocketBaseUrl()}/ws/events`,
    // Job-level changes, plus every event (live progress) for the selected job.
    topics: selectedJobId ? ['jobs', `job:${selectedJobId}`] : ['jobs'],
    onMessage: handleWebSocketMessage,
  });

  const typeQueryFilter = !typeFilter || typeFilter === 'all' ? undefined : typeFilter;
  const ownerQueryFilter = !ownerFilter || ownerFilter === 'all' ? undefined : ownerFilter;
  const scheduleQueryFilter = !scheduleFilter || scheduleFilter === 'all' ? undefined : scheduleFilter;

  const { data, isLoading, isFetching } = useQuery({
    queryKey: [
      'jobs',
      statusQueryFilter,
      page,
      pageSize,
      trimmedSearchQuery,
      showApiCommands,
      typeQueryFilter,
      ownerQueryFilter,
      scheduleQueryFilter,
    ],
    queryFn: () =>
      getJobs(
        statusQueryFilter,
        page,
        pageSize,
        trimmedSearchQuery || undefined,
        false,
        showApiCommands,
        typeQueryFilter,
        ownerQueryFilter,
        scheduleQueryFilter,
      ),
    refetchInterval: (query) =>
      getNonOverlappingRefetchInterval(query, JOBS_LIST_POLL_INTERVAL_MS),
    refetchIntervalInBackground: false,
    retry: 0,
  });

  const jobs = useMemo(() => data?.jobs ?? [], [data?.jobs]);
  const resolvedSelectedJobId = useMemo(() => {
    if (!selectedJobId) return null;
    return jobs.some((job) => job.job_id === selectedJobId) ? selectedJobId : null;
  }, [jobs, selectedJobId]);

  useEffect(() => {
    const nextParams = new URLSearchParams(searchParams);
    if (statusFilter !== 'all') nextParams.set('status', statusFilter);
    else nextParams.delete('status');
    if (ownerFilter !== 'all') nextParams.set('owner', ownerFilter);
    else nextParams.delete('owner');
    if (typeFilter !== 'all') nextParams.set('type', typeFilter);
    else nextParams.delete('type');
    if (scheduleFilter !== 'all') nextParams.set('schedule', scheduleFilter);
    else nextParams.delete('schedule');
    if (trimmedSearchQuery) nextParams.set('q', trimmedSearchQuery);
    else nextParams.delete('q');
    if (page > 1) nextParams.set('page', String(page));
    else nextParams.delete('page');
    if (pageSize !== 50) nextParams.set('rows', String(pageSize));
    else nextParams.delete('rows');
    if (resolvedSelectedJobId) nextParams.set('job', resolvedSelectedJobId);
    else nextParams.delete('job');
    if (isCreatorOpen && !showCreator) nextParams.set('creator', '1');
    else nextParams.delete('creator');

    if (nextParams.toString() !== searchParams.toString()) {
      setSearchParams(nextParams, { replace: true });
    }
  }, [
    isCreatorOpen,
    ownerFilter,
    page,
    pageSize,
    resolvedSelectedJobId,
    scheduleFilter,
    searchParams,
    setSearchParams,
    showCreator,
    statusFilter,
    trimmedSearchQuery,
    typeFilter,
  ]);

  const cancelJobMutation = useMutation({
    mutationFn: async (jobIds: string[]) => {
      const results = await Promise.allSettled(jobIds.map((jobId) => cancelJob(jobId)));
      return {
        attempted: jobIds.length,
        succeeded: results.filter((result) => result.status === 'fulfilled').length,
        failures: results
          .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
          .map((result) => result.reason as unknown),
      };
    },
    onSuccess: (result) => {
      const failed = result.attempted - result.succeeded;
      setQueueNotice({
        type: failed > 0 ? (result.succeeded > 0 ? 'warning' : 'error') : 'success',
        message: failed > 0
          ? t('jobs.page.cancelPartial', { count: result.succeeded, failed, reason: getJobActionErrorMessage(result.failures[0], t('jobs.page.reviewFailedEntries')) })
          : t('jobs.page.cancelRequested', { count: result.succeeded }),
      });
      void refreshJobs();
    },
  });

  const prioritizeJobMutation = useMutation({
    mutationFn: async (jobIds: string[]) => {
      const results = await Promise.allSettled(jobIds.map((jobId) => prioritizeJob(jobId)));
      return {
        attempted: jobIds.length,
        succeeded: results.filter((result) => result.status === 'fulfilled').length,
        failures: results
          .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
          .map((result) => result.reason as unknown),
      };
    },
    onSuccess: (result) => {
      const failed = result.attempted - result.succeeded;
      setQueueNotice({
        type: failed > 0 ? (result.succeeded > 0 ? 'warning' : 'error') : 'success',
        message: failed > 0
          ? t('jobs.page.prioritizedPartial', { count: result.succeeded, failed, reason: getJobActionErrorMessage(result.failures[0], t('jobs.page.reviewFailedEntries')) })
          : t('jobs.page.prioritized', { count: result.succeeded }),
      });
      void refreshJobs();
    },
  });

  const retryJobsMutation = useMutation({
    mutationFn: async (jobIds: string[]) => {
      const results = await Promise.allSettled(jobIds.map((jobId) => retryJob(jobId)));
      return {
        attempted: jobIds.length,
        succeeded: results.filter((result) => result.status === 'fulfilled').length,
        failures: results
          .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
          .map((result) => result.reason as unknown),
      };
    },
    onSuccess: (result) => {
      const failed = result.attempted - result.succeeded;
      setQueueNotice({
        type: failed > 0 ? (result.succeeded > 0 ? 'warning' : 'error') : 'success',
        message: failed > 0
          ? t('jobs.page.retriedPartial', { count: result.succeeded, failed, reason: getJobActionErrorMessage(result.failures[0], t('jobs.page.reviewFailedEntries')) })
          : t('jobs.page.retried', { count: result.succeeded }),
      });
      void refreshJobs();
    },
  });

  const pauseResumeJobMutation = useMutation({
    mutationFn: ({ jobId, action }: { jobId: string; action: 'pause' | 'resume' }) =>
      action === 'pause' ? pauseJob(jobId) : resumeJob(jobId),
    onSuccess: (_job, { action }) => {
      setQueueNotice({ type: 'success', message: action === 'pause' ? t('jobs.page.paused') : t('jobs.page.resumed') });
      void refreshJobs();
    },
    onError: (error, { action }) => {
      setQueueNotice({
        type: 'error',
        message: getJobActionErrorMessage(error, action === 'pause' ? t('jobs.page.pauseFailed') : t('jobs.page.resumeFailed')),
      });
    },
  });

  const deleteJobsMutation = useMutation({
    mutationFn: (target: DeleteTarget) => {
      setDeleteProgress({ completed: 0, total: 0, failed: 0 });
      return deleteJobs(deleteTargetRequest(target), (progress) => {
        setDeleteProgress({ ...progress, failed: progress.failed ?? 0 });
        if (progress.status && progress.job_id) {
          queryClient.setQueriesData<JobListResponse>({ queryKey: ['jobs'] }, (cached) =>
            cached ? { ...cached, jobs: cached.jobs.map((job) => job.job_id === progress.job_id
              ? { ...job, status: progress.status! } : job) } : cached);
          scheduleJobQueryRefresh(progress.job_id);
        }
      });
    },
    onSuccess: (result) => {
      setDeleteTarget(null);
      setQueueNotice({
        type: result.failed > 0 ? (result.deleted + (result.queued ?? 0) > 0 ? 'warning' : 'error') : 'success',
        message: result.failed > 0
          ? t('jobs.page.deletionPartial', {
            queued: result.queued ?? 0,
            failed: result.failed,
            reason: getJobActionErrorMessage({ message: result.failures[0]?.error }, t('jobs.page.reviewFailedJobs')),
          })
          : result.queued
            ? t('jobs.page.deletionQueued', { count: result.queued })
            : t('jobs.page.deleted', { count: result.deleted }),
      });
      void refreshJobs();
    },
    onError: (error) => {
      setQueueNotice({ type: 'error', message: getJobActionErrorMessage(error, t('jobs.page.deletionFailed')) });
    },
  });

  const handleJobCreated = useCallback(
    () => {
      setIsCreatorOpen(false);
      void refreshJobs();
      navigate('/jobs');
    },
    [navigate, refreshJobs]
  );

  const activeSelectedJob = useMemo(() => {
    if (!resolvedSelectedJobId) return null;
    return jobs.find((job) => job.job_id === resolvedSelectedJobId) ?? null;
  }, [jobs, resolvedSelectedJobId]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        isTypingTarget(event.target)
      ) {
        return;
      }

      if (event.key === 'Escape') {
        if (isCreatorOpen) {
          event.preventDefault();
          setIsCreatorOpen(false);
          return;
        }

        if (resolvedSelectedJobId) {
          event.preventDefault();
          setSelectedJobId(null);
        }
        return;
      }

      if (
        event.key.toLowerCase() === 'n' &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        setIsCreatorOpen(true);
        return;
      }

      if (
        isCreatorOpen ||
        resolvedSelectedJobId ||
        (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
      ) {
        return;
      }

      if (!jobs.length) {
        return;
      }

      event.preventDefault();
      const currentIndex = resolvedSelectedJobId
        ? jobs.findIndex((job) => job.job_id === resolvedSelectedJobId)
        : -1;

      const nextIndex =
        event.key === 'ArrowDown'
          ? Math.min(currentIndex + 1, jobs.length - 1)
          : currentIndex === -1
            ? jobs.length - 1
            : Math.max(currentIndex - 1, 0);

      setSelectedJobId(jobs[nextIndex]?.job_id ?? null);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCreatorOpen, jobs, resolvedSelectedJobId]);

  const total = data?.total ?? 0;
  const isMutating =
    cancelJobMutation.isPending || prioritizeJobMutation.isPending || retryJobsMutation.isPending
    || pauseResumeJobMutation.isPending || deleteJobsMutation.isPending;

  return (
    <div className="jobs-page operations-ledger-page">
      <ToastPortal toast={queueNotice} onDismiss={() => setQueueNotice(null)} />
      {isCreatorOpen ? (
        <>
          <WorkspacePageHeader
            eyebrow={i18n.t('jobs.page.eyebrow')}
            title={i18n.t('jobs.page.createTitle')}
            subtitle={i18n.t('jobs.page.createSubtitle')}
            icon="◇"
          />
          <OperationsNotice
            tone="info"
            title={i18n.t('jobs.page.builderTitle')}
            actions={
              <button className="ops-action ops-action-secondary" onClick={() => setIsCreatorOpen(false)}>
                {i18n.t('jobs.page.backToLedger')}
              </button>
            }
          >
            {i18n.t('jobs.page.builderNotice')}
          </OperationsNotice>
          <div className="creator-section">
            <JobCreator onJobCreated={handleJobCreated} onCancel={() => setIsCreatorOpen(false)} />
          </div>
        </>
      ) : (
        <>
          <JobsOperationsLedger
            jobs={jobs}
            showApiCommands={showApiCommands}
            onShowApiCommandsChange={(value) => {
              setShowApiCommands(value);
              setPage(1);
            }}
            total={total}
            page={page}
            pageSize={pageSize}
            searchQuery={searchQuery}
            statusFilter={statusFilter}
            selectedJobId={resolvedSelectedJobId}
            isLoading={isLoading}
            isFetching={isFetching && !isLoading}
            isMutating={isMutating}
            onSearchChange={(value) => {
              setSearchQuery(value);
              setPage(1);
            }}
            onStatusFilterChange={(value) => {
              setStatusFilter(value);
              setPage(1);
            }}
            ownerFilter={ownerFilter}
            onOwnerFilterChange={(value) => {
              setOwnerFilter(value);
              setPage(1);
            }}
            typeFilter={typeFilter}
            onTypeFilterChange={(value) => {
              setTypeFilter(value);
              setPage(1);
            }}
            scheduleFilter={scheduleFilter}
            onScheduleFilterChange={(value) => {
              setScheduleFilter(value);
              setPage(1);
            }}
            availableTypes={data?.available_types}
            availableOwners={data?.available_owners}
            onPageChange={setPage}
            onPageSizeChange={(value) => {
              setPageSize(value);
              setPage(1);
            }}
            onJobClick={(job) => setSelectedJobId(job.job_id)}
            onPrioritizeJobs={(jobIds) => prioritizeJobMutation.mutate(jobIds)}
            onRetryJobs={(jobIds) => retryJobsMutation.mutate(jobIds)}
            onPauseResumeJob={(jobId, action) => pauseResumeJobMutation.mutate({ jobId, action })}
            onRequestCancelJobs={setCancelTargetJobIds}
            onRequestDeleteJobs={(jobIds) => setDeleteTarget({ kind: 'selected', jobIds })}
            onRequestDeleteOlderThan={(hours) => setDeleteTarget({ kind: 'older', hours })}
            onNewJob={() => setIsCreatorOpen(true)}
            onNotice={(message) => setQueueNotice({ type: 'success', message })}
          />

          {activeSelectedJob ? (
            <JobDetailsModal
              key={activeSelectedJob.job_id}
              job={activeSelectedJob}
              liveEvent={latestDownloadEvents[activeSelectedJob.job_id] ?? null}
              onClose={() => setSelectedJobId(null)}
            />
          ) : null}
        </>
      )}

      <ConfirmDialog
        isOpen={cancelTargetJobIds.length > 0}
        title={i18n.t('jobs.page.cancelTitle', { count: cancelTargetJobIds.length })}
        description={
          cancelTargetJobIds.length === 1
            ? i18n.t('jobs.page.cancelOne', { id: cancelTargetJobIds[0] })
            : cancelTargetJobIds.length > 1
              ? i18n.t('jobs.page.cancelMany', { count: cancelTargetJobIds.length })
            : ''
        }
        confirmLabel={i18n.t('jobs.page.cancelConfirm', { count: cancelTargetJobIds.length })}
        isPending={cancelJobMutation.isPending}
        onClose={() => setCancelTargetJobIds([])}
        onConfirm={() => {
          if (cancelTargetJobIds.length === 0) return;
          cancelJobMutation.mutate(cancelTargetJobIds);
          setCancelTargetJobIds([]);
        }}
      />

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        title={deleteTarget ? i18n.t('jobs.page.deleteTitle', { target: deleteTargetLabel(deleteTarget) }) : i18n.t('jobs.page.deleteTitleFallback')}
        description={
          deleteTarget?.kind === 'selected'
            ? i18n.t('jobs.page.deleteSelected')
            : i18n.t('jobs.page.deleteMatching')
        }
        confirmLabel={i18n.t('jobs.page.deleteConfirm')}
        isPending={deleteJobsMutation.isPending}
        progress={deleteProgress}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) deleteJobsMutation.mutate(deleteTarget);
        }}
      />

    </div>
  );
}
