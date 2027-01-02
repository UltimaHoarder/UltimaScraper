import { describe, expect, it } from 'vitest';

import type { TaskDetail } from '../../src/api/types/jobs';
import { taskMessage, unfinishedDependencies } from '../../src/features/jobs/lib/runbookModel';

const task = (overrides: Partial<TaskDetail>): TaskDetail => ({
  task_id: 'task-1',
  task_type: 'download_media',
  status: 'pending',
  site: 'OnlyFans',
  username: 'performer',
  content_type: 'Posts',
  started_at: null,
  completed_at: null,
  progress: 0,
  items_processed: 0,
  items_total: null,
  error: null,
  ...overrides,
});

const scrapePosts = task({ task_id: 'scrape-posts', task_type: 'scrape_user', status: 'running' });
const download = task({ task_id: 'download-posts', depends_on: ['scrape-posts'] });

describe('the message of a task that has not started', () => {
  it('names the scrape a download is waiting for', () => {
    const waitingOn = unfinishedDependencies(download, [scrapePosts, download]);

    expect(waitingOn).toEqual([scrapePosts]);
    expect(taskMessage(download, null, waitingOn)).toBe('Waiting for Scrape Posts to finish.');
  });

  it('waits for a worker once the scrape has finished', () => {
    const finished = { ...scrapePosts, status: 'completed' };
    const waitingOn = unfinishedDependencies(download, [finished, download]);

    expect(waitingOn).toEqual([]);
    expect(taskMessage(download, null, waitingOn)).toBe('Waiting for a worker to claim this task.');
  });

  it('reads dependencies an older backend left in the payload', () => {
    const older = task({ payload: { depends_on: ['scrape-posts'] } });

    expect(unfinishedDependencies(older, [scrapePosts])).toEqual([scrapePosts]);
  });
});
