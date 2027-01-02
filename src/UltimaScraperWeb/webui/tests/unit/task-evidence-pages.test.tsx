import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskEvidencePages } from '../../src/features/jobs/components/TaskEvidencePages';
import { getTaskDownloadErrorCount } from '../../src/features/jobs/lib/jobUtils';
import { getTaskMediaEvidence } from '../../src/api/jobs';
import type { TaskDetail } from '../../src/api/types/jobs';

vi.mock('../../src/api/jobs', () => ({ getTaskMediaEvidence: vi.fn() }));
vi.mock('../../src/api/media', () => ({
  getJobTaskResultFileUrl: (job: string, task: string, ordinal: number) => `/files/${job}/${task}/${ordinal}`,
}));

function task(selectionId = 'selection'): TaskDetail {
  return { task_id: 'task', task_type: 'download', status: 'completed', items_processed: 1000,
    result: { metrics: { failed: 123 }, output: {
      media_evidence: { selection_id: selectionId }, download_results_total: 1000,
      download_results: [{ media_id: 1, status: 'failed' }],
    } } } as unknown as TaskDetail;
}

describe('durable task reports', () => {
  beforeEach(() => vi.clearAllMocks());

  it('uses the complete aggregate error count instead of counting the preview', () => {
    expect(getTaskDownloadErrorCount(task())).toBe(123);
  });

  it('loads when shown and replaces the previous page while preserving exact file ordinals', async () => {
    vi.mocked(getTaskMediaEvidence)
      .mockResolvedValueOnce({ items: [{ media_id: 11, path: '/fixture/11', status: 'downloaded' }], ordinals: [0], next_cursor: 0 })
      .mockResolvedValueOnce({ items: [{ media_id: 22, path: '/fixture/22', status: 'downloaded' }], ordinals: [1], next_cursor: null });
    render(<TaskEvidencePages jobId="job" task={task()} />);
    await screen.findByText('media 11');
    expect(screen.getByText('Open recorded file')).toHaveAttribute('href', '/files/job/task/0');
    fireEvent.click(screen.getByText('Next page'));
    await screen.findByText('media 22');
    expect(screen.queryByText('media 11')).not.toBeInTheDocument();
    expect(screen.getByText('Open recorded file')).toHaveAttribute('href', '/files/job/task/1');
    expect(screen.getByText('Showing 2–2')).toBeInTheDocument();
    expect(screen.getByText('Next page')).toBeDisabled();
  });

  it('shows each file by name with its state, size and the reason it was skipped or failed', async () => {
    vi.mocked(getTaskMediaEvidence).mockResolvedValueOnce({
      items: [
        { media_id: 31, status: 'skipped', bytes_written: 2_000_000, path: '/drive/OnlyFans/V/vera/Posts/Free/Videos/clip.mp4',
          errors: [{ reason: 'already_exists', message: 'File already exists on disk (2,000,000 bytes)' }] },
        { media_id: 32, status: 'failed', errors: [{ reason: 'no_url', message: 'MediaMetadata 32 has no URLs to download' }] },
      ],
      ordinals: [0, 1],
      next_cursor: null,
    });
    const withCounts = task();
    (withCounts.result as { metrics: Record<string, number> }).metrics = {
      download_items_total: 626, downloads_completed: 100, skipped: 500, failed: 26,
    };
    render(<TaskEvidencePages jobId="job" task={withCounts} />);

    expect(await screen.findByText('clip.mp4')).toBeInTheDocument();
    expect(screen.getByText('626 files')).toBeInTheDocument();
    expect(screen.getByText('500 skipped')).toBeInTheDocument();
    expect(screen.getByText('File already exists on disk (2,000,000 bytes)')).toBeInTheDocument();
    expect(screen.getByText('/drive/OnlyFans/V/vera/Posts/Free/Videos')).toBeInTheDocument();
    expect(screen.getByText('Media 32')).toBeInTheDocument();
    expect(screen.getByText('MediaMetadata 32 has no URLs to download')).toBeInTheDocument();
    expect(screen.getAllByText('failed').length).toBeGreaterThan(0);
  });

  it('aborts pending reads when the selected task generation changes', async () => {
    vi.mocked(getTaskMediaEvidence).mockImplementation(() => new Promise(() => {}));
    const rendered = render(<TaskEvidencePages jobId="job" task={task()} />);
    await waitFor(() => expect(getTaskMediaEvidence).toHaveBeenCalledOnce());
    const signal = vi.mocked(getTaskMediaEvidence).mock.calls[0][5];
    rendered.rerender(<TaskEvidencePages jobId="job" task={task('next')} />);
    expect(signal?.aborted).toBe(true);
  });
});
