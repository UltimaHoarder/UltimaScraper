import { describe, expect, it } from 'vitest';
import { jobDownloadRate } from '../../src/features/jobs/lib/jobDownloadRate';
import type { TaskDetail } from '../../src/api/types/jobs';

const MB = 1024 * 1024;
const at = (second: number) => new Date(Date.UTC(2026, 10, 12, 10, 0, second)).toISOString();

function download(id: string, status: string, written: number, speed: number, started: number, completed?: number) {
  return {
    task_id: id,
    task_type: 'download_media',
    status,
    started_at: at(started),
    completed_at: completed === undefined ? null : at(completed),
    result: { metrics: { bytes_written: written, speed_bps: speed } },
  } as unknown as TaskDetail;
}

describe('the job download rate', () => {
  const now = Date.parse(at(50));

  it('adds up every running download task and averages over the whole run', () => {
    const rate = jobDownloadRate(
      [
        download('a', 'running', 100 * MB, 4 * MB, 0),
        download('b', 'running', 200 * MB, 6 * MB, 10),
        download('c', 'completed', 200 * MB, 9 * MB, 0, 30),
        { task_id: 's', task_type: 'scrape_user', status: 'running', result: { metrics: { speed_bps: 99 * MB } } } as unknown as TaskDetail,
      ],
      now,
    );

    expect(rate).toEqual({ currentBps: 10 * MB, averageBps: (500 * MB) / 50, totalBytes: 500 * MB, downloadingTasks: 2 });
  });

  it('reports the average once every download has finished, and nothing without downloads', () => {
    const rate = jobDownloadRate([download('a', 'completed', 300 * MB, 5 * MB, 0, 30)], now);

    expect(rate?.currentBps).toBeNull();
    expect(rate?.averageBps).toBe((300 * MB) / 30);
    expect(jobDownloadRate([], now)).toBeNull();
  });
});
