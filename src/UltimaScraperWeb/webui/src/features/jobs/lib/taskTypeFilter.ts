import type { t as translate } from '../../../i18n/i18n';

type Translate = typeof translate;

/**
 * Task details name some task types for display (a download task reads as
 * `download_media`), while job task counts use the stored type (`download`).
 * Both name the same tasks, so the filter folds them into one stored type.
 */
const DISPLAY_TO_STORED_TASK_TYPE: Record<string, string> = {
  download_media: 'download',
  scrape_user: 'scrape',
  scrape_paid_content: 'scrape',
  refresh_subscriptions: 'api_command',
};

const KNOWN_TASK_TYPES = ['scrape', 'download', 'upload', 'api_command', 'plugin'] as const;
type KnownTaskType = (typeof KNOWN_TASK_TYPES)[number];

/** The stored task type a display or stored type name refers to. */
export function storedTaskType(taskType: string): string {
  const normalized = taskType.trim().toLowerCase();
  return DISPLAY_TO_STORED_TASK_TYPE[normalized] ?? normalized;
}

/** One filter option per stored task type, in pipeline order, then unknown types A–Z. */
export function taskTypeFilterOptions(taskTypes: Iterable<string>): string[] {
  const unique = new Set<string>();
  for (const taskType of taskTypes) {
    if (taskType && taskType.trim()) unique.add(storedTaskType(taskType));
  }
  const rank = (taskType: string) => {
    const index = KNOWN_TASK_TYPES.indexOf(taskType as KnownTaskType);
    return index === -1 ? KNOWN_TASK_TYPES.length : index;
  };
  return Array.from(unique).sort((left, right) => rank(left) - rank(right) || left.localeCompare(right));
}

/** The task type filter's label for a stored task type, in the current language. */
export function taskTypeFilterLabel(t: Translate, taskType: string): string {
  const stored = storedTaskType(taskType);
  return (KNOWN_TASK_TYPES as readonly string[]).includes(stored)
    ? t(`jobs.pipeline.taskTypes.${stored as KnownTaskType}`)
    : stored.replace(/_/g, ' ');
}
