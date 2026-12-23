import { expect, test, type Page } from '@playwright/test';

import { installApiMocks, seedConfiguredApp } from './helpers';

const GB = 1024 ** 3;

async function installUploadMocks(page: Page) {
  await page.route('**/api/v1/uploads/providers', (route) => route.fulfill({ json: {
    providers: [
      { name: 'mega', label: 'Mega', default_quota: 20 * GB, supports_auto_accounts: true, requires_mailbox: true, supports_folder_links: true, available_here: true },
      { name: 'gofile', label: 'Gofile', default_quota: null, supports_auto_accounts: true, requires_mailbox: false, supports_folder_links: true, available_here: true },
    ],
    temp_mail: [
      { name: 'mailtm', label: 'mail.tm', private: true, available: true },
      { name: 'dropmail', label: 'DropMail.me', private: true, available: false },
      { name: 'grabmail', label: 'GrabMail', private: false, available: true },
      { name: 'catchmail', label: 'Catchmail', private: false, available: true },
    ],
    default_temp_mail: 'mailtm',
    default_directory_format: '{site_name}/{first_username_letter}/{user_username}/{content_type}/{content_value}/{media_type}',
    directory_tokens: ['site_name', 'user_id', 'user_username', 'first_username_letter', 'content_type', 'content_value', 'media_type', 'part'],
    content_types: ['Posts', 'ArchivedPosts', 'Messages', 'MassMessages', 'Stories', 'Other'],
    content_values: ['Paid', 'Free'],
    media_types: ['images', 'videos', 'audios', 'other'],
  } }));
  await page.route('**/api/v1/uploads/encoders', (route) => route.fulfill({ json: { backends: [
    {
      backend_id: 'home-server', megatools: true, ffmpeg: true, ab_av1: '0.12.0', quality_metrics: ['vmaf', 'xpsnr'], updated_at: '',
      encoders: [
        { name: 'libsvtav1', codec: 'av1', hardware: false, family: 'software', description: 'SVT-AV1' },
        { name: 'libx265', codec: 'hevc', hardware: false, family: 'software', description: 'x265' },
        { name: 'hevc_nvenc', codec: 'hevc', hardware: true, family: 'nvenc', description: 'NVENC HEVC' },
      ],
      gpus: [{ index: 0, vendor: 'nvidia', name: 'NVIDIA GeForce RTX 3080', utilization_percent: 22, encoder_percent: 7, memory_used_bytes: 3.2 * GB, memory_total_bytes: 10 * GB, temperature_c: 51, encode_sessions: 1, device: null }],
    },
    { backend_id: 'atlas', megatools: false, ffmpeg: true, updated_at: '', gpus: [], encoders: [{ name: 'libsvtav1', codec: 'av1', hardware: false, family: 'software', description: 'SVT-AV1' }] },
  ] } }));
  await page.route('**/api/v1/uploads/accounts?*', (route) => route.fulfill({ json: [
    { id: 1, provider: 'mega', label: 'Main', email: 'main@example.test', origin: 'manual', temp_mail_provider: null, status: 'active', quota_bytes: 20 * GB, used_bytes: 4 * GB, cap_bytes: null, free_bytes: 16 * GB - 64 * 1024 ** 2, has_password: true, has_token: false, last_synced_at: null, last_error: null, created_at: null },
    { id: 2, provider: 'mega', label: 'Auto Mega', email: 'x7k2@mail.test', origin: 'auto', temp_mail_provider: 'mailtm', status: 'active', quota_bytes: 20 * GB, used_bytes: 0, cap_bytes: null, free_bytes: 20 * GB - 64 * 1024 ** 2, has_password: true, has_token: false, last_synced_at: null, last_error: null, created_at: null },
    { id: 3, provider: 'mega', label: 'Auto Mega', email: null, origin: 'auto', temp_mail_provider: 'mailtm', status: 'error', quota_bytes: null, used_bytes: 0, cap_bytes: null, free_bytes: null, has_password: false, has_token: false, last_synced_at: null, last_error: 'No verification mail reached the inbox within 300s', created_at: null },
  ] }));
  const listed = (id: number, username: string, status: string, uploaded: number, planned: number, provider: string) => ({
    id, job_id: `job-${id}`, provider, site: 'onlyfans', user_id: id, username, filters: {}, directory_format: '', encode: null,
    options: {}, status, planned_bytes: planned, uploaded_bytes: uploaded, error: null, created_at: '2026-12-02T09:30:00Z',
    updated_at: null, finished_at: null,
    parts: [1, 2].map((n) => ({ id: id * 10 + n, part_number: n, account_id: n, backend_id: null, task_id: null, planned_bytes: planned / 2,
      uploaded_bytes: uploaded / 2, file_count: 100, files: {}, remote_root: null, share_link: null, status, error: null, updated_at: null })),
  });
  await page.route('**/api/v1/uploads?*', (route) => route.fulfill({ json: { total: 2, items: [
    listed(31, 'sunny_days', 'running', 12.4 * GB, 38.6 * GB, 'mega'),
    listed(30, 'kim_creates', 'completed', 21.0 * GB, 21.0 * GB, 'gofile'),
  ] } }));
  await page.route('**/api/v1/database/users?*', (route) => route.fulfill({ json: {
    success: true, total: 1, page: 1, page_size: 15,
    users: [{ id: 5, username: 'janedoe', name: 'Jane', active: true, performer: true, favorite: false, post_count: 400, media_count: 2310, image_count: 1800, video_count: 510, price: 9.99, site: 'onlyfans' }],
  } }));
  await page.route('**/api/v1/uploads/estimate', (route) => route.fulfill({ json: {
    site: 'onlyfans', user_id: 5, username: 'janedoe',
    breakdown: [
      { content_type: 'Posts', content_value: 'Free', media_type: 'images', count: 1200, bytes: 2.1 * GB, unknown_count: 0 },
      { content_type: 'Posts', content_value: 'Free', media_type: 'videos', count: 210, bytes: 14.5 * GB, unknown_count: 3 },
      { content_type: 'Posts', content_value: 'Paid', media_type: 'videos', count: 120, bytes: 18.2 * GB, unknown_count: 0 },
      { content_type: 'Messages', content_value: 'Paid', media_type: 'videos', count: 180, bytes: 21.7 * GB, unknown_count: 12 },
      { content_type: 'Messages', content_value: 'Paid', media_type: 'images', count: 400, bytes: 0.9 * GB, unknown_count: 0 },
      { content_type: 'Stories', content_value: 'Free', media_type: 'images', count: 200, bytes: 0.3 * GB, unknown_count: 0 },
    ],
    total: { count: 2310, bytes: 57.7 * GB, unknown_count: 15 },
    selected: { count: 2310, bytes: 57.7 * GB, unknown_count: 15 },
  } }));
  await page.route('**/api/v1/uploads/plan', (route) => route.fulfill({ json: {
    site: 'onlyfans', user_id: 5, username: 'janedoe', provider: 'mega',
    directory_format: '{site_name}/{first_username_letter}/{user_username}/{content_type}/{content_value}/{media_type}',
    total_files: 700, planned_files: 698, planned_bytes: 28.6 * GB, source_bytes: 40.8 * GB, encode_files: 300,
    missing_files: 2, missing_media_ids: [11, 12], auto_accounts_needed: 1, shortfall_bytes: 0, unplaceable: [], unplaceable_count: 0,
    parts: [
      { part_number: 1, account_id: 2, account_label: 'Auto Mega', capacity_bytes: 20 * GB - 64 * 1024 ** 2, planned_bytes: 19.9 * GB, file_count: 410, sample_path: 'OnlyFans/J/janedoe/Posts/Paid/Videos/0aa1.mp4' },
      { part_number: 2, account_id: 1, account_label: 'Main', capacity_bytes: 16 * GB - 64 * 1024 ** 2, planned_bytes: 8.1 * GB, file_count: 280, sample_path: 'OnlyFans/J/janedoe/Messages/Paid/Videos/7f02.mp4' },
      { part_number: 3, account_id: null, account_label: 'New account 1', capacity_bytes: 20 * GB - 64 * 1024 ** 2, planned_bytes: 0.6 * GB, file_count: 8, sample_path: 'OnlyFans/J/janedoe/Messages/Paid/Images/c913.jpg' },
    ],
  } }));
}

test('upload tool walks from host to plan without overflowing', async ({ page }, testInfo) => {
  await seedConfiguredApp(page);
  await installApiMocks(page);
  await installUploadMocks(page);
  const shots = process.env.UPLOAD_SHOTS_DIR;
  const shot = async (name: string) => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    if (shots) await page.locator('.upload-tool').screenshot({ path: `${shots}/${testInfo.project.name}-${name}.png` });
  };

  await page.goto('/tools');
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  const tool = page.locator('.upload-tool');
  await expect(page.getByRole('list', { name: 'Uploads' })).toContainText('sunny_days');
  await shot('0-list');
  await tool.getByRole('button', { name: 'New upload' }).click();
  await page.getByRole('radio', { name: /Mega/ }).click();
  await shot('1-host');
  await tool.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('table', { name: 'Upload accounts' })).toBeVisible();
  await expect(page.getByText('No verification mail reached the inbox')).toBeVisible();
  await page.getByLabel(/create more automatically/).check();
  await shot('2-accounts');
  await tool.getByRole('button', { name: 'Next' }).click();

  await page.getByRole('searchbox', { name: 'Performer' }).fill('jane');
  await page.getByRole('button', { name: /janedoe/ }).click();
  await expect(page.getByRole('table', { name: 'Downloaded media' })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Posts Free', exact: true }).uncheck();
  await shot('3-performer');
  await tool.getByRole('button', { name: 'Next' }).click();

  await page.getByLabel(/Re-encode videos before uploading/).check();
  await page.getByLabel('Find the best CRF per video (ab-av1)').check();
  await page.getByLabel('Max size (% of original)').fill('70');
  await expect(page.getByText(/ab-av1 0\.12\.0 \(VMAF, XPSNR\)/)).toBeVisible();
  await expect(page.getByText('NVIDIA GeForce RTX 3080')).toBeVisible();
  await shot('4-layout');
  await tool.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('table', { name: 'Planned parts' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Start upload \(3 parts\)/ })).toBeEnabled();
  await shot('5-plan');

  const part = (id: number, status: string, extra: Record<string, unknown>) => ({
    id, part_number: id, account_id: id === 3 ? null : id, backend_id: 'home-server', task_id: `t${id}`, planned_bytes: 19.9 * GB,
    uploaded_bytes: 0, file_count: 410, files: {}, remote_root: null, share_link: null, status, error: null, updated_at: null, ...extra,
  });
  await page.route('**/api/v1/uploads', (route) =>
    route.request().method() === 'POST' ? route.fulfill({ status: 201, json: { id: 9, job_id: 'job-up', parts: 3, plan: {} } }) : route.fallback());
  await page.route('**/api/v1/uploads/9', (route) => route.fulfill({ json: {
    id: 9, job_id: 'job-up', provider: 'mega', site: 'onlyfans', user_id: 5, username: 'janedoe', filters: {}, directory_format: '',
    encode: { enabled: true, mode: 'crf_search' }, options: {}, status: 'running', planned_bytes: 28.6 * GB, uploaded_bytes: 7.4 * GB,
    error: null, created_at: null, updated_at: null, finished_at: null,
    parts: [
      part(1, 'running', { uploaded_bytes: 7.4 * GB, files: { done: 142, pending: 268 }, live: { part_id: 1, files_done_here: 142, bytes_done_here: 7.4 * GB, updated_at: 0,
        current: { file_id: 143, media_id: 9143, name: '0aa1f3c2_source.mp4', index: 143, count: 410, phase: 'uploading', percent: 61.3, detail: null,
          bytes_done: 0.613 * 812 * 1024 ** 2, bytes_total: 812 * 1024 ** 2, speed_bps: 18.4 * 1024 ** 2, eta_seconds: 17, started_at: 0 } } }),
      part(2, 'running', { files: { pending: 280 }, live: { part_id: 2, files_done_here: 0, bytes_done_here: 0, updated_at: 0,
        current: { file_id: 551, media_id: 9551, name: '7f02_message.mp4', index: 1, count: 280, phase: 'searching', percent: 38.2,
          detail: 'Trying CRF 34, sample 3/4 (scoring) · 41s left · last: CRF 30 gave VMAF 96.12 at 48% size', bytes_done: 0, bytes_total: 0, speed_bps: null, eta_seconds: null, started_at: 0 } } }),
      part(3, 'pending', { planned_bytes: 0.6 * GB, file_count: 8 }),
    ],
  } }));
  await page.getByRole('button', { name: /Start upload \(3 parts\)/ }).click();
  await expect(page.getByLabel('Now: Uploading 0aa1f3c2_source.mp4')).toContainText('18.40 MB/s');
  await expect(page.getByLabel('Now: Finding CRF 7f02_message.mp4')).toContainText('Trying CRF 34, sample 3/4');
  await shot('6-run');
});
