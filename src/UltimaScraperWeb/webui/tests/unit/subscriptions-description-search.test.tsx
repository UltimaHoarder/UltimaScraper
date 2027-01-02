import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getSearchLoadouts, saveSearchLoadout } from '../../src/api/loadouts';
import { getSubscriptions } from '../../src/api/subscriptions';
import { useSubscriptionsPageController } from '../../src/features/subscriptions/hooks/useSubscriptionsPageController';

vi.mock('../../src/api/auths', () => ({ getAuthList: vi.fn(async () => ({ auths: [] })) }));
vi.mock('../../src/api/jobs', () => ({ createJob: vi.fn() }));
vi.mock('../../src/api/loadouts', () => ({
  clearDefaultSearchLoadout: vi.fn(),
  deleteSearchLoadout: vi.fn(),
  getSearchLoadouts: vi.fn(),
  saveSearchLoadout: vi.fn(async () => ({})),
  setDefaultSearchLoadout: vi.fn(),
}));
vi.mock('../../src/api/subscriptions', () => ({
  getSubscriptions: vi.fn(async () => ({ subscriptions: [], total: 0 })),
  getSubscriptionStats: vi.fn(async () => []),
}));
vi.mock('../../src/api/users', () => ({
  addToIgnoreList: vi.fn(),
  addToWatchList: vi.fn(),
  getEligibleAuths: vi.fn(),
  removeFromIgnoreList: vi.fn(),
  removeFromWatchList: vi.fn(),
  updateUser: vi.fn(),
}));

function renderController(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => useSubscriptionsPageController(), { wrapper });
}

const descriptionArg = () => vi.mocked(getSubscriptions).mock.calls.at(-1)?.[9];

describe('subscriptions description search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getSearchLoadouts).mockResolvedValue({ loadouts: [], default_name: null } as never);
  });

  it('sends the description from the URL to the list', async () => {
    const { result } = renderController('/subscriptions?description=cosplay');

    await waitFor(() => expect(getSubscriptions).toHaveBeenCalled());
    expect(descriptionArg()).toBe('cosplay');
    expect(result.current.searchDescriptionTerm).toBe('cosplay');
  });

  it('searches once typing settles, and saves the description in a loadout', async () => {
    const { result } = renderController('/subscriptions?active=none');
    await waitFor(() => expect(getSubscriptions).toHaveBeenCalled());
    expect(descriptionArg()).toBeUndefined();

    act(() => result.current.setSearchDescriptionTerm('  red hair  '));
    await waitFor(() => expect(descriptionArg()).toBe('red hair'), { timeout: 2000 });

    await act(async () => {
      await result.current.saveCurrentLoadout();
    });
    expect(vi.mocked(saveSearchLoadout).mock.calls[0][2]).toMatchObject({ description: 'red hair' });
  });
});
