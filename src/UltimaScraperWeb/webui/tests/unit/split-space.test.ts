import { describe, expect, it } from 'vitest';

import type { ConsolidationPreview } from '../../src/api/consolidation';
import {
  bytesFor,
  driveSpaces,
  driveUsage,
  mergeTarget,
  performerFit,
  tickWhereTheyFit,
} from '../../src/features/tools/lib/splitSpace';

function preview(path: string, target: string | null, needed: number, free = 1000, reserve = 100): ConsolidationPreview {
  return {
    relative_path: path,
    folders: [
      { root: '/a', path: `/a/${path}`, priority: 0, files: 1, bytes: 500, free_bytes: free, reserve_bytes: reserve },
      { root: '/b', path: `/b/${path}`, priority: 0, files: 1, bytes: needed, free_bytes: 10_000, reserve_bytes: 0 },
    ],
    target_root: target,
    reason: '',
    needed_bytes: needed,
    into_reserve: false,
    no_space: false,
    move_files: needed > 0 ? 1 : 0,
    move_bytes: needed,
    duplicates: 0,
    conflicts: [],
    recent: 0,
    too_long: 0,
  };
}

describe('split performer space', () => {
  it('counts what the other ticked performers add to the same drive', () => {
    const previews = { p1: preview('p1', '/a', 600), p2: preview('p2', '/a', 350), p3: preview('p3', '/a', 200) };
    const spaces = driveSpaces(Object.values(previews));

    expect(performerFit('p2', previews, [], spaces)?.fit).toBe('ok');
    // 600 + 350 = 950 of 1000 free leaves less than the 100 reserve.
    expect(performerFit('p2', previews, ['p1'], spaces)).toMatchObject({ fit: 'reserve', committed: 600 });
    // 600 + 350 + 200 = 1150 is more than is free.
    expect(performerFit('p3', previews, ['p1', 'p2'], spaces)?.fit).toBe('no_space');
  });

  it('never needs room to move nothing', () => {
    const previews = { full: preview('full', '/a', 0, 0) };
    expect(performerFit('full', previews, [], driveSpaces(Object.values(previews)))?.fit).toBe('ok');
  });

  it('uses the smallest free space any preview saw', () => {
    const spaces = driveSpaces([preview('p1', '/a', 1, 900), preview('p2', '/a', 1, 700)]);
    expect(spaces['/a']).toEqual({ free: 700, reserve: 100 });
  });

  it('ticks in order and skips what no longer fits', () => {
    const previews = { p1: preview('p1', '/a', 600), p2: preview('p2', '/a', 500), p3: preview('p3', '/a', 300) };
    const spaces = driveSpaces(Object.values(previews));

    expect(tickWhereTheyFit(['p1', 'p2', 'p3'], previews, [], spaces)).toEqual(['p1', 'p3']);
  });

  it('adds up what each drive takes', () => {
    const previews = { p1: preview('p1', '/a', 600), p2: preview('p2', '/a', 300), p3: preview('p3', null, 50) };
    expect(driveUsage(previews, ['p1', 'p2', 'p3'], driveSpaces(Object.values(previews)))).toEqual([
      { root: '/a', used: 900, added: 900, freed: 0, performers: 2, free: 1000, reserve: 100 },
    ]);
  });

  describe('space a merge frees', () => {
    // cherry merges onto /a, moving 420 off /b; goldie wants /b, short of room today.
    function setup() {
      const cherry = preview('cherry', '/a', 420);
      cherry.folders = [
        { ...cherry.folders[0], free_bytes: 800, reserve_bytes: 100, freed_bytes: 0 },
        { ...cherry.folders[1], bytes: 420, free_bytes: 42, reserve_bytes: 10, freed_bytes: 420 },
      ];
      const goldie = preview('goldie', null, 0);
      goldie.no_space = true;
      goldie.folders = [
        {
          root: '/b',
          path: '/b/goldie',
          priority: 0,
          files: 1,
          bytes: 500,
          free_bytes: 42,
          reserve_bytes: 10,
          needed_bytes: 78,
        },
        {
          root: '/c',
          path: '/c/goldie',
          priority: 0,
          files: 1,
          bytes: 78,
          free_bytes: 700,
          reserve_bytes: 10,
          needed_bytes: 500,
        },
      ];
      const previews = { cherry, goldie };
      return { previews, spaces: driveSpaces(Object.values(previews)), targets: { goldie: '/b' } };
    }

    it('takes a drive refused only for space today as the target', () => {
      const { previews, targets } = setup();
      expect(mergeTarget(previews.goldie, targets.goldie)).toEqual({ root: '/b', needed: 78 });
      expect(mergeTarget(previews.goldie)).toBeNull();
    });

    it('counts what merges ticked before it move off the drive', () => {
      const { previews, spaces, targets } = setup();
      expect(performerFit('goldie', previews, [], spaces, targets)?.fit).toBe('no_space');
      expect(performerFit('goldie', previews, ['cherry'], spaces, targets)).toMatchObject({ fit: 'ok', freed: 420 });
    });

    it('only merges that run first free space', () => {
      const { previews, spaces, targets } = setup();
      expect(tickWhereTheyFit(['goldie', 'cherry'], previews, [], spaces, targets)).toEqual(['cherry']);
      expect(tickWhereTheyFit(['cherry', 'goldie'], previews, [], spaces, targets)).toEqual(['cherry', 'goldie']);
      // Unticking cherry drops goldie, which counted on its space.
      expect(tickWhereTheyFit(['goldie'], previews, [], spaces, targets)).toEqual([]);
    });

    it('shows each target drive at its fullest, in tick order', () => {
      const { previews, spaces, targets } = setup();
      expect(driveUsage(previews, ['cherry', 'goldie'], spaces, targets)).toEqual([
        { root: '/a', used: 420, added: 420, freed: 0, performers: 1, free: 800, reserve: 100 },
        { root: '/b', used: 0, added: 78, freed: 420, performers: 1, free: 42, reserve: 10 },
      ]);
    });
  });

  it('works out what a refused drive would have needed', () => {
    expect(bytesFor(preview('p1', null, 250), '/a')).toBe(250);
    expect(bytesFor(preview('p1', null, 250), '/b')).toBe(500);
  });

  it("uses the backend's figure, which leaves out duplicates", () => {
    const duplicated = preview('p1', null, 250);
    duplicated.folders = duplicated.folders.map((folder) => ({ ...folder, needed_bytes: 0 }));
    expect(bytesFor(duplicated, '/a')).toBe(0);
  });
});
