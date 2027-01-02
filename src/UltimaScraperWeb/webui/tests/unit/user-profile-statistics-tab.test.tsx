import type { ComponentProps } from 'react';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UserProfileStatisticsTab } from '../../src/themes/ultima-atlas/views/user-profile/UserProfileStatisticsTab';
import { renderWithProviders } from './testUtils';

const chart = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({ getStatisticsActivity: vi.fn() }));

vi.mock('../../src/api/statistics', () => api);

vi.mock('../../src/themes/ultima-atlas/views/statistics/StatisticsThreeChart', () => ({
  StatisticsThreeChart: (props: { label: string }) => {
    chart(props);
    return <div>{props.label}</div>;
  },
}));

function buildProps(
  overrides: Partial<ComponentProps<typeof UserProfileStatisticsTab>> = {},
): ComponentProps<typeof UserProfileStatisticsTab> {
  return {
    user: {
      post_count: 100,
      media_count: 250,
      image_count: 150,
      video_count: 100,
      audio_count: 0,
      archived_post_count: 3,
      subscribers_count: 40,
      favourited_count: 7,
      price: 5,
      site: 'onlyfans',
      created_at: '2024-01-02T10:00:00Z',
    } as never,
    userId: 123,
    historySnapshots: [],
    historyTotal: 0,
    historyLoading: false,
    sizeLabel: 'Size',
    sizeBytes: 1024,
    sizeMeta: 'Measured from saved media bytes',
    ...overrides,
  };
}

function snapshot(id: number, createdAt: string | null, postCount: number) {
  return { id, created_at: createdAt, post_count: postCount } as never;
}

function chartProps(label: string) {
  return [...chart.mock.calls].reverse().map(([props]) => props).find((props: { label: string }) => props.label === label);
}

describe('UserProfileStatisticsTab', () => {
  beforeEach(() => {
    chart.mockClear();
    api.getStatisticsActivity.mockReset();
    api.getStatisticsActivity.mockResolvedValue({
      metric: 'posts',
      interval: 'month',
      range: 'all',
      date_field: 'created_at',
      start_at: '2024-01-01T00:00:00Z',
      end_at: '2024-03-01T00:00:00Z',
      calculated_at: '2024-03-01T00:00:00Z',
      sites: [{
        site: 'onlyfans',
        available: true,
        availability_error: null,
        undated_count: 0,
        points: [{ bucket_started_at: '2024-02-01T00:00:00Z', count: 4 }],
      }],
    });
  });

  it('charts posts over time for this profile only', async () => {
    renderWithProviders(<UserProfileStatisticsTab {...buildProps()} />);

    expect(api.getStatisticsActivity).toHaveBeenCalledWith(
      'posts', 'month', 'all', 'join_date', 'onlyfans', false, undefined, undefined, 123,
    );
    expect(screen.getByRole('heading', { name: 'Posts over time' })).toBeInTheDocument();
    await waitFor(() => expect(chartProps('Posts per month bar graph')?.series[0]).toMatchObject({
      label: 'Posts',
      values: [0, 4],
    }));
  });

  it('shows profile totals and ratios', () => {
    renderWithProviders(<UserProfileStatisticsTab {...buildProps()} />);

    expect(screen.getByText('Media per post').parentElement).toHaveTextContent('2.50');
    expect(screen.getByText('Video share').parentElement).toHaveTextContent('40.0%');
    expect(screen.getByText('Tracked since').parentElement).toHaveTextContent('2 Jan 2024');
    expect(chartProps('Media type distribution').labels).toEqual(['Images', 'Videos']);
  });

  it('plots snapshots oldest first and ends on the current values', () => {
    renderWithProviders(
      <UserProfileStatisticsTab
        {...buildProps({
          historySnapshots: [
            snapshot(3, '2024-03-01T00:00:00Z', 90),
            snapshot(2, null, 999),
            snapshot(1, '2024-02-01T00:00:00Z', 80),
          ],
          historyTotal: 120,
        })}
      />,
    );

    const history = chartProps('Posts history');
    expect(history.labels).toEqual(['1 Feb 2024', '1 Mar 2024', 'Current']);
    expect(history.series[0].values).toEqual([80, 90, 100]);
    expect(screen.getByText('+20')).toBeInTheDocument();
    expect(screen.getByText(/Latest 3 of 120 snapshots/)).toBeInTheDocument();
  });

  it('explains when there is no history to chart', () => {
    renderWithProviders(<UserProfileStatisticsTab {...buildProps()} />);

    expect(screen.getByText('No snapshots yet')).toBeInTheDocument();
    expect(chartProps('Posts history')).toBeUndefined();
  });
});
