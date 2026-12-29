import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { UsersHeader, type UsersHeaderProps } from '../../src/features/users/components/UsersHeader';
import { buildUsersStats } from '../../src/features/users/lib/usersUtils';

const toolbar: UsersHeaderProps = {
  searchTerm: '', onSearchTermChange: () => {}, onSearchTermClear: () => {},
  selectedSite: 'onlyfans', onSelectedSiteChange: () => {},
  sortBy: 'id', onSortByChange: () => {}, sortOptions: [],
  sortOrder: 'desc', onSortOrderToggle: () => {}, totalUsers: 100,
};

describe('UsersHeader totals', () => {
  it('marks estimated totals as estimates', () => {
    render(<UsersHeader {...toolbar} totalRosterCount={1_070_000} totalCount={1_070_000} activeRosterCount={1_060_000} totalsEstimated />);
    expect(screen.getByText('~1,070,000 Creators in Roster')).toBeTruthy();
    expect(screen.getByText('~1,060,000 Active')).toBeTruthy();
    expect(screen.getByText('100 / ~1,070,000 visible')).toBeTruthy();
    expect(screen.getByText('Estimated from a sample')).toBeTruthy();
  });

  it('shows exact totals as they are', () => {
    render(<UsersHeader {...toolbar} totalRosterCount={7} activeRosterCount={6} />);
    expect(screen.getByText('7 Creators in Roster')).toBeTruthy();
    expect(screen.getByText('07')).toBeTruthy();
    expect(screen.queryByText('Estimated from a sample')).toBeNull();
  });

  it('takes the flag from the response, and older backends send none', () => {
    const response = { success: true, users: [], total: 5, active: 5, inactive: 0, avg_price: 1, free: 0, paid: 5 };
    expect(buildUsersStats({ ...response, estimated: true })?.estimated).toBe(true);
    expect(buildUsersStats(response)?.estimated).toBe(false);
  });
});
