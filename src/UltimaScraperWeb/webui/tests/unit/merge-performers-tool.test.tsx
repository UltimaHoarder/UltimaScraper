import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getConsolidationStatus,
  getSplitScan,
  previewConsolidation,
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

    expect(screen.getByRole('heading', { name: 'Merge Performers' })).toBeInTheDocument();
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
});
