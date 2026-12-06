/**
 * A download task's failed files, wherever the task kept them.
 *
 * A task result inlines only its first few file rows (`download_results`), so a
 * failure further in shows up only as a count. Newer tasks also keep their
 * failed rows apart (`download_errors`, and the rest as `errors` evidence).
 */

type Row = Record<string, unknown>;

function rows(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Row => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    : [];
}

function rowKey(row: Row, index: number): string {
  return row.media_id == null && row.content_id == null
    ? `row:${index}`
    : `${String(row.content_id ?? '')}:${String(row.media_id ?? '')}`;
}

/** The task's file rows: the inline ones, then failed rows kept apart, then pages loaded later; each file once. */
export function taskDownloadRows(output: unknown, loaded: readonly unknown[] = []): Row[] {
  const record = output && typeof output === 'object' ? (output as Row) : {};
  const seen = new Set<string>();
  const merged: Row[] = [];
  [...rows(record.download_results), ...rows(record.download_errors), ...rows(loaded)].forEach((row, index) => {
    const key = rowKey(row, index);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(row);
  });
  return merged;
}

/** Failed rows the task kept that aren't listed yet, and where the next page starts. */
export function unlistedFailedRows(
  output: unknown,
  loaded: { count: number; after: number | null } | undefined,
): { remaining: number; after: number } | null {
  const record = output && typeof output === 'object' ? (output as Row) : {};
  const total = typeof record.download_errors_total === 'number' ? record.download_errors_total : 0;
  const inline = rows(record.download_errors).length;
  const listed = inline + (loaded?.count ?? 0);
  if (total <= listed || (loaded && loaded.after === null)) return null;
  return { remaining: total - listed, after: loaded?.after ?? inline - 1 };
}

/** What the row says about the failure beyond its message: HTTP status, host and diagnosis. */
export function failureFacts(row: Row): string[] {
  const facts: string[] = [];
  const errors = rows(row.errors);
  const details = errors.map((error) => error.details).find(
    (value): value is Row => Boolean(value) && typeof value === 'object',
  );
  const status = row.http_status ?? details?.http_status;
  if (typeof status === 'number') facts.push(`HTTP ${status}`);
  if (typeof details?.url_host === 'string' && details.url_host) facts.push(`Host: ${details.url_host}`);
  if (typeof details?.diagnosis === 'string' && details.diagnosis) facts.push(details.diagnosis);
  return facts;
}
