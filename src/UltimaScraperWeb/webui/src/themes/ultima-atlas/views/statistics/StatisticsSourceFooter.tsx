import type { StatisticsSource } from '../../../../api/types/statistics';

type SourceData = { calculated_at: string; source?: StatisticsSource; snapshot_date?: string | null };

function utc(value: string) {
  return new Date(value).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/**
 * Switches a chart between its saved snapshot and live numbers. Live
 * recalculates from the archive (and saves the result as the new snapshot);
 * its light blinks red while it stays on.
 */
export function StatisticsLiveButton({ label, live, onLiveChange, busy, disabled }: {
  label: string;
  live: boolean;
  onLiveChange: (live: boolean) => void;
  busy?: boolean;
  disabled?: boolean;
}) {
  return <button
    type="button"
    className={`statistics-expand statistics-live${live ? ' is-live' : ''}`}
    aria-pressed={live}
    aria-label={live ? `Back to the ${label} snapshot` : `Show live ${label}`}
    title={live ? 'Live: recalculating every minute. Click to show the saved snapshot again.' : 'Recalculate from the archive now and keep it updating'}
    onClick={() => onLiveChange(!live)}
    disabled={disabled || (busy && !live)}
  >
    <i className="statistics-live__light" aria-hidden="true" /> Live
  </button>;
}

/** Says whether a chart shows its saved snapshot or live numbers, and from when. */
export function StatisticsSourceFooter({ live, data, note }: { live: boolean; data?: SourceData; note?: string }) {
  const today = new Date().toISOString().slice(0, 10);
  const stale = !live && !!data?.snapshot_date && data.snapshot_date < today;
  const status = !data
    ? (live ? 'Live' : 'Snapshot')
    : live
      ? `Live · updated ${utc(data.calculated_at)} UTC`
      : `Snapshot · ${utc(data.calculated_at)} UTC${stale ? ' · updating in the background' : ''}`;
  return <div className="statistics-activity__footer">
    <small>
      <span className="statistics-source">{status}</span>
      {note ? ` · ${note}` : ''}
    </small>
  </div>;
}
