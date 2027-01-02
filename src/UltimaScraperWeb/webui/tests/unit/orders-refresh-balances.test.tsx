import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { calculateOrder, checkOrder, listOrders } from '../../src/api/orders';
import { useOrdersPageController } from '../../src/features/orders/hooks/useOrdersPageController';

vi.mock('../../src/api/orders');

function refreshResponse(status: string) {
  return {
    success: true,
    order: {
      id: 101,
      status,
      total_price: 30,
      created_at: '2026-11-09T00:00:00Z',
      updated_at: null,
      item_count: 2,
    },
    items: [],
    error: null,
  };
}

function renderController() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => useOrdersPageController(), { wrapper });
}

describe('Refresh Prices & Balances', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listOrders).mockResolvedValue({ success: true, orders: [], total: 0 });
    vi.mocked(calculateOrder).mockResolvedValue({
      success: true,
      order: null,
      items: [],
      spenders: [],
      unassigned_count: 0,
      total_cost: 0,
      shortfall: 0,
    });
  });

  it.each(['pending', 'incomplete'])('recalculates a %s order', async (status) => {
    vi.mocked(checkOrder).mockResolvedValue(refreshResponse(status));
    const { result } = renderController();

    act(() => result.current.onCheckOrder(101));

    await waitFor(() => expect(calculateOrder).toHaveBeenCalledTimes(1));
    expect(vi.mocked(calculateOrder).mock.calls[0][0]).toBe(101);
  });

  it.each(['completed', 'failed'])('leaves a %s order alone', async (status) => {
    vi.mocked(checkOrder).mockResolvedValue(refreshResponse(status));
    const { result } = renderController();

    act(() => result.current.onCheckOrder(101));

    await waitFor(() => expect(checkOrder).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(calculateOrder).not.toHaveBeenCalled();
  });

  it('does not recalculate when the refresh failed', async () => {
    vi.mocked(checkOrder).mockResolvedValue({
      ...refreshResponse('incomplete'),
      success: false,
      error: 'nope',
    });
    const { result } = renderController();

    act(() => result.current.onCheckOrder(101));

    await waitFor(() => expect(checkOrder).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(calculateOrder).not.toHaveBeenCalled();
  });

  it.each([
    [0, 'Balances and prices refreshed'],
    [1, 'Balances refreshed, 1 price changed'],
    [3, 'Balances refreshed, 3 prices changed'],
  ])('reports %i changed prices', async (pricesUpdated, message) => {
    vi.mocked(checkOrder).mockResolvedValue({
      ...refreshResponse('pending'),
      prices_updated: pricesUpdated,
    });
    const { result } = renderController();

    act(() => result.current.onCheckOrder(101));

    await waitFor(() => expect(result.current.toast?.message).toBe(message));
  });
});
