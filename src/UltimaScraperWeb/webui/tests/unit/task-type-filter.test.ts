import { describe, expect, it } from 'vitest';

import { t } from '../../src/i18n/i18n';
import { storedTaskType, taskTypeFilterLabel, taskTypeFilterOptions } from '../../src/features/jobs/lib/taskTypeFilter';

describe('task type filter', () => {
  it('folds display task types into the stored type', () => {
    expect(storedTaskType('download_media')).toBe('download');
    expect(storedTaskType('scrape_user')).toBe('scrape');
    expect(storedTaskType('scrape_paid_content')).toBe('scrape');
    expect(storedTaskType('refresh_subscriptions')).toBe('api_command');
    expect(storedTaskType(' Download ')).toBe('download');
    expect(storedTaskType('custom_plugin_task')).toBe('custom_plugin_task');
  });

  it('lists each stored type once, in pipeline order', () => {
    expect(
      taskTypeFilterOptions(['download', 'download_media', 'scrape', 'scrape_user', 'zeta', 'upload', '', 'api_command']),
    ).toEqual(['scrape', 'download', 'upload', 'api_command', 'zeta']);
  });

  it('labels known types and spaces out unknown ones', () => {
    expect(taskTypeFilterLabel(t, 'download')).toBe('Download media');
    expect(taskTypeFilterLabel(t, 'download_media')).toBe('Download media');
    expect(taskTypeFilterLabel(t, 'api_command')).toBe('API command');
    expect(taskTypeFilterLabel(t, 'custom_plugin_task')).toBe('custom plugin task');
  });
});
