import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SubscriptionsFiltersModal } from '../../src/features/subscriptions/components/SubscriptionsFiltersModal';
import { parseSubscriptionDownloadedFilter } from '../../src/features/subscriptions/lib/subscriptionsUtils';
import { UsersFiltersModal } from '../../src/features/users/components/UsersFiltersModal';
import {
  DEFAULT_USER_FILTERS,
  applyUsersLoadoutState,
} from '../../src/features/users/lib/usersUtils';
import { parseFavouriteFilters } from '../../src/features/favourites/favouriteFilters';
import { FavouritesFilters } from '../../src/features/favourites/FavouritesFilters';

describe('downloaded filter', () => {
  it('offers not downloaded, both, and downloaded in SubscriptionsFiltersModal', () => {
    const onDraftDownloadedChange = vi.fn();
    render(
      <SubscriptionsFiltersModal
        draftActive="none"
        draftDownloaded="none"
        draftMinPrice=""
        draftMaxPrice=""
        draftSexFilter={[]}
        onClose={() => {}}
        onDraftActiveChange={() => {}}
        onDraftDownloadedChange={onDraftDownloadedChange}
        onDraftMinPriceChange={() => {}}
        onDraftMaxPriceChange={() => {}}
        onDraftSexFilterChange={() => {}}
        onClear={() => {}}
        onApply={() => {}}
      />,
    );

    const group = screen.getByRole('group', { name: 'Downloaded status' });
    expect(within(group).getByRole('button', { name: 'Downloaded and not downloaded' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(within(group).getByRole('button', { name: 'Not downloaded only' }));
    fireEvent.click(within(group).getByRole('button', { name: 'Downloaded only' }));
    expect(onDraftDownloadedChange.mock.calls).toEqual([['exclude'], ['include']]);
  });

  it('parses subscription downloaded filter values safely', () => {
    expect(parseSubscriptionDownloadedFilter('include')).toBe('include');
    expect(parseSubscriptionDownloadedFilter('exclude')).toBe('exclude');
    expect(parseSubscriptionDownloadedFilter('none')).toBe('none');
    expect(parseSubscriptionDownloadedFilter('invalid')).toBe('none');
    expect(parseSubscriptionDownloadedFilter(null)).toBe('none');
  });

  it('renders and toggles Downloaded in UsersFiltersModal', () => {
    const onDraftUserFiltersChange = vi.fn();
    render(
      <UsersFiltersModal
        isOpen
        draftActiveOnly={false}
        draftSexFilter={[]}
        draftGenderFilter={[]}
        draftProfileTypeFilter={[]}
        draftSexualContentFilter={[]}
        draftUserFilters={DEFAULT_USER_FILTERS}
        draftMinPrice=""
        draftMaxPrice=""
        draftMinPostCount=""
        draftMaxPostCount=""
        draftMinImageCount=""
        draftMaxImageCount=""
        draftMinVideoCount=""
        draftMaxVideoCount=""
        onClose={() => {}}
        onApply={() => {}}
        onDraftActiveOnlyChange={() => {}}
        onDraftSexFilterChange={() => {}}
        onDraftGenderFilterChange={() => {}}
        onDraftProfileTypeFilterChange={() => {}}
        onDraftSexualContentFilterChange={() => {}}
        onDraftUserFiltersChange={onDraftUserFiltersChange}
        onDraftMinPriceChange={() => {}}
        onDraftMaxPriceChange={() => {}}
        onDraftMinPostCountChange={() => {}}
        onDraftMaxPostCountChange={() => {}}
        onDraftMinImageCountChange={() => {}}
        onDraftMaxImageCountChange={() => {}}
        onDraftMinVideoCountChange={() => {}}
        onDraftMaxVideoCountChange={() => {}}
      />,
    );

    const row = screen.getByText('Downloaded').closest('.content-library-filter-row') as HTMLElement;
    fireEvent.click(within(row).getByTitle('Include (+)'));
    fireEvent.click(within(row).getByTitle('Exclude (-)'));
    expect(onDraftUserFiltersChange.mock.calls).toEqual([
      [{ ...DEFAULT_USER_FILTERS, downloaded: 'include' }],
      [{ ...DEFAULT_USER_FILTERS, downloaded: 'exclude' }],
    ]);
  });

  it('reads downloaded_filter from user loadouts', () => {
    const state = applyUsersLoadoutState({
      name: 'dl',
      type: 'users',
      identifier: '',
      description: '',
      site: 'onlyfans',
      filters: { downloaded_filter: 'exclude' },
      is_default: false,
      updated_at: '',
    });
    expect(state.downloadedFilter).toBe('exclude');
  });

  it('parses and applies downloaded filter in FavouritesFilters', () => {
    expect(parseFavouriteFilters(new URLSearchParams('downloaded=include'))).toEqual({
      downloaded: 'include',
    });
    expect(parseFavouriteFilters(new URLSearchParams('downloaded=exclude'))).toEqual({
      downloaded: 'exclude',
    });
    expect(parseFavouriteFilters(new URLSearchParams('downloaded=invalid'))).toEqual({});

    const onApply = vi.fn();
    render(<FavouritesFilters params={new URLSearchParams()} onApply={onApply} />);
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const row = screen.getByText('Downloaded').closest('.content-library-filter-row') as HTMLElement;
    fireEvent.click(within(row).getByTitle('Include (+)'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0][0] as URLSearchParams;
    expect(applied.get('downloaded')).toBe('include');
  });
});
