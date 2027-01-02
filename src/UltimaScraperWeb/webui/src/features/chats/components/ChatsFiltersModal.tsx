import { useState } from 'react';
import {
  CHAT_FILTER_OPTIONS,
  EMPTY_CHAT_FILTERS,
  type ChatFilterChoice,
  type ChatFilterValues,
} from '../lib/chatFilters';

interface ChatsFiltersModalProps {
  isOpen: boolean;
  filters: ChatFilterValues;
  onClose: () => void;
  onApply: (filters: ChatFilterValues) => void;
}

const STATE_BUTTONS: ReadonlyArray<{ value: ChatFilterChoice; symbol: string; title: string }> = [
  { value: 'exclude', symbol: '-', title: 'Exclude (-)' },
  { value: 'none', symbol: '·', title: 'No filter' },
  { value: 'include', symbol: '+', title: 'Include (+)' },
];

/** The chat list's filters, laid out like the Users page's filter modal. */
export function ChatsFiltersModal({ isOpen, ...dialog }: ChatsFiltersModalProps) {
  // Mounted per opening, so each one starts from the filters in use.
  return isOpen ? <ChatsFiltersDialog {...dialog} /> : null;
}

function ChatsFiltersDialog({ filters, onClose, onApply }: Omit<ChatsFiltersModalProps, 'isOpen'>) {
  const [draft, setDraft] = useState<ChatFilterValues>(filters);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content content-library-filter-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Chat Filters"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="content-library-filter-modal-header">
          <h3>Chat Filters</h3>
          <button className="content-library-filter-close" aria-label="Close filters" onClick={onClose}>
            ×
          </button>
        </div>
        <p className="content-library-filter-help">
          Use <strong>+</strong> to include and <strong>-</strong> to exclude matching chats.
        </p>

        <div className="content-library-filter-list">
          {CHAT_FILTER_OPTIONS.map((option) => {
            const state = draft[option.key];
            return (
              <div key={option.key} className="content-library-filter-row">
                <span className="content-library-filter-name" title={option.title}>
                  {option.label}
                </span>
                <div className="content-library-filter-actions" role="group" aria-label={option.label}>
                  {STATE_BUTTONS.map((button) => (
                    <button
                      key={button.value}
                      type="button"
                      className={`content-library-filter-state-btn ${state === button.value ? 'active' : ''}`}
                      aria-pressed={state === button.value}
                      onClick={() =>
                        setDraft((current) => ({
                          ...current,
                          // Clicking the active +/- again turns the filter off.
                          [option.key]:
                            button.value !== 'none' && state === button.value ? 'none' : button.value,
                        }))
                      }
                      title={button.title}
                    >
                      {button.symbol}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="content-library-filter-row price-range-row">
          <span className="content-library-filter-name" title="The user's subscription price">
            Price Range
          </span>
          <div className="content-library-filter-value">
            <div className="price-range-inputs-inline">
              <input
                type="number"
                aria-label="Minimum price"
                value={draft.minPrice}
                onChange={(event) => setDraft((current) => ({ ...current, minPrice: event.target.value }))}
                placeholder="Min"
                min="0"
                step="0.01"
                className="price-range-input"
              />
              <span className="price-range-separator">to</span>
              <input
                type="number"
                aria-label="Maximum price"
                value={draft.maxPrice}
                onChange={(event) => setDraft((current) => ({ ...current, maxPrice: event.target.value }))}
                placeholder="Max"
                min="0"
                step="0.01"
                className="price-range-input"
              />
            </div>
          </div>
        </div>

        <div className="content-library-filter-footer">
          <button type="button" className="btn-secondary" onClick={() => setDraft(EMPTY_CHAT_FILTERS)}>
            Clear
          </button>
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={() => onApply(draft)}>
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}
