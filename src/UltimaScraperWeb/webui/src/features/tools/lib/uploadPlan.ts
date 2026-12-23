import type {
  UploadAccount,
  UploadBreakdownRow,
  UploadFilters,
  UploadPartStatus,
  UploadTotals,
  UploadView,
} from '../../../api/types/uploads';
import { siteLabel } from '../../../shared/lib/sites';

export const DEFAULT_DIRECTORY_FORMAT =
  '{site_name}/{first_username_letter}/{user_username}/{content_type}/{content_value}/{media_type}';

const CONTENT_TYPE_LABELS: Record<string, string> = {
  Posts: 'Posts',
  ArchivedPosts: 'Archived posts',
  Messages: 'Messages',
  MassMessages: 'Mass messages',
  Stories: 'Stories',
  Other: 'Profile / Other',
};

const MEDIA_TYPE_LABELS: Record<string, string> = {
  images: 'Images',
  videos: 'Videos',
  audios: 'Audio',
  other: 'Other',
};

export function contentTypeLabel(value: string): string {
  return CONTENT_TYPE_LABELS[value] ?? value;
}

export function mediaTypeLabel(value: string): string {
  return MEDIA_TYPE_LABELS[value] ?? value;
}

export interface ContentTypeSelection {
  enabled: boolean;
  contentValues: string[];
  mediaTypes: string[];
}

/** The filter selections the backend takes; a list holding every option is sent as null. */
export interface FilterSelection {
  contentTypes: string[];
  contentValues: string[];
  mediaTypes: string[];
  byContentType?: Record<string, ContentTypeSelection>;
}

export function selectionFromBreakdown(
  breakdown: UploadBreakdownRow[],
  all: { contentTypes: string[]; contentValues: string[]; mediaTypes: string[] },
): FilterSelection {
  const byContentType: Record<string, ContentTypeSelection> = {};
  for (const contentType of all.contentTypes) {
    const rows = breakdown.filter((row) => row.content_type === contentType);
    const contentValues = all.contentValues.filter((value) => rows.some((row) => row.content_value === value));
    const mediaTypes = all.mediaTypes.filter((value) => rows.some((row) => row.media_type === value));
    byContentType[contentType] = {
      enabled: rows.length > 0,
      contentValues,
      mediaTypes,
    };
  }
  return {
    contentTypes: [...new Set(breakdown.map((row) => row.content_type))],
    contentValues: [...new Set(breakdown.map((row) => row.content_value))],
    mediaTypes: [...new Set(breakdown.map((row) => row.media_type))],
    byContentType,
  };
}

export function toFilters(
  selection: FilterSelection,
  all: { contentTypes: string[]; contentValues: string[]; mediaTypes: string[] },
): UploadFilters {
  const pick = (chosen: string[], options: string[]) =>
    options.every((option) => chosen.includes(option)) ? null : chosen;
  if (selection.byContentType) {
    const by_content_type: Record<string, { content_values: string[]; media_types: string[] }> = {};
    const enabledTypes: string[] = [];
    const unionValues = new Set<string>();
    const unionMedia = new Set<string>();
    for (const [contentType, rule] of Object.entries(selection.byContentType)) {
      if (!rule.enabled || rule.contentValues.length === 0 || rule.mediaTypes.length === 0) {
        continue;
      }
      enabledTypes.push(contentType);
      rule.contentValues.forEach((value) => unionValues.add(value));
      rule.mediaTypes.forEach((value) => unionMedia.add(value));
      by_content_type[contentType] = {
        content_values: rule.contentValues,
        media_types: rule.mediaTypes,
      };
    }
    return {
      content_types: pick(enabledTypes, all.contentTypes),
      content_values: pick([...unionValues], all.contentValues),
      media_types: pick([...unionMedia], all.mediaTypes),
      by_content_type,
    };
  }
  return {
    content_types: pick(selection.contentTypes, all.contentTypes),
    content_values: pick(selection.contentValues, all.contentValues),
    media_types: pick(selection.mediaTypes, all.mediaTypes),
  };
}

export function rowSelected(row: UploadBreakdownRow, selection: FilterSelection): boolean {
  if (selection.byContentType) {
    const rule = selection.byContentType[row.content_type];
    if (!rule || !rule.enabled) return false;
    return (
      rule.contentValues.includes(row.content_value) &&
      rule.mediaTypes.includes(row.media_type)
    );
  }
  return (
    selection.contentTypes.includes(row.content_type) &&
    selection.contentValues.includes(row.content_value) &&
    selection.mediaTypes.includes(row.media_type)
  );
}

export function selectedTotals(rows: UploadBreakdownRow[], selection: FilterSelection): UploadTotals {
  return rows
    .filter((row) => rowSelected(row, selection))
    .reduce<UploadTotals>(
      (sum, row) => ({
        count: sum.count + row.count,
        bytes: sum.bytes + row.bytes,
        unknown_count: sum.unknown_count + row.unknown_count,
      }),
      { count: 0, bytes: 0, unknown_count: 0 },
    );
}

/** Totals per content type across the selected paid/free and media types, for the grid's rows. */
export function groupByContentType(rows: UploadBreakdownRow[]): Array<{ contentType: string; rows: UploadBreakdownRow[] }> {
  const groups = new Map<string, UploadBreakdownRow[]>();
  for (const row of rows) {
    groups.set(row.content_type, [...(groups.get(row.content_type) ?? []), row]);
  }
  return [...groups.entries()].map(([contentType, grouped]) => ({ contentType, rows: grouped }));
}

const TOKEN = /\{([^}]*)\}/g;
// Content types keep their casing (MassMessages); these start upper case.
const CAPITALIZED = new Set(['content_value', 'value', 'media_type']);

/**
 * A preview of where a file lands, rendered as the backend renders it:
 * folder names as downloads write them, archived posts as Archived/Posts.
 */
export function previewDirectory(
  format: string,
  sample: { site: string; userId: number; username: string; contentType: string; contentValue: string; mediaType: string; part: number },
): string {
  const contentType = sample.contentType === 'ArchivedPosts' ? 'Archived/Posts' : sample.contentType;
  const values: Record<string, string> = {
    site_name: siteLabel(sample.site),
    user_id: String(sample.userId),
    user_username: sample.username,
    model_username: sample.username,
    first_username_letter: (sample.username[0] ?? '0').toUpperCase(),
    first_letter: (sample.username[0] ?? '0').toUpperCase(),
    first_id_digit: String(sample.userId)[0] ?? '0',
    content_type: contentType,
    api_type: contentType,
    content_value: sample.contentValue,
    value: sample.contentValue,
    media_type: sample.mediaType,
    part: String(sample.part),
  };
  return format
    .replace(TOKEN, (match, token: string) => {
      const value = values[token];
      if (value === undefined) return match;
      return CAPITALIZED.has(token) ? value.charAt(0).toUpperCase() + value.slice(1) : value;
    })
    .split('/')
    .filter(Boolean)
    .join('/');
}

export function unknownTokens(format: string, known: string[]): string[] {
  const allowed = new Set([...known, 'api_type', 'value', 'model_username']);
  return [...format.matchAll(TOKEN)].map((m) => m[1]).filter((token) => !allowed.has(token));
}

export function accountUsable(account: UploadAccount): boolean {
  return account.status === 'active' && (account.free_bytes === null || account.free_bytes > 0);
}

/** Share of the account's limit in use, 0–100; null with no limit. */
export function accountUsedPercent(account: UploadAccount): number | null {
  const limits = [account.quota_bytes, account.cap_bytes].filter((v): v is number => typeof v === 'number' && v > 0);
  if (!limits.length) return null;
  return Math.min(100, Math.round((account.used_bytes / Math.min(...limits)) * 100));
}

export function totalFreeSpace(accounts: UploadAccount[]): number | null {
  if (accounts.some((account) => account.free_bytes === null)) return null;
  return accounts.reduce((sum, account) => sum + (account.free_bytes ?? 0), 0);
}

const TERMINAL: ReadonlySet<UploadPartStatus> = new Set(['completed', 'completed_with_errors', 'failed', 'cancelled', 'delete_failed']);

export function isTerminalStatus(status: UploadPartStatus): boolean {
  return TERMINAL.has(status);
}

export function statusLabel(status: string): string {
  return status.replace(/_/g, ' ');
}

/** Every part's link, one line each ("Part 1: …"); parts sharing a folder share a line. */
export function shareLinks(upload: UploadView): string {
  const byLink = new Map<string, number[]>();
  for (const part of [...upload.parts].sort((a, b) => a.part_number - b.part_number)) {
    if (!part.share_link || part.status === 'deleted') continue;
    byLink.set(part.share_link, [...(byLink.get(part.share_link) ?? []), part.part_number]);
  }
  return [...byLink].map(([link, parts]) => `Part ${parts.join(' + ')}: ${link}`).join('\n');
}
