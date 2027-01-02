import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getConsolidationStatus,
  getSplitScan,
  previewConsolidation,
  startConsolidation,
  type ConsolidationPreview,
  type SplitPerformer,
} from '../../src/api/consolidation';
import { SplitPerformersTool } from '../../src/features/tools/components/SplitPerformersTool';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/consolidation', () => ({
  getSplitScan: vi.fn(),
  getConsolidationStatus: vi.fn(),
  previewConsolidation: vi.fn(),
  startConsolidation: vi.fn(),
  startSplitScan: vi.fn(),
  commandSplitScan: vi.fn(),
}));

const DRIVE = '/mnt/DHS';

// Renamed from iris_oldname to iris_newname; both folders are on one drive.
const renamed: SplitPerformer = {
  relative_path: 'OnlyFans/I/iris_newname',
  user_id: 900000004,
  username: 'iris_newname',
  folders: [
    { root: DRIVE, path: `${DRIVE}/OnlyFans/I/iris_newname`, relative_path: 'OnlyFans/I/iris_newname', priority: 1 },
    { root: DRIVE, path: `${DRIVE}/OnlyFans/I/iris_oldname`, relative_path: 'OnlyFans/I/iris_oldname', priority: 1 },
  ],
};

function preview(overrides: Partial<ConsolidationPreview> = {}): ConsolidationPreview {
  return {
    relative_path: renamed.relative_path,
    folders: renamed.folders.map((folder, index) => ({
      ...folder,
      files: index ? 425 : 1517,
      bytes: index ? 1_500_000_000 : 16_000_000_000,
      free_bytes: 10 ** 12,
      reserve_bytes: 0,
      needed_bytes: 0,
    })),
    target_root: DRIVE,
    target_path: `${DRIVE}/OnlyFans/I/iris_newname`,
    reason: '',
    needed_bytes: 0,
    into_reserve: false,
    no_space: false,
    move_files: 425,
    move_bytes: 1_500_000_000,
    duplicates: 0,
    conflicts: [],
    recent: 0,
    too_long: 0,
    ...overrides,
  };
}

describe('Merge Performers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(getSplitScan).mockResolvedValue({
      site_name: 'OnlyFans',
      scanning: false,
      scanned_at: 1,
      performers: [renamed],
    });
    vi.mocked(getConsolidationStatus).mockResolvedValue({});
  });

  it('shows a performer saved under an old username and where it merges', async () => {
    vi.mocked(previewConsolidation).mockResolvedValue(preview());
    renderWithProviders(<SplitPerformersTool />);

    expect(screen.queryByRole('heading', { name: 'Merge Performers' })).toBeNull();
    const row = (await screen.findByText('iris_oldname', { selector: 'strong' })).closest('li')!;
    expect(row).toHaveTextContent('Also saved as iris_oldname, now iris_newname');
    expect(row).toHaveTextContent('2 folders');

    const plan = await within(row).findByText(/Moves/);
    expect(within(plan).getByRole('button', { name: `Copy ${DRIVE}/OnlyFans/I/iris_newname` })).toBeInTheDocument();
    expect(plan).toHaveTextContent(/^Into .*\. Moves 425 files/);
    expect(plan).not.toHaveTextContent('a new folder');

    const [current, old] = within(row).getAllByRole('listitem');
    expect(current).toHaveClass('is-target');
    expect(current).not.toHaveTextContent('old name');
    expect(old).not.toHaveClass('is-target');
    expect(old).toHaveTextContent(`${DRIVE} · iris_oldname`);
    expect(old).toHaveTextContent('old name');
    expect(previewConsolidation).toHaveBeenCalledWith('OnlyFans/I/iris_newname', undefined);
  });

  it('says when the merged folder will be new', async () => {
    vi.mocked(getSplitScan).mockResolvedValue({
      site_name: 'OnlyFans',
      scanning: false,
      scanned_at: 1,
      performers: [{ ...renamed, folders: [renamed.folders[1]!, { ...renamed.folders[1]!, root: '/mnt/B', path: '/mnt/B/OnlyFans/I/iris_oldname' }] }],
    });
    vi.mocked(previewConsolidation).mockImplementation(async () =>
      preview({ folders: [], target_path: `${DRIVE}/OnlyFans/I/iris_newname` }),
    );
    renderWithProviders(<SplitPerformersTool />);

    const plan = await screen.findByText(/a new folder/);
    expect(within(plan).getByRole('button', { name: `Copy ${DRIVE}/OnlyFans/I/iris_newname` })).toBeInTheDocument();
    expect(plan).toHaveTextContent(/^Into .* \(a new folder\)\. Moves/);
  });
  it('lets a merge use the space one ticked before it frees, and runs that one first', async () => {
    const GB = 10 ** 9;
    const folder = (name: string, root: string) => ({
      root,
      path: `${root}/OnlyFans/${name[0]!.toUpperCase()}/${name}`,
      relative_path: `OnlyFans/${name[0]!.toUpperCase()}/${name}`,
      priority: 0,
    });
    const cherry: SplitPerformer = {
      relative_path: 'OnlyFans/C/samplecreator',
      folders: [folder('samplecreator', '/mnt/DHS'), folder('samplecreator', '/mnt/flash')],
    };
    const goldie: SplitPerformer = {
      relative_path: 'OnlyFans/F/thirdcreator',
      folders: [folder('thirdcreator', '/mnt/flash'), folder('thirdcreator', '/mnt/games')],
    };
    vi.mocked(getSplitScan).mockResolvedValue({
      site_name: 'OnlyFans',
      scanning: false,
      scanned_at: 1,
      performers: [cherry, goldie],
    });
    vi.mocked(startConsolidation).mockResolvedValue(undefined);
    vi.mocked(previewConsolidation).mockImplementation(async (relativePath, targetRoot) => {
      if (relativePath === cherry.relative_path) {
        return preview({
          relative_path: relativePath,
          folders: [
            {
              ...cherry.folders[0]!,
              files: 1,
              bytes: 70 * GB,
              free_bytes: 81 * GB,
              reserve_bytes: 21 * GB,
              needed_bytes: 42 * GB,
              freed_bytes: 0,
            },
            {
              ...cherry.folders[1]!,
              files: 1,
              bytes: 42 * GB,
              free_bytes: 4 * GB,
              reserve_bytes: 1 * GB,
              needed_bytes: 70 * GB,
              freed_bytes: 42 * GB,
            },
          ],
          target_root: '/mnt/DHS',
          target_path: cherry.folders[0]!.path,
          needed_bytes: 42 * GB,
          move_bytes: 42 * GB,
        });
      }
      const onFlash = targetRoot === '/mnt/flash';
      return preview({
        relative_path: relativePath,
        folders: [
          {
            ...goldie.folders[0]!,
            files: 1,
            bytes: 52 * GB,
            free_bytes: 4 * GB,
            reserve_bytes: 1 * GB,
            needed_bytes: 8 * GB,
            freed_bytes: 0,
          },
          {
            ...goldie.folders[1]!,
            files: 1,
            bytes: 8 * GB,
            free_bytes: 72 * GB,
            reserve_bytes: 21 * GB,
            needed_bytes: 52 * GB,
            freed_bytes: onFlash ? 8 * GB : 52 * GB,
          },
        ],
        target_root: onFlash ? null : '/mnt/games',
        target_path: onFlash ? null : goldie.folders[1]!.path,
        no_space: onFlash,
        reason: onFlash ? 'short' : '',
        needed_bytes: onFlash ? 0 : 52 * GB,
        move_bytes: onFlash ? 0 : 52 * GB,
      });
    });
    renderWithProviders(<SplitPerformersTool />);

    const cherryBox = await screen.findByRole('checkbox', { name: `Select ${cherry.relative_path}` });
    await waitFor(() => expect(cherryBox).toBeEnabled());
    await waitFor(() => expect(previewConsolidation).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: `Move ${goldie.relative_path} to /mnt/flash` }));
    const goldieRow = screen.getByRole('checkbox', { name: `Select ${goldie.relative_path}` }).closest('li')!;
    expect(await within(goldieRow).findByText(/Not enough space on \/mnt\/flash/)).toBeInTheDocument();

    fireEvent.click(cherryBox);
    const goldieBox = screen.getByRole('checkbox', { name: `Select ${goldie.relative_path}` });
    await waitFor(() => expect(goldieBox).toBeEnabled());
    expect(goldieRow).toHaveTextContent(
      /Fits on \/mnt\/flash only after the performers ticked before it move .+ off it/,
    );
    fireEvent.click(goldieBox);
    fireEvent.click(screen.getByRole('button', { name: /^Merge/ }));

    await waitFor(() =>
      expect(startConsolidation).toHaveBeenCalledWith([cherry.relative_path, goldie.relative_path], {
        [goldie.relative_path]: '/mnt/flash',
      }),
    );
  });
  it('lists the ticked performers on their own tab, in merge order', async () => {
    const second: SplitPerformer = { ...renamed, relative_path: 'OnlyFans/A/another', username: 'another' };
    vi.mocked(getSplitScan).mockResolvedValue({
      site_name: 'OnlyFans',
      scanning: false,
      scanned_at: 1,
      performers: [renamed, second],
    });
    vi.mocked(previewConsolidation).mockImplementation(async (relativePath) =>
      preview({ relative_path: relativePath }),
    );
    renderWithProviders(<SplitPerformersTool />);

    const secondBox = await screen.findByRole('checkbox', { name: `Select ${second.relative_path}` });
    await waitFor(() => expect(secondBox).toBeEnabled());
    fireEvent.click(secondBox);
    const firstBox = screen.getByRole('checkbox', { name: `Select ${renamed.relative_path}` });
    await waitFor(() => expect(firstBox).toBeEnabled());
    fireEvent.click(firstBox);

    fireEvent.click(screen.getByRole('tab', { name: 'Ticked (2)' }));
    const boxes = within(screen.getByRole('list', { name: 'Performers to merge' })).getAllByRole('checkbox', {
      name: /^Select/,
    });
    expect(boxes.map((box) => box.getAttribute('aria-label'))).toEqual([
      `Select ${second.relative_path}`,
      `Select ${renamed.relative_path}`,
    ]);

    fireEvent.click(boxes[0]!);
    expect(screen.getByRole('tab', { name: 'Ticked (1)' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${renamed.relative_path}` }));
    expect(await screen.findByText('No performers ticked')).toBeInTheDocument();
  });

  it('pauses previews but still previews a drive the user picks', async () => {
    const others: SplitPerformer[] = ['b', 'c'].map((name) => ({
      ...renamed,
      relative_path: `OnlyFans/${name.toUpperCase()}/${name}`,
      folders: renamed.folders.map((folder) => ({ ...folder, path: `${folder.path}-${name}` })),
    }));
    vi.mocked(getSplitScan).mockResolvedValue({
      site_name: 'OnlyFans',
      scanning: false,
      scanned_at: 1,
      performers: [renamed, ...others],
    });
    let release: () => void = () => {};
    vi.mocked(previewConsolidation).mockImplementation(async (relativePath) => {
      if (relativePath === renamed.relative_path) await new Promise<void>((resolve) => (release = resolve));
      return preview({ relative_path: relativePath });
    });
    renderWithProviders(<SplitPerformersTool />);

    fireEvent.click(await screen.findByRole('button', { name: 'Pause previews' }));
    release();
    expect(await screen.findByText(/Previews paused at 1 of 3/)).toBeInTheDocument();
    expect(previewConsolidation).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getAllByRole('button', { name: `Move ${others[1]!.relative_path} to ${DRIVE}` })[0]!);
    await waitFor(() => expect(previewConsolidation).toHaveBeenCalledWith(others[1]!.relative_path, DRIVE));
    expect(previewConsolidation).not.toHaveBeenCalledWith(others[0]!.relative_path, undefined);

    fireEvent.click(screen.getByRole('button', { name: 'Resume previews' }));
    await waitFor(() => expect(previewConsolidation).toHaveBeenCalledWith(others[0]!.relative_path, undefined));
  });
  it('hides and skips performers with a folder in an unticked site folder, and remembers it', async () => {
    const images: SplitPerformer = {
      relative_path: 'OnlyFans/P/fourthcreator',
      folders: [
        { root: '/mnt/DHS', path: '/mnt/DHS/OnlyFans/P/fourthcreator', relative_path: 'OnlyFans/P/fourthcreator', priority: 0 },
        {
          root: '/mnt/Ultima_2/DHS',
          path: '/mnt/Ultima_2/DHS/OnlyFansImages/P/fourthcreator',
          relative_path: 'OnlyFansImages/P/fourthcreator',
          priority: 0,
        },
      ],
    };
    vi.mocked(getSplitScan).mockResolvedValue({ site_name: 'OnlyFans', scanning: false, scanned_at: 1, performers: [renamed, images] });
    let release: () => void = () => {};
    vi.mocked(previewConsolidation).mockImplementation(async (relativePath) => {
      if (relativePath === renamed.relative_path) await new Promise<void>((resolve) => (release = resolve));
      return preview({ relative_path: relativePath });
    });
    const { unmount } = renderWithProviders(<SplitPerformersTool />);

    const imagesBox = await screen.findByRole('checkbox', { name: 'OnlyFansImages (1)' });
    expect(screen.getByRole('checkbox', { name: 'OnlyFans (2)' })).toBeChecked();
    fireEvent.click(imagesBox);
    release();

    expect(screen.getByRole('tab', { name: 'All (1)' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: `Select ${images.relative_path}` })).toBeNull();
    expect(await screen.findByText('1 / 1')).toBeInTheDocument();
    expect(previewConsolidation).not.toHaveBeenCalledWith(images.relative_path, undefined);

    unmount();
    renderWithProviders(<SplitPerformersTool />);
    expect(await screen.findByRole('checkbox', { name: 'OnlyFansImages (1)' })).not.toBeChecked();
  });
});
