import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createAutoAccounts,
  deleteUpload,
  estimateUpload,
  resumeUpload,
  linkUploadParts,
  getUpload,
  getUploadEncoders,
  getUploadReference,
  listUploadAccounts,
  listUploads,
  planUpload,
  startUpload,
  type UploadAccount,
  type UploadReference,
} from '../../src/api/uploads';
import type { UploadView } from '../../src/api/types/uploads';
import { browseUsers } from '../../src/api/users';
import { UploadTool } from '../../src/features/tools/components/UploadTool';
import { previewDirectory, selectedTotals, shareLinks, toFilters, totalFreeSpace } from '../../src/features/tools/lib/uploadPlan';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/uploads', () => ({
  getUploadReference: vi.fn(),
  getUploadEncoders: vi.fn(),
  listUploadAccounts: vi.fn(),
  listUploads: vi.fn(),
  addUploadAccount: vi.fn(),
  updateUploadAccount: vi.fn(),
  deleteUploadAccount: vi.fn(),
  syncUploadAccount: vi.fn(),
  getUploadAccountCredentials: vi.fn(),
  createAutoAccounts: vi.fn(),
  deleteUpload: vi.fn(),
  resumeUpload: vi.fn(),
  linkUploadParts: vi.fn(),
  estimateUpload: vi.fn(),
  planUpload: vi.fn(),
  startUpload: vi.fn(),
  getUpload: vi.fn(),
}));
vi.mock('../../src/api/users', () => ({ browseUsers: vi.fn() }));

const GB = 1024 ** 3;

const reference: UploadReference = {
  providers: [
    { name: 'mega', label: 'Mega', default_quota: 20 * GB, supports_auto_accounts: true, requires_mailbox: true, supports_folder_links: true, available_here: true },
    { name: 'gofile', label: 'Gofile', default_quota: null, supports_auto_accounts: true, requires_mailbox: false, supports_folder_links: true, available_here: true },
  ],
  temp_mail: [
    { name: 'mailtm', label: 'mail.tm', private: true, available: true },
    { name: 'grabmail', label: 'GrabMail', private: false, available: true },
  ],
  default_temp_mail: 'mailtm',
  default_directory_format: '{site_name}/{first_username_letter}/{user_username}/{content_type}/{content_value}/{media_type}',
  directory_tokens: ['site_name', 'user_username', 'first_username_letter', 'content_type', 'content_value', 'media_type', 'part'],
  content_types: ['Posts', 'ArchivedPosts', 'Messages', 'MassMessages', 'Stories', 'Other'],
  content_values: ['Paid', 'Free'],
  media_types: ['images', 'videos', 'audios', 'other'],
};

function account(id: number, free: number | null, status: UploadAccount['status'] = 'active'): UploadAccount {
  return {
    id, provider: 'mega', label: `Mega ${id}`, email: `m${id}@mail.test`, origin: 'manual', temp_mail_provider: null, status,
    quota_bytes: 20 * GB, used_bytes: 20 * GB - (free ?? 0), cap_bytes: null, free_bytes: free, has_password: true,
    has_token: false, last_synced_at: null, last_error: null, created_at: null,
  };
}

const breakdown = [
  { content_type: 'Posts', content_value: 'Free', media_type: 'images', count: 10, bytes: 2 * GB, unknown_count: 0 },
  { content_type: 'Posts', content_value: 'Paid', media_type: 'videos', count: 4, bytes: 8 * GB, unknown_count: 1 },
  { content_type: 'Messages', content_value: 'Paid', media_type: 'videos', count: 6, bytes: 12 * GB, unknown_count: 0 },
];

describe('upload plan helpers', () => {
  const all = { contentTypes: reference.content_types, contentValues: reference.content_values, mediaTypes: reference.media_types };

  it('sends null for a filter that keeps every option', () => {
    expect(toFilters({ ...all, contentValues: ['Paid'] }, all)).toEqual({ content_types: null, content_values: ['Paid'], media_types: null });
  });

  it('totals the selected rows', () => {
    const totals = selectedTotals(breakdown, { contentTypes: ['Posts', 'Messages'], contentValues: ['Paid'], mediaTypes: ['videos'] });
    expect(totals).toEqual({ count: 10, bytes: 20 * GB, unknown_count: 1 });
  });

  it('previews folders the way the backend renders them', () => {
    const sample = { site: 'onlyfans', userId: 5, username: 'jane', contentType: 'MassMessages', contentValue: 'Paid', mediaType: 'videos', part: 2 };
    expect(previewDirectory(reference.default_directory_format, sample)).toBe('OnlyFans/J/jane/MassMessages/Paid/Videos');
    expect(previewDirectory('{user_username} - Part {part}/{content_type}', { ...sample, contentType: 'ArchivedPosts' })).toBe(
      'jane - Part 2/Archived/Posts',
    );
  });

  it('has no total free space when an account is unlimited', () => {
    expect(totalFreeSpace([account(1, 5 * GB), account(2, 3 * GB)])).toBe(8 * GB);
    expect(totalFreeSpace([account(1, 5 * GB), account(2, null)])).toBeNull();
  });
});

describe('UploadTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUploadReference).mockResolvedValue(reference);
    vi.mocked(getUploadEncoders).mockResolvedValue([
      {
        backend_id: 'home-server',
        encoders: [
          { name: 'libsvtav1', codec: 'av1', hardware: false, family: 'software', description: '' },
          { name: 'hevc_nvenc', codec: 'hevc', hardware: true, family: 'nvenc', description: '' },
        ],
        gpus: [{ index: 0, vendor: 'nvidia', name: 'RTX 3080', utilization_percent: 6, encoder_percent: 0, memory_used_bytes: GB, memory_total_bytes: 10 * GB, temperature_c: 50, encode_sessions: 0, device: null }],
        megatools: true,
        ffmpeg: true,
        ab_av1: '0.12.0',
        quality_metrics: ['vmaf', 'xpsnr'],
        updated_at: '',
      },
    ]);
    vi.mocked(listUploadAccounts).mockResolvedValue([account(1, 15 * GB), account(2, 0, 'full')]);
    vi.mocked(listUploads).mockResolvedValue({ total: 0, items: [] });
    vi.mocked(browseUsers).mockResolvedValue({
      success: true, total: 1, page: 1, page_size: 15,
      users: [{ id: 5, username: 'jane', name: null, active: true, performer: true, favorite: false, post_count: 1, media_count: 20, image_count: 10, video_count: 10, price: 0, site: 'onlyfans' }],
    });
    vi.mocked(estimateUpload).mockResolvedValue({
      site: 'onlyfans', user_id: 5, username: 'jane', breakdown,
      total: { count: 20, bytes: 22 * GB, unknown_count: 1 }, selected: { count: 20, bytes: 22 * GB, unknown_count: 1 },
    });
    vi.mocked(planUpload).mockResolvedValue({
      site: 'onlyfans', user_id: 5, username: 'jane', provider: 'mega', directory_format: reference.default_directory_format,
      total_files: 10, planned_files: 10, planned_bytes: 20 * GB, source_bytes: 20 * GB, encode_files: 0, missing_files: 0,
      missing_media_ids: [], auto_accounts_needed: 1, shortfall_bytes: 0, unplaceable: [], unplaceable_count: 0,
      parts: [
        { part_number: 1, account_id: 1, account_label: 'Mega 1', capacity_bytes: 15 * GB, planned_bytes: 14 * GB, file_count: 7, sample_path: 'OnlyFans/J/jane/Posts/Paid/Videos/a.mp4' },
        { part_number: 2, account_id: null, account_label: 'New account 1', capacity_bytes: 20 * GB, planned_bytes: 6 * GB, file_count: 3, sample_path: 'OnlyFans/J/jane/Messages/Paid/Videos/b.mp4' },
      ],
    });
  });

  it('walks host, accounts, performer, layout and plan, then starts the upload', async () => {
    vi.mocked(startUpload).mockResolvedValue({ id: 9, job_id: 'job-1', parts: 2, plan: {} as never });
    vi.mocked(getUpload).mockResolvedValue({
      id: 9, job_id: 'job-1', provider: 'mega', site: 'onlyfans', user_id: 5, username: 'jane', filters: {},
      directory_format: '', encode: null, options: {}, status: 'running', planned_bytes: 20 * GB, uploaded_bytes: 5 * GB,
      error: null, created_at: null, updated_at: null, finished_at: null,
      parts: [
        { id: 1, part_number: 1, account_id: 1, backend_id: 'home-server', task_id: 't', planned_bytes: 14 * GB, uploaded_bytes: 5 * GB, file_count: 7, files: { done: 2, pending: 5 }, remote_root: 'OnlyFans/J/jane', share_link: 'https://mega.nz/folder/PUBHANDL#a2V5', status: 'running', error: null, updated_at: null,
          live: {
            part_id: 1, files_done_here: 2, bytes_done_here: 5 * GB, updated_at: 0,
            current: { file_id: 3, media_id: 103, name: 'clip.mp4', index: 3, count: 7, phase: 'uploading', percent: 42.5, detail: 'clip.mp4', bytes_done: 425 * 1024 ** 2, bytes_total: 1000 * 1024 ** 2, speed_bps: 12 * 1024 ** 2, eta_seconds: 48, started_at: 0 },
          } },
      ],
    });
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: 'New upload' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Mega/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    // Accounts: the usable one is ticked, the full one cannot be.
    const table = await screen.findByRole('table', { name: 'Upload accounts' });
    await waitFor(() => expect(within(table).getByRole('checkbox', { name: 'Use account Mega 1' })).toBeChecked());
    expect(within(table).getByRole('checkbox', { name: 'Use account Mega 2' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/create more automatically/));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    // Performer: search, pick, filter Posts to paid only.
    fireEvent.change(screen.getByLabelText('Performer'), { target: { value: 'ja' } });
    fireEvent.click(await screen.findByRole('button', { name: /jane/ }));
    await screen.findByRole('table', { name: 'Downloaded media' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Posts Free' }));
    expect(screen.getByRole('table', { name: 'Downloaded media' })).toHaveTextContent('10 of 20');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    // Layout: preview, backends with GPU load, encoders from the backend.
    expect(await screen.findByText(/OnlyFans\/J\/jane\/Messages\/Paid\/Videos\/file\.mp4/)).toBeInTheDocument();
    expect(screen.getByText('RTX 3080')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Re-encode videos before uploading/));
    const encoder = screen.getByLabelText('Encoder') as HTMLSelectElement;
    expect([...encoder.options].map((option) => option.value)).toEqual(['libsvtav1', 'hevc_nvenc']);
    fireEvent.change(encoder, { target: { value: 'hevc_nvenc' } });
    // Metadata: JSON by default; SQLite only on request, and only with JSON.
    expect(screen.getByLabelText(/Include metadata/)).toBeChecked();
    const sqlite = screen.getByLabelText(/Also as SQLite/);
    expect(sqlite).not.toBeChecked();
    fireEvent.click(sqlite);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    // Plan, with the request built from every step.
    const parts = await screen.findByRole('table', { name: 'Planned parts' });
    expect(within(parts).getAllByRole('row')).toHaveLength(3);
    expect(parts).toHaveTextContent('created on start');
    expect(vi.mocked(planUpload).mock.calls[0][0]).toMatchObject({
      site: 'onlyfans',
      user_id: 5,
      provider: 'mega',
      // The performer's own types are listed; Posts Free was unticked.
      filters: {
        content_types: ['Posts', 'Messages'],
        content_values: ['Paid'],
        media_types: ['images', 'videos'],
        by_content_type: {
          Posts: { content_values: ['Paid'], media_types: ['images', 'videos'] },
          Messages: { content_values: ['Paid'], media_types: ['videos'] },
        },
      },
      account_ids: [1],
      allow_auto_accounts: true,
      encode: { enabled: true, encoder: 'hevc_nvenc' },
      metadata: true,
      metadata_sqlite: true,
    });

    fireEvent.click(screen.getByRole('button', { name: /Start upload \(2 parts\)/ }));
    const progress = await screen.findByRole('table', { name: 'Parts' });
    expect(progress).toHaveTextContent('on home-server');
    expect(progress).toHaveTextContent('2 / 7 files');
    expect(within(progress).getByRole('link', { name: 'Open' })).toHaveAttribute('href', 'https://mega.nz/folder/PUBHANDL#a2V5');
    // Live: the file now uploading, how far, how fast, how long.
    const live = within(progress).getByLabelText('Now: Uploading clip.mp4');
    expect(live).toHaveTextContent('file 3 of 7');
    expect(live).toHaveTextContent('42.5% · 425.00 MB / 1000.00 MB · 12.00 MB/s · 48s left');
    expect(within(live).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '43');
    expect(startUpload).toHaveBeenCalledTimes(1);
  });

  it('sets up a per-video CRF search and shows the search running', async () => {
    vi.mocked(startUpload).mockResolvedValue({ id: 9, job_id: 'job-1', parts: 1, plan: {} as never });
    vi.mocked(getUpload).mockResolvedValue({
      id: 9, job_id: 'job-1', provider: 'mega', site: 'onlyfans', user_id: 5, username: 'jane', filters: {},
      directory_format: '', encode: null, options: {}, status: 'running', planned_bytes: 20 * GB, uploaded_bytes: 0,
      error: null, created_at: null, updated_at: null, finished_at: null,
      parts: [
        { id: 1, part_number: 1, account_id: 1, backend_id: 'home-server', task_id: 't', planned_bytes: 14 * GB, uploaded_bytes: 0, file_count: 7, files: { pending: 7 }, remote_root: null, share_link: null, status: 'running', error: null, updated_at: null,
          live: {
            part_id: 1, files_done_here: 0, bytes_done_here: 0, updated_at: 0,
            current: { file_id: 1, media_id: 101, name: 'a.mp4', index: 1, count: 7, phase: 'searching', percent: 24.2, detail: 'Trying CRF 37.5, sample 2/4 (scoring) · 30s left', bytes_done: 0, bytes_total: GB, speed_bps: null, eta_seconds: null, started_at: 0 },
          } },
      ],
    });
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: 'New upload' }));
    fireEvent.click(await screen.findByRole('radio', { name: /Mega/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    const table = await screen.findByRole('table', { name: 'Upload accounts' });
    await waitFor(() => expect(within(table).getByRole('checkbox', { name: 'Use account Mega 1' })).toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByLabelText('Performer'), { target: { value: 'ja' } });
    fireEvent.click(await screen.findByRole('button', { name: /jane/ }));
    await screen.findByRole('table', { name: 'Downloaded media' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    fireEvent.click(await screen.findByLabelText(/Re-encode videos before uploading/));
    fireEvent.click(screen.getByLabelText('Find the best CRF per video (ab-av1)'));
    expect(screen.getByText(/already in AV1, go up as they are/)).toBeInTheDocument();
    expect([...(screen.getByLabelText('Score by') as HTMLSelectElement).options].map((o) => o.value)).toEqual(['vmaf', 'xpsnr']);
    fireEvent.change(screen.getByLabelText('Minimum VMAF'), { target: { value: '93' } });
    fireEvent.change(screen.getByLabelText('Max size (% of original)'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('Samples'), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));

    await screen.findByRole('table', { name: 'Planned parts' });
    expect(vi.mocked(planUpload).mock.calls[0][0].encode).toMatchObject({
      enabled: true, mode: 'crf_search', encoder: 'libsvtav1', metric: 'vmaf', min_vmaf: 93, max_encoded_percent: 60, samples: 4,
    });
    fireEvent.click(screen.getByRole('button', { name: /Start upload/ }));
    const live = await screen.findByLabelText('Now: Finding CRF a.mp4');
    expect(live).toHaveTextContent('Trying CRF 37.5, sample 2/4 (scoring) · 30s left');
    expect(live).toHaveTextContent('24.2%');
  });

  it('shows Paid and Free on every row, greying out what a performer has none of', async () => {
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: 'New upload' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    const table = await screen.findByRole('table', { name: 'Upload accounts' });
    await waitFor(() => expect(within(table).getByRole('checkbox', { name: 'Use account Mega 1' })).toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByLabelText('Performer'), { target: { value: 'ja' } });
    fireEvent.click(await screen.findByRole('button', { name: /jane/ }));
    const options = await screen.findByRole('table', { name: 'Upload options' });
    // Messages has only paid files here: Free shows, greyed out.
    expect(within(options).getByRole('checkbox', { name: 'Messages Paid' })).toBeEnabled();
    expect(within(options).getByRole('checkbox', { name: 'Messages Free' })).toBeDisabled();
    // A row with no files at all still lists both.
    expect(within(options).getByRole('checkbox', { name: 'Stories Paid' })).toBeDisabled();
    expect(within(options).getByRole('checkbox', { name: 'Stories Free' })).toBeDisabled();
    // Posts has both: both tickable, and unticking Paid leaves Free.
    fireEvent.click(within(options).getByRole('checkbox', { name: 'Posts Paid' }));
    expect(within(options).getByRole('checkbox', { name: 'Posts Paid' })).not.toBeChecked();
    expect(within(options).getByRole('checkbox', { name: 'Posts Free' })).toBeChecked();
  });

  it('offers no CRF search without ab-av1 on a backend', async () => {
    vi.mocked(getUploadEncoders).mockResolvedValue([
      { backend_id: 'atlas', encoders: [{ name: 'libsvtav1', codec: 'av1', hardware: false, family: 'software', description: '' }], gpus: [], megatools: true, ffmpeg: true, ab_av1: null, quality_metrics: [], updated_at: '' },
    ]);
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: 'New upload' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    const table = await screen.findByRole('table', { name: 'Upload accounts' });
    await waitFor(() => expect(within(table).getByRole('checkbox', { name: 'Use account Mega 1' })).toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.change(screen.getByLabelText('Performer'), { target: { value: 'ja' } });
    fireEvent.click(await screen.findByRole('button', { name: /jane/ }));
    await screen.findByRole('table', { name: 'Downloaded media' });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(await screen.findByLabelText(/Re-encode videos before uploading/));
    expect(screen.getByLabelText('Find the best CRF per video (ab-av1)')).toBeDisabled();
    expect(screen.getByText('No chosen backend has ab-av1 with VMAF or XPSNR.')).toBeInTheDocument();
  });

  it('warns that a public inbox exposes the account and creates accounts', async () => {
    vi.mocked(createAutoAccounts).mockResolvedValue([3]);
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: 'New upload' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByRole('table', { name: 'Upload accounts' });

    fireEvent.change(screen.getByLabelText('Temporary mail'), { target: { value: 'grabmail' } });
    expect(screen.getByText(/inboxes are public/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('How many'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create 3 accounts' }));
    await waitFor(() => expect(createAutoAccounts).toHaveBeenCalledWith('mega', 3, 'grabmail'));
  });
});


describe('deleting an upload', () => {
  const done = {
    id: 9, job_id: 'job-1', provider: 'mega' as const, site: 'onlyfans', user_id: 5, username: 'jane', filters: {},
    directory_format: '', encode: null, options: {}, status: 'completed' as const, planned_bytes: 2 * GB, uploaded_bytes: 2 * GB,
    error: null, created_at: null, updated_at: null, finished_at: null,
    parts: [
      { id: 1, part_number: 1, account_id: 1, backend_id: null, task_id: 't', planned_bytes: GB, uploaded_bytes: GB, file_count: 3, files: { done: 3 }, remote_root: null, share_link: null, status: 'completed' as const, error: null, updated_at: null },
      { id: 2, part_number: 2, account_id: 2, backend_id: null, task_id: 't2', planned_bytes: GB, uploaded_bytes: GB, file_count: 2, files: { done: 2 }, remote_root: null, share_link: null, status: 'completed' as const, error: null, updated_at: null },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUploadReference).mockResolvedValue(reference);
    vi.mocked(getUploadEncoders).mockResolvedValue([]);
    vi.mocked(listUploadAccounts).mockResolvedValue([account(1, GB)]);
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [done] });
    vi.mocked(deleteUpload).mockResolvedValue(undefined);
  });

  it('asks first, deletes from the host, and returns to the start once it is gone', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(getUpload)
      .mockResolvedValueOnce({ ...done, status: 'deleting' })
      .mockRejectedValue(Object.assign(new Error('gone'), { response: { status: 404 } }));
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /jane · OnlyFans/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete upload' }));

    expect(confirm.mock.calls[0][0]).toContain('deletes the files of its 2 parts from Mega');
    await waitFor(() => expect(deleteUpload).toHaveBeenCalledWith(9));
    expect(await screen.findByText(/Deleting this upload's files from Mega/)).toBeInTheDocument();
    expect(await screen.findByText("Deleted jane's upload.", {}, { timeout: 5000 })).toBeInTheDocument();
    // Back on the list of uploads.
    expect(screen.getByRole('button', { name: 'New upload' })).toBeInTheDocument();
    confirm.mockRestore();
  });

  it('does nothing when the confirmation is declined', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: "Delete jane's upload" }));
    expect(deleteUpload).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('deletes from the recent list and drops it when the backend is done', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: "Delete jane's upload" }));
    await waitFor(() => expect(deleteUpload).toHaveBeenCalledWith(9));
    expect(screen.getByRole('button', { name: "Delete jane's upload" })).toHaveTextContent('Deleting…');
    vi.mocked(listUploads).mockResolvedValue({ total: 0, items: [] });
    await waitFor(() => expect(screen.queryByRole('button', { name: "Delete jane's upload" })).toBeNull(), { timeout: 5000 });
    confirm.mockRestore();
  });

  it('shows why a delete failed so it can be retried', async () => {
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [{ ...done, status: 'delete_failed', error: 'Part 2: Mega deleting: access denied (-11)' }] });
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /jane · OnlyFans/ }));
    expect(await screen.findByText(/Delete failed: Part 2: Mega deleting: access denied/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete upload' })).toBeEnabled();
  });
});


describe('the uploads list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUploadReference).mockResolvedValue(reference);
    vi.mocked(getUploadEncoders).mockResolvedValue([]);
    vi.mocked(listUploadAccounts).mockResolvedValue([]);
  });

  it('opens on the list, with New upload leading to the wizard and Cancel back', async () => {
    vi.mocked(listUploads).mockResolvedValue({ total: 0, items: [] });
    renderWithProviders(<UploadTool />);
    expect(await screen.findByText('No uploads yet.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'New upload' }));
    expect(screen.getByRole('list', { name: 'Steps' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Upload to' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('No uploads yet.')).toBeInTheDocument();
  });

  it('opens an upload from the list and goes back to it', async () => {
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [{
      id: 4, job_id: 'j', provider: 'gofile', site: 'fansly', user_id: 2, username: 'kim', filters: {}, directory_format: '',
      encode: null, options: {}, status: 'running', planned_bytes: 4 * GB, uploaded_bytes: GB, error: null,
      created_at: '2026-12-01T10:00:00Z', updated_at: null, finished_at: null, parts: [],
    }] });
    vi.mocked(getUpload).mockResolvedValue({
      id: 4, job_id: 'j', provider: 'gofile', site: 'fansly', user_id: 2, username: 'kim', filters: {}, directory_format: '',
      encode: null, options: {}, status: 'running', planned_bytes: 4 * GB, uploaded_bytes: GB, error: null,
      created_at: null, updated_at: null, finished_at: null, parts: [],
    });
    renderWithProviders(<UploadTool />);
    const list = await screen.findByRole('list', { name: 'Uploads' });
    expect(within(list).getByRole('progressbar', { name: 'kim upload progress' })).toHaveAttribute('aria-valuenow', '25');
    fireEvent.click(within(list).getByRole('button', { name: /kim · Fansly → Gofile/ }));
    expect(screen.getByRole('table', { name: 'Parts' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '← All uploads' }));
    expect(await screen.findByRole('list', { name: 'Uploads' })).toBeInTheDocument();
  });
});


describe('resuming an upload', () => {
  const stopped: UploadView = {
    id: 2, job_id: 'job-1', provider: 'mega' as const, site: 'onlyfans', user_id: 5, username: 'sunny', filters: {},
    directory_format: '', encode: null, options: {}, status: 'running' as const, planned_bytes: 4 * GB, uploaded_bytes: GB,
    error: null, created_at: null, updated_at: null, finished_at: null,
    parts: [
      { id: 1, part_number: 1, account_id: 1, backend_id: null, task_id: 't1', planned_bytes: 2 * GB, uploaded_bytes: GB, file_count: 3, files: { done: 1 }, remote_root: null, share_link: null, status: 'running' as const, error: null, updated_at: null },
      { id: 2, part_number: 2, account_id: null, backend_id: null, task_id: 't2', planned_bytes: 2 * GB, uploaded_bytes: 0, file_count: 2, files: {}, remote_root: null, share_link: null, status: 'pending' as const, error: 'api.mail.tm rate limited the request', updated_at: null },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUploadReference).mockResolvedValue(reference);
    vi.mocked(getUploadEncoders).mockResolvedValue([]);
    vi.mocked(listUploadAccounts).mockResolvedValue([]);
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [stopped] });
    vi.mocked(getUpload).mockResolvedValue(stopped);
  });

  it('resumes the stopped parts and says how many', async () => {
    vi.mocked(resumeUpload).mockResolvedValue({ id: 2, job_id: 'job-2', parts: 1 });
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /sunny · OnlyFans/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Resume stopped parts' }));
    expect(await screen.findByText('Resumed 1 part.')).toBeInTheDocument();
    expect(resumeUpload).toHaveBeenCalledWith(2);
  });

  it('explains when every unfinished part is still running', async () => {
    vi.mocked(resumeUpload).mockResolvedValue({ id: 2, job_id: null, parts: 0 });
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /sunny · OnlyFans/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Resume stopped parts' }));
    expect(await screen.findByText(/Nothing to resume/)).toBeInTheDocument();
  });

  it('offers no resume once every part is finished', async () => {
    const done = { ...stopped, status: 'completed' as const, parts: stopped.parts.map((p) => ({ ...p, status: 'completed' as const })) };
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [done] });
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /sunny · OnlyFans/ }));
    expect(screen.queryByRole('button', { name: 'Resume stopped parts' })).toBeNull();
  });
});

describe('creating missing share links', () => {
  const part = (number: number, link: string | null) => ({
    id: number, part_number: number, account_id: number, backend_id: null, task_id: `t${number}`, planned_bytes: GB,
    uploaded_bytes: GB, file_count: 3, files: { done: 3 }, remote_root: 'OnlyFans/S/sunny', share_link: link,
    status: link ? ('completed' as const) : ('completed_with_errors' as const),
    error: link ? null : 'No share link: Mega sharing OnlyFans/S/sunny: busy, try again (-3)', updated_at: null,
  });
  const finished = {
    id: 2, job_id: 'job-1', provider: 'mega' as const, site: 'onlyfans', user_id: 5, username: 'sunny', filters: {},
    directory_format: '', encode: null, options: {}, status: 'completed_with_errors' as const, planned_bytes: 2 * GB,
    uploaded_bytes: 2 * GB, error: null, created_at: null, updated_at: null, finished_at: null,
    parts: [part(1, null), part(2, null)],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUploadReference).mockResolvedValue(reference);
    vi.mocked(getUploadEncoders).mockResolvedValue([]);
    vi.mocked(listUploadAccounts).mockResolvedValue([]);
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [finished] });
    vi.mocked(getUpload).mockResolvedValue(finished);
  });

  it('creates the links finished parts are missing and says which failed', async () => {
    vi.mocked(linkUploadParts).mockResolvedValue({ linked: [1], failed: [{ part: 2, error: 'busy, try again (-3)' }] });
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /sunny · OnlyFans/ }));
    expect(screen.queryByRole('button', { name: 'Resume stopped parts' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create missing links' }));
    expect(await screen.findByText('Created 1 link; no link for part 2: busy, try again (-3)')).toBeInTheDocument();
    expect(linkUploadParts).toHaveBeenCalledWith(2);
  });

  it('offers nothing once every finished part has a link', async () => {
    const linked = { ...finished, status: 'completed' as const, parts: [part(1, 'https://mega.nz/folder/a#b')] };
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [linked] });
    vi.mocked(getUpload).mockResolvedValue(linked);
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /sunny · OnlyFans/ }));
    expect(screen.queryByRole('button', { name: 'Create missing links' })).toBeNull();
  });
});

describe('copying share links', () => {
  const part = (number: number, link: string | null, status: 'completed' | 'spilled' = 'completed') => ({
    id: number, part_number: number, account_id: number, backend_id: null, task_id: `t${number}`, planned_bytes: GB,
    uploaded_bytes: GB, file_count: 1, files: { done: 1 }, remote_root: 'OnlyFans/S/sunny', share_link: link,
    status, error: null, updated_at: null,
  });
  const done = {
    id: 2, job_id: 'job-1', provider: 'mega' as const, site: 'onlyfans', user_id: 5, username: 'sunny', filters: {},
    directory_format: '', encode: null, options: {}, status: 'completed' as const, planned_bytes: 3 * GB,
    uploaded_bytes: 3 * GB, error: null, created_at: null, updated_at: null, finished_at: null,
    parts: [part(11, 'https://mega.nz/folder/a#1'), part(2, 'https://mega.nz/folder/b#2'), part(1, 'https://mega.nz/folder/a#1'), part(3, null, 'spilled')],
  };
  let copied: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn(async (text: string) => void copied.push(text)) },
    });
    vi.mocked(getUploadReference).mockResolvedValue(reference);
    vi.mocked(getUploadEncoders).mockResolvedValue([]);
    vi.mocked(listUploadAccounts).mockResolvedValue([]);
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [done] });
    vi.mocked(getUpload).mockResolvedValue(done);
  });

  it('lists each link once, in part order', () => {
    expect(shareLinks(done)).toBe('Part 1 + 11: https://mega.nz/folder/a#1\nPart 2: https://mega.nz/folder/b#2');
  });

  it('copies every link from the upload row', async () => {
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: "Copy sunny's links" }));
    await waitFor(() => expect(copied).toEqual([shareLinks(done)]));
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('copies one part\'s link from its row', async () => {
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /sunny · OnlyFans/ }));
    fireEvent.click(await screen.findByRole('button', { name: "Copy part 2's link" }));
    await waitFor(() => expect(copied).toEqual(['https://mega.nz/folder/b#2']));
  });

  it('offers no copy on an upload without links', async () => {
    const none = { ...done, parts: [part(1, null)] };
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [none] });
    renderWithProviders(<UploadTool />);
    await screen.findByRole('button', { name: /sunny · OnlyFans/ });
    expect(screen.queryByRole('button', { name: "Copy sunny's links" })).toBeNull();
  });
});

describe('uploading missing metadata', () => {
  const part = (number: number, metadataFiles: string[] = []) => ({
    id: number, part_number: number, account_id: number, backend_id: null, task_id: `t${number}`, planned_bytes: GB,
    uploaded_bytes: GB, file_count: 1, files: { done: 1 }, remote_root: 'OnlyFans/S/sunny', share_link: `https://mega.nz/folder/${number}#k`,
    metadata_files: metadataFiles, status: 'completed' as const, error: null, updated_at: null,
  });
  const done = {
    id: 2, job_id: 'job-1', provider: 'mega' as const, site: 'onlyfans', user_id: 5, username: 'sunny', filters: {},
    directory_format: '', encode: null, options: { metadata: { enabled: true, sqlite: false } }, status: 'completed' as const,
    planned_bytes: 2 * GB, uploaded_bytes: 2 * GB, error: null, created_at: null, updated_at: null, finished_at: null,
    parts: [part(1), part(2)],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getUploadReference).mockResolvedValue(reference);
    vi.mocked(getUploadEncoders).mockResolvedValue([]);
    vi.mocked(listUploadAccounts).mockResolvedValue([]);
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [done] });
  });

  it('offers to upload metadata the upload is missing and says how it went', async () => {
    vi.mocked(getUpload).mockResolvedValue(done);
    vi.mocked(linkUploadParts).mockResolvedValue({ linked: [], failed: [], metadata: 'uploaded' });
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /sunny · OnlyFans/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Upload metadata' }));
    expect(await screen.findByText('Uploaded the metadata.')).toBeInTheDocument();
    expect(linkUploadParts).toHaveBeenCalledWith(2);
  });

  it('shows the metadata files on part 1 once they are up', async () => {
    const withMetadata = { ...done, parts: [part(1, ['metadata.json', 'metadata.db']), part(2)] };
    vi.mocked(listUploads).mockResolvedValue({ total: 1, items: [withMetadata] });
    vi.mocked(getUpload).mockResolvedValue(withMetadata);
    renderWithProviders(<UploadTool />);
    fireEvent.click(await screen.findByRole('button', { name: /sunny · OnlyFans/ }));
    const parts = await screen.findByRole('table', { name: 'Parts' });
    expect(within(parts).getByText('metadata.json')).toBeInTheDocument();
    expect(within(parts).getByText('metadata.db')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload metadata' })).toBeNull();
  });
});
