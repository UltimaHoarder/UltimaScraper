import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAuthBalance, getAuthList } from '../../src/api/auths';
import { getChats } from '../../src/api/chats';
import type { ChatInfo, ChatListQuery } from '../../src/api/types/chats';
import {
  CHAT_PAGE_SIZE,
  activeChatFilterCount,
  chatFiltersFromParams,
  chatFiltersToQuery,
  writeChatFiltersToParams,
} from '../../src/features/chats/lib/chatFilters';
import { ChatsPage } from '../../src/themes/ultima-atlas/views/chats/ChatsPage';

vi.mock('../../src/api/auths', () => ({ getAuthBalance: vi.fn(), getAuthList: vi.fn() }));
vi.mock('../../src/api/chats', () => ({
  buyChatMessage: vi.fn(),
  getChatMessages: vi.fn(),
  getChats: vi.fn(),
  likeChatMessage: vi.fn(),
  sendChatMessage: vi.fn(),
}));
vi.mock('../../src/hooks/useWebSocket', () => ({ useWebSocket: () => ({}) }));

const AUTHS = [{ id: 1, user_id: 100, username: 'alpha' }];
const TOTAL = 120;

function chat(id: number): ChatInfo {
  return {
    id,
    auth_user_id: 100,
    user: { id, username: `creator${id}`, name: null, avatar_url: null },
    last_message_text: `hello from ${id}`,
    // Newest first, as the backend orders them.
    last_message_at: new Date(Date.UTC(2026, 10, 1) - id * 60_000).toISOString(),
    unread_count: 0,
    has_purchased_feed: false,
    pinned_count: 0,
  };
}

const ALL_CHATS = Array.from({ length: TOTAL }, (_, index) => chat(index + 1));

/** Captures the chat list's observer so a test can scroll to the end. */
const observers: Array<{ callback: IntersectionObserverCallback; target: Element | null }> = [];

class FakeIntersectionObserver {
  private entry: { callback: IntersectionObserverCallback; target: Element | null };

  constructor(callback: IntersectionObserverCallback) {
    this.entry = { callback, target: null };
    observers.push(this.entry);
  }

  observe(target: Element) {
    this.entry.target = target;
  }

  disconnect() {
    const index = observers.indexOf(this.entry);
    if (index >= 0) observers.splice(index, 1);
  }

  unobserve() {}
  takeRecords() {
    return [];
  }
}

function scrollToListEnd() {
  const sentinel = document.querySelector('.chat-list-sentinel');
  const observer = observers.find((entry) => entry.target === sentinel);
  if (!sentinel || !observer) throw new Error('No observed list sentinel');
  act(() => {
    observer.callback(
      [{ isIntersecting: true, target: sentinel } as unknown as IntersectionObserverEntry],
      observer as unknown as IntersectionObserver,
    );
  });
}

const seen = { location: '' };
function LocationProbe() {
  const current = useLocation();
  useEffect(() => {
    seen.location = `${current.pathname}${current.search}`;
  }, [current]);
  return null;
}

function renderPage(path = '/chats') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <ChatsPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const rows = () => Array.from(document.querySelectorAll('.chat-item')) as HTMLElement[];
const lastQuery = () => vi.mocked(getChats).mock.calls.at(-1)?.[2] as ChatListQuery;

describe('chat list paging', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    observers.length = 0;
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(getAuthList).mockResolvedValue({ auths: AUTHS } as unknown as Awaited<ReturnType<typeof getAuthList>>);
    vi.mocked(getAuthBalance).mockResolvedValue({ success: true, balance: 5 } as Awaited<ReturnType<typeof getAuthBalance>>);
    vi.mocked(getChats).mockImplementation(async (_site, _authId, query = {}) => {
      const offset = query.offset ?? 0;
      const limit = query.limit ?? 100;
      const chats = ALL_CHATS.slice(offset, offset + limit);
      const end = offset + chats.length;
      return {
        success: true,
        chats,
        total: TOTAL,
        has_more: end < TOTAL,
        next_offset: end < TOTAL ? end : null,
        source: 'db',
        syncing: false,
        error: null,
      };
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads the next page as the list scrolls to its end, until the last one', async () => {
    renderPage();

    await waitFor(() => expect(rows()).toHaveLength(CHAT_PAGE_SIZE));
    expect(lastQuery()).toMatchObject({ limit: CHAT_PAGE_SIZE, offset: 0 });
    expect(screen.getByText(`50 of ${TOTAL} chats`)).toBeInTheDocument();

    scrollToListEnd();
    await waitFor(() => expect(rows()).toHaveLength(100));
    expect(lastQuery()).toMatchObject({ offset: 50 });

    scrollToListEnd();
    await waitFor(() => expect(rows()).toHaveLength(TOTAL));
    expect(lastQuery()).toMatchObject({ offset: 100 });
    expect(rows().at(-1)).toHaveTextContent(`@creator${TOTAL}`);

    // The end: no sentinel left to watch, and no further request.
    expect(document.querySelector('.chat-list-sentinel')).toBeNull();
    expect(getChats).toHaveBeenCalledTimes(3);
  });

  it('applies the filter button on the server and keeps the filters in the URL', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(CHAT_PAGE_SIZE));

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const dialog = screen.getByRole('dialog', { name: 'Chat Filters' });
    fireEvent.click(within(within(dialog).getByRole('group', { name: 'Downloaded' })).getByTitle('Include (+)'));
    fireEvent.click(within(within(dialog).getByRole('group', { name: 'Subscribed' })).getByTitle('Exclude (-)'));
    fireEvent.change(within(dialog).getByLabelText('Minimum price'), { target: { value: '5' } });
    fireEvent.change(within(dialog).getByLabelText('Maximum price'), { target: { value: '12.5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() =>
      expect(lastQuery()).toMatchObject({
        downloaded: 'include',
        subscribed: 'exclude',
        minPrice: 5,
        maxPrice: 12.5,
        offset: 0,
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Filters (3)' })).toBeInTheDocument();
    expect(new URLSearchParams(seen.location.split('?')[1]).toString()).toBe(
      'downloaded=include&subscribed=exclude&min_price=5&max_price=12.5',
    );

    // Paging carries the filters on.
    await waitFor(() => expect(rows()).toHaveLength(CHAT_PAGE_SIZE));
    scrollToListEnd();
    await waitFor(() => expect(lastQuery()).toMatchObject({ offset: 50, downloaded: 'include' }));
  });

  it('opens with the filters from the URL and clears them from the dialog', async () => {
    renderPage('/chats?subscribed=include&max_price=10');

    await waitFor(() => expect(rows()).toHaveLength(CHAT_PAGE_SIZE));
    expect(lastQuery()).toMatchObject({ subscribed: 'include', maxPrice: 10 });
    expect(lastQuery()).not.toHaveProperty('downloaded');

    fireEvent.click(screen.getByRole('button', { name: 'Filters (2)' }));
    const dialog = screen.getByRole('dialog', { name: 'Chat Filters' });
    expect(within(dialog).getByLabelText('Maximum price')).toHaveValue(10);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(seen.location).toBe('/chats'));
    expect(lastQuery()).not.toHaveProperty('subscribed');
    expect(lastQuery()).not.toHaveProperty('maxPrice');
  });

  it('cancel leaves the filters as they were', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(CHAT_PAGE_SIZE));
    const calls = vi.mocked(getChats).mock.calls.length;

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const dialog = screen.getByRole('dialog', { name: 'Chat Filters' });
    fireEvent.click(within(within(dialog).getByRole('group', { name: 'Downloaded' })).getByTitle('Include (+)'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen.location).toBe('/chats');
    expect(vi.mocked(getChats).mock.calls.length).toBe(calls);
  });

  it('sends the search to the server', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(CHAT_PAGE_SIZE));

    fireEvent.change(screen.getByPlaceholderText('Search conversations...'), { target: { value: ' creator7 ' } });

    await waitFor(() => expect(lastQuery()).toMatchObject({ search: 'creator7', offset: 0 }));
  });
});

describe('chat filter values', () => {
  it('round-trip through the URL and drop what is off or invalid', () => {
    const params = new URLSearchParams('auth=2&downloaded=exclude&subscribed=maybe&min_price=-3&max_price=8');
    const filters = chatFiltersFromParams(params);

    expect(filters).toEqual({ downloaded: 'exclude', subscribed: 'none', minPrice: '', maxPrice: '8' });
    expect(activeChatFilterCount(filters)).toBe(2);
    expect(chatFiltersToQuery(filters)).toEqual({ downloaded: 'exclude', maxPrice: 8 });

    writeChatFiltersToParams(params, { ...filters, downloaded: 'none', minPrice: '0' });
    expect(params.toString()).toBe('auth=2&min_price=0&max_price=8');
  });
});
