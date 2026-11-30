import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import {
  commandDedupeApply,
  commandDedupeScan,
  getDedupeMounts,
  getDedupeScan,
  getDedupeStatus,
  setDedupeIgnoredMounts,
  startDedupeApply,
  startDedupeScan,
  type DedupeCommand,
  type DedupeFileState,
  type DedupeGroup,
  type DedupeReport,
  type DedupeState,
} from '../../../api/dedupe';
import { SITES } from '../../../shared/lib/sites';
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog';
import { formatBytes, requestErrorMessage } from '../../system/lib/systemUtils';
import './DuplicateMediaTool.css';

const POLL_MS = 3000;

const STATE_LABELS: Record<DedupeFileState, string> = {
  keep: 'Kept copy',
  linkable: 'Can hardlink',
  linked: 'Hardlinked',
  already_linked: 'Already linked',
  other_filesystem: 'Other filesystem',
  differs: 'Differs',
  missing: 'Not on this machine',
  recent: 'In use',
  ignored: 'Ignored mount',
};

/** The categories a scan reports beside what it can free, and what each means. */
const REPORTED: Array<{ state: DedupeFileState; title: string; hint: string }> = [
  { state: 'already_linked', title: 'Already linked', hint: 'Copies that already share one file on disk.' },
  {
    state: 'other_filesystem',
    title: 'On another filesystem',
    hint: 'Copies on a different drive or export. A hardlink cannot cross filesystems, so they are left as they are.',
  },
  { state: 'differs', title: 'Differ', hint: 'Copies whose size or content is not the same as the kept copy.' },
  { state: 'missing', title: 'Not on this machine', hint: 'Saved by another host, or no longer on disk.' },
  { state: 'recent', title: 'In use', hint: 'Changed in the last 10 minutes; a download may still be writing.' },
  { state: 'ignored', title: 'Ignored mounts', hint: 'Copies on a mount or folder you chose to ignore; never read or linked.' },
];

function formatTime(seconds?: number | null): string {
  return seconds ? new Date(seconds * 1000).toLocaleString() : 'never';
}

function count(report: DedupeReport | null | undefined, state: DedupeFileState): number {
  return report?.files?.[state] ?? 0;
}

function bytes(report: DedupeReport | null | undefined, state: DedupeFileState): number {
  return report?.bytes?.[state] ?? 0;
}

function plural(value: number, one: string, many = `${one}s`): string {
  return `${value.toLocaleString()} ${value === 1 ? one : many}`;
}

function sameList(left: string[] = [], right: string[] = []): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Mounts (or any folder) the scan and runs leave alone: never read, never linked. */
function IgnoredMounts({
  busy,
  lastScan,
  onError,
}: {
  busy: boolean;
  lastScan: DedupeReport | null;
  onError: (message: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const [folder, setFolder] = useState('');
  const [saving, setSaving] = useState(false);
  const mountsQuery = useQuery({ queryKey: ['dedupe', 'mounts'], queryFn: getDedupeMounts });
  const mounts = mountsQuery.data?.mounts ?? [];
  const ignored = mountsQuery.data?.ignored ?? [];
  const mountPaths = new Set(mounts.map((mount) => mount.path));
  const folders = ignored.filter((path) => !mountPaths.has(path));
  const usage = lastScan?.mounts ?? {};

  const save = async (paths: string[]) => {
    onError(null);
    setSaving(true);
    try {
      await setDedupeIgnoredMounts(paths);
      setFolder('');
    } catch (failed) {
      onError(requestErrorMessage(failed, 'Failed to save the ignored mounts'));
    }
    setSaving(false);
    await queryClient.invalidateQueries({ queryKey: ['dedupe', 'mounts'] });
  };
  const toggle = (path: string, ignore: boolean) =>
    void save(ignore ? [...ignored, path] : ignored.filter((value) => value !== path));
  const addFolder = () => {
    const path = folder.trim();
    if (path) void save([...ignored, path]);
  };
  const disabled = busy || saving;

  return (
    <details className="dedupe-mounts">
      <summary>
        Ignored mounts{' '}
        <span className="dedupe-muted">{ignored.length ? `${ignored.length} ignored` : 'none ignored'}</span>
      </summary>
      <p className="dedupe-muted">
        Files on an ignored mount or folder are never read or hardlinked. Changes apply from the next scan or run.
      </p>
      {mountsQuery.error ? (
        <p className="tools-alert error" role="alert">
          {requestErrorMessage(mountsQuery.error, 'Failed to load the mounts')}
        </p>
      ) : (
        <ul className="dedupe-mount-list" aria-label="Mounts">
          {mounts.map((mount) => {
            const seen = usage[mount.path];
            return (
              <li key={mount.path} className={`dedupe-mount${mount.ignored ? ' is-ignored' : ''}`}>
                <label>
                  <input
                    type="checkbox"
                    checked={mount.ignored}
                    // The root holds everything; an ignored parent folder covers this mount.
                    disabled={disabled || mount.path === '/' || (mount.ignored && !ignored.includes(mount.path))}
                    onChange={(event) => toggle(mount.path, event.target.checked)}
                    aria-label={`Ignore ${mount.path}`}
                  />
                  <code className="dedupe-mount__path">{mount.path}</code>
                </label>
                <span className="dedupe-mount__meta">
                  {mount.fstype} · {mount.source}
                </span>
                <span className="dedupe-mount__usage">
                  {seen
                    ? `${plural(seen.files, 'copy', 'copies')} · frees ${formatBytes(seen.reclaimable_bytes)}`
                    : lastScan
                      ? 'no copies in the last scan'
                      : ''}
                </span>
              </li>
            );
          })}
          {folders.map((path) => (
            <li key={path} className="dedupe-mount is-ignored">
              <label>
                <input
                  type="checkbox"
                  checked
                  disabled={disabled}
                  onChange={() => toggle(path, false)}
                  aria-label={`Ignore ${path}`}
                />
                <code className="dedupe-mount__path">{path}</code>
              </label>
              <span className="dedupe-mount__meta">folder</span>
            </li>
          ))}
        </ul>
      )}
      <form
        className="dedupe-mount-add"
        onSubmit={(event) => {
          event.preventDefault();
          addFolder();
        }}
      >
        <input
          type="text"
          value={folder}
          onChange={(event) => setFolder(event.target.value)}
          placeholder="/mnt/media/some/folder"
          aria-label="Folder to ignore"
          disabled={disabled}
        />
        <button type="submit" className="tools-btn tools-btn-secondary" disabled={disabled || !folder.trim()}>
          Ignore folder
        </button>
      </form>
    </details>
  );
}

function GroupCard({
  group,
  selected,
  disabled,
  onToggle,
}: {
  group: DedupeGroup;
  selected: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <li className={`dedupe-group${selected ? ' is-selected' : ''}`}>
      <label className="dedupe-group__head">
        <input type="checkbox" checked={selected} disabled={disabled} onChange={onToggle} />
        <span className="dedupe-group__title">
          Media <code>{group.media_id}</code>
        </span>
        <span className="dedupe-group__bytes">frees {formatBytes(group.reclaimable_bytes)}</span>
      </label>
      <ul className="dedupe-group__files">
        {group.files.map((file) => (
          <li key={file.path} className={`dedupe-file dedupe-file--${file.state}`}>
            <span className="dedupe-file__state">{STATE_LABELS[file.state]}</span>
            <code className="dedupe-file__path">{file.path}</code>
            {file.reason && <span className="dedupe-file__reason">{file.reason}</span>}
          </li>
        ))}
      </ul>
    </li>
  );
}

/** Find media saved under more than one path and hardlink the copies to free their space. */
export function DuplicateMediaTool() {
  const [site, setSite] = useState<string>(SITES[0].key);
  const [selected, setSelected] = useState<number[]>([]);
  const [confirm, setConfirm] = useState<'selected' | 'all' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  // Each polls while its own scan or run is going.
  const scanQuery = useQuery({
    queryKey: ['dedupe', 'scan', site],
    queryFn: () => getDedupeScan(site),
    refetchInterval: (query) => (query.state.data?.running ? POLL_MS : false),
  });
  const runQuery = useQuery({
    queryKey: ['dedupe', 'status'],
    queryFn: getDedupeStatus,
    refetchInterval: (query) => (query.state.data?.running ? POLL_MS : false),
  });
  const scan: DedupeState | undefined = scanQuery.data;
  const run: DedupeState = runQuery.data ?? {};
  const busy = Boolean(scan?.running || run.running);
  const loadError = scanQuery.error ?? runQuery.error;
  const error =
    actionError ?? (loadError ? requestErrorMessage(loadError, 'Failed to load the duplicate media scan') : null);

  const act = async (action: () => Promise<unknown>, failure: string) => {
    setActionError(null);
    try {
      await action();
    } catch (failed) {
      setActionError(requestErrorMessage(failed, failure));
    }
    await queryClient.invalidateQueries({ queryKey: ['dedupe'] });
  };

  const chooseSite = (next: string) => {
    setSite(next);
    setSelected([]);
  };

  const scanNow = () =>
    act(async () => {
      await startDedupeScan(site);
      setSelected([]);
    }, 'Failed to start the scan');
  const commandScan = (command: DedupeCommand) =>
    act(() => commandDedupeScan(command, site), `Failed to ${command} the scan`);
  const commandRun = (command: DedupeCommand) => act(() => commandDedupeApply(command), `Failed to ${command} the run`);
  const apply = (which: 'selected' | 'all') =>
    act(async () => {
      await startDedupeApply(site, which === 'selected' ? selected : undefined);
      setConfirm(null);
      setSelected([]);
    }, 'Failed to start hardlinking');

  const result = scan?.result ?? null;
  const groups = result?.top_groups ?? [];
  const linkableFiles = count(result, 'linkable');
  const linkableBytes = bytes(result, 'linkable');
  const selectedBytes = groups
    .filter((group) => selected.includes(group.media_id))
    .reduce((sum, group) => sum + group.reclaimable_bytes, 0);
  const runReport = run.running ? run.progress : run.result ?? run.partial;
  const runForSite = !run.site_name || run.site_name.toLowerCase() === site.toLowerCase();
  // A run after the scan changed the files the scan describes.
  const scanIsStale = Boolean(result && run.finished_at && scan?.finished_at && run.finished_at > scan.finished_at);
  const scanCancelled = !scan?.running && scan?.cancelled_at && (scan.finished_at ?? 0) < scan.cancelled_at;
  const progress = scan?.progress;
  const mountsQuery = useQuery({ queryKey: ['dedupe', 'mounts'], queryFn: getDedupeMounts });
  // The ignore list changed after this scan, so its numbers include or leave out other mounts.
  const ignoreChanged = Boolean(
    result && mountsQuery.data && !sameList(scan?.ignored_mounts, mountsQuery.data.ignored),
  );

  const toggle = (mediaId: number) =>
    setSelected((current) =>
      current.includes(mediaId) ? current.filter((value) => value !== mediaId) : [...current, mediaId],
    );

  return (
    <div className="tools-panel dedupe-tool">
      <div className="tools-panel-head">
        <span className="tools-step">⧉</span>
        <div>
          <h2>Duplicate Media</h2>
          <p>
            Media saved under more than one path, such as a video in both a post and a story highlight. Copies on the
            same filesystem that are byte-for-byte identical are replaced with hardlinks to one copy: every path keeps
            working, and the space of the extra copies is freed. A scan reads every copy in full to compare them and
            changes nothing.
          </p>
        </div>
      </div>

      <div className="dedupe-controls">
        <label className="dedupe-site">
          <span>Site</span>
          <select value={site} onChange={(event) => chooseSite(event.target.value)} disabled={busy}>
            {SITES.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        {scan?.running ? (
          <>
            {scan.paused ? (
              <button type="button" className="tools-btn tools-btn-primary" onClick={() => void commandScan('resume')}>
                Resume scan
              </button>
            ) : (
              <button type="button" className="tools-btn tools-btn-secondary" onClick={() => void commandScan('pause')}>
                Pause scan
              </button>
            )}
            <button type="button" className="tools-btn tools-btn-secondary" onClick={() => void commandScan('cancel')}>
              Cancel scan
            </button>
          </>
        ) : (
          <button
            type="button"
            className="tools-btn tools-btn-primary"
            onClick={() => void scanNow()}
            disabled={Boolean(run.running)}
          >
            {result ? 'Scan again' : 'Scan'}
          </button>
        )}
        <span className="dedupe-muted">Last scan: {formatTime(scan?.finished_at)}</span>
      </div>

      <IgnoredMounts busy={busy} lastScan={result} onError={setActionError} />

      {scan?.running && (
        <div className="dedupe-progress" role="status">
          <strong>{scan.paused ? 'Scan paused' : 'Scanning'}</strong>
          <span>
            {plural(progress?.groups_checked ?? 0, 'media item')} checked · {formatBytes(progress?.bytes_hashed ?? 0)}{' '}
            read · {formatBytes(bytes(progress, 'linkable'))} can be freed so far
          </span>
        </div>
      )}
      {run.running && (
        <div className="dedupe-progress" role="status">
          <strong>{run.paused ? 'Hardlinking paused' : 'Hardlinking'}</strong>
          <span>
            {plural(runReport?.linked ?? 0, 'file')} linked · {formatBytes(runReport?.freed_bytes ?? 0)} freed ·{' '}
            {plural(runReport?.groups_checked ?? 0, 'media item')} checked
          </span>
          <span className="dedupe-progress__actions">
            {run.paused ? (
              <button type="button" className="tools-btn tools-btn-primary" onClick={() => void commandRun('resume')}>
                Resume
              </button>
            ) : (
              <button type="button" className="tools-btn tools-btn-secondary" onClick={() => void commandRun('pause')}>
                Pause
              </button>
            )}
            <button type="button" className="tools-btn tools-btn-secondary" onClick={() => void commandRun('cancel')}>
              Cancel
            </button>
          </span>
        </div>
      )}

      {error && (
        <div className="tools-alert error" role="alert">
          {error}
        </div>
      )}
      {scan?.error && (
        <div className="tools-alert error" role="alert">
          The scan failed: {scan.error}
        </div>
      )}
      {scan?.interrupted && (
        <div className="tools-alert warning" role="alert">
          The last scan stopped when the backend restarted; scan again to finish it.
        </div>
      )}
      {scanCancelled && (
        <div className="tools-alert warning">
          Scan cancelled {formatTime(scan?.cancelled_at)}; the results are from the last finished scan.
        </div>
      )}
      {run.error && (
        <div className="tools-alert error" role="alert">
          Hardlinking failed: {run.error}
        </div>
      )}

      {!run.running && runReport && runForSite && (run.finished_at || run.cancelled_at) && (
        <section className="dedupe-run" aria-label="Last hardlinking run">
          <strong>
            {run.cancelled_at && !run.finished_at ? 'Hardlinking cancelled' : 'Hardlinking finished'}:{' '}
            {plural(runReport.linked, 'file')} linked, {formatBytes(runReport.freed_bytes)} freed
          </strong>
          {runReport.failed_count > 0 && (
            <details>
              <summary>{plural(runReport.failed_count, 'file')} not linked</summary>
              <ul>
                {runReport.failed.map((failure) => (
                  <li key={failure.path}>
                    <code>{failure.path}</code> — {failure.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {scanIsStale && <p className="dedupe-muted">Scan again to see what is left.</p>}
        </section>
      )}

      {ignoreChanged && (
        <div className="tools-alert warning">
          The ignored mounts changed since this scan. Scan again before hardlinking all; a run skips the newly
          ignored mounts either way.
        </div>
      )}
      {result && (
        <>
          <section className="dedupe-summary" aria-label="Scan results">
            <div className="dedupe-headline">
              <span className="dedupe-headline__bytes">{formatBytes(linkableBytes)}</span>
              <span>
                can be freed by hardlinking {plural(linkableFiles, 'file')} across{' '}
                {plural(result.groups_with_duplicates, 'media item')} ({plural(result.groups_checked, 'media item')}{' '}
                with more than one saved path checked)
              </span>
            </div>
            <ul className="dedupe-stats">
              {REPORTED.map(({ state, title, hint }) => (
                <li key={state} className={`dedupe-stat dedupe-stat--${state}`} title={hint}>
                  <span className="dedupe-stat__title">{title}</span>
                  <strong>{count(result, state).toLocaleString()}</strong>
                  <span className="dedupe-stat__bytes">
                    {state === 'missing' || state === 'ignored' ? 'files' : formatBytes(bytes(result, state))}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          {linkableFiles > 0 ? (
            <section className="dedupe-groups" aria-label="Media that can be hardlinked">
              <div className="dedupe-groups__head">
                <div>
                  <h3>Largest savings</h3>
                  <p className="dedupe-muted">
                    {groups.length < result.groups_with_duplicates
                      ? `The ${groups.length} media items that free the most space; Hardlink all covers every one.`
                      : 'Every media item that can be hardlinked.'}
                  </p>
                </div>
                <div className="dedupe-groups__actions">
                  <button
                    type="button"
                    className="tools-btn tools-btn-secondary"
                    disabled={busy || selected.length === 0}
                    onClick={() => setConfirm('selected')}
                  >
                    Hardlink selected ({selected.length} · {formatBytes(selectedBytes)})
                  </button>
                  <button
                    type="button"
                    className="tools-btn tools-btn-primary"
                    disabled={busy}
                    onClick={() => setConfirm('all')}
                  >
                    Hardlink all ({formatBytes(linkableBytes)})
                  </button>
                </div>
              </div>
              <ul className="dedupe-group-list">
                {groups.map((group) => (
                  <GroupCard
                    key={group.media_id}
                    group={group}
                    selected={selected.includes(group.media_id)}
                    disabled={busy}
                    onToggle={() => toggle(group.media_id)}
                  />
                ))}
              </ul>
            </section>
          ) : (
            <p className="tools-empty">Nothing to hardlink: no identical copies share a filesystem.</p>
          )}
        </>
      )}
      {!result && !scan?.running && <p className="tools-empty">No scan yet for this site.</p>}

      <ConfirmDialog
        isOpen={confirm !== null}
        title={confirm === 'all' ? 'Hardlink every duplicate?' : `Hardlink ${plural(selected.length, 'media item')}?`}
        description={
          confirm === 'all'
            ? `Each copy is checked again and replaced with a hardlink to its kept copy, freeing about ${formatBytes(
                linkableBytes,
              )}. Every path keeps working. Copies that changed since the scan are skipped.`
            : `Each chosen copy is checked again and replaced with a hardlink to its kept copy, freeing about ${formatBytes(
                selectedBytes,
              )}. Every path keeps working.`
        }
        confirmLabel="Hardlink"
        onConfirm={() => {
          if (confirm) void apply(confirm);
        }}
        onClose={() => setConfirm(null)}
      />
    </div>
  );
}
