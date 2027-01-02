import type {
  SubscriptionActiveFilter,
  SubscriptionDownloadedFilter,
} from '../../../api/types/subscriptions';

interface SubscriptionsFiltersModalProps {
  draftActive: SubscriptionActiveFilter;
  draftDownloaded?: SubscriptionDownloadedFilter;
  draftMinPrice: string;
  draftMaxPrice: string;
  draftSexFilter: number[];
  onClose: () => void;
  onDraftActiveChange: (value: SubscriptionActiveFilter) => void;
  onDraftDownloadedChange?: (value: SubscriptionDownloadedFilter) => void;
  onDraftMinPriceChange: (value: string) => void;
  onDraftMaxPriceChange: (value: string) => void;
  onDraftSexFilterChange: (value: number[]) => void;
  onClear: () => void;
  onApply: () => void;
}

const ACTIVE_OPTIONS: Array<{ value: SubscriptionActiveFilter; symbol: string; label: string }> = [
  { value: 'exclude', symbol: '-', label: 'Expired or inactive only' },
  { value: 'none', symbol: '·', label: 'Active and expired' },
  { value: 'include', symbol: '+', label: 'Active only' },
];

const DOWNLOADED_OPTIONS: Array<{
  value: SubscriptionDownloadedFilter;
  symbol: string;
  label: string;
}> = [
  { value: 'exclude', symbol: '-', label: 'Not downloaded only' },
  { value: 'none', symbol: '·', label: 'Downloaded and not downloaded' },
  { value: 'include', symbol: '+', label: 'Downloaded only' },
];

const SEX_OPTIONS = [
  { value: 0, label: 'Female' },
  { value: 1, label: 'Male' },
  { value: 2, label: 'Other' },
];

export function SubscriptionsFiltersModal({
  draftActive,
  draftDownloaded = 'none',
  draftMinPrice,
  draftMaxPrice,
  draftSexFilter,
  onClose,
  onDraftActiveChange,
  onDraftDownloadedChange,
  onDraftMinPriceChange,
  onDraftMaxPriceChange,
  onDraftSexFilterChange,
  onClear,
  onApply,
}: SubscriptionsFiltersModalProps) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content content-library-filter-modal"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="content-library-filter-modal-header">
          <h3>Advanced Filters</h3>
          <button
            type="button"
            className="content-library-filter-close"
            onClick={onClose}
            aria-label="Close filters"
          >
            ×
          </button>
        </div>
        <p className="content-library-filter-help">Adjust which subscriptions are shown.</p>

        <div className="content-library-filter-list">
          <div className="content-library-filter-row">
            <span className="content-library-filter-name">Active</span>
            <div className="content-library-filter-actions" role="group" aria-label="Active status">
              {ACTIVE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`content-library-filter-state-btn ${draftActive === option.value ? 'active' : ''}`}
                  aria-pressed={draftActive === option.value}
                  aria-label={option.label}
                  title={`${option.label} (${option.symbol})`}
                  onClick={() => onDraftActiveChange(option.value)}
                >
                  {option.symbol}
                </button>
              ))}
            </div>
          </div>

          <div className="content-library-filter-row">
            <span className="content-library-filter-name">Downloaded</span>
            <div className="content-library-filter-actions" role="group" aria-label="Downloaded status">
              {DOWNLOADED_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`content-library-filter-state-btn ${draftDownloaded === option.value ? 'active' : ''}`}
                  aria-pressed={draftDownloaded === option.value}
                  aria-label={option.label}
                  title={`${option.label} (${option.symbol})`}
                  onClick={() => onDraftDownloadedChange?.(option.value)}
                >
                  {option.symbol}
                </button>
              ))}
            </div>
          </div>

          <div className="content-library-filter-row">
            <span className="content-library-filter-name">Price Range</span>
            <div className="content-library-filter-value">
              <div className="price-range-inputs-inline">
                <input
                  type="number"
                  value={draftMinPrice}
                  onChange={(event) => onDraftMinPriceChange(event.target.value)}
                  placeholder="Min"
                  min="0"
                  step="0.01"
                  className="price-range-input"
                />
                <span className="price-range-separator">to</span>
                <input
                  type="number"
                  value={draftMaxPrice}
                  onChange={(event) => onDraftMaxPriceChange(event.target.value)}
                  placeholder="Max"
                  min="0"
                  step="0.01"
                  className="price-range-input"
                />
              </div>
            </div>
          </div>

          <div className="content-library-filter-row">
            <span className="content-library-filter-name">Sex</span>
            <div className="content-library-filter-value">
              <div className="sex-filter-options">
                {SEX_OPTIONS.map((option) => (
                  <label key={option.value} className="sex-filter-option">
                    <input
                      type="checkbox"
                      checked={draftSexFilter.includes(option.value)}
                      onChange={(event) => {
                        if (event.target.checked) {
                          onDraftSexFilterChange([...draftSexFilter, option.value].sort());
                        } else {
                          onDraftSexFilterChange(
                            draftSexFilter.filter((value) => value !== option.value)
                          );
                        }
                      }}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="content-library-filter-footer">
          <button type="button" className="btn-secondary" onClick={onClear}>
            Clear
          </button>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={onApply}>
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
