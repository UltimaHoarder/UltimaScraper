import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

import type { Job } from '../../../api/types/jobs';
import { WorkspacePageHeader } from '../../../shared/ui/WorkspacePageHeader';
import {
  getJobPreparationProgress,
  getScheduleLabel,
  resolveEffectiveJobStatus,
  taskTypeLabel,
  timeAgo,
} from '../lib/jobUtils';
import './JobsOperationsLedger.css';
import { copyText } from '../../../utils/clipboard';
import { formatNumber, getFormatLocale, t, useI18n, type MessageKey } from '../../../i18n/i18n';
import { jobStatusLabel } from '../../../i18n/statusLabels';

type LedgerSort = 'created' | 'priority' | 'progress';
type SortDirection = 'asc' | 'desc';
type ScheduleFilter = 'all' | 'scheduled' | 'manual';
type OptionalColumn =
  | 'owner'
  | 'type'
  | 'target'
  | 'priority'
  | 'progress'
  | 'workers'
  | 'success'
  | 'errors'
  | 'schedule';

interface JobsOperationsLedgerProps {
  jobs: Job[];
  showApiCommands?: boolean;
  onShowApiCommandsChange?: (value: boolean) => void;
  total: number;
  page: number;
  pageSize: number;
  statusFilter: string;
  searchQuery: string;
  selectedJobId?: string | null;
  isLoading?: boolean;
  isFetching?: boolean;
  isMutating?: boolean;
  onSearchChange: (value: string) => void;
  onStatusFilterChange: (value: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onJobClick: (job: Job) => void;
  onPrioritizeJobs: (jobIds: string[]) => void;
  onRetryJobs: (jobIds: string[]) => void;
  onPauseResumeJob?: (jobId: string, action: 'pause' | 'resume') => void;
  onRequestCancelJobs: (jobIds: string[]) => void;
  onRequestDeleteJobs: (jobIds: string[]) => void;
  ownerFilter?: string;
  onOwnerFilterChange?: (value: string) => void;
  typeFilter?: string;
  onTypeFilterChange?: (value: string) => void;
  scheduleFilter?: ScheduleFilter;
  onScheduleFilterChange?: (value: ScheduleFilter) => void;
  availableTypes?: string[];
  availableOwners?: string[];
  onRequestDeleteOlderThan: (hours: number) => void;
  onNewJob: () => void;
  onNotice: (message: string) => void;
}

const STATUS_OPTIONS: Array<{ key: string; label: MessageKey }> = [
  { key: 'all', label: 'jobs.ledger.statuses.all' },
  { key: 'running', label: 'jobs.ledger.statuses.running' },
  { key: 'pending', label: 'jobs.ledger.statuses.pending' },
  { key: 'failed', label: 'jobs.ledger.statuses.failed' },
  { key: 'completed', label: 'jobs.ledger.statuses.completed' },
  { key: 'cancelled', label: 'jobs.ledger.statuses.cancelled' },
  { key: 'deleting', label: 'jobs.ledger.statuses.deleting' },
] as const;

const OPTIONAL_COLUMNS: Array<{ key: OptionalColumn; label: MessageKey }> = [
  { key: 'owner', label: 'jobs.ledger.columns.owner' },
  { key: 'type', label: 'jobs.ledger.columns.type' },
  { key: 'target', label: 'jobs.ledger.columns.target' },
  { key: 'priority', label: 'jobs.ledger.columns.priority' },
  { key: 'progress', label: 'jobs.ledger.columns.progress' },
  { key: 'workers', label: 'jobs.ledger.columns.workers' },
  { key: 'success', label: 'jobs.ledger.columns.success' },
  { key: 'errors', label: 'jobs.ledger.columns.errors' },
  { key: 'schedule', label: 'jobs.ledger.columns.schedule' },
];

const DEFAULT_COLUMNS = new Set<OptionalColumn>(OPTIONAL_COLUMNS.map(({ key }) => key));

const DELETE_AGE_OPTIONS: Array<{ hours: number; label: MessageKey; detail: MessageKey }> = [
  { hours: 24, label: 'jobs.ledger.deleteAges.day.label', detail: 'jobs.ledger.deleteAges.day.detail' },
  { hours: 24 * 7, label: 'jobs.ledger.deleteAges.week.label', detail: 'jobs.ledger.deleteAges.week.detail' },
  { hours: 24 * 30, label: 'jobs.ledger.deleteAges.month.label', detail: 'jobs.ledger.deleteAges.month.detail' },
  { hours: 24 * 90, label: 'jobs.ledger.deleteAges.quarter.label', detail: 'jobs.ledger.deleteAges.quarter.detail' },
] as const;

function isScheduled(job: Job): boolean {
  return Boolean(job.is_scheduled || job.scheduled_for || job.interval_seconds || job.cron);
}

function jobStats(job: Job) {
  const total = job.task_stats?.total ?? job.task_count ?? 0;
  const completed = job.task_stats?.completed ?? job.completed_tasks ?? 0;
  const failed = job.task_stats?.failed ?? job.failed_tasks ?? 0;
  const active = job.task_stats?.inflight ?? 0;
  const terminal = Math.min(total || completed + failed, completed + failed);
  const preparation = job.status === 'deleting' ? null : getJobPreparationProgress(job);
  const progress = job.status === 'deleting'
    ? Math.min(99, Math.round(((job.deletion_progress?.completed_stages ?? 0) / (job.deletion_progress?.total_stages ?? 10)) * 100))
    : preparation
    ? preparation.percent
    : total > 0
      ? Math.min(100, Math.round((terminal / total) * 100))
      : job.status === 'completed'
        ? 100
        : 0;
  const success = terminal > 0 ? (completed / terminal) * 100 : null;
  const errors = Math.max(job.error_stats?.total ?? 0, failed);
  const effectiveStatus = resolveEffectiveJobStatus(job.status, job.task_stats, progress);

  return { total, completed, failed, active, terminal, progress, success, errors, effectiveStatus };
}

function primaryTaskType(job: Job): string {
  if (job.job_type) return taskTypeLabel(job.job_type);
  const typeCounts = Object.entries(job.task_stats?.task_type_counts ?? {});
  if (typeCounts.length > 0) {
    typeCounts.sort((left, right) => right[1] - left[1]);
    const [taskType, count] = typeCounts[0];
    const remainder = Math.max(0, typeCounts.length - 1);
    return `${taskTypeLabel(taskType)}${remainder > 0 ? ` +${remainder}` : ''}${count > 1 ? ` · ${count}` : ''}`;
  }
  return t('jobs.ledger.generalJob');
}

function compactTaskCount(count: number): string {
  const compact = (value: number) => value.toFixed(1).replace(/\.0$/, '');
  if (count >= 1_000_000) return `${compact(count / 1_000_000)}m`;
  if (count >= 1_000) return `${compact(count / 1_000)}k`;
  return count.toLocaleString();
}

function jobTarget(job: Job): { label: string; detail: string; compactDetail: string } {
  const usernames = Array.from(
    new Set((job.tasks ?? []).map((task) => task.username).filter((value): value is string => Boolean(value)))
  );
  const stats = jobStats(job);
  const detail = t('jobs.ledger.tasks', { count: stats.total });
  const compactDetail = compactTaskCount(stats.total);
  if (usernames.length > 0) {
    return {
      label: `@${usernames[0].replace(/^@/, '')}${usernames.length > 1 ? ` +${usernames.length - 1}` : ''}`,
      detail,
      compactDetail,
    };
  }
  const siteKey = job.site?.trim().toLowerCase().replace(/[-_\s]/g, '');
  const knownSites: Record<string, string> = {
    darkfans: 'DarkFans',
    fansly: 'Fansly',
    loyalfans: 'LoyalFans',
    onlyfans: 'OnlyFans',
    privacy: 'Privacy',
  };
  return {
    label: siteKey
      ? knownSites[siteKey] ?? job.site!.replace(/(^|[-_])([a-z])/g, (_match, lead: string, char: string) => `${lead ? ' ' : ''}${char.toUpperCase()}`)
      : t('jobs.ledger.crossSite'),
    detail,
    compactDetail,
  };
}

function priorityDetails(job: Job): { label: string; tone: string; rank: number } {
  const priority = Number(job.priority ?? 0);
  if (priority < 0) return { label: t('jobs.ledger.priorityFront'), tone: 'front', rank: 3 };
  if (priority === 0) return { label: t('jobs.ledger.priorityStandard'), tone: 'standard', rank: 2 };
  return { label: `P${priority}`, tone: 'deferred', rank: 1 };
}

function jobCreatedLabel(job: Job): { primary: string; secondary: string; title: string } {
  const parsed = new Date(job.created_at);
  if (Number.isNaN(parsed.getTime())) {
    return { primary: job.created_at || '—', secondary: t('jobs.ledger.unknownTime'), title: job.created_at || '' };
  }
  return {
    primary: parsed.toLocaleTimeString(getFormatLocale(), { hour: '2-digit', minute: '2-digit' }),
    secondary: timeAgo(job.created_at),
    title: parsed.toLocaleString(getFormatLocale()),
  };
}

function formatSuccess(value: number | null): string {
  if (value === null) return '—';
  if (value >= 99.95) return '100%';
  return `${value.toFixed(value >= 99 ? 1 : 0)}%`;
}

function pageNumbers(page: number, pageCount: number): Array<number | 'ellipsis'> {
  const numbers = Array.from(
    new Set([1, page - 1, page, page + 1, pageCount].filter((value) => value >= 1 && value <= pageCount))
  ).sort((left, right) => left - right);
  const result: Array<number | 'ellipsis'> = [];
  numbers.forEach((value, index) => {
    if (index > 0 && value - numbers[index - 1] > 1) result.push('ellipsis');
    result.push(value);
  });
  return result;
}

export function JobsOperationsLedger({
  jobs,
  showApiCommands = false,
  onShowApiCommandsChange,
  total,
  page,
  pageSize,
  statusFilter,
  searchQuery,
  selectedJobId,
  isLoading = false,
  isFetching = false,
  isMutating = false,
  onSearchChange,
  onStatusFilterChange,
  onPageChange,
  onPageSizeChange,
  onJobClick,
  onPrioritizeJobs,
  onRetryJobs,
  onPauseResumeJob,
  onRequestCancelJobs,
  onRequestDeleteJobs,
  ownerFilter: propOwnerFilter,
  onOwnerFilterChange,
  typeFilter: propTypeFilter,
  onTypeFilterChange,
  scheduleFilter: propScheduleFilter,
  onScheduleFilterChange,
  availableTypes,
  availableOwners,
  onRequestDeleteOlderThan,
  onNewJob,
  onNotice,
}: JobsOperationsLedgerProps) {
  // Shadows the module `t` with the one that changes with the language.
  const { t } = useI18n();
  const [sort, setSort] = useState<LedgerSort>('created');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [localOwnerFilter, setLocalOwnerFilter] = useState('all');
  const [localTypeFilter, setLocalTypeFilter] = useState('all');
  const [localScheduleFilter, setLocalScheduleFilter] = useState<ScheduleFilter>('all');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [utilityMenu, setUtilityMenu] = useState<'columns' | 'deletion' | null>(null);
  const [rowMenu, setRowMenu] = useState<{
    jobId: string;
    top: number;
    left: number;
    flipUp: boolean;
  } | null>(null);
  const [visibleColumns, setVisibleColumns] = useState<Set<OptionalColumn>>(
    () => new Set(DEFAULT_COLUMNS)
  );

  const handleToggleRowMenu = (jobId: string, buttonEl: HTMLButtonElement) => {
    if (rowMenu?.jobId === jobId) {
      setRowMenu(null);
      return;
    }
    const rect = buttonEl.getBoundingClientRect();
    const estimatedMenuHeight = 170;
    const flipUp = rect.bottom + estimatedMenuHeight > window.innerHeight;
    setRowMenu({
      jobId,
      top: flipUp ? rect.top : rect.bottom + 4,
      left: rect.right,
      flipUp,
    });
  };

  const ownerFilter = propOwnerFilter !== undefined ? propOwnerFilter : localOwnerFilter;
  const setOwnerFilter = (value: string) => {
    if (onOwnerFilterChange) onOwnerFilterChange(value);
    else setLocalOwnerFilter(value);
  };

  const typeFilter = propTypeFilter !== undefined ? propTypeFilter : localTypeFilter;
  const setTypeFilter = (value: string) => {
    if (onTypeFilterChange) onTypeFilterChange(value);
    else setLocalTypeFilter(value);
  };

  const scheduleFilter = propScheduleFilter !== undefined ? propScheduleFilter : localScheduleFilter;
  const setScheduleFilter = (value: ScheduleFilter) => {
    if (onScheduleFilterChange) onScheduleFilterChange(value);
    else setLocalScheduleFilter(value);
  };

  const owners = useMemo(() => {
    const list = new Set<string>(availableOwners ?? []);
    jobs.forEach((job) => list.add(job.created_by || 'system'));
    if (ownerFilter && ownerFilter !== 'all') list.add(ownerFilter);
    return Array.from(list).sort();
  }, [availableOwners, jobs, ownerFilter]);

  const types = useMemo(() => {
    const list = new Set<string>();
    (availableTypes ?? []).forEach((t) => list.add(taskTypeLabel(t)));
    jobs.forEach((job) => list.add(primaryTaskType(job)));
    if (typeFilter && typeFilter !== 'all') list.add(typeFilter);
    return Array.from(list).sort();
  }, [availableTypes, jobs, typeFilter]);

  const isServerFiltered = Boolean(onTypeFilterChange || onOwnerFilterChange || onScheduleFilterChange);

  const visibleJobs = useMemo(() => {
    const locallyFiltered = isServerFiltered
      ? jobs
      : jobs.filter((job) => {
          if (ownerFilter !== 'all' && (job.created_by || 'system') !== ownerFilter) return false;
          if (typeFilter !== 'all' && primaryTaskType(job) !== typeFilter) return false;
          if (scheduleFilter === 'scheduled' && !isScheduled(job)) return false;
          if (scheduleFilter === 'manual' && isScheduled(job)) return false;
          return true;
        });

    return [...locallyFiltered].sort((left, right) => {
      let comparison = 0;
      if (sort === 'created') {
        comparison = new Date(left.created_at).getTime() - new Date(right.created_at).getTime();
      } else if (sort === 'priority') {
        comparison = priorityDetails(left).rank - priorityDetails(right).rank;
      } else {
        comparison = jobStats(left).progress - jobStats(right).progress;
      }
      return sortDirection === 'asc' ? comparison : -comparison;
    });
  }, [isServerFiltered, jobs, ownerFilter, scheduleFilter, sort, sortDirection, typeFilter]);

  // A new jobs list drops the selected jobs it no longer has. Done while
  // rendering rather than in an effect, so the stale selection never shows.
  const [selectionJobs, setSelectionJobs] = useState(jobs);
  if (selectionJobs !== jobs) {
    setSelectionJobs(jobs);
    const loadedIds = new Set(jobs.map((job) => job.job_id));
    setSelected((current) => {
      const next = new Set(Array.from(current).filter((jobId) => loadedIds.has(jobId)));
      if (next.size === current.size) return current;
      return next;
    });
  }

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest('.jobs-ledger-popover-anchor') ||
        target.closest('.jobs-ledger-row-actions') ||
        target.closest('.jobs-ledger-row-dropdown')
      ) {
        return;
      }
      setUtilityMenu(null);
      setRowMenu(null);
      setFiltersOpen(false);
    };

    const closeMenus = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setUtilityMenu(null);
      setRowMenu(null);
      setFiltersOpen(false);
    };

    const handleScrollOrResize = () => {
      setRowMenu(null);
    };

    window.addEventListener('keydown', closeMenus);
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      window.removeEventListener('keydown', closeMenus);
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, []);

  const selectedJobs = jobs.filter((job) => selected.has(job.job_id));
  const selectedActiveIds = selectedJobs
    .filter((job) => job.status === 'running' || job.status === 'pending')
    .map((job) => job.job_id);
  const selectedFailedIds = selectedJobs
    .filter((job) => job.status === 'failed')
    .map((job) => job.job_id);
  const allVisibleSelected = visibleJobs.length > 0 && visibleJobs.every((job) => selected.has(job.job_id));
  const activeFilterCount = Number(ownerFilter !== 'all') + Number(typeFilter !== 'all') + Number(scheduleFilter !== 'all');
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const firstVisible = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastVisible = Math.min(total, firstVisible + (isServerFiltered ? jobs.length : visibleJobs.length) - 1);
  const hasLocalFilters = !isServerFiltered && activeFilterCount > 0;
  const activeMenuJob = rowMenu ? visibleJobs.find((job) => job.job_id === rowMenu.jobId) ?? null : null;
  const activeMenuStats = activeMenuJob ? jobStats(activeMenuJob) : null;
  const canControlActive =
    activeMenuStats?.effectiveStatus === 'running' || activeMenuStats?.effectiveStatus === 'pending';
  // Only ledger runs can pause; the backend rejects pause for other engines.
  const pauseResumeAction = onPauseResumeJob && activeMenuJob?.execution_engine === 'ledger'
    ? activeMenuJob.status === 'paused' ? 'resume' : canControlActive ? 'pause' : null
    : null;

  const toggleSort = (nextSort: LedgerSort) => {
    if (sort === nextSort) {
      setSortDirection((current) => current === 'desc' ? 'asc' : 'desc');
      return;
    }
    setSort(nextSort);
    setSortDirection('desc');
  };

  const toggleSelection = (jobId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  };

  const toggleVisibleSelection = () => {
    setSelected((current) => {
      const next = new Set(current);
      if (allVisibleSelected) visibleJobs.forEach((job) => next.delete(job.job_id));
      else visibleJobs.forEach((job) => next.add(job.job_id));
      return next;
    });
  };

  const toggleColumn = (column: OptionalColumn) => {
    setVisibleColumns((current) => {
      const next = new Set(current);
      if (next.has(column)) next.delete(column);
      else next.add(column);
      return next;
    });
  };

  const copySelectedIds = async () => {
    try {
      await copyText(selectedJobs.map((job) => job.job_id).join('\n'));
      onNotice(t('jobs.ledger.copiedIds', { count: selectedJobs.length }));
    } catch {
      onNotice(t('jobs.ledger.clipboardUnavailable'));
    }
  };

  const columnVisible = (column: OptionalColumn) => visibleColumns.has(column);
  const columnCount = visibleColumns.size + 5;

  return (
    <section className="jobs-ledger" aria-label={t('jobs.ledger.label')}>
      <WorkspacePageHeader
        eyebrow={t('jobs.page.eyebrow')}
        title={t('jobs.ledger.title')}
        subtitle={t('jobs.ledger.subtitle', { count: total })}
        icon="◇"
        meta={(
          <div className="jobs-ledger-header-actions">
          <div className="jobs-ledger-popover-anchor">
            <button
              type="button"
              className="jobs-ledger-button jobs-ledger-delete-button"
              aria-expanded={utilityMenu === 'deletion'}
              aria-controls="jobs-ledger-delete-options"
              onClick={() => setUtilityMenu((current) => current === 'deletion' ? null : 'deletion')}
            >
              {t('jobs.ledger.deleteJobs')} <span aria-hidden="true">⌄</span>
            </button>
            {utilityMenu === 'deletion' ? (
              <div id="jobs-ledger-delete-options" className="jobs-ledger-popover" role="menu">
                <span>{t('jobs.ledger.cleanupOptions')}</span>
                <button
                  type="button"
                  role="menuitem"
                  disabled={selectedJobs.length === 0 || isMutating}
                  onClick={() => {
                    setUtilityMenu(null);
                    onRequestDeleteJobs(selectedJobs.map((job) => job.job_id));
                  }}
                >
                  <span>{t('jobs.ledger.deleteSelected')}</span>
                  <small>{selectedJobs.length > 0 ? t('jobs.page.selectedJobs', { count: selectedJobs.length }) : t('jobs.ledger.selectFirst')}</small>
                </button>
                {DELETE_AGE_OPTIONS.map((option) => (
                  <button
                    type="button"
                    role="menuitem"
                    key={option.hours}
                    disabled={isMutating}
                    onClick={() => {
                      setUtilityMenu(null);
                      onRequestDeleteOlderThan(option.hours);
                    }}
                  >
                    <span>{t(option.label)}</span>
                    <small>{t(option.detail)}</small>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button type="button" className="jobs-ledger-new" onClick={onNewJob}>
            <span aria-hidden="true">＋</span> {t('jobs.ledger.newJob')}
          </button>
          </div>
        )}
      />

      <div className="jobs-ledger-toolbar">
        <label className="jobs-ledger-search">
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            aria-label={t('jobs.ledger.searchLabel')}
            placeholder={t('jobs.ledger.searchPlaceholder')}
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
          />
        </label>
        <div className="jobs-ledger-statuses" role="group" aria-label={t('jobs.ledger.statusFilter')}>
          {STATUS_OPTIONS.map((option) => (
            <button
              type="button"
              key={option.key}
              aria-pressed={statusFilter === option.key}
              className={statusFilter === option.key ? 'is-active' : ''}
              onClick={() => onStatusFilterChange(option.key)}
            >
              {t(option.label)}
            </button>
          ))}
        </div>
        <div className="jobs-ledger-popover-anchor">
          <button
            type="button"
            className={`jobs-ledger-tool ${filtersOpen ? 'is-active' : ''} ${activeFilterCount > 0 ? 'has-active-filters' : ''}`}
            aria-expanded={filtersOpen}
            aria-controls="jobs-ledger-advanced-filters"
            onClick={() => {
              setFiltersOpen((current) => !current);
              setUtilityMenu(null);
            }}
          >
            {t('jobs.ledger.filters')} {activeFilterCount > 0 ? <b>{activeFilterCount}</b> : null}
          </button>
          {filtersOpen ? (
            <div
              id="jobs-ledger-advanced-filters"
              className="jobs-ledger-popover jobs-ledger-filters-popover"
              role="region"
              aria-label={t('jobs.ledger.advancedFilters')}
            >
              <div className="jobs-ledger-filters-popover-header">
                <div>
                  <span>{t('jobs.ledger.advancedFilters')}</span>
                  <small>{isServerFiltered ? t('jobs.ledger.serverFiltered') : t('jobs.ledger.localFiltered')}</small>
                </div>
                <button
                  type="button"
                  className="jobs-ledger-filters-clear-btn"
                  onClick={() => {
                    setOwnerFilter('all');
                    setTypeFilter('all');
                    setScheduleFilter('all');
                  }}
                  disabled={activeFilterCount === 0}
                >
                  {t('jobs.ledger.clearFilters')}
                </button>
              </div>

              <div className="jobs-ledger-filters-popover-body">
                {onShowApiCommandsChange ? (
                  <label className="jobs-ledger-filter-checkbox-label">
                    <input
                      type="checkbox"
                      checked={showApiCommands}
                      onChange={(event) => onShowApiCommandsChange(event.target.checked)}
                    />
                    <span>{t('jobs.ledger.showApiCommands')}</span>
                  </label>
                ) : null}

                <label className="jobs-ledger-filter-field">
                  <span className="jobs-ledger-filter-label">{t('jobs.ledger.columns.owner')}</span>
                  <select
                    value={ownerFilter}
                    onChange={(event) => setOwnerFilter(event.target.value)}
                  >
                    <option value="all">{t('jobs.ledger.allOwners')}</option>
                    {owners.map((owner) => (
                      <option key={owner} value={owner}>{owner}</option>
                    ))}
                  </select>
                </label>

                <label className="jobs-ledger-filter-field">
                  <span className="jobs-ledger-filter-label">{t('jobs.ledger.columns.type')}</span>
                  <select
                    value={typeFilter}
                    onChange={(event) => setTypeFilter(event.target.value)}
                  >
                    <option value="all">{t('jobs.ledger.allTypes')}</option>
                    {types.map((type) => (
                      <option key={type} value={type}>{type}</option>
                    ))}
                  </select>
                </label>

                <label className="jobs-ledger-filter-field">
                  <span className="jobs-ledger-filter-label">{t('jobs.ledger.columns.schedule')}</span>
                  <select
                    value={scheduleFilter}
                    onChange={(event) => setScheduleFilter(event.target.value as ScheduleFilter)}
                  >
                    <option value="all">{t('jobs.ledger.allSchedules')}</option>
                    <option value="scheduled">{t('jobs.ledger.scheduled')}</option>
                    <option value="manual">{t('jobs.ledger.manual')}</option>
                  </select>
                </label>
              </div>
            </div>
          ) : null}
        </div>
        <div className="jobs-ledger-popover-anchor">
          <button
            type="button"
            className="jobs-ledger-tool"
            aria-expanded={utilityMenu === 'columns'}
            aria-controls="jobs-ledger-columns"
            onClick={() => setUtilityMenu((current) => current === 'columns' ? null : 'columns')}
          >
            {t('jobs.ledger.columnsButton')} <b>{columnCount}</b>
          </button>
          {utilityMenu === 'columns' ? (
            <div id="jobs-ledger-columns" className="jobs-ledger-popover jobs-ledger-columns" role="group" aria-label={t('jobs.ledger.visibleColumns')}>
              <span>{t('jobs.ledger.visibleColumns')}</span>
              {OPTIONAL_COLUMNS.map((column) => (
                <label key={column.key}>
                  <input
                    type="checkbox"
                    checked={columnVisible(column.key)}
                    onChange={() => toggleColumn(column.key)}
                  />
                  {t(column.label)}
                </label>
              ))}
            </div>
          ) : null}
        </div>
        <span className={`jobs-ledger-refresh ${isFetching ? 'is-refreshing' : ''}`} role="status">
          <i aria-hidden="true" /> {isFetching ? t('jobs.ledger.refreshing') : t('jobs.ledger.loaded', { count: jobs.length })}
        </span>
      </div>

      {activeFilterCount > 0 || (showApiCommands && onShowApiCommandsChange) ? (
        <div className="jobs-ledger-active-filters" role="group" aria-label={t('jobs.ledger.activeFilters')}>
          <span className="jobs-ledger-active-filters-label">{t('jobs.ledger.activeFiltersLabel')}</span>
          {typeFilter !== 'all' ? (
            <button
              type="button"
              className="jobs-ledger-filter-chip"
              onClick={() => setTypeFilter('all')}
              aria-label={t('jobs.ledger.removeFilter', { name: t('jobs.ledger.columns.type'), value: typeFilter })}
            >
              <span>{t('jobs.ledger.filterChip', { name: t('jobs.ledger.columns.type') })} <b>{typeFilter}</b></span>
              <span className="jobs-ledger-chip-x" aria-hidden="true">✕</span>
            </button>
          ) : null}
          {ownerFilter !== 'all' ? (
            <button
              type="button"
              className="jobs-ledger-filter-chip"
              onClick={() => setOwnerFilter('all')}
              aria-label={t('jobs.ledger.removeFilter', { name: t('jobs.ledger.columns.owner'), value: ownerFilter })}
            >
              <span>{t('jobs.ledger.filterChip', { name: t('jobs.ledger.columns.owner') })} <b>{ownerFilter}</b></span>
              <span className="jobs-ledger-chip-x" aria-hidden="true">✕</span>
            </button>
          ) : null}
          {scheduleFilter !== 'all' ? (
            <button
              type="button"
              className="jobs-ledger-filter-chip"
              onClick={() => setScheduleFilter('all')}
              aria-label={t('jobs.ledger.removeFilter', { name: t('jobs.ledger.columns.schedule'), value: scheduleFilter })}
            >
              <span>{t('jobs.ledger.filterChip', { name: t('jobs.ledger.columns.schedule') })} <b>{scheduleFilter}</b></span>
              <span className="jobs-ledger-chip-x" aria-hidden="true">✕</span>
            </button>
          ) : null}
          {showApiCommands && onShowApiCommandsChange ? (
            <button
              type="button"
              className="jobs-ledger-filter-chip"
              onClick={() => onShowApiCommandsChange(false)}
              aria-label={t('jobs.ledger.hideApiCommands')}
            >
              <span>{t('jobs.ledger.apiCommands')} <b>{t('jobs.ledger.visible')}</b></span>
              <span className="jobs-ledger-chip-x" aria-hidden="true">✕</span>
            </button>
          ) : null}
          <button
            type="button"
            className="jobs-ledger-filter-chip-clear"
            onClick={() => {
              setOwnerFilter('all');
              setTypeFilter('all');
              setScheduleFilter('all');
              if (onShowApiCommandsChange) onShowApiCommandsChange(false);
            }}
          >
            {t('jobs.ledger.clearAll')}
          </button>
        </div>
      ) : null}

      {selected.size > 0 ? (
        <div className="jobs-ledger-bulk" role="toolbar" aria-label={t('jobs.ledger.bulkLabel')}>
          <strong>{t('jobs.ledger.jobsSelected', { count: selected.size })}</strong>
          <button
            type="button"
            disabled={selectedActiveIds.length === 0 || isMutating}
            onClick={() => onPrioritizeJobs(selectedActiveIds)}
          >
            {t('jobs.ledger.moveToFront')}{selectedActiveIds.length > 0 ? ` (${selectedActiveIds.length})` : ''}
          </button>
          <button
            type="button"
            disabled={selectedFailedIds.length === 0 || isMutating}
            onClick={() => onRetryJobs(selectedFailedIds)}
          >
            {t('jobs.ledger.retryFailed')}{selectedFailedIds.length > 0 ? ` (${selectedFailedIds.length})` : ''}
          </button>
          <button type="button" disabled={isMutating} onClick={() => void copySelectedIds()}>{t('jobs.ledger.copyIds')}</button>
          <button
            type="button"
            className="is-danger"
            disabled={selectedActiveIds.length === 0 || isMutating}
            onClick={() => onRequestCancelJobs(selectedActiveIds)}
          >
            {t('jobs.ledger.cancelJobs')}{selectedActiveIds.length > 0 ? ` (${selectedActiveIds.length})` : ''}
          </button>
          <button
            type="button"
            className="is-danger"
            disabled={isMutating}
            onClick={() => onRequestDeleteJobs(selectedJobs.map((job) => job.job_id))}
          >
            {t('jobs.ledger.deleteJobs')} ({selectedJobs.length})
          </button>
          <button type="button" className="jobs-ledger-bulk-clear" onClick={() => setSelected(new Set())}>{t('jobs.ledger.clearSelection')}</button>
        </div>
      ) : null}

      <div className="jobs-ledger-table-viewport">
        <table className="jobs-ledger-table" aria-label={t('jobs.ledger.tableLabel')}>
          <thead>
            <tr>
              <th className="jobs-ledger-cell-select">
                <input
                  type="checkbox"
                  aria-label={t('jobs.ledger.selectAll')}
                  checked={allVisibleSelected}
                  onChange={toggleVisibleSelection}
                />
              </th>
              <th className="jobs-ledger-cell-created" aria-sort={sort === 'created' ? (sortDirection === 'desc' ? 'descending' : 'ascending') : 'none'}>
                <button type="button" onClick={() => toggleSort('created')}>{t('jobs.ledger.columns.created')} {sort === 'created' ? (sortDirection === 'desc' ? '↓' : '↑') : ''}</button>
              </th>
              <th className="jobs-ledger-cell-status">{t('jobs.ledger.columns.status')}</th>
              <th className="jobs-ledger-cell-job">{t('jobs.ledger.columns.job')}</th>
              {columnVisible('owner') ? <th className="jobs-ledger-cell-owner">{t('jobs.ledger.columns.owner')}</th> : null}
              {columnVisible('type') ? <th className="jobs-ledger-cell-type">{t('jobs.ledger.columns.type')}</th> : null}
              {columnVisible('target') ? <th className="jobs-ledger-cell-target">{t('jobs.ledger.columns.target')}</th> : null}
              {columnVisible('priority') ? (
                <th className="jobs-ledger-cell-priority" aria-sort={sort === 'priority' ? (sortDirection === 'desc' ? 'descending' : 'ascending') : 'none'}>
                  <button type="button" onClick={() => toggleSort('priority')}>{t('jobs.ledger.columns.priority')} {sort === 'priority' ? (sortDirection === 'desc' ? '↓' : '↑') : ''}</button>
                </th>
              ) : null}
              {columnVisible('progress') ? (
                <th className="jobs-ledger-cell-progress" aria-sort={sort === 'progress' ? (sortDirection === 'desc' ? 'descending' : 'ascending') : 'none'}>
                  <button type="button" onClick={() => toggleSort('progress')}>{t('jobs.ledger.columns.progress')} {sort === 'progress' ? (sortDirection === 'desc' ? '↓' : '↑') : ''}</button>
                </th>
              ) : null}
              {columnVisible('workers') ? <th className="jobs-ledger-cell-workers">{t('jobs.ledger.columns.workers')}</th> : null}
              {columnVisible('success') ? <th className="jobs-ledger-cell-success">{t('jobs.ledger.columns.success')}</th> : null}
              {columnVisible('errors') ? <th className="jobs-ledger-cell-errors">{t('jobs.ledger.columns.errors')}</th> : null}
              {columnVisible('schedule') ? <th className="jobs-ledger-cell-schedule">{t('jobs.ledger.columns.schedule')}</th> : null}
              <th className="jobs-ledger-cell-actions"><span className="sr-only">{t('jobs.ledger.columns.actions')}</span></th>
            </tr>
          </thead>
          <tbody>
            {visibleJobs.map((job) => {
              const created = jobCreatedLabel(job);
              const stats = jobStats(job);
              const target = jobTarget(job);
              const priority = priorityDetails(job);
              const schedule = getScheduleLabel(job);
              const activity = job.last_activity_at || job.updated_at || job.last_ran_at;
              const preparation = job.status === 'deleting' ? null : getJobPreparationProgress(job);
              const deletionDetail = job.status === 'deleting'
                ? `${t('jobs.ledger.deletionStages', {
                  completed: job.deletion_progress?.completed_stages ?? 0,
                  total: job.deletion_progress?.total_stages ?? 10,
                  rows: job.deletion_progress?.rows ?? 0,
                })}${job.deletion_progress?.partitions_dropped ? t('jobs.ledger.partitionsDropped', { count: job.deletion_progress.partitions_dropped }) : ''} · ${job.deletion_progress?.error ? t('jobs.ledger.retryingCleanup') : job.deletion_progress?.table ?? t('jobs.ledger.queued')}`
                : undefined;
              const statusLabel = preparation
                ? preparation.label
                : stats.effectiveStatus === 'pending'
                  ? t('jobs.ledger.queued')
                  : jobStatusLabel(t, stats.effectiveStatus as Job['status']);
              return (
                <tr
                  key={job.job_id}
                  className={`${stats.effectiveStatus === 'failed' ? 'is-failed' : ''} ${selectedJobId === job.job_id ? 'is-focused' : ''}`}
                >
                  <td className="jobs-ledger-cell-select">
                    <input
                      type="checkbox"
                      aria-label={t('jobs.ledger.selectJob', { name: job.job_name || job.job_id })}
                      checked={selected.has(job.job_id)}
                      onChange={() => toggleSelection(job.job_id)}
                    />
                  </td>
                  <td className="jobs-ledger-cell-created" data-label={t('jobs.ledger.columns.created')} title={created.title}><strong>{created.primary}</strong><small>{created.secondary}</small></td>
                  <td className="jobs-ledger-cell-status" data-label={t('jobs.ledger.columns.status')}><span className={`jobs-ledger-status is-${stats.effectiveStatus}`}><i aria-hidden="true" />{statusLabel}</span></td>
                  <th scope="row" className="jobs-ledger-cell-job">
                    <button type="button" onClick={() => onJobClick(job)}>
                      <strong>{job.job_name || t('jobs.ledger.jobFallback', { id: job.job_id })}</strong>
                      <code>{job.job_id}</code>
                    </button>
                  </th>
                  {columnVisible('owner') ? <td className="jobs-ledger-cell-owner" data-label={t('jobs.ledger.columns.owner')}>{job.created_by || t('jobs.ledger.systemOwner')}</td> : null}
                  {columnVisible('type') ? <td className="jobs-ledger-cell-type" data-label={t('jobs.ledger.columns.type')} title={primaryTaskType(job)}>{primaryTaskType(job)}</td> : null}
                  {columnVisible('target') ? (
                    <td className="jobs-ledger-cell-target" data-label={t('jobs.ledger.columns.target')}>
                      <strong>{target.label}</strong>
                      <small>
                        <span className="jobs-ledger-target-detail-full">{target.detail}</span>
                        <span
                          className="jobs-ledger-target-detail-compact"
                          title={target.detail}
                        >
                          {target.compactDetail}<span className="sr-only">{t('jobs.ledger.tasksSuffix')}</span>
                        </span>
                      </small>
                    </td>
                  ) : null}
                  {columnVisible('priority') ? <td className="jobs-ledger-cell-priority" data-label={t('jobs.ledger.columns.priority')}><span className={`jobs-ledger-priority is-${priority.tone}`}>{priority.label}</span></td> : null}
                  {columnVisible('progress') ? (
                    <td className="jobs-ledger-cell-progress" data-label={t('jobs.ledger.columns.progress')}>
                      <div
                        className={`jobs-ledger-progress is-${stats.effectiveStatus}`}
                        role="progressbar"
                        aria-label={t('jobs.ledger.progressLabel', { name: job.job_name || job.job_id })}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={stats.progress}
                        aria-valuetext={deletionDetail}
                        title={deletionDetail}
                      >
                        <span><i style={{ width: `${stats.progress}%` }} /></span>
                        <b>{job.status === 'deleting' ? `${job.deletion_progress?.completed_stages ?? 0}/${job.deletion_progress?.total_stages ?? 10}` : `${stats.progress}%`}</b>
                      </div>
                    </td>
                  ) : null}
                  {columnVisible('workers') ? (
                    <td className="jobs-ledger-cell-workers is-mono" data-label={t('jobs.ledger.columns.workers')} title={job.worker_id || undefined}>
                      {job.worker_id || stats.active || '—'}
                    </td>
                  ) : null}
                  {columnVisible('success') ? (
                    <td className={`jobs-ledger-cell-success is-mono ${stats.success !== null && stats.success < 95 ? 'is-bad' : ''}`} data-label={t('jobs.ledger.columns.success')}>{formatSuccess(stats.success)}</td>
                  ) : null}
                  {columnVisible('errors') ? <td className={`jobs-ledger-cell-errors is-mono ${stats.errors > 0 ? 'is-bad' : ''}`} data-label={t('jobs.ledger.columns.errors')}>{formatNumber(stats.errors)}</td> : null}
                  {columnVisible('schedule') ? (
                    <td className="jobs-ledger-cell-schedule" data-label={t('jobs.ledger.columns.schedule')}><strong>{schedule || t('jobs.ledger.manual')}</strong><small>{activity ? t('jobs.ledger.updatedAgo', { ago: timeAgo(activity) }) : t('jobs.ledger.runs', { count: job.run_count || 0 })}</small></td>
                  ) : null}
                  <td className="jobs-ledger-cell-actions jobs-ledger-row-actions">
                    <button
                      type="button"
                      aria-label={t('jobs.ledger.rowActions', { name: job.job_name || job.job_id })}
                      aria-expanded={rowMenu?.jobId === job.job_id}
                      onClick={(event) => handleToggleRowMenu(job.job_id, event.currentTarget)}
                    >
                      •••
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {isLoading ? (
          <div className="jobs-ledger-state" role="status"><i aria-hidden="true" /><strong>{t('jobs.ledger.loadingTitle')}</strong><span>{t('jobs.ledger.loadingDetail')}</span></div>
        ) : visibleJobs.length === 0 ? (
          <div className="jobs-ledger-state"><strong>{t('jobs.ledger.emptyTitle')}</strong><span>{t('jobs.ledger.emptyDetail')}</span><button type="button" onClick={onNewJob}>{t('jobs.ledger.createJob')}</button></div>
        ) : null}
      </div>

      <footer className="jobs-ledger-pagination">
        <span>
          {hasLocalFilters
            ? t('jobs.ledger.localRows', { visible: visibleJobs.length, loaded: jobs.length, total })
            : total === 0
              ? t('jobs.ledger.noMatches')
              : t('jobs.ledger.range', { first: firstVisible, last: lastVisible, total })}
        </span>
        <nav aria-label={t('jobs.ledger.pagesLabel')}>
          <button type="button" aria-label={t('jobs.ledger.previousPage')} disabled={page <= 1} onClick={() => onPageChange(page - 1)}>‹</button>
          {pageNumbers(page, pageCount).map((value, index) => value === 'ellipsis'
            ? <span key={`ellipsis-${index}`}>…</span>
            : (
              <button
                type="button"
                key={value}
                aria-label={t('jobs.ledger.pageNumber', { page: value })}
                aria-current={value === page ? 'page' : undefined}
                className={value === page ? 'is-active' : ''}
                onClick={() => onPageChange(value)}
              >
                {formatNumber(value)}
              </button>
            ))}
          <button type="button" aria-label={t('jobs.ledger.nextPage')} disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>›</button>
        </nav>
        <label>
          {t('jobs.ledger.rows')}
          <select value={pageSize} onChange={(event) => onPageSizeChange(Number(event.target.value))}>
            <option value={25}>25</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
            <option value={200}>200</option>
          </select>
        </label>
      </footer>

      {rowMenu && activeMenuJob ? createPortal(
        <div
          role="menu"
          className="jobs-ledger-row-dropdown"
          style={{
            position: 'fixed',
            top: rowMenu.flipUp ? undefined : `${rowMenu.top}px`,
            bottom: rowMenu.flipUp ? `${Math.max(0, window.innerHeight - rowMenu.top + 4)}px` : undefined,
            right: `${Math.max(8, window.innerWidth - rowMenu.left)}px`,
            zIndex: 1000,
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRowMenu(null);
              onJobClick(activeMenuJob);
            }}
          >
            {t('jobs.ledger.openDetails')}
          </button>
          {canControlActive ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setRowMenu(null);
                onPrioritizeJobs([activeMenuJob.job_id]);
              }}
            >
              {t('jobs.ledger.moveToFront')}
            </button>
          ) : null}
          {pauseResumeAction ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setRowMenu(null);
                onPauseResumeJob?.(activeMenuJob.job_id, pauseResumeAction);
              }}
            >
              {pauseResumeAction === 'resume' ? t('jobs.ledger.resumeJob') : t('jobs.ledger.pauseJob')}
            </button>
          ) : null}
          {activeMenuJob.status === 'failed' ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setRowMenu(null);
                onRetryJobs([activeMenuJob.job_id]);
              }}
            >
              {t('jobs.ledger.retryJob')}
            </button>
          ) : null}
          {canControlActive ? (
            <button
              type="button"
              role="menuitem"
              className="is-danger"
              onClick={() => {
                setRowMenu(null);
                onRequestCancelJobs([activeMenuJob.job_id]);
              }}
            >
              {t('jobs.ledger.cancelJob')}
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="is-danger"
            onClick={() => {
              setRowMenu(null);
              onRequestDeleteJobs([activeMenuJob.job_id]);
            }}
          >
            {t('jobs.ledger.deleteJob')}
          </button>
        </div>,
        document.body
      ) : null}
    </section>
  );
}
