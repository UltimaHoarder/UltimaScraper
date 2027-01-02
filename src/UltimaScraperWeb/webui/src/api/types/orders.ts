export interface OrderedPerformerInfo {
  id: number;
  order_id: number;
  site: string;
  user_id: number;
  username: string | null;
  price: number | null;
  status: string;
  spender_user_id: number | null;
  error_message: string | null;
  created_at: string;
  updated_at: string | null;
}

/**
 * known: the archive has a size for every media item. partial: some bytes are
 * site averages, or some media has no size. unknown: no sizes yet.
 */
export type OrderSizeStatus = 'known' | 'partial' | 'unknown';

export interface OrderSizeEstimate {
  /** Bytes the items would download, from sizes the archive knows. */
  estimated_size?: number | null;
  /** Null or absent: this response wasn't estimated. */
  size_status?: OrderSizeStatus | null;
}

export interface OrderSummary extends OrderSizeEstimate {
  id: number;
  status: string;
  site_id?: number | null;
  order_type?: string | null;
  total_price: number | null;
  created_at: string;
  updated_at: string | null;
  item_count: number;
  remaining_price?: number | null;
  spent_price?: number | null;
}

export interface OrderItemInfo extends OrderSizeEstimate {
  id: number;
  user_id: number;
  username: string | null;
  price: number | null;
  status: string;
  spender_user_id: number | null;
  spender_username: string | null;
  error_message: string | null;
}

export interface OrderListResponse {
  success: boolean;
  orders: OrderSummary[];
  total: number;
  error?: string | null;
}

export interface OrderDetailResponse {
  success: boolean;
  order: OrderSummary | null;
  items: OrderItemInfo[];
  error?: string | null;
}

export interface CheckOrderResponse extends OrderDetailResponse {
  /** How many items not yet bought now have a different price. */
  prices_updated?: number;
}

export interface MoveOrderItemResponse extends OrderDetailResponse {
  target_order_id?: number | null;
}

export interface SpenderAssignment {
  auth_id: number;
  username: string | null;
  spender_type: string;
  balance: number;
  assigned_count: number;
  assigned_cost: number;
}

export interface CalculateOrderResponse {
  success: boolean;
  order: OrderSummary | null;
  items: OrderItemInfo[];
  spenders: SpenderAssignment[];
  unassigned_count: number;
  total_cost: number;
  shortfall: number;
  error?: string | null;
}

export interface OrderedPerformerActionResponse {
  success: boolean;
  item?: OrderedPerformerInfo | null;
  error?: string | null;
}

export interface AssignSpenderRequest {
  spender_user_id: number | null;
}

export interface MoveOrderItemRequest {
  /** Null moves the item into a new order. */
  order_id: number | null;
}

export interface OrderedPerformerCreateRequest {
  site: string;
  user_id?: number | null;
  username?: string | null;
  price?: number | null;
  post_id?: number | null;
  content_type?: string | null;
  auto_execute?: boolean;
}

export interface OrderedPerformerCreateResponse {
  success: boolean;
  order_id?: number | null;
  ordered_performer_id?: number | null;
  site?: string | null;
  user_id?: number | null;
  username?: string | null;
  price?: number | null;
  spender_user_id?: number | null;
  status?: string | null;
  error?: string | null;
  message?: string | null;
}

export interface ListOrdersParams {
  status?: string;
  limit?: number;
  offset?: number;
}
