import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { JobDetailsModal } from '../../src/features/jobs/components/JobDetailsModal';
import { failureFacts, taskDownloadRows, unlistedFailedRows } from '../../src/features/jobs/lib/downloadFailures';
import { getAuthList } from '../../src/api/auths';
import { listProxies } from '../../src/api/network';
import { getJobDetails, getJobTasks, getTaskMediaEvidence, streamJobTasks } from '../../src/api/jobs';
import type { Job, JobDetail, TaskDetail } from '../../src/api/types/jobs';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/auths', () => ({ getAuthList: vi.fn() }));
vi.mock('../../src/api/network', () => ({ listProxies: vi.fn() }));
vi.mock('../../src/api/jobs', () => ({
  cancelJob: vi.fn(),
  pauseJob: vi.fn(),
  resumeJob: vi.fn(),
  createJobTemplateFromJob: vi.fn(),
  getJobDetails: vi.fn(),
  getJobRuntimeSamples: vi.fn(),
  getJobTasks: vi.fn(),
  getJobs: vi.fn(),
  getTaskMediaEvidence: vi.fn(),
  prioritizeJob: vi.fn(),
  retryJob: vi.fn(),
  streamJobTasks: vi.fn(),
  updateJob: vi.fn(),
}));

const now = new Date().toISOString();
const stats = {
  total: 1, ready: 0, blocked: 0, inflight: 0, deferred: 0, completed: 1, failed: 0,
  task_type_counts: { download: 1 },
};
const job: Job = {
  job_id: 'job-errors', job_name: 'Download', status: 'completed', created_at: now, updated_at: null,
  task_count: 1, completed_tasks: 1, failed_tasks: 0, tasks: [], task_stats: stats, created_by: 'webui',
  is_scheduled: false, scheduled_for: null, interval_seconds: null, cron: null, run_count: 1, last_ran_at: null,
};
const detail: JobDetail = {
  job_id: job.job_id, job_name: job.job_name, job_type: 'download', status: 'completed', site: 'onlyfans',
  priority: 0, worker_id: 'worker-1', retries: 0, max_retries: 3, created_at: now, started_at: now,
  completed_at: now, result_success: true, result_message: null, result_error: null, args: {}, tasks: [],
  task_stats: stats, run_count: 1, last_ran_at: null,
};

const kept = (mediaId: number) => ({
  media_id: mediaId, content_id: 1, status: 'skipped', url: `https://cdn.example/${mediaId}.mp4`,
  errors: [{ reason: 'already_exists', message: 'File already exists on disk', details: null }],
});
const failed = (mediaId: number, status: number) => ({
  media_id: mediaId, content_id: 2, status: 'failed', http_status: status,
  url: `https://of2transcoder.example/${mediaId}.mp4`,
  errors: [{
    reason: 'download_error',
    message: `Part 0 failed after 10 attempts; last: HTTP ${status}`,
    details: { diagnosis: 'URL has no signature', url_host: 'of2transcoder.example', http_status: status },
  }],
});

const task = {
  task_id: 'task-dl', task_type: 'download', status: 'completed', site: 'onlyfans', username: 'demo_creator',
  content_type: 'Posts', payload: { auth_id: 7 },
  result: {
    success: true,
    output: {
      download_results: [kept(1), kept(2)],
      download_results_total: 603,
      download_errors: [failed(9000000001, 500)],
      download_errors_total: 2,
      failure_breakdown: { already_exists: 601, download_error: 2 },
      media_evidence: { selection_id: 'sel-1' },
    },
  },
} as unknown as TaskDetail;

describe('Errors tab failed files', () => {
  it('lists a failed file kept past the inline rows, with its link and cause, and loads the rest', async () => {
    vi.mocked(getJobDetails).mockResolvedValue(detail);
    vi.mocked(getJobTasks).mockResolvedValue({
      tasks: [task], next_cursor: null, has_more: false, scanned_count: 1, offset: 0, limit: 100,
    });
    vi.mocked(getAuthList).mockResolvedValue({ success: true, total: 0, auths: [] });
    vi.mocked(listProxies).mockResolvedValue([]);
    vi.mocked(streamJobTasks).mockReturnValue(() => {});
    vi.mocked(getTaskMediaEvidence).mockResolvedValue({
      items: [failed(9000000002, 403)], ordinals: [1], next_cursor: null,
    });

    renderWithProviders(<JobDetailsModal job={job} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('tab', { name: /Errors/ }));

    expect(await screen.findByText(/Media 9000000001/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://of2transcoder.example/9000000001.mp4' })).toBeInTheDocument();
    expect(screen.getByText(/last: HTTP 500/)).toBeInTheDocument();
    expect(screen.getByText('HTTP 500 · Host: of2transcoder.example · URL has no signature')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Load 1 more failed file from demo_creator' }));

    expect(await screen.findByText(/Media 9000000002/)).toBeInTheDocument();
    expect(getTaskMediaEvidence).toHaveBeenCalledWith('job-errors', 'task-dl', 'sel-1', 'errors', 0);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /more failed file/ })).not.toBeInTheDocument(),
    );
  });
});

describe('downloadFailures', () => {
  it('lists each file once across inline rows, kept failures and loaded pages', () => {
    const output = { download_results: [failed(9, 500), kept(1)], download_errors: [failed(9, 500)] };
    expect(taskDownloadRows(output, [failed(10, 404)]).map((row) => row.media_id)).toEqual([9, 1, 10]);
  });

  it('pages from the end of the inline failures, and stops when the store has no more', () => {
    const output = { download_errors: [failed(9, 500)], download_errors_total: 5 };
    expect(unlistedFailedRows(output, undefined)).toEqual({ remaining: 4, after: 0 });
    expect(unlistedFailedRows(output, { count: 2, after: 2 })).toEqual({ remaining: 2, after: 2 });
    expect(unlistedFailedRows(output, { count: 2, after: null })).toBeNull();
    expect(unlistedFailedRows({ download_results: [] }, undefined)).toBeNull();
  });

  it('says nothing extra for an old row without a status or details', () => {
    expect(failureFacts({ errors: [{ reason: 'download_error', message: 'x', details: null }] })).toEqual([]);
  });
});
