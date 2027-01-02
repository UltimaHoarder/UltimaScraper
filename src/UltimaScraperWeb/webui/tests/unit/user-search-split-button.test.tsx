import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { UserSearchSplitButton } from '../../src/features/user-profile/components/UserSearchSplitButton';
import {
  buildGoogleSearchUrl,
  buildUserSearchQuery,
  buildUserSearchUrl,
  buildYandexSearchUrl,
} from '../../src/features/user-profile/lib/userProfileUtils';

describe('userProfileUtils search helpers', () => {
  it('builds search queries appending the site name and stripping leading @', () => {
    expect(buildUserSearchQuery('alice', 'onlyfans')).toBe('alice OnlyFans');
    expect(buildUserSearchQuery('@bob', 'fansly')).toBe('bob Fansly');
    expect(buildUserSearchQuery('charlie', 'patreon')).toBe('charlie Patreon');
    expect(buildUserSearchQuery('@david', null)).toBe('david');
    expect(buildUserSearchQuery('', 'onlyfans')).toBe('');
  });

  it('builds Google search URLs properly encoded', () => {
    const url = buildGoogleSearchUrl('alice OnlyFans');
    expect(url).toBe('https://www.google.com/search?q=alice%20OnlyFans');
  });

  it('builds Yandex search URLs properly encoded', () => {
    const url = buildYandexSearchUrl('alice OnlyFans');
    expect(url).toBe('https://yandex.com/search/?text=alice%20OnlyFans');
  });

  it('builds engine-specific URLs via buildUserSearchUrl', () => {
    expect(buildUserSearchUrl('google', 'alice', 'onlyfans')).toBe(
      'https://www.google.com/search?q=alice%20OnlyFans',
    );
    expect(buildUserSearchUrl('yandex', 'alice', 'onlyfans')).toBe(
      'https://yandex.com/search/?text=alice%20OnlyFans',
    );
  });
});

describe('UserSearchSplitButton', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('renders primary search link with Google by default', () => {
    render(<UserSearchSplitButton username="alice" site="onlyfans" />);

    const primaryLink = screen.getByRole('link', { name: /search for alice onlyfans on google/i });
    expect(primaryLink).toBeInTheDocument();
    expect(primaryLink).toHaveAttribute('href', 'https://www.google.com/search?q=alice%20OnlyFans');
    expect(primaryLink).toHaveAttribute('target', '_blank');
  });

  it('toggles engine menu and switches to Yandex', () => {
    render(<UserSearchSplitButton username="alice" site="onlyfans" />);

    const toggleBtn = screen.getByRole('button', { name: /choose search engine/i });
    fireEvent.click(toggleBtn);

    const yandexOption = screen.getByRole('menuitem', { name: /yandex/i });
    expect(yandexOption).toHaveAttribute('href', 'https://yandex.com/search/?text=alice%20OnlyFans');

    fireEvent.click(yandexOption);

    // Primary link now targets Yandex
    const primaryLink = screen.getByRole('link', { name: /search for alice onlyfans on yandex/i });
    expect(primaryLink).toHaveAttribute('href', 'https://yandex.com/search/?text=alice%20OnlyFans');
    expect(localStorage.getItem('usv_user_profile_search_engine')).toBe('yandex');
  });

  it('renders disabled button if username is empty', () => {
    render(<UserSearchSplitButton username="" site="onlyfans" />);

    const disabledBtn = screen.getByRole('button', { name: /^search$/i });
    expect(disabledBtn).toBeDisabled();
  });
});
