import { Fragment, type FormEvent } from 'react';

import type {
  AssignSpenderRequest,
  CalculateOrderResponse,
  OrderItemInfo,
  OrderSummary,
  SpenderAssignment,
} from '../../../api/types/orders';
import {
  formatDate,
  formatPrice,
  formatSizeEstimate,
  sizeEstimateHint,
} from '../lib/ordersUtils';
import { appUrl } from '../../../api/http';

interface OrdersTableProps {
  calcData: CalculateOrderResponse | null;
  calculatePending: boolean;
  checkPending: boolean;
  createPending: boolean;
  deleteAllPending: boolean;
  deleteItemPending: boolean;
  deleteOrderPending: boolean;
  executePending: boolean;
  assignPending: boolean;
  displayItems: OrderItemInfo[];
  filteredOrders: OrderSummary[];
  formPrice: string;
  formSite: string;
  formUserId: string;
  formUsername: string;
  onAddUser: (event: FormEvent<HTMLFormElement>) => void;
  onAssignSpender: (performerId: number, request: AssignSpenderRequest) => void;
  onCalculateOrder: (orderId: number, silent?: boolean) => void;
  onCheckOrder: (orderId: number) => void;
  onDeleteAllUsers: (order: OrderSummary) => void;
  onDeleteItem: (item: OrderItemInfo) => void;
  onDeleteOrder: (order: OrderSummary) => void;
  onExecuteOrder: (orderId: number) => void;
  /** A null order moves the item into a new order. */
  onMoveItem: (item: OrderItemInfo, targetOrderId: number | null) => void;
  movePending: boolean;
  moveTargets: OrderSummary[];
  onFormPriceChange: (value: string) => void;
  onFormSiteChange: (value: string) => void;
  onFormUserIdChange: (value: string) => void;
  onFormUsernameChange: (value: string) => void;
  onSelectOrder: (orderId: number | null) => void;
  onToggleAddForm: () => void;
  selectedOrder: OrderSummary | null;
  selectedOrderId: number | null;
  showAddForm: boolean;
  spenders: SpenderAssignment[];
}

export function OrdersTable({
  calcData,
  calculatePending,
  checkPending,
  createPending,
  deleteAllPending,
  deleteItemPending,
  deleteOrderPending,
  executePending,
  assignPending,
  displayItems,
  filteredOrders,
  formPrice,
  formSite,
  formUserId,
  formUsername,
  onAddUser,
  onAssignSpender,
  onCalculateOrder,
  onCheckOrder,
  onDeleteAllUsers,
  onDeleteItem,
  onDeleteOrder,
  onExecuteOrder,
  onMoveItem,
  movePending,
  moveTargets,
  onFormPriceChange,
  onFormSiteChange,
  onFormUserIdChange,
  onFormUsernameChange,
  onSelectOrder,
  onToggleAddForm,
  selectedOrder,
  selectedOrderId,
  showAddForm,
  spenders,
}: OrdersTableProps) {
  return (
    <div className="orders-table-wrap">
      <table className="orders-table">
        <thead>
          <tr>
            <th>ID</th>
            <th>Status</th>
            <th>Users</th>
            <th>Total</th>
            <th>Est. size</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          {filteredOrders.map((order) => {
            const isExpanded = selectedOrderId === order.id;
            const isCurrentOrder = selectedOrder?.id === order.id;
            const orderItems = isCurrentOrder ? displayItems : [];
            const orderSpenders = isCurrentOrder ? spenders : [];
            const orderCanBuy = isCurrentOrder
              ? selectedOrder?.status === 'pending' || selectedOrder?.status === 'incomplete'
              : false;

            const completedItems = orderItems.filter((item) => item.status === 'completed');
            const remainingItems = orderItems.filter((item) => item.status !== 'completed');

            const itemSpentPrice = completedItems.reduce(
              (sum, item) => sum + (typeof item.price === 'number' ? item.price : 0),
              0,
            );
            const itemRemainingPrice = remainingItems.reduce(
              (sum, item) => sum + (typeof item.price === 'number' ? item.price : 0),
              0,
            );

            const spentPrice =
              isCurrentOrder && orderItems.length > 0
                ? itemSpentPrice
                : (order.spent_price ?? null);

            const remainingPrice =
              isCurrentOrder && orderItems.length > 0
                ? itemRemainingPrice
                : (order.remaining_price ?? null);

            const hasCalculatedSpenders = isCurrentOrder && calcData !== null;
            const hasAvailableSpenders =
              hasCalculatedSpenders &&
              calcData !== null &&
              remainingItems.length > calcData.unassigned_count;
            const buyDisabledReason = calculatePending
              ? 'Calculating spender availability'
              : !hasCalculatedSpenders
                ? 'Calculate spender availability before buying'
                : !hasAvailableSpenders
                  ? remainingPrice !== null
                    ? `No available spenders to cover remaining ${formatPrice(remainingPrice)}`
                    : 'No available spenders for this order'
                  : undefined;

            return (
              <Fragment key={order.id}>
                <tr
                  className={`orders-row ${isExpanded ? 'expanded' : ''}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectOrder(isExpanded ? null : order.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onSelectOrder(isExpanded ? null : order.id);
                    }
                  }}
                >
                  <td data-label="Order">#{order.id}</td>
                  <td data-label="Status">
                    <span className={`status-pill status-${order.status}`}>{order.status}</span>
                  </td>
                  <td data-label="Users">{order.item_count}</td>
                  <td data-label="Total">{formatPrice(order.total_price)}</td>
                  <td data-label="Est. size" title={sizeEstimateHint(order.size_status)}>
                    {formatSizeEstimate(order.estimated_size, order.size_status)}
                  </td>
                  <td data-label="Created">{formatDate(order.created_at)}</td>
                </tr>

                {isExpanded && (
                  <tr className="orders-expanded-row">
                    <td colSpan={6}>
                      <div className="orders-expanded-content">
                        <div className="main-header">
                          <div className="main-header-left">
                            <h3>Order #{order.id}</h3>
                            <span className={`status-pill status-${order.status}`}>
                              {order.status}
                            </span>
                            {order.status === 'incomplete' ? (
                              <>
                                {spentPrice !== null && (
                                  <span className="header-chip neutral" title="Amount already completed">
                                    Spent: {formatPrice(spentPrice)}
                                  </span>
                                )}
                                {remainingPrice !== null && (
                                  <span className="header-chip highlight" title="Amount remaining to spend to fulfill this incomplete order">
                                    To Spend: {formatPrice(remainingPrice)}
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="header-chip neutral">
                                Total: {formatPrice(order.total_price)}
                              </span>
                            )}
                            {calcData && (
                              <span className="header-chip accent" title="Amount ready to be purchased with currently assigned spenders">
                                Ready: {formatPrice(calcData.total_cost)}
                              </span>
                            )}
                            {calcData && calcData.unassigned_count > 0 && (
                              <span className="header-chip warn" title="Items unassigned due to insufficient spender balance">
                                {calcData.unassigned_count} unassigned{calcData.shortfall > 0 && ` (${formatPrice(calcData.shortfall)} short)`}
                              </span>
                            )}
                          </div>
                          <div className="main-header-right">
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={onToggleAddForm}
                            >
                              {showAddForm ? 'Cancel' : '+ Add User'}
                            </button>
                          </div>
                        </div>

                        {showAddForm && (
                          <form className="add-user-form" onSubmit={onAddUser}>
                            <select
                              value={formSite}
                              onChange={(event) => onFormSiteChange(event.target.value)}
                            >
                              <option value="onlyfans">OnlyFans</option>
                              <option value="fansly">Fansly</option>
                            </select>
                            <input
                              type="text"
                              placeholder="Username"
                              value={formUsername}
                              onChange={(event) => onFormUsernameChange(event.target.value)}
                            />
                            <input
                              type="text"
                              placeholder="User ID"
                              value={formUserId}
                              onChange={(event) => onFormUserIdChange(event.target.value)}
                            />
                            <input
                              type="text"
                              placeholder="Price"
                              value={formPrice}
                              onChange={(event) => onFormPriceChange(event.target.value)}
                            />
                            <button
                              type="submit"
                              className="btn btn-primary btn-sm"
                              disabled={createPending}
                            >
                              {createPending ? 'Adding…' : 'Add'}
                            </button>
                          </form>
                        )}

                        {orderSpenders.length > 0 && (
                          <div className="spenders-panel">
                            <h3>Spenders</h3>
                            <div className="spenders-grid">
                              {orderSpenders.map((spender) => (
                                <div key={spender.auth_id} className="spender-card">
                                  <div className="spender-name">
                                    @{spender.username || spender.auth_id}
                                    <span
                                      className={`spender-type-badge type-${spender.spender_type}`}
                                    >
                                      {spender.spender_type}
                                    </span>
                                  </div>
                                  <div className="spender-stats">
                                    <span>Balance: {formatPrice(spender.balance)}</span>
                                    <span>{spender.assigned_count} {spender.assigned_count === 1 ? 'item' : 'items'}</span>
                                    <span>Cost: {formatPrice(spender.assigned_cost)}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="items-section">
                          <table className="items-table">
                            <thead>
                              <tr>
                                <th>User</th>
                                <th>User ID</th>
                                <th>Price</th>
                                <th>Est. size</th>
                                <th>Status</th>
                                {calcData && <th>Spender</th>}
                                <th>Error</th>
                                <th></th>
                              </tr>
                            </thead>
                            <tbody>
                              {orderItems.length === 0 && (
                                <tr>
                                  <td colSpan={calcData ? 8 : 7} className="table-empty">
                                    No users in this order
                                  </td>
                                </tr>
                              )}
                              {orderItems.map((item) => (
                                <tr
                                  key={item.id}
                                  className={
                                    !item.spender_user_id && calcData ? 'row-unassigned' : ''
                                  }
                                >
                                  <td className="cell-user" data-label="User">
                                    <a
                                      href={appUrl(`/users/${item.user_id}`)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="user-link"
                                    >
                                      @{item.username || item.user_id}
                                    </a>
                                  </td>
                                  <td data-label="User ID">{item.user_id}</td>
                                  <td data-label="Price">{formatPrice(item.price)}</td>
                                  <td data-label="Est. size" title={sizeEstimateHint(item.size_status)}>
                                    {formatSizeEstimate(item.estimated_size, item.size_status)}
                                  </td>
                                  <td data-label="Status">
                                    <span className={`status-pill status-${item.status}`}>
                                      {item.status}
                                    </span>
                                  </td>
                                  {calcData && (
                                    <td data-label="Spender">
                                      <select
                                        className="spender-select"
                                        value={item.spender_user_id ?? ''}
                                        disabled={item.status === 'completed' || assignPending}
                                        onChange={(event) => {
                                          const value = event.target.value;
                                          onAssignSpender(item.id, {
                                            spender_user_id:
                                              value === '' ? null : Number(value),
                                          });
                                        }}
                                      >
                                        <option value="">unassigned</option>
                                        {orderSpenders.map((spender) => (
                                          <option
                                            key={spender.auth_id}
                                            value={spender.auth_id}
                                          >
                                            @{spender.username || spender.auth_id}
                                          </option>
                                        ))}
                                      </select>
                                    </td>
                                  )}
                                  <td className="cell-error" data-label="Error">
                                    {item.error_message || '—'}
                                  </td>
                                  <td className="cell-actions" data-label="Actions">
                                    {item.status !== 'completed' &&
                                      item.status !== 'processing' && (
                                        <select
                                          className="move-select"
                                          aria-label={`Move @${item.username || item.user_id} to another order`}
                                          value=""
                                          disabled={movePending}
                                          onChange={(event) => {
                                            const value = event.target.value;
                                            if (value === 'new') {
                                              onMoveItem(item, null);
                                            } else if (value) {
                                              onMoveItem(item, Number(value));
                                            }
                                          }}
                                        >
                                          <option value="">Move to…</option>
                                          <option value="new">New order</option>
                                          {moveTargets.map((target) => (
                                            <option key={target.id} value={target.id}>
                                              #{target.id} ({target.status})
                                            </option>
                                          ))}
                                        </select>
                                      )}
                                    {item.status !== 'completed' && (
                                      <button
                                        type="button"
                                        className="btn-icon btn-danger-icon"
                                        title="Remove user"
                                        onClick={() => onDeleteItem(item)}
                                        disabled={deleteItemPending}
                                      >
                                        ×
                                      </button>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                            {orderItems.length > 0 && (
                              <tfoot>
                                <tr className="items-table-summary-row">
                                  <td colSpan={2} className="summary-title">Summary</td>
                                  <td data-label="Total Price" className="summary-price">
                                    {formatPrice(order.total_price)}
                                  </td>
                                  <td
                                    data-label="Est. size"
                                    className="summary-price"
                                    title={sizeEstimateHint(order.size_status)}
                                  >
                                    {formatSizeEstimate(order.estimated_size, order.size_status)}
                                  </td>
                                  <td colSpan={calcData ? 4 : 3} className="summary-details">
                                    {order.status === 'incomplete' ? (
                                      <div className="items-table-summary-breakdown">
                                        <span>
                                          Spent: <strong>{formatPrice(spentPrice)}</strong> ({completedItems.length})
                                        </span>
                                        <span className="summary-sep">•</span>
                                        <span className="summary-remaining">
                                          To spend: <strong>{formatPrice(remainingPrice)}</strong> ({remainingItems.length})
                                        </span>
                                        {calcData && calcData.shortfall > 0 && (
                                          <>
                                            <span className="summary-sep">•</span>
                                            <span className="summary-shortfall">
                                              Shortfall: <strong>{formatPrice(calcData.shortfall)}</strong> ({calcData.unassigned_count} unassigned)
                                            </span>
                                          </>
                                        )}
                                      </div>
                                    ) : (
                                      <span>{orderItems.length} {orderItems.length === 1 ? 'user' : 'users'}</span>
                                    )}
                                  </td>
                                </tr>
                              </tfoot>
                            )}
                          </table>
                        </div>

                        <div className="action-bar">
                          <div className="action-bar-left">
                            <button
                              type="button"
                              className="btn btn-secondary"
                              onClick={() => onCheckOrder(order.id)}
                              disabled={checkPending}
                            >
                              {checkPending ? 'Refreshing…' : 'Refresh Prices & Balances'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() => onCalculateOrder(order.id)}
                              disabled={calculatePending || !orderCanBuy}
                            >
                              {calculatePending ? 'Calculating…' : 'Calculate'}
                            </button>
                          </div>

                          <div className="action-bar-center">
                            {orderCanBuy && (
                              <div className="buy-button-wrapper">
                                <button
                                  type="button"
                                  className="btn btn-buy"
                                  title={buyDisabledReason}
                                  onClick={() => onExecuteOrder(order.id)}
                                  disabled={
                                    executePending ||
                                    calculatePending ||
                                    !hasCalculatedSpenders ||
                                    !hasAvailableSpenders
                                  }
                                >
                                  {executePending
                                    ? 'Buying…'
                                    : `Buy Order${calcData ? ` — ${formatPrice(calcData.total_cost)}` : ''}`}
                                </button>
                                {order.status === 'incomplete' &&
                                  calcData &&
                                  remainingPrice !== null &&
                                  calcData.total_cost < remainingPrice &&
                                  calcData.total_cost > 0 && (
                                    <span className="buy-partial-note">
                                      Partial buy: {formatPrice(calcData.total_cost)} of {formatPrice(remainingPrice)} remaining
                                    </span>
                                  )}
                              </div>
                            )}
                          </div>

                          <div className="action-bar-right">
                            <button
                              type="button"
                              className="btn btn-danger-outline"
                              onClick={() => onDeleteAllUsers(order)}
                              disabled={deleteAllPending}
                            >
                              Clear Users
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-outline"
                              onClick={() => onDeleteOrder(order)}
                              disabled={deleteOrderPending}
                            >
                              Delete Order
                            </button>
                          </div>
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
