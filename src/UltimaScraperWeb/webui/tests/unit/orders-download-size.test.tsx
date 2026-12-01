import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getOrder, listOrders } from '../../src/api/orders';
import type { OrderItemInfo, OrderSummary } from '../../src/api/types/orders';
import {
  combineSizeEstimates,
  formatSizeEstimate,
  withSizeEstimates,
} from '../../src/features/orders/lib/ordersUtils';
import { OrdersPage } from '../../src/themes/ultima-atlas/views/orders/OrdersPage';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/orders');

const GIB = 1024 ** 3;

function order(id: number, overrides: Partial<OrderSummary>): OrderSummary {
  return {
    id,
    status: 'pending',
    total_price: 10,
    created_at: '2026-11-30T00:00:00Z',
    updated_at: null,
    item_count: 1,
    ...overrides,
  };
}

describe('order size estimates', () => {
  it('combines estimates the way the backend does', () => {
    expect(combineSizeEstimates([])).toEqual({ size: 0, status: 'known' });
    expect(
      combineSizeEstimates([
        { estimated_size: 10, size_status: 'known' },
        { estimated_size: 5, size_status: 'known' },
      ]),
    ).toEqual({ size: 15, status: 'known' });
    expect(
      combineSizeEstimates([
        { estimated_size: 10, size_status: 'known' },
        { estimated_size: null, size_status: 'unknown' },
      ]),
    ).toEqual({ size: 10, status: 'partial' });
    // Not estimated counts as unknown.
    expect(combineSizeEstimates([{}, { size_status: 'unknown' }])).toEqual({
      size: 0,
      status: 'unknown',
    });
  });

  it('gives calculated items the sizes from the order detail', () => {
    const item = (id: number, extra: Partial<OrderItemInfo> = {}): OrderItemInfo => ({
      id,
      user_id: id,
      username: null,
      price: 1,
      status: 'pending',
      spender_user_id: null,
      spender_username: null,
      error_message: null,
      ...extra,
    });
    const calculated = [item(1, { spender_user_id: 9 }), item(2)];
    const detail = [item(1, { estimated_size: 50, size_status: 'known' })];

    const merged = withSizeEstimates(calculated, detail);

    expect(merged[0]).toMatchObject({ spender_user_id: 9, estimated_size: 50, size_status: 'known' });
    expect(merged[1].size_status).toBeUndefined();
    expect(withSizeEstimates(calculated, undefined)).toEqual(calculated);
  });

  it('marks partial and unknown sizes', () => {
    expect(formatSizeEstimate(2 * GIB, 'known')).toBe('2.0 GB');
    expect(formatSizeEstimate(2 * GIB, 'partial')).toBe('~2.0 GB');
    expect(formatSizeEstimate(null, 'unknown')).toBe('Unknown');
    expect(formatSizeEstimate(undefined, undefined)).toBe('—');
  });
});

describe('OrdersPage download size', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listOrders).mockResolvedValue({
      success: true,
      total: 2,
      orders: [
        order(101, { estimated_size: 3 * GIB, size_status: 'known' }),
        order(102, { estimated_size: GIB, size_status: 'partial' }),
      ],
    });
    vi.mocked(getOrder).mockResolvedValue({
      success: true,
      order: order(101, { estimated_size: 3 * GIB, size_status: 'known' }),
      items: [
        {
          id: 1,
          user_id: 201,
          username: 'sized_user',
          price: 10,
          status: 'pending',
          spender_user_id: null,
          spender_username: null,
          error_message: null,
          estimated_size: 3 * GIB,
          size_status: 'known',
        },
      ],
    });
  });

  function renderPage(route = '/orders') {
    return renderWithProviders(<OrdersPage />, { route });
  }

  it('shows the total estimated size of the visible orders', async () => {
    renderPage();

    await screen.findByText('#102');
    const total = screen.getByTestId('orders-total-download-size');
    expect(total).toHaveTextContent('~4.0 GB');
    expect(total).toHaveAttribute('title', expect.stringContaining('Partly known'));

    const row = screen.getByText('#102').closest('tr');
    expect(row).not.toBeNull();
    expect(within(row!).getByText('~1.0 GB')).toBeInTheDocument();
  });

  it('shows each item’s estimated size in an open order', async () => {
    renderPage('/orders?order_id=101');

    const user = await screen.findByText('@sized_user');
    const itemRow = user.closest('tr');
    expect(itemRow).not.toBeNull();
    expect(within(itemRow!).getByText('3.0 GB')).toBeInTheDocument();
  });
});
