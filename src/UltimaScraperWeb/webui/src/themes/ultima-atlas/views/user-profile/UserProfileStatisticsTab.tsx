import { useMemo, useState } from 'react';
import type { DetailedUserInfo, HistoUserInfoItem } from '../../../../api/types/users';
import { formatPrice } from '../../../../features/user-profile/lib/userProfileUtils';
import { CHART_COLORS } from '../statistics/statisticsActivityModel';
import { StatisticsActivityChart } from '../statistics/StatisticsActivityChart';
import { StatisticsPanel, StatisticsVisualizationRow } from '../statistics/StatisticsPanel';
import { StatisticsThreeChart } from '../statistics/StatisticsThreeChart';
import { formatBytes, formatCount, formatDate, formatPercent } from '../statistics/statisticsModel';
import '../statistics/StatisticsPage.css';
import './UserProfileStatisticsTab.css';

type HistoryMetric =
  | 'post_count'
  | 'media_count'
  | 'image_count'
  | 'video_count'
  | 'audio_count'
  | 'archived_post_count'
  | 'subscriber_count'
  | 'price';

// fans_count and following_count are omitted because the history API always reports them as 0.
const HISTORY_OPTIONS: Array<{ value: HistoryMetric; label: string }> = [
  { value: 'post_count', label: 'Posts' },
  { value: 'media_count', label: 'Media' },
  { value: 'image_count', label: 'Images' },
  { value: 'video_count', label: 'Videos' },
  { value: 'audio_count', label: 'Audio' },
  { value: 'archived_post_count', label: 'Archived posts' },
  { value: 'subscriber_count', label: 'Subscribers' },
  { value: 'price', label: 'Price' },
];

interface UserProfileStatisticsTabProps {
  user: DetailedUserInfo;
  userId: number;
  historySnapshots: HistoUserInfoItem[];
  historyTotal: number;
  historyLoading: boolean;
  sizeLabel: string;
  sizeBytes: number;
  sizeMeta: string;
}

function formatChange(value: number, metric: HistoryMetric): string {
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  const magnitude = Math.abs(value);
  return `${sign}${metric === 'price' ? formatPrice(magnitude) : formatCount(magnitude)}`;
}

export function UserProfileStatisticsTab({
  user,
  userId,
  historySnapshots,
  historyTotal,
  historyLoading,
  sizeLabel,
  sizeBytes,
  sizeMeta,
}: UserProfileStatisticsTabProps) {
  const [metric, setMetric] = useState<HistoryMetric>('post_count');
  const metricLabel = HISTORY_OPTIONS.find((option) => option.value === metric)?.label ?? 'Posts';

  const history = useMemo(() => {
    const current: Record<HistoryMetric, number> = {
      post_count: user.post_count,
      media_count: user.media_count,
      image_count: user.image_count,
      video_count: user.video_count,
      audio_count: user.audio_count,
      archived_post_count: user.archived_post_count,
      subscriber_count: user.subscribers_count,
      price: user.price,
    };
    // The API returns the newest snapshots first; the chart reads left to right in time.
    const snapshots = historySnapshots
      .filter((snapshot) => snapshot.created_at)
      .sort((left, right) => (left.created_at ?? '').localeCompare(right.created_at ?? ''));
    return {
      firstDate: snapshots[0]?.created_at?.slice(0, 10) ?? null,
      labels: [...snapshots.map((snapshot) => formatDate(snapshot.created_at?.slice(0, 10) ?? '')), 'Current'],
      values: [...snapshots.map((snapshot) => snapshot[metric]), current[metric]],
    };
  }, [historySnapshots, metric, user]);

  const mediaSlices = [
    { label: 'Images', value: user.image_count, color: CHART_COLORS[0] },
    { label: 'Videos', value: user.video_count, color: CHART_COLORS[1] },
    { label: 'Audio', value: user.audio_count, color: CHART_COLORS[2] },
  ].filter((slice) => slice.value > 0);
  const mediaSliceTotal = mediaSlices.reduce((total, slice) => total + slice.value, 0);
  const videoShare = mediaSliceTotal > 0 ? user.video_count / mediaSliceTotal : null;
  const mediaPerPost = user.post_count > 0 ? user.media_count / user.post_count : null;
  const change = history.values.length > 1 ? (history.values.at(-1) ?? 0) - history.values[0] : null;

  const kpis = [
    { label: 'Posts', value: formatCount(user.post_count), note: 'Reported by the site' },
    { label: 'Media', value: formatCount(user.media_count), note: `Image ${formatCount(user.image_count)} · Video ${formatCount(user.video_count)} · Audio ${formatCount(user.audio_count)}` },
    { label: 'Archived posts', value: formatCount(user.archived_post_count), note: 'Reported by the site' },
    { label: 'Subscribers', value: formatCount(user.subscribers_count), note: 'Reported by the site' },
    { label: 'Favourited', value: formatCount(user.favourited_count), note: 'Times this profile was favourited' },
    { label: sizeLabel, value: formatBytes(sizeBytes), note: sizeMeta },
  ];

  return (
    <div className="statistics-page user-profile-statistics">
      <section className="statistics-kpis" aria-label="Profile totals">
        {kpis.map((kpi) => (
          <article key={kpi.label} className="statistics-kpi">
            <span className="statistics-kpi__label">{kpi.label}</span>
            <strong>{kpi.value}</strong>
            <small>{kpi.note}</small>
          </article>
        ))}
      </section>

      <section className="statistics-insights" aria-label="Profile ratios">
        <article className="statistics-insight">
          <span>Media per post</span>
          <strong>{mediaPerPost === null ? '—' : mediaPerPost.toFixed(2)}</strong>
          <small>Media / posts</small>
        </article>
        <article className="statistics-insight">
          <span>Video share</span>
          <strong>{videoShare === null ? '—' : formatPercent(videoShare)}</strong>
          <small>Videos / images, videos and audio</small>
        </article>
        <article className="statistics-insight">
          <span>Profile snapshots</span>
          <strong>{formatCount(historyTotal)}</strong>
          <small>Saved versions of this profile</small>
        </article>
        <article className="statistics-insight">
          <span>Tracked since</span>
          <strong>{user.created_at ? formatDate(user.created_at.slice(0, 10)) : '—'}</strong>
          <small>First added to the archive</small>
        </article>
      </section>

      <StatisticsVisualizationRow>
        <StatisticsActivityChart metric="posts" siteScope={user.site} userId={userId} />
      </StatisticsVisualizationRow>

      <StatisticsVisualizationRow>
        <StatisticsPanel
          label="Profile history"
          settings={(
            <div className="statistics-controls">
              <label>
                <span>Metric</span>
                <select value={metric} onChange={(event) => setMetric(event.target.value as HistoryMetric)}>
                  {HISTORY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
        >
          <div className="statistics-panel__header">
            <div>
              <p className="statistics-eyebrow">Snapshots</p>
              <h2>Profile history</h2>
              <p>How this profile changed across its saved snapshots.</p>
            </div>
          </div>
          {historyLoading ? (
            <div className="statistics-empty-chart" role="status"><strong>Loading profile history</strong></div>
          ) : history.labels.length < 2 ? (
            <div className="statistics-empty-chart">
              <strong>No snapshots yet</strong>
              <span>History starts once this profile changes between scrapes.</span>
            </div>
          ) : (
            <>
              <StatisticsThreeChart
                kind="line"
                labels={history.labels}
                series={[{ label: metricLabel, color: CHART_COLORS[0], values: history.values }]}
                label={`${metricLabel} history`}
                formatValue={metric === 'price' ? formatPrice : formatCount}
              />
              {change !== null && history.firstDate && (
                <div className="statistics-panel-stat">
                  <strong>{formatChange(change, metric)}</strong>
                  <span>{metricLabel.toLowerCase()} since {formatDate(history.firstDate)}</span>
                </div>
              )}
              <p className="statistics-chart-caption">
                {historyTotal > historySnapshots.length
                  ? `Latest ${formatCount(historySnapshots.length)} of ${formatCount(historyTotal)} snapshots`
                  : `${formatCount(historySnapshots.length)} snapshots`}
                {' · '}evenly spaced, not to a time scale
              </p>
            </>
          )}
        </StatisticsPanel>

        <StatisticsPanel label="Media mix">
          <div className="statistics-panel__header">
            <div>
              <p className="statistics-eyebrow">Current</p>
              <h2>Media mix</h2>
              <p>Share of images, videos and audio on this profile.</p>
            </div>
          </div>
          {mediaSlices.length === 0 ? (
            <div className="statistics-empty-chart"><strong>No media counts for this profile</strong></div>
          ) : (
            <StatisticsThreeChart
              kind="pie"
              labels={mediaSlices.map((slice) => slice.label)}
              series={[{
                label: 'Media',
                color: CHART_COLORS[0],
                pointColors: mediaSlices.map((slice) => slice.color),
                values: mediaSlices.map((slice) => slice.value),
              }]}
              label="Media type distribution"
              formatValue={formatCount}
            />
          )}
        </StatisticsPanel>
      </StatisticsVisualizationRow>
    </div>
  );
}
