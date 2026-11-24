import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import type { UserIdentifierCandidate } from '../../src/api/types/users';
import { UserConflictNavigator } from '../../src/features/user-profile/components/UserConflictNavigator';

const candidates: UserIdentifierCandidate[] = [
  {
    user_id: 900000002,
    username: 'mia_example',
    active: true,
    last_checked_at: null,
    matched_by: ['username', 'alias'],
  },
  {
    user_id: 900000003,
    username: 'u900000003',
    active: false,
    last_checked_at: null,
    matched_by: ['alias'],
  },
];

function renderNavigator(currentUserId: number | null) {
  return render(
    <MemoryRouter>
      <UserConflictNavigator
        identifier="mia_example"
        candidates={candidates}
        total={2}
        currentUserId={currentUserId}
        refreshing={false}
        hrefFor={(userId) => `/users/${userId}?conflict=mia_example`}
        chooserHref="/users/mia_example"
      />
    </MemoryRouter>,
  );
}

describe('UserConflictNavigator', () => {
  it('names every claimant and marks the open one', () => {
    renderNavigator(900000002);

    const list = screen.getByRole('list');
    const current = within(list).getByRole('link', { current: 'page' });
    expect(current).toHaveTextContent('@mia_example');
    expect(current).toHaveTextContent('900000002');
    expect(current).toHaveTextContent('Current name');
    expect(within(list).getByRole('link', { name: /u900000003/ })).toHaveTextContent(
      'Former name · inactive',
    );
  });

  it('links Prev and Next to the neighbouring claimants', () => {
    renderNavigator(900000002);

    expect(screen.queryByRole('link', { name: /^Previous/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'Next: @u900000003' })).toHaveAttribute(
      'href',
      '/users/900000003?conflict=mia_example',
    );
    expect(screen.getByRole('link', { name: 'Compare' })).toHaveAttribute(
      'href',
      '/users/mia_example',
    );
  });

  it('says so when the open profile no longer claims the handle', () => {
    renderNavigator(555);

    expect(screen.getByText(/this profile no longer claims it/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { current: 'page' })).toBeNull();
  });
});
