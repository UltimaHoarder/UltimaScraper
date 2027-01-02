import type { en } from '../../../i18n/catalogs/en';
import { t } from '../../../i18n/i18n';

/** Download-failure reasons grouped into the recovery categories shown in job details. */
export const ERROR_CATEGORIES: Record<string, string[]> = {
  url_expired: ['url_expired', 'url_expired_runtime'],
  no_url: ['no_url'],
  ip_mismatch: ['ip_mismatch'],
  download_error: ['download_error', 'network_error'],
  content_issues: ['content_expired', 'content_deleted_runtime'],
  data_issues: ['size_mismatch', 'disk_full'],
};

export type RecoveryTone = 'critical' | 'warning' | 'review';

export interface RecoveryCauseDefinition {
  label: string;
  code: string;
  tone: RecoveryTone;
  posture: string;
  signal: string;
  impact: string;
  boundary: string;
  prerequisite: string;
}

type RecoveryCauseId = keyof typeof en.jobs.recovery.causes;

// Wording lives in the catalogues under jobs.recovery.causes, keyed by the same id.
const CAUSE_META: Record<RecoveryCauseId, { code: string; tone: RecoveryTone }> = {
  all: { code: 'JOB_FAILURE_SET', tone: 'review' },
  task_issues: { code: 'TASK_FAILURE', tone: 'critical' },
  url_expired: { code: 'URL_EXPIRED', tone: 'critical' },
  no_url: { code: 'NO_URL', tone: 'review' },
  ip_mismatch: { code: 'IP_MISMATCH', tone: 'critical' },
  download_error: { code: 'DOWNLOAD_ERROR', tone: 'warning' },
  content_issues: { code: 'CONTENT_UNAVAILABLE', tone: 'warning' },
  data_issues: { code: 'DATA_GUARD', tone: 'critical' },
  other: { code: 'UNCLASSIFIED', tone: 'review' },
};

export const RECOVERY_CAUSE_IDS = Object.keys(CAUSE_META) as RecoveryCauseId[];

/** A recovery cause in the current language; unknown ids read as Unclassified. */
export function getRecoveryCause(id: string): RecoveryCauseDefinition {
  const key = (id in CAUSE_META ? id : 'other') as RecoveryCauseId;
  const text = (field: 'label' | 'posture' | 'signal' | 'impact' | 'boundary' | 'prerequisite') =>
    t(`jobs.recovery.causes.${key}.${field}`);
  return {
    ...CAUSE_META[key],
    label: text('label'),
    posture: text('posture'),
    signal: text('signal'),
    impact: text('impact'),
    boundary: text('boundary'),
    prerequisite: text('prerequisite'),
  };
}

const CATEGORIZED_REASONS = new Set(Object.values(ERROR_CATEGORIES).flat());

function categoryMatches(category: string, reason: string): boolean {
  if (category === 'other') return !CATEGORIZED_REASONS.has(reason);
  return (ERROR_CATEGORIES[category] ?? []).includes(reason);
}

/** Total recorded download errors for a recovery category ('all', 'other' or a named group). */
export function countCategoryErrors(breakdown: Record<string, unknown>, category: string): number {
  return Object.entries(breakdown)
    .filter(([reason]) => category === 'all' || categoryMatches(category, reason))
    .reduce((sum, [, value]) => sum + Number(value || 0), 0);
}

export function failedItemReasons(item: Record<string, unknown>): string[] {
  if (!Array.isArray(item.errors)) return [];
  const reasons: string[] = [];
  for (const errorEntry of item.errors) {
    if (errorEntry && typeof errorEntry === 'object' && 'reason' in errorEntry) {
      reasons.push(String(errorEntry.reason));
    }
  }
  return reasons;
}

export function filterFailedItemsByCategory(
  failedItems: Array<Record<string, unknown>>,
  category: string,
): Array<Record<string, unknown>> {
  if (category === 'all') return failedItems;
  return failedItems.filter((item) =>
    failedItemReasons(item).some((reason) => categoryMatches(category, reason)),
  );
}
