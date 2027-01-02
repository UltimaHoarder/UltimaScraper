import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  commandSplitScan,
  getConsolidationStatus,
  getSplitScan,
  previewConsolidation,
  startConsolidation,
  startSplitScan,
  type ConsolidationPreview,
  type ConsolidationRunEntry,
  type ConsolidationStatus,
  type ScanCommand,
  type SplitPerformer,
  type SplitScan,
} from '../../../api/consolidation';
import { copyText } from '../../../utils/clipboard';
import { formatBytes, requestErrorMessage } from '../../system/lib/systemUtils';
import {
  bytesFor,
  driveSpaces,
  driveUsage,
  mergeTarget,
  performerFit,
  tickWhereTheyFit,
  type PerformerFit,
} from '../lib/splitSpace';
import './SplitPerformersTool.css';

const POLL_MS = 3000;

function formatTime(seconds?: number | null): string {
  return seconds ? new Date(seconds * 1000).toLocaleString() : 'never';
}

function percent(done: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
}

/**
 * A warning (reserve, or room that only merges run first make) or error (no
 * space) for a performer with a target, if any. `shortToday`: the drive lacks
 * the room now, so the merge waits on those ticked before it.
 */
function spaceNote(
  fit: PerformerFit | null,
  isSelected: boolean,
  shortToday = false,
): { tone: 'warning' | 'error'; text: string } | null {
  if (!fit?.space) return null;
  const { root, needed, committed, freed, space } = fit;
  const others = committed > 0 ? ' with the performers ticked before it' : '';
  const left = space.free - committed + freed;
  if (fit.fit === 'no_space' && !isSelected) {
    return {
      tone: 'error',
      text: `Not enough space on ${root}${others}: needs ${formatBytes(needed)}, ${formatBytes(Math.max(left, 0))} ${
        freed > 0 ? 'free once the performers ticked before it move off' : 'left'
      }.`,
    };
  }
  const waits = shortToday
    ? `Fits on ${root} only after the performers ticked before it move ${formatBytes(freed)} off it; they merge first.`
    : '';
  if (fit.fit === 'ok') return waits ? { tone: 'warning', text: waits } : null;
  const dip = Math.min(committed + needed - freed - (space.free - space.reserve), space.reserve);
  return {
    tone: 'warning',
    text: `${waits ? `${waits} ` : ''}Uses ${formatBytes(dip)} of the ${formatBytes(space.reserve)} reserve on ${root}${others}.`,
  };
}

/** Why a performer has no target; red when it is short of space. */
function refusalNote(
  preview: ConsolidationPreview,
  chosen: string | undefined,
): { tone: 'warning' | 'error'; text: string } {
  if (!preview.no_space) return { tone: 'warning', text: preview.reason };
  const folder = preview.folders.find((candidate) => candidate.root === chosen);
  const needed = chosen ? bytesFor(preview, chosen) : null;
  if (folder?.free_bytes != null && needed != null) {
    return {
      tone: 'error',
      text: `Not enough space on ${folder.root}: needs ${formatBytes(needed)}, ${formatBytes(
        Math.max(folder.free_bytes, 0),
      )} free.`,
    };
  }
  return {
    tone: 'error',
    text: 'Not enough free space on any drive holding this performer.',
  };
}

/** The last segment of a folder path: the username it is saved under. */
function folderName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path;
}

/** The site folder a performer's folder is under, such as OnlyFans or OnlyFansImages. */
function siteFolderOf(folder: { root: string; path: string; relative_path?: string | null }): string {
  const relative = folder.relative_path ?? folder.path.slice(folder.root.replace(/\/+$/, '').length + 1);
  return relative.split('/').find(Boolean) ?? '';
}

const HIDDEN_SITE_FOLDERS_KEY = 'ultima.mergePerformers.hiddenSiteFolders';

function loadHiddenSiteFolders(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(HIDDEN_SITE_FOLDERS_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter((name): name is string => typeof name === 'string') : [];
  } catch {
    return [];
  }
}

/** Usernames, other than the current one, that the performer's folders are saved under. */
function oldNames(performer: SplitPerformer): string[] {
  const current = folderName(performer.relative_path).toLowerCase();
  const names = performer.folders
    .map((folder) => folderName(folder.relative_path ?? folder.path))
    .filter((name) => name.toLowerCase() !== current);
  return [...new Set(names)];
}

function runOutcome(entry: ConsolidationRunEntry): string {
  if (entry.error) return entry.error;
  return `${entry.moved ?? 0} files moved (${formatBytes(entry.moved_bytes ?? 0)}), ${entry.duplicates ?? 0} duplicates removed, ${
    entry.conflict_count ?? 0
  } name clashes left, ${entry.failed_count ?? 0} failed`;
}

/** A path that copies itself to the clipboard when clicked; `label` is what shows, if not the path. */
function CopyPath({ path, label, className = '' }: { path: string; label?: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await copyText(path);
      setState('copied');
    } catch {
      setState('failed');
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 1500);
  };

  return (
    <button
      type="button"
      className={`split-copy ${className}${state !== 'idle' ? ` is-${state}` : ''}`}
      title={state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : `Copy ${path}`}
      aria-label={`Copy ${path}`}
      onClick={() => void copy()}
    >
      {/* Feedback is the icon and colour only, so the path never changes width. */}
      <code>{label ?? path}</code>
      <span className="split-copy__icon" aria-hidden="true">
        {state === 'copied' ? '✓' : state === 'failed' ? '✕' : '⧉'}
      </span>
      <span className="split-copy__status" role="status">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : ''}
      </span>
    </button>
  );
}

export function SplitPerformersTool() {
  const [scan, setScan] = useState<SplitScan | null>(null);
  const [status, setStatus] = useState<ConsolidationStatus>({});
  const [previews, setPreviews] = useState<Record<string, ConsolidationPreview>>({});
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [previewErrors, setPreviewErrors] = useState<Record<string, string>>({});
  // Drives the user picked; performers without one get the best drive.
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string[]>([]);
  // Previews that asked to be ticked; ticked once they fit beside the others.
  const [pendingTicks, setPendingTicks] = useState<string[]>([]);
  // Paused, only performers given a target drive are previewed.
  const [previewsPaused, setPreviewsPaused] = useState(false);
  const [view, setView] = useState<'all' | 'ticked'>('all');
  // Site folders whose performers are hidden, and not previewed, under All.
  const [hiddenSiteFolders, setHiddenSiteFolders] = useState<string[]>(loadHiddenSiteFolders);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [nextScan, nextStatus] = await Promise.all([getSplitScan(), getConsolidationStatus()]);
      setScan(nextScan);
      setStatus(nextStatus);
    } catch (refreshError) {
      setError(requestErrorMessage(refreshError, 'Failed to load consolidation state'));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const busy = Boolean(scan?.scanning || status.running);
  useEffect(() => {
    if (!busy) return undefined;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy, refresh]);

  const scanNow = async () => {
    setError(null);
    try {
      await startSplitScan();
      setPreviews({});
      setPreviewErrors({});
      setTargets({});
      setSelected([]);
      setPendingTicks([]);
      await refresh();
    } catch (scanError) {
      setError(requestErrorMessage(scanError, 'Failed to start the scan'));
    }
  };

  const commandScan = async (command: ScanCommand) => {
    setError(null);
    try {
      await commandSplitScan(command);
      await refresh();
    } catch (commandError) {
      setError(requestErrorMessage(commandError, `Failed to ${command} the scan`));
    }
  };

  const preview = useCallback(async (relativePath: string, targetRoot?: string) => {
    setPreviewing(relativePath);
    setPreviewErrors((current) => {
      const next = { ...current };
      delete next[relativePath];
      return next;
    });
    try {
      const result = await previewConsolidation(relativePath, targetRoot);
      setPreviews((current) => ({ ...current, [relativePath]: result }));
      // Ticked when the user chose a drive that turned out valid, or when nothing
      // needs moving and consolidating only tidies up the other copies.
      const chosenAndValid = Boolean(targetRoot) && result.target_root === targetRoot;
      const nothingToMove = Boolean(result.target_root) && result.move_files === 0;
      // Short of space today: ticked only if merges ticked before it free enough.
      const chosenButShort = Boolean(targetRoot) && !result.target_root && result.no_space;
      if (chosenAndValid || nothingToMove || chosenButShort) {
        setPendingTicks((current) => (current.includes(relativePath) ? current : [...current, relativePath]));
      }
    } catch (previewError) {
      setPreviewErrors((current) => ({
        ...current,
        [relativePath]: requestErrorMessage(previewError, 'Preview failed'),
      }));
    } finally {
      setPreviewing(null);
    }
  }, []);

  // A finished run moved files, so every earlier preview is out of date.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !status.running) {
      setPreviews({});
      setPreviewErrors({});
      setTargets({});
      setSelected([]);
      setPendingTicks([]);
    }
    wasRunning.current = Boolean(status.running);
  }, [status.running]);

  const allPerformers = useMemo(() => scan?.performers ?? [], [scan?.performers]);
  // Each site folder and how many performers have a folder there.
  const siteFolders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const performer of allPerformers) {
      for (const name of new Set(performer.folders.map(siteFolderOf))) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b));
  }, [allPerformers]);
  // Shown under All: performers with no folder in a hidden site folder.
  const performers = useMemo(
    () =>
      hiddenSiteFolders.length === 0
        ? allPerformers
        : allPerformers.filter((performer) =>
            performer.folders.every((folder) => !hiddenSiteFolders.includes(siteFolderOf(folder))),
          ),
    [allPerformers, hiddenSiteFolders],
  );
  const toggleSiteFolder = (name: string) => {
    const next = hiddenSiteFolders.includes(name)
      ? hiddenSiteFolders.filter((value) => value !== name)
      : [...hiddenSiteFolders, name];
    setHiddenSiteFolders(next);
    try {
      localStorage.setItem(HIDDEN_SITE_FOLDERS_KEY, JSON.stringify(next));
    } catch {
      // Not remembered, but still applied.
    }
  };
  const spaces = useMemo(() => driveSpaces(Object.values(previews)), [previews]);
  const fitOf = (path: string, within: readonly string[] = selected) =>
    performerFit(path, previews, within, spaces, targets);

  // Auto-ticks never overfill a drive: each is counted against those ticked before it.
  useEffect(() => {
    if (pendingTicks.length === 0) return;
    setSelected((current) => tickWhereTheyFit(pendingTicks, previews, current, spaces, targets));
    setPendingTicks([]);
  }, [pendingTicks, previews, spaces, targets]);

  // Preview one performer at a time: each one walks its folders on the network drives.
  const nextToPreview = performers.find(
    (performer) =>
      !previews[performer.relative_path] &&
      !previewErrors[performer.relative_path] &&
      (!previewsPaused || targets[performer.relative_path]),
  )?.relative_path;
  useEffect(() => {
    if (busy || previewing !== null || !nextToPreview) return;
    void preview(nextToPreview, targets[nextToPreview]);
  }, [busy, previewing, nextToPreview, preview, targets]);

  // Re-previewed against the chosen drive before it can be selected again.
  const chooseTarget = (relativePath: string, root: string | null) => {
    const without = <T,>(record: Record<string, T>): Record<string, T> => {
      const next = { ...record };
      delete next[relativePath];
      return next;
    };
    setTargets((current) => (root ? { ...current, [relativePath]: root } : without(current)));
    setPreviews(without);
    setPreviewErrors(without);
    // Those ticked after it may have counted on the space its merge freed.
    setSelected((current) =>
      tickWhereTheyFit(
        current.filter((value) => value !== relativePath),
        previews,
        [],
        spaces,
        targets,
      ),
    );
    setPendingTicks((current) => current.filter((value) => value !== relativePath));
  };

  // Ticked performers merge in the order they were ticked, so space one frees
  // counts for those ticked after it; unticking it drops any that relied on it.
  const toggle = (relativePath: string) =>
    setSelected((current) => {
      if (current.includes(relativePath)) {
        return tickWhereTheyFit(
          current.filter((value) => value !== relativePath),
          previews,
          [],
          spaces,
          targets,
        );
      }
      // A performer that no longer fits beside the ticked ones stays unticked.
      return performerFit(relativePath, previews, current, spaces, targets)?.fit === 'no_space'
        ? current
        : [...current, relativePath];
    });

  const run = async () => {
    setError(null);
    try {
      await startConsolidation(
        selected,
        Object.fromEntries(selected.filter((path) => targets[path]).map((path) => [path, targets[path]])),
      );
      setSelected([]);
      await refresh();
    } catch (runError) {
      setError(requestErrorMessage(runError, 'Failed to start merging'));
    }
  };

  const previewedCount = performers.filter((performer) => previews[performer.relative_path]).length;
  const byPath = new Map(allPerformers.map((performer) => [performer.relative_path, performer]));
  // Ticked ones in the order they merge.
  const ticked = selected.flatMap((path) => byPath.get(path) ?? []);
  const shown = view === 'ticked' ? ticked : performers;
  const selectedBytes = selected.reduce(
    (sum, path) =>
      sum +
      (previews[path]?.target_root
        ? previews[path].move_bytes
        : (mergeTarget(previews[path], targets[path])?.needed ?? 0)),
    0,
  );
  const usage = driveUsage(previews, selected, spaces, targets);
  const scanCancelled =
    !scan?.scanning && !scan?.interrupted && scan?.cancelled_at && (scan.scanned_at ?? 0) < scan.cancelled_at;
  const lastRun = !status.running ? status.performers ?? [] : [];

  return (
    <div className="tools-panel split-tool">
      {/* Its name and summary are in the Tools dialog's header. */}
      <div className="split-layout">
        <div className="split-main">
          {scan?.scanning && (
            <div className="split-progress" role="status">
              <div className="split-progress__label">
                <span>
                  {scan.paused ? 'Paused on' : 'Scanning'} drive{' '}
                  {Math.min((scan.roots_done ?? 0) + 1, scan.roots_total ?? 1)} of {scan.roots_total ?? '?'}
                </span>
                {scan.current_root && <code>{scan.current_root}</code>}
              </div>
              <div className="split-progress__track">
                <span
                  style={{
                    width: `${percent(scan.roots_done ?? 0, scan.roots_total ?? 0)}%`,
                  }}
                />
              </div>
              {scan.paused && <p className="split-muted">Resume carries on from this drive.</p>}
            </div>
          )}
          {status.running && (
            <div className="split-progress" role="status">
              <div className="split-progress__label">
                <span>
                  Merging {(status.done ?? 0) + 1} of {status.total}
                </span>
                {status.current && <code>{status.current}</code>}
              </div>
              <div className="split-progress__track">
                <span
                  style={{
                    width: `${percent(status.done ?? 0, status.total ?? 0)}%`,
                  }}
                />
              </div>
            </div>
          )}
          {scan?.error && (
            <div className="tools-alert error" role="alert">
              {scan.error}
            </div>
          )}
          {!scan?.scanning && scan?.interrupted && (
            <div className="tools-alert warning" role="alert">
              The last scan stopped when the backend restarted; scan again to finish it.
            </div>
          )}
          {scanCancelled && (
            <div className="tools-alert warning">
              Scan cancelled {formatTime(scan?.cancelled_at)}; the list is from the last finished scan.
            </div>
          )}
          {error && (
            <div className="tools-alert error" role="alert">
              {error}
            </div>
          )}

          {siteFolders.length > 1 && (
            <fieldset className="split-site-folders">
              <legend>Site folders</legend>
              {siteFolders.map(([name, count]) => (
                <label key={name}>
                  <input
                    type="checkbox"
                    checked={!hiddenSiteFolders.includes(name)}
                    onChange={() => toggleSiteFolder(name)}
                  />
                  <span>
                    {name} ({count.toLocaleString()})
                  </span>
                </label>
              ))}
              <p className="split-muted">Unticked: performers with a folder there are hidden and not previewed.</p>
            </fieldset>
          )}
          {allPerformers.length > 0 && (
            <div className="split-tabs" role="tablist" aria-label="Performers shown">
              {(
                [
                  ['all', 'All', performers.length],
                  ['ticked', 'Ticked', ticked.length],
                ] as const
              ).map(([value, label, count]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={view === value}
                  className={`tools-btn ${view === value ? 'tools-btn-primary' : 'tools-btn-secondary'}`}
                  onClick={() => setView(value)}
                >
                  {label} ({count.toLocaleString()})
                </button>
              ))}
            </div>
          )}
          {allPerformers.length === 0 ? (
            <div className="split-empty">
              <strong>{scan?.scanned_at ? 'No performer has more than one folder.' : 'No scan yet'}</strong>
              <span>
                {scan?.scanned_at
                  ? `Last scanned ${formatTime(scan.scanned_at)}.`
                  : 'Scan the drives to find performers with folders on several drives or under old usernames.'}
              </span>
            </div>
          ) : shown.length === 0 ? (
            <div className="split-empty">
              {view === 'ticked' ? (
                <>
                  <strong>No performers ticked</strong>
                  <span>Tick performers under All; they merge in the order they were ticked.</span>
                </>
              ) : (
                <>
                  <strong>No performers in the ticked site folders</strong>
                  <span>Tick more site folders to see them.</span>
                </>
              )}
            </div>
          ) : (
            <ul className="split-list" aria-label="Performers to merge">
              {shown.map((performer) => {
                const result = previews[performer.relative_path];
                const renamedFrom = oldNames(performer);
                const folders = result?.folders ?? performer.folders;
                const targetIsNew =
                  Boolean(result?.target_path) && !folders.some((folder) => folder.path === result?.target_path);
                const isSelected = selected.includes(performer.relative_path);
                const fit = fitOf(performer.relative_path);
                const target = mergeTarget(result, targets[performer.relative_path]);
                const blocked = !isSelected && fit?.fit === 'no_space';
                const note = target
                  ? spaceNote(fit, isSelected, !result?.target_root)
                  : result
                    ? refusalNote(result, targets[performer.relative_path])
                    : null;
                const tone = note?.tone ?? (target ? 'ready' : null);
                return (
                  <li
                    key={performer.relative_path}
                    className={`split-row${isSelected ? ' is-selected' : ''}${tone ? ` is-${tone}` : ''}`}
                  >
                    <label
                      className="split-row__select"
                      title={!target ? 'No target drive' : blocked ? 'Not enough space' : undefined}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Select ${performer.relative_path}`}
                        checked={isSelected}
                        onChange={() => toggle(performer.relative_path)}
                        disabled={!target || busy || blocked}
                      />
                    </label>
                    <div className="split-row__body">
                      <div className="split-row__title">
                        <CopyPath path={performer.relative_path} className="split-copy--title" />
                        <span className="split-muted">{folders.length} folders</span>
                      </div>
                      {renamedFrom.length > 0 && (
                        <p className="split-row__renamed">
                          Also saved as <strong>{renamedFrom.join(', ')}</strong>
                          {performer.username ? `, now ${performer.username}` : ''}
                        </p>
                      )}
                      <ul className="split-drives">
                        {folders.map((folder) => {
                          const chosen = targets[performer.relative_path] === folder.root;
                          const isTarget = result?.target_path
                            ? result.target_path === folder.path
                            : result?.target_root === folder.root;
                          const name = folderName(folder.relative_path ?? folder.path);
                          const isOldName = renamedFrom.includes(name);
                          return (
                            <li
                              key={folder.path}
                              className={`split-drive${isTarget ? ' is-target' : ''}${chosen ? ' is-chosen' : ''}${
                                chosen && result?.no_space ? ' is-short' : ''
                              }`}
                            >
                              <CopyPath path={folder.path} label={isOldName ? `${folder.root} · ${name}` : folder.root} />
                              <button
                                type="button"
                                className="split-drive__choose"
                                aria-pressed={chosen}
                                aria-label={`Move ${performer.relative_path} to ${folder.root}`}
                                title={chosen ? 'Chosen target' : 'Make this the target'}
                                onClick={() => !chosen && chooseTarget(performer.relative_path, folder.root)}
                                disabled={busy || previewing === performer.relative_path}
                              >
                                <span className="split-drive__meta">
                                  P{folder.priority}
                                  {folder.bytes != null && ` · ${folder.files} files · ${formatBytes(folder.bytes)}`}
                                </span>
                                {isOldName && <span className="split-drive__tag is-old">old name</span>}
                                {isTarget && <span className="split-drive__tag">{chosen ? 'chosen' : 'target'}</span>}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                      {targets[performer.relative_path] && (
                        <button
                          type="button"
                          className="split-row__reset"
                          onClick={() => chooseTarget(performer.relative_path, null)}
                          disabled={busy || previewing === performer.relative_path}
                        >
                          Use best drive
                        </button>
                      )}
                      {!result && (
                        <p
                          className={`split-row__plan ${previewErrors[performer.relative_path] ? 'is-failed' : 'is-pending'}`}
                          role={previewErrors[performer.relative_path] ? 'alert' : undefined}
                        >
                          {previewErrors[performer.relative_path]
                            ? `Preview failed: ${previewErrors[performer.relative_path]}`
                            : previewing === performer.relative_path
                              ? 'Previewing…'
                              : busy
                                ? 'Previews when the scan or run finishes.'
                                : 'Waiting to preview.'}
                        </p>
                      )}
                      {result?.target_root && (
                        <p className="split-row__plan">
                          {result.target_path && (renamedFrom.length > 0 || targetIsNew) && (
                            <>
                              Into <CopyPath path={result.target_path} />
                              {targetIsNew ? ' (a new folder)' : ''}.{' '}
                            </>
                          )}
                          Moves <strong>{result.move_files}</strong> files ({formatBytes(result.move_bytes)}), removes{' '}
                          <strong>{result.duplicates}</strong> duplicates. Leaves {result.conflicts.length} same-named
                          files of a different size, {result.recent} changed in the last 10 minutes and{' '}
                          {result.too_long} with paths too long.
                        </p>
                      )}
                      {note && (
                        <p className={`split-row__plan is-${note.tone}`} role="alert">
                          {note.text}
                        </p>
                      )}
                    </div>
                    {previewErrors[performer.relative_path] && (
                      <button
                        type="button"
                        className="tools-btn tools-btn-secondary split-row__action"
                        onClick={() => void preview(performer.relative_path, targets[performer.relative_path])}
                        disabled={previewing !== null || busy}
                      >
                        Retry
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {lastRun.length > 0 && (
            <details className="split-results">
              <summary>
                Last run · {lastRun.length} performer
                {lastRun.length === 1 ? '' : 's'} · finished {formatTime(status.finished_at)}
              </summary>
              <ul>
                {lastRun.map((entry) => (
                  <li key={entry.relative_path} className={entry.error ? 'is-failed' : undefined}>
                    <CopyPath path={entry.relative_path} />
                    <span>{runOutcome(entry)}</span>
                    {(entry.conflicts ?? []).length > 0 && (
                      <ul className="split-results__conflicts">
                        {(entry.conflicts ?? []).map((path) => (
                          <li key={path}>
                            <CopyPath path={path} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>

        <aside className="split-run" aria-label="Merge">
          <header>Run</header>
          <dl className="split-run__stats">
            <div>
              <dt>To merge</dt>
              <dd>{performers.length.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Previewed</dt>
              <dd>
                {previewedCount.toLocaleString()} / {performers.length.toLocaleString()}
              </dd>
            </div>
            <div>
              <dt>Selected</dt>
              <dd className={selected.length ? 'is-accent' : undefined}>{selected.length.toLocaleString()}</dd>
            </div>
            <div>
              <dt>To move</dt>
              <dd>{formatBytes(selectedBytes)}</dd>
            </div>
            <div>
              <dt>Last scan</dt>
              <dd className="split-run__time">{formatTime(scan?.scanned_at)}</dd>
            </div>
          </dl>
          {usage.length > 0 && (
            <ul className="split-run__drives" aria-label="Space on target drives">
              {usage.map((drive) => {
                const tone =
                  drive.used > drive.free ? 'error' : drive.used > drive.free - drive.reserve ? 'warning' : 'ok';
                // The bar shows the most the drive holds at once, as the merges run in order.
                const reserveAt = drive.free > 0 ? Math.max(0, (drive.free - drive.reserve) / drive.free) * 100 : 0;
                return (
                  <li key={drive.root} className={`split-run__drive is-${tone}`}>
                    <div className="split-run__drive-label">
                      <CopyPath path={drive.root} />
                      <span>
                        {formatBytes(drive.added)} of {formatBytes(Math.max(drive.free, 0))} free
                        {drive.freed > 0 && ` · ${formatBytes(drive.freed)} moved off`}
                      </span>
                    </div>
                    <div className="split-run__drive-track" title={`Reserve: ${formatBytes(drive.reserve)}`}>
                      <span style={{ width: `${Math.min(100, drive.free > 0 ? (drive.used / drive.free) * 100 : 100)}%` }} />
                      {drive.reserve > 0 && <i style={{ left: `${reserveAt}%` }} aria-hidden="true" />}
                    </div>
                    {tone === 'warning' && <p>Uses some of its {formatBytes(drive.reserve)} reserve.</p>}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="split-run__actions">
            {scan?.scanning ? (
              <div className="split-run__pair">
                <button
                  type="button"
                  className="tools-btn tools-btn-secondary"
                  onClick={() => void commandScan(scan.paused ? 'resume' : 'pause')}
                >
                  {scan.paused ? 'Resume scan' : 'Pause scan'}
                </button>
                <button type="button" className="tools-btn tools-btn-secondary" onClick={() => void commandScan('cancel')}>
                  Cancel scan
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="tools-btn tools-btn-secondary"
                onClick={() => void scanNow()}
                disabled={busy}
              >
                Scan for performers to merge
              </button>
            )}
            <button
              type="button"
              className="tools-btn tools-btn-primary"
              onClick={() => void run()}
              disabled={selected.length === 0 || busy}
            >
              Merge {selected.length} selected
            </button>
            {previewedCount < performers.length && !busy && (
              <button
                type="button"
                className="tools-btn tools-btn-secondary"
                onClick={() => setPreviewsPaused((paused) => !paused)}
              >
                {previewsPaused ? 'Resume previews' : 'Pause previews'}
              </button>
            )}
            <p className="split-muted" role="status">
              {previewsPaused && previewedCount < performers.length
                ? `Previews paused at ${previewedCount.toLocaleString()} of ${performers.length.toLocaleString()}. A drive you pick is still previewed.`
                : previewing
                  ? `Previewing ${previewedCount + 1} of ${performers.length}…`
                  : 'Click a drive to make it the target. Only performers with a target can be selected.'}
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
