import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  calculateOrder,
  getOrder,
  listOrders,
  moveOrderedPerformer,
} from '../../src/api/orders';
import type { OrderItemInfo, OrderSummary } from '../../src/api/types/orders';
import { OrdersTable } from '../../src/features/orders/components/OrdersTable';
import { useOrdersPageController } from '../../src/features/orders/hooks/useOrdersPageController';
import { renderWithProviders } from './testUtils';

vi.mock('../../src/api/orders');

function order(id: number, status: string, overrides: Partial<OrderSummary> = {}): OrderSummary {
  return {
    id,
    status,
    site_id: 3,
    order_type: 'subscription',
    total_price: 10,
    created_at: '2026-11-10T00:00:00Z',
    updated_at: null,
    item_count: 1,
    ...overrides,
  };
}

function item(id: number, status: string): OrderItemInfo {
  return {
    id,
    user_id: 200 + id,
    username: `user_${id}`,
    price: 10,
    status,
    spender_user_id: null,
    spender_username: null,
    error_message: null,
  };
}

const orders = [
  order(101, 'pending'),
  order(102, 'incomplete'),
  order(103, 'completed'),
  order(104, 'pending', { site_id: 4 }),
  order(105, 'pending', { order_type: 'ppv' }),
];

function renderController() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/orders?order_id=101']}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  return renderHook(() => useOrdersPageController(), { wrapper });
}

describe('Moving order items', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listOrders).mockResolvedValue({ success: true, orders, total: orders.length });
    vi.mocked(getOrder).mockResolvedValue({
      success: true,
      order: orders[0],
      items: [item(1, 'pending')],
    });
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

  it('offers only other pending or incomplete orders of the same site and type', async () => {
    const { result } = renderController();

    await waitFor(() => expect(result.current.moveTargets.map((target) => target.id)).toEqual([102]));
  });

  it('moves the item to the chosen order', async () => {
    vi.mocked(moveOrderedPerformer).mockResolvedValue({
      success: true,
      order: orders[0],
      items: [],
    });
    const { result } = renderController();
    await waitFor(() => expect(result.current.moveTargets).toHaveLength(1));

    act(() => result.current.onMoveItem(item(1, 'pending'), 102));

    await waitFor(() => expect(moveOrderedPerformer).toHaveBeenCalledTimes(1));
    expect(vi.mocked(moveOrderedPerformer).mock.calls[0]).toEqual([1, { order_id: 102 }]);
    await waitFor(() => expect(result.current.toast?.message).toBe('Moved @user_1 to order #102'));
  });

  it('names the new order it created', async () => {
    vi.mocked(moveOrderedPerformer).mockResolvedValue({
      success: true,
      order: orders[0],
      items: [],
      target_order_id: 130,
    });
    const { result } = renderController();
    await waitFor(() => expect(result.current.moveTargets).toHaveLength(1));

    act(() => result.current.onMoveItem(item(1, 'pending'), null));

    await waitFor(() => expect(moveOrderedPerformer).toHaveBeenCalledTimes(1));
    expect(vi.mocked(moveOrderedPerformer).mock.calls[0]).toEqual([1, { order_id: null }]);
    await waitFor(() =>
      expect(result.current.toast?.message).toBe('Moved @user_1 to new order #130'),
    );
  });
});

describe('OrdersTable move picker', () => {
  const props = {
    calcData: null,
    calculatePending: false,
    checkPending: false,
    createPending: false,
    deleteAllPending: false,
    deleteItemPending: false,
    deleteOrderPending: false,
    executePending: false,
    assignPending: false,
    displayItems: [item(1, 'pending'), item(2, 'failed'), item(3, 'completed')],
    filteredOrders: [orders[0]],
    formPrice: '',
    formSite: 'onlyfans',
    formUserId: '',
    formUsername: '',
    onAddUser: vi.fn(),
    onAssignSpender: vi.fn(),
    onCalculateOrder: vi.fn(),
    onCheckOrder: vi.fn(),
    onDeleteAllUsers: vi.fn(),
    onDeleteItem: vi.fn(),
    onDeleteOrder: vi.fn(),
    onExecuteOrder: vi.fn(),
    onMoveItem: vi.fn(),
    movePending: false,
    moveTargets: [orders[1]],
    onFormPriceChange: vi.fn(),
    onFormSiteChange: vi.fn(),
    onFormUserIdChange: vi.fn(),
    onFormUsernameChange: vi.fn(),
    onSelectOrder: vi.fn(),
    onToggleAddForm: vi.fn(),
    selectedOrder: orders[0],
    selectedOrderId: 101,
    showAddForm: false,
    spenders: [],
  };

  it('shows a picker on items that have not been bought', () => {
    renderWithProviders(<OrdersTable {...props} />);

    expect(screen.getByLabelText('Move @user_1 to another order')).toBeInTheDocument();
    expect(screen.getByLabelText('Move @user_2 to another order')).toBeInTheDocument();
    expect(screen.queryByLabelText('Move @user_3 to another order')).not.toBeInTheDocument();
    expect(screen.getAllByRole('option', { name: '#102 (incomplete)' })).toHaveLength(2);
  });

  it('moves the item when an order is picked', () => {
    const onMoveItem = vi.fn();
    renderWithProviders(<OrdersTable {...props} onMoveItem={onMoveItem} />);

    fireEvent.change(screen.getByLabelText('Move @user_2 to another order'), {
      target: { value: '102' },
    });

    expect(onMoveItem).toHaveBeenCalledWith(props.displayItems[1], 102);
  });

  it('moves the item into a new order', () => {
    const onMoveItem = vi.fn();
    renderWithProviders(<OrdersTable {...props} onMoveItem={onMoveItem} />);

    fireEvent.change(screen.getByLabelText('Move @user_1 to another order'), {
      target: { value: 'new' },
    });

    expect(onMoveItem).toHaveBeenCalledWith(props.displayItems[0], null);
  });

  it('offers a new order when no other order can take the item', () => {
    renderWithProviders(<OrdersTable {...props} moveTargets={[]} />);

    const picker = screen.getByLabelText('Move @user_1 to another order');
    expect(
      Array.from((picker as HTMLSelectElement).options).map((option) => option.text),
    ).toEqual(['Move to…', 'New order']);
  });
});
