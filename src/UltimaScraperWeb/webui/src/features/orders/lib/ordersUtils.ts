import type {
  OrderItemInfo,
  OrderSizeEstimate,
  OrderSizeStatus,
} from '../../../api/types/orders';
import { formatBytes, formatPrice as formatUsd } from '../../../shared/lib/format';

export const ORDERS_LIVE_REFRESH_MS = 5000;

export const statusOrder: Record<string, number> = {
  running: 0,
  pending: 1,
  incomplete: 2,
  completed: 3,
  failed: 4,
};

export function formatPrice(price: number | null) {
  if (price === null || Number.isNaN(price)) {
    return '—';
  }
  return formatUsd(price);
}

export function formatDate(value: string | null) {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day} ${hour}:${minute}`;
}

export interface CombinedSizeEstimate {
  size: number;
  status: OrderSizeStatus;
}

/** The estimate for several orders or items together, as the backend sums them. */
export function combineSizeEstimates(
  entries: readonly OrderSizeEstimate[],
): CombinedSizeEstimate {
  const statuses = new Set<OrderSizeStatus>();
  let size = 0;
  for (const entry of entries) {
    // Not estimated counts as unknown.
    statuses.add(entry.size_status ?? 'unknown');
    size += entry.estimated_size ?? 0;
  }
  if (statuses.size === 0 || (statuses.size === 1 && statuses.has('known'))) {
    return { size, status: 'known' };
  }
  if (statuses.size === 1 && statuses.has('unknown')) {
    return { size: 0, status: 'unknown' };
  }
  return { size, status: 'partial' };
}

export function formatSizeEstimate(
  size: number | null | undefined,
  status: OrderSizeStatus | null | undefined,
): string {
  if (!status) {
    return '—';
  }
  if (status === 'unknown') {
    return 'Unknown';
  }
  const bytes = formatBytes(size ?? 0);
  return status === 'partial' ? `~${bytes}` : bytes;
}

export function sizeEstimateHint(status: OrderSizeStatus | null | undefined): string {
  switch (status) {
    case 'known':
      return 'From the media sizes in the archive';
    case 'partial':
      return 'Partly known: archive media sizes, plus site averages for media without a size';
    case 'unknown':
      return 'Unknown: the archive has no media sizes for this yet';
    default:
      return 'Not estimated yet';
  }
}

/**
 * Items with their size estimates. Only the order detail response carries
 * them, so items from elsewhere (a spender calculation) take theirs from it.
 */
export function withSizeEstimates(
  items: readonly OrderItemInfo[],
  sizedItems: readonly OrderItemInfo[] | undefined,
): OrderItemInfo[] {
  const sizes = new Map((sizedItems ?? []).map((item) => [item.id, item]));
  return items.map((item) => {
    const sized = sizes.get(item.id);
    if (item.size_status || !sized?.size_status) {
      return item;
    }
    return { ...item, estimated_size: sized.estimated_size, size_status: sized.size_status };
  });
}
