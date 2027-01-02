import type {
  SubscriptionActiveFilter,
  SubscriptionDownloadedFilter,
  SubscriptionInfo,
} from '../../../api/types/subscriptions';

export const SUBSCRIPTION_SORT_OPTIONS = [
  { value: 'id', label: 'ID' },
  { value: 'created_at', label: 'Created' },
  { value: 'expires_at', label: 'Expires At' },
  { value: 'username', label: 'Name' },
  { value: 'price', label: 'Price' },
  { value: 'post_count', label: 'Post Count' },
];

export { formatCompactNumber as formatNumber, formatPrice } from '../../../shared/lib/format';

export function getSubscriptionKey(sub: SubscriptionInfo) {
  return `${sub.site}-${sub.id}`;
}

/** Reads the active filter, falling back to the older active_only boolean. */
export function parseSubscriptionActiveFilter(
  value: unknown,
  legacyActiveOnly?: unknown,
): SubscriptionActiveFilter {
  if (value === 'include' || value === 'exclude' || value === 'none') return value;
  if (legacyActiveOnly === true || legacyActiveOnly === 'true' || legacyActiveOnly === '1') {
    return 'include';
  }
  return 'none';
}

export function parseSubscriptionDownloadedFilter(value: unknown): SubscriptionDownloadedFilter {
  if (value === 'include' || value === 'exclude' || value === 'none') return value;
  return 'none';
}
