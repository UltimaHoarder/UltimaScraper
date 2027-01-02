import type { ConsolidationPreview } from '../../../api/consolidation';

/** A target drive's usable free space and the reserve it keeps for downloads. */
export interface DriveSpace {
  free: number;
  reserve: number;
}

/** `ok` fits, `reserve` fits only by using some of the reserve, `no_space` does not fit. */
export type SpaceFit = 'ok' | 'reserve' | 'no_space';

export interface PerformerFit {
  fit: SpaceFit;
  root: string;
  /** Bytes this performer adds to the drive. */
  needed: number;
  /** Bytes the performers ticked before it add to the same drive. */
  committed: number;
  /** Bytes the performers ticked before it move off the drive, which they run first to free. */
  freed: number;
  space: DriveSpace | null;
}

export interface DriveUsage extends DriveSpace {
  root: string;
  /** The most the drive holds beyond today at any point of the run, in tick order. */
  used: number;
  /** Bytes the ticked performers move onto it. */
  added: number;
  /** Bytes other ticked performers move off it. */
  freed: number;
  performers: number;
}

/** Where a performer would merge, and what it adds there. */
export interface MergeTarget {
  root: string;
  needed: number;
}

/**
 * Free space per drive, from every preview that reported it. Previews are taken
 * at different times, so the smallest figure wins.
 */
export function driveSpaces(previews: Iterable<ConsolidationPreview>): Record<string, DriveSpace> {
  const spaces: Record<string, DriveSpace> = {};
  for (const preview of previews) {
    for (const folder of preview.folders) {
      if (folder.free_bytes == null) continue;
      const known = spaces[folder.root];
      spaces[folder.root] = {
        free: known ? Math.min(known.free, folder.free_bytes) : folder.free_bytes,
        reserve: folder.reserve_bytes ?? 0,
      };
    }
  }
  return spaces;
}

function classify(total: number, space: DriveSpace | null): SpaceFit {
  if (!space || total <= 0) return 'ok';
  if (total > space.free) return 'no_space';
  return total > space.free - space.reserve ? 'reserve' : 'ok';
}

/**
 * The preview's target, or the chosen drive when the backend refused it only for
 * space today: merges that run first may free enough.
 */
export function mergeTarget(preview: ConsolidationPreview | undefined, chosen?: string): MergeTarget | null {
  if (!preview) return null;
  if (preview.target_root) return { root: preview.target_root, needed: preview.needed_bytes };
  if (!preview.no_space || !chosen || !preview.folders.some((folder) => folder.root === chosen)) return null;
  const needed = bytesFor(preview, chosen);
  return needed == null ? null : { root: chosen, needed };
}

/** Bytes a performer's merge moves off `root`. */
export function freedOn(preview: ConsolidationPreview, root: string): number {
  return preview.folders.find((folder) => folder.root === root)?.freed_bytes ?? 0;
}

/** The ticked performers that run before `path`: all of them, if it is not ticked. */
function runBefore(path: string, selected: readonly string[]): readonly string[] {
  const at = selected.indexOf(path);
  return at >= 0 ? selected.slice(0, at) : selected;
}

/**
 * Whether a previewed performer fits on its target once the performers ticked
 * before it, which run first, have taken or freed their space there; null
 * without a target.
 */
export function performerFit(
  path: string,
  previews: Record<string, ConsolidationPreview>,
  selected: readonly string[],
  spaces: Record<string, DriveSpace>,
  targets: Record<string, string> = {},
): PerformerFit | null {
  const target = mergeTarget(previews[path], targets[path]);
  if (!target) return null;
  const { root, needed } = target;
  let committed = 0;
  let freed = 0;
  for (const other of runBefore(path, selected)) {
    const preview = previews[other];
    const theirs = mergeTarget(preview, targets[other]);
    if (!preview || !theirs || other === path) continue;
    if (theirs.root === root) committed += theirs.needed;
    else freed += freedOn(preview, root);
  }
  const space = spaces[root] ?? null;
  // Nothing to move never needs room, even on a full drive.
  const fit = needed <= 0 ? 'ok' : classify(committed + needed - freed, space);
  return { fit, root, needed, committed, freed, space };
}

/** What the ticked performers do to each target drive, run in tick order. */
export function driveUsage(
  previews: Record<string, ConsolidationPreview>,
  selected: readonly string[],
  spaces: Record<string, DriveSpace>,
  targets: Record<string, string> = {},
): DriveUsage[] {
  const net = new Map<string, number>();
  const usage = new Map<string, DriveUsage>();
  const freed = new Map<string, number>();
  for (const path of selected) {
    const preview = previews[path];
    const target = mergeTarget(preview, targets[path]);
    if (!preview || !target) continue;
    const { root } = target;
    const entry = usage.get(root) ?? {
      root,
      used: 0,
      added: 0,
      freed: 0,
      performers: 0,
      ...(spaces[root] ?? { free: 0, reserve: 0 }),
    };
    const now = (net.get(root) ?? 0) + target.needed;
    net.set(root, now);
    entry.used = Math.max(entry.used, now);
    entry.added += target.needed;
    entry.performers += 1;
    usage.set(root, entry);
    for (const other of new Set(preview.folders.map((folder) => folder.root))) {
      const leaving = other === root ? 0 : freedOn(preview, other);
      if (leaving <= 0) continue;
      net.set(other, (net.get(other) ?? 0) - leaving);
      freed.set(other, (freed.get(other) ?? 0) + leaving);
    }
  }
  for (const entry of usage.values()) entry.freed = freed.get(entry.root) ?? 0;
  return [...usage.values()].sort((a, b) => a.root.localeCompare(b.root));
}

/** Ticks `paths` in order, skipping any that would no longer fit. */
export function tickWhereTheyFit(
  paths: readonly string[],
  previews: Record<string, ConsolidationPreview>,
  selected: readonly string[],
  spaces: Record<string, DriveSpace>,
  targets: Record<string, string> = {},
): string[] {
  let next = [...selected];
  for (const path of paths) {
    if (next.includes(path)) continue;
    const fit = performerFit(path, previews, next, spaces, targets);
    if (fit && fit.fit !== 'no_space') next = [...next, path];
  }
  return next;
}

/**
 * Bytes a performer would add to `root`. The backend's figure leaves out files
 * already there; without it, everything held elsewhere is counted.
 */
export function bytesFor(preview: ConsolidationPreview, root: string): number | null {
  const reported = preview.folders.find((folder) => folder.root === root)?.needed_bytes;
  if (reported != null) return reported;
  const sizes = preview.folders.map((folder) => folder.bytes);
  if (sizes.some((size) => size == null)) return null;
  const here = preview.folders.find((folder) => folder.root === root)?.bytes ?? 0;
  return (sizes as number[]).reduce((sum, size) => sum + size, 0) - here;
}
