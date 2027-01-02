import type { ChatFilterState, ChatListFilters } from '../../../api/types/chats';

/** Chats fetched per page as the list scrolls. */
export const CHAT_PAGE_SIZE = 50;

export type ChatFilterKey = 'downloaded' | 'subscribed';
export type ChatFilterChoice = ChatFilterState | 'none';

export const CHAT_FILTER_OPTIONS: ReadonlyArray<{ key: ChatFilterKey; label: string; title: string }> = [
  {
    key: 'downloaded',
    label: 'Downloaded',
    title: "All of the chat's message media is downloaded",
  },
  {
    key: 'subscribed',
    label: 'Subscribed',
    title: "The chat's auth has an active subscription to this user",
  },
];

/** The filter button's filters, as kept in the URL. */
export interface ChatFilterValues {
  downloaded: ChatFilterChoice;
  subscribed: ChatFilterChoice;
  /** Kept as typed, so a half-typed price stays in the draft. */
  minPrice: string;
  maxPrice: string;
}

export const EMPTY_CHAT_FILTERS: ChatFilterValues = {
  downloaded: 'none',
  subscribed: 'none',
  minPrice: '',
  maxPrice: '',
};

const URL_KEYS = {
  downloaded: 'downloaded',
  subscribed: 'subscribed',
  minPrice: 'min_price',
  maxPrice: 'max_price',
} as const;

function readChoice(value: string | null): ChatFilterChoice {
  return value === 'include' || value === 'exclude' ? value : 'none';
}

function readPrice(value: string | null): string {
  if (value === null || value.trim() === '') return '';
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? value.trim() : '';
}

export function chatFiltersFromParams(params: URLSearchParams): ChatFilterValues {
  return {
    downloaded: readChoice(params.get(URL_KEYS.downloaded)),
    subscribed: readChoice(params.get(URL_KEYS.subscribed)),
    minPrice: readPrice(params.get(URL_KEYS.minPrice)),
    maxPrice: readPrice(params.get(URL_KEYS.maxPrice)),
  };
}

/** Writes *filters* into *params*, dropping the ones that are off. */
export function writeChatFiltersToParams(params: URLSearchParams, filters: ChatFilterValues): void {
  const entries: Array<[string, string]> = [
    [URL_KEYS.downloaded, filters.downloaded === 'none' ? '' : filters.downloaded],
    [URL_KEYS.subscribed, filters.subscribed === 'none' ? '' : filters.subscribed],
    [URL_KEYS.minPrice, readPrice(filters.minPrice)],
    [URL_KEYS.maxPrice, readPrice(filters.maxPrice)],
  ];
  for (const [key, value] of entries) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
}

export function activeChatFilterCount(filters: ChatFilterValues): number {
  return (
    (filters.downloaded !== 'none' ? 1 : 0)
    + (filters.subscribed !== 'none' ? 1 : 0)
    + (readPrice(filters.minPrice) || readPrice(filters.maxPrice) ? 1 : 0)
  );
}

/** The request form of *filters*, without the ones that are off. */
export function chatFiltersToQuery(filters: ChatFilterValues): ChatListFilters {
  const query: ChatListFilters = {};
  if (filters.downloaded !== 'none') query.downloaded = filters.downloaded;
  if (filters.subscribed !== 'none') query.subscribed = filters.subscribed;
  const minPrice = readPrice(filters.minPrice);
  const maxPrice = readPrice(filters.maxPrice);
  if (minPrice) query.minPrice = Number(minPrice);
  if (maxPrice) query.maxPrice = Number(maxPrice);
  return query;
}
