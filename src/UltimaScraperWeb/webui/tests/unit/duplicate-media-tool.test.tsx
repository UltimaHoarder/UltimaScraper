import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  commandDedupeScan,
  getDedupeMounts,
  getDedupeScan,
  getDedupeStatus,
  setDedupeIgnoredMounts,
  startDedupeApply,
  startDedupeScan,
  type DedupeReport,
} from '../../src/api/dedupe';
import { DuplicateMediaTool } from '../../src/features/tools/components/DuplicateMediaTool';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/dedupe', () => ({
  startDedupeScan: vi.fn(),
  commandDedupeScan: vi.fn(),
  getDedupeScan: vi.fn(),
  startDedupeApply: vi.fn(),
  commandDedupeApply: vi.fn(),
  getDedupeStatus: vi.fn(),
  getDedupeMounts: vi.fn(),
  setDedupeIgnoredMounts: vi.fn(),
}));

const GB = 1024 ** 3;

const report: DedupeReport = {
  groups_checked: 40,
  groups_with_duplicates: 2,
  files: { keep: 2, linkable: 3, already_linked: 5, other_filesystem: 1, missing: 4 },
  bytes: { keep: 3 * GB, linkable: 4 * GB, already_linked: 2 * GB, other_filesystem: GB },
  bytes_hashed: 9 * GB,
  linked: 0,
  freed_bytes: 0,
  failed: [],
  failed_count: 0,
  mounts: { '/mnt/a': { files: 12, reclaimable_bytes: 4 * GB } },
  top_groups: [
    {
      media_id: 501,
      reclaimable_bytes: 3 * GB,
      files: [
        { path: '/mnt/a/tester/Posts/Free/Videos/x.mp4', state: 'keep', size: 1.5 * GB, reason: '' },
        { path: '/mnt/a/tester/Stories/Free/Videos/x.mp4', state: 'linkable', size: 1.5 * GB, reason: '' },
      ],
    },
    {
      media_id: 77,
      reclaimable_bytes: GB,
      files: [
        { path: '/mnt/a/tester/Posts/Free/Images/y.jpg', state: 'keep', size: GB, reason: '' },
        { path: '/mnt/a/tester/Messages/Free/Images/y.jpg', state: 'linkable', size: GB, reason: '' },
      ],
    },
  ],
};

describe('DuplicateMediaTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDedupeScan).mockResolvedValue({ site_name: 'onlyfans', running: false, result: report, finished_at: 1 });
    vi.mocked(getDedupeStatus).mockResolvedValue({});
    vi.mocked(startDedupeApply).mockResolvedValue(undefined);
    vi.mocked(startDedupeScan).mockResolvedValue({ started: true });
    vi.mocked(getDedupeMounts).mockResolvedValue({
      mounts: [
        { path: '/', fstype: 'ext4', source: '/dev/nvme0n1p2', ignored: false },
        { path: '/mnt/a', fstype: 'nfs4', source: 'nas:/pool/a', ignored: false },
        { path: '/mnt/b', fstype: 'nfs4', source: 'nas:/pool/b', ignored: true },
      ],
      ignored: ['/mnt/b'],
    });
    vi.mocked(setDedupeIgnoredMounts).mockResolvedValue({ ignored: [] });
  });

  it('says how much hardlinking frees and what it leaves alone', async () => {
    renderWithProviders(<DuplicateMediaTool />);

    const summary = await screen.findByRole('region', { name: 'Scan results' });
    expect(within(summary).getByText('4.00 GB')).toBeInTheDocument();
    expect(summary).toHaveTextContent('can be freed by hardlinking 3 files across 2 media items');
    expect(within(summary).getByTitle(/hardlink cannot cross filesystems/)).toHaveTextContent('On another filesystem1');
    const groups = screen.getByRole('region', { name: 'Media that can be hardlinked' });
    expect(within(groups).getAllByRole('checkbox')).toHaveLength(2);
    expect(groups).toHaveTextContent('/mnt/a/tester/Stories/Free/Videos/x.mp4');
  });

  it('hardlinks every duplicate only after confirming', async () => {
    renderWithProviders(<DuplicateMediaTool />);

    fireEvent.click(await screen.findByRole('button', { name: /^Hardlink all/ }));
    expect(startDedupeApply).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Hardlink every duplicate?');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hardlink' }));

    await waitFor(() => expect(startDedupeApply).toHaveBeenCalledWith('onlyfans', undefined));
  });

  it('hardlinks only the chosen media', async () => {
    renderWithProviders(<DuplicateMediaTool />);

    const selectedButton = await screen.findByRole('button', { name: /^Hardlink selected/ });
    expect(selectedButton).toBeDisabled();
    const groups = screen.getByRole('region', { name: 'Media that can be hardlinked' });
    fireEvent.click(within(groups).getAllByRole('checkbox')[1]);
    expect(selectedButton).toHaveTextContent('Hardlink selected (1 · 1.00 GB)');
    fireEvent.click(selectedButton);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Hardlink' }));

    await waitFor(() => expect(startDedupeApply).toHaveBeenCalledWith('onlyfans', [77]));
  });

  it('shows a running scan and can pause it', async () => {
    vi.mocked(getDedupeScan).mockResolvedValue({
      site_name: 'onlyfans',
      running: true,
      progress: { ...report, groups_checked: 12, bytes_hashed: GB, top_groups: [] },
    });
    renderWithProviders(<DuplicateMediaTool />);

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Scanning');
    expect(status).toHaveTextContent('12 media items checked');
    fireEvent.click(screen.getByRole('button', { name: 'Pause scan' }));

    await waitFor(() => expect(commandDedupeScan).toHaveBeenCalledWith('pause', 'onlyfans'));
  });

  it('starts a scan for the chosen site', async () => {
    vi.mocked(getDedupeScan).mockResolvedValue({ running: false });
    renderWithProviders(<DuplicateMediaTool />);

    expect(await screen.findByText('No scan yet for this site.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'fansly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Scan' }));

    await waitFor(() => expect(startDedupeScan).toHaveBeenCalledWith('fansly'));
  });

  it('ignores a mount or a folder for the next scan', async () => {
    vi.mocked(getDedupeScan).mockResolvedValue({
      site_name: 'onlyfans',
      running: false,
      result: report,
      finished_at: 1,
      ignored_mounts: ['/mnt/b'],
    });
    renderWithProviders(<DuplicateMediaTool />);

    const mounts = await screen.findByRole('list', { name: 'Mounts' });
    expect((await within(mounts).findByText('/mnt/a')).closest('li')).toHaveTextContent('12 copies · frees 4.00 GB');
    expect(within(mounts).getByRole('checkbox', { name: 'Ignore /' })).toBeDisabled();
    expect(within(mounts).getByRole('checkbox', { name: 'Ignore /mnt/b' })).toBeChecked();
    expect(screen.queryByText(/ignored mounts changed since this scan/)).not.toBeInTheDocument();

    fireEvent.click(within(mounts).getByRole('checkbox', { name: 'Ignore /mnt/a' }));
    await waitFor(() => expect(setDedupeIgnoredMounts).toHaveBeenCalledWith(['/mnt/b', '/mnt/a']));

    fireEvent.change(screen.getByRole('textbox', { name: 'Folder to ignore' }), {
      target: { value: ' /mnt/a/tester/Stories ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ignore folder' }));
    await waitFor(() => expect(setDedupeIgnoredMounts).toHaveBeenLastCalledWith(['/mnt/b', '/mnt/a/tester/Stories']));
  });

  it('warns when the ignored mounts changed after the scan', async () => {
    renderWithProviders(<DuplicateMediaTool />);

    expect(await screen.findByText(/ignored mounts changed since this scan/)).toBeInTheDocument();
  });
});
