import { fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { TaskDetail } from '../../src/api/types/jobs';
import { JobRunbookPipeline } from '../../src/features/jobs/components/JobRunbookPipeline';
import type { WebSocketEvent } from '../../src/hooks/useWebSocket';

vi.mock('../../src/features/jobs/components/TaskEvidencePages', () => ({ TaskEvidencePages: () => <div>report body</div> }));

const task = {
  task_id: 'task-1',
  task_type: 'download_media',
  status: 'running',
  site: 'onlyfans',
  content_type: 'Posts',
  items_processed: 639,
  items_total: 798,
  result: {
    message: 'Download in progress: 639/798',
    metrics: { download_items_total: 798, downloads_completed: 142, skipped: 497, failed: 0 },
    output: {},
  },
} as unknown as TaskDetail;

function renderPanel(liveEvent: Record<string, unknown>, tasks: TaskDetail[] = [task]) {
  return render(panel(liveEvent, tasks));
}

function panel(liveEvent: Record<string, unknown>, tasks: TaskDetail[] = [task]) {
  return (
    <JobRunbookPipeline
      jobId="job-1"
      tasks={tasks}
      liveEvent={{ event: 'download_progress', job_id: 'job-1', task_id: 'task-1', ...liveEvent } as unknown as WebSocketEvent}
      isStreaming={false}
      isLiveJob
      canStreamTasks={false}
      streamMaxTotalTasks={0}
      emptyMessage="none"
      hasMoreTasks={false}
      isLoadingMoreTasks={false}
      onLoadMoreTasks={() => {}}
      pipelineRef={createRef<HTMLDivElement>()}
      taskStateFilter=""
      onTaskStateFilterChange={() => {}}
      taskTypeFilter=""
      onTaskTypeFilterChange={() => {}}
      taskTypeOptions={[]}
      hopUsedMin=""
      onHopUsedMinChange={() => {}}
      hopUsedMax=""
      onHopUsedMaxChange={() => {}}
      geoBlockedFilter={false}
      onGeoBlockedFilterChange={() => {}}
      errorOnlyFilter={false}
      onErrorOnlyFilterChange={() => {}}
      taskStateFilters={[]}
    />
  );
}

describe('files in a download task', () => {
  it('shows the task counts and every file in flight with its destination', () => {
    const transfers = Array.from({ length: 8 }, (_, index) => ({
      media_id: index + 1,
      path: `/data/posts/${index + 1}.mp4`,
      processed_bytes: 50,
      expected_bytes: 100,
    }));
    renderPanel({ media_id: 1, active_transfers: transfers });

    const section = within(screen.getByRole('region', { name: /Media transfers inside/ }));
    expect(section.getByText('798 files')).toBeInTheDocument();
    expect(section.getByText('8 active')).toBeInTheDocument();
    expect(section.getByText('142 downloaded')).toBeInTheDocument();
    expect(section.getByText('497 skipped')).toBeInTheDocument();
    // Past the six a finished task's retained results are capped at.
    expect(section.getByRole('button', { name: /^8\.mp4, downloading, 50 percent/ })).toBeInTheDocument();
    expect(section.queryByText(/more media results/)).not.toBeInTheDocument();

    expect(section.queryByText('/data/posts/1.mp4')).not.toBeInTheDocument();
    fireEvent.click(section.getByRole('button', { name: /^1\.mp4, downloading/ }));
    expect(section.getByText('/data/posts/1.mp4')).toBeInTheDocument();
    expect(section.getByRole('button', { name: 'Copy path' })).toBeInTheDocument();
    expect(section.queryByText('Destination not published')).not.toBeInTheDocument();

    fireEvent.click(section.getByRole('button', { name: /^1\.mp4, downloading/ }));
    expect(section.queryByText('/data/posts/1.mp4')).not.toBeInTheDocument();
  });

  it('never opens a player: a video in flight has no preview, a saved one a still', () => {
    const finished = {
      ...task,
      result: {
        ...(task.result as Record<string, unknown>),
        output: { download_results: [{ media_id: 7, status: 'downloaded', path: '/data/posts/7.mp4' }] },
      },
    } as unknown as TaskDetail;
    const { container } = renderPanel(
      { media_id: 1, active_transfers: [{ media_id: 1, path: '/data/posts/1.mp4', processed_bytes: 50, expected_bytes: 100 }] },
      [finished],
    );

    expect(container.querySelector('video')).toBeNull();
    const images = [...container.querySelectorAll<HTMLImageElement>('.jdm-runbook-media-preview img')];
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      expect(image.src).toMatch(/\/api\/v1\/media\/thumbnail\/onlyfans\/7\?local_only=true$/);
    }
    expect(images[0]).toHaveAccessibleName('Preview of 7.mp4');
  });

  it('falls back to the one reported file from a worker that names no others', () => {
    renderPanel({ media_id: 9, path: '/data/posts/9.mp4', media_processed_bytes: 1, media_expected_bytes: 2 });

    const section = within(screen.getByRole('region', { name: /Media transfers inside/ }));
    expect(section.getByText('798 files')).toBeInTheDocument();
    expect(section.getByText('1 active')).toBeInTheDocument();
  });

  it('keeps the file report on its own tab when the task has one', () => {
    renderPanel({}, [{ ...task, result: { output: { media_evidence: { selection_id: 'selection' } } } } as unknown as TaskDetail]);

    expect(screen.getByRole('region', { name: /Media transfers inside/ })).toBeInTheDocument();
    expect(screen.queryByText('report body')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'File report' }));
    expect(screen.getByText('report body')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Media transfers inside/ })).not.toBeInTheDocument();
  });

  it('offers no report tab without a recorded report', () => {
    renderPanel({});

    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  it('increments the downloaded count as live progress events arrive', () => {
    const rendered = renderPanel({ completed: 145, failed: 1, total: 798 });

    const section = () => within(screen.getByRole('region', { name: /Media transfers inside/ }));
    expect(section().getByText('145 downloaded')).toBeInTheDocument();
    expect(section().getByText('1 failed')).toBeInTheDocument();

    rendered.rerender(panel({ completed: 221, failed: 1, total: 798 }));
    expect(section().getByText('221 downloaded')).toBeInTheDocument();
    // 221 downloaded + 497 skipped + 1 failed = 719 / 798 (90%).
    expect(screen.getByText('Download in progress: 719/798')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: /Download Posts/ })).toHaveAttribute('aria-valuenow', '90');

    // A status-only event without counters should not erase the live downloaded count.
    rendered.rerender(panel({ type: 'download_status', event: 'download_status' }));
    expect(section().getByText('221 downloaded')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: /Download Posts/ })).toHaveAttribute('aria-valuenow', '90');
  });
});

describe('the selected checkpoint', () => {
  const checkpoint = () => within(screen.getByRole('complementary', { name: 'Run summary' }));
  const at = (second: number) => new Date(Date.UTC(2026, 10, 11, 11, 0, second)).toISOString();

  it('names the performer on every task', () => {
    const named = { ...task, username: 'second_creator' } as TaskDetail;
    renderPanel({}, [named]);

    expect(screen.getAllByText('@second_creator · Download Posts').length).toBeGreaterThan(1);
  });

  it('shows the current speed beside the average, and the files still downloading', () => {
    const MB = 1024 * 1024;
    const event = (second: number, processed: number) => ({
      timestamp: at(second),
      processed_bytes: processed,
      speed_bps: 9 * MB,
      avg_speed_bps: 2.9 * MB,
      active_transfers: [
        { media_id: 7, path: '/data/posts/big.mp4', processed_bytes: 600 * MB, expected_bytes: 1200 * MB },
        { media_id: 8, path: '/data/posts/other.mp4', processed_bytes: 10 * MB, expected_bytes: null },
      ],
    });
    const rendered = renderPanel(event(0, 1000 * MB));
    rendered.rerender(panel(event(5, 1050 * MB)));

    // 50 MB over 5 seconds, not the 2.9 MB/s since the task started.
    expect(checkpoint().getByText('10.0 MB/s')).toBeInTheDocument();
    expect(checkpoint().getByText(/now · avg 2\.9 MB\/s/)).toBeInTheDocument();
    expect(checkpoint().getByText(/2 in progress/)).toBeInTheDocument();
    const inProgress = within(checkpoint().getByRole('region', { name: 'In progress' }));
    expect(inProgress.getByText('big.mp4')).toBeInTheDocument();
    expect(inProgress.getByText(/600 MB \/ 1\.2 GB · 50%/)).toBeInTheDocument();
  });

  it("keeps the selected task's files when another task reports", () => {
    const other = { ...task, task_id: 'task-2', status: 'running' } as TaskDetail;
    const rendered = renderPanel(
      { timestamp: at(0), active_transfers: [{ media_id: 7, path: '/data/posts/big.mp4', processed_bytes: 1, expected_bytes: 2 }] },
      [task, other],
    );
    rendered.rerender(panel({ task_id: 'task-2', timestamp: at(1), active_transfers: [] }, [task, other]));

    expect(within(checkpoint().getByRole('region', { name: 'In progress' })).getByText('big.mp4')).toBeInTheDocument();
  });
});
