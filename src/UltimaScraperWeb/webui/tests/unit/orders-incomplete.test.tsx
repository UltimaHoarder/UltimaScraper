import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { CalculateOrderResponse, OrderItemInfo, OrderSummary } from '../../src/api/types/orders';
import { OrdersTable } from '../../src/features/orders/components/OrdersTable';
import { renderWithProviders } from './testUtils';

describe('OrdersTable - Incomplete Orders', () => {
  const baseOrder: OrderSummary = {
    id: 101,
    status: 'incomplete',
    item_count: 2,
    total_price: 30,
    spent_price: 10,
    remaining_price: 20,
    created_at: '2026-11-07T00:00:00Z',
    updated_at: null,
  };

  const items: OrderItemInfo[] = [
    {
      id: 1,
      user_id: 201,
      username: 'user_one',
      price: 10,
      status: 'completed',
      error_message: null,
      spender_user_id: 999,
      spender_username: 'spender1',
    },
    {
      id: 2,
      user_id: 202,
      username: 'user_two',
      price: 20,
      status: 'failed',
      error_message: 'Insufficient balance',
      spender_user_id: null,
      spender_username: null,
    },
  ];

  const defaultProps = {
    calcData: null,
    calculatePending: false,
    checkPending: false,
    createPending: false,
    deleteAllPending: false,
    deleteItemPending: false,
    deleteOrderPending: false,
    executePending: false,
    assignPending: false,
    displayItems: items,
    filteredOrders: [baseOrder],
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
    moveTargets: [],
    onFormPriceChange: vi.fn(),
    onFormSiteChange: vi.fn(),
    onFormUserIdChange: vi.fn(),
    onFormUsernameChange: vi.fn(),
    onSelectOrder: vi.fn(),
    onToggleAddForm: vi.fn(),
    selectedOrder: null,
    selectedOrderId: null,
    showAddForm: false,
    spenders: [],
  };

  it('shows only the total in the table row when order is incomplete', () => {
    renderWithProviders(<OrdersTable {...defaultProps} />);

    expect(screen.getByText('$30.00')).toBeInTheDocument();
    expect(screen.queryByText(/To spend:/)).not.toBeInTheDocument();
  });

  it('shows the breakdown once, without a banner, when order is expanded', () => {
    renderWithProviders(
      <OrdersTable
        {...defaultProps}
        selectedOrderId={101}
        selectedOrder={baseOrder}
      />
    );

    expect(screen.queryByText(/Need to spend/)).not.toBeInTheDocument();
    expect(screen.queryByText('Already Spent')).not.toBeInTheDocument();
    expect(screen.getAllByText('$20.00', { selector: 'strong' })).toHaveLength(1);

    // Header chips
    expect(screen.getByText('Spent: $10.00')).toBeInTheDocument();
    expect(screen.getByText('To Spend: $20.00')).toBeInTheDocument();

    // Items table tfoot
    expect(screen.getByText('Summary')).toBeInTheDocument();
    expect(screen.getByText(/Spent:/, { selector: '.items-table-summary-breakdown span' })).toBeInTheDocument();
    expect(screen.getByText(/To spend:/, { selector: '.summary-remaining' })).toBeInTheDocument();
  });

  it('displays shortfall and partial buy note when calculation covers less than remaining price', () => {
    const calcData: CalculateOrderResponse = {
      order: baseOrder,
      items,
      spenders: [
        {
          auth_id: 888,
          username: 'wallet1',
          spender_type: 'paid',
          balance: 15,
          assigned_count: 0,
          assigned_cost: 0,
        },
      ],
      total_cost: 0,
      unassigned_count: 1,
      shortfall: 5,
      success: true,
      error: null,
    };

    renderWithProviders(
      <OrdersTable
        {...defaultProps}
        selectedOrderId={101}
        selectedOrder={baseOrder}
        calcData={calcData}
        spenders={calcData.spenders}
      />
    );

    expect(screen.getByText(/1 unassigned \(\$5\.00 short\)/)).toBeInTheDocument();
    expect(screen.getByText(/Shortfall:/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh Prices & Balances' })).toBeInTheDocument();
  });

  it('displays partial buy note under buy button when total_cost is greater than 0 but less than remaining', () => {
    const calcData: CalculateOrderResponse = {
      order: baseOrder,
      items,
      spenders: [
        {
          auth_id: 888,
          username: 'wallet1',
          spender_type: 'paid',
          balance: 15,
          assigned_count: 1,
          assigned_cost: 10,
        },
      ],
      total_cost: 10,
      unassigned_count: 1,
      shortfall: 10,
      success: true,
      error: null,
    };

    renderWithProviders(
      <OrdersTable
        {...defaultProps}
        selectedOrderId={101}
        selectedOrder={baseOrder}
        calcData={calcData}
        spenders={calcData.spenders}
      />
    );

    expect(screen.getByText('Partial buy: $10.00 of $20.00 remaining')).toBeInTheDocument();
  });
});

