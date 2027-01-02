import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SubscriptionsFiltersModal } from '../../src/features/subscriptions/components/SubscriptionsFiltersModal';
import { parseSubscriptionActiveFilter } from '../../src/features/subscriptions/lib/subscriptionsUtils';

function renderModal(onDraftActiveChange = vi.fn()) {
  render(
    <SubscriptionsFiltersModal
      draftActive="none"
      draftMinPrice=""
      draftMaxPrice=""
      draftSexFilter={[]}
      onClose={() => {}}
      onDraftActiveChange={onDraftActiveChange}
      onDraftMinPriceChange={() => {}}
      onDraftMaxPriceChange={() => {}}
      onDraftSexFilterChange={() => {}}
      onClear={() => {}}
      onApply={() => {}}
    />,
  );
  return onDraftActiveChange;
}

describe('subscription active filter', () => {
  it('offers expired, both and active as - · +', () => {
    const onChange = renderModal();

    expect(screen.getByRole('button', { name: 'Active and expired' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Expired or inactive only' })).toHaveTextContent('-');
    fireEvent.click(screen.getByRole('button', { name: 'Expired or inactive only' }));
    fireEvent.click(screen.getByRole('button', { name: 'Active only' }));
    expect(onChange.mock.calls).toEqual([['exclude'], ['include']]);
  });

  it('reads the filter and falls back to the older active_only flag', () => {
    expect(parseSubscriptionActiveFilter('exclude')).toBe('exclude');
    expect(parseSubscriptionActiveFilter(null, 'true')).toBe('include');
    expect(parseSubscriptionActiveFilter(undefined, true)).toBe('include');
    expect(parseSubscriptionActiveFilter(null, 'false')).toBe('none');
    expect(parseSubscriptionActiveFilter(null, null)).toBe('none');
  });
});
