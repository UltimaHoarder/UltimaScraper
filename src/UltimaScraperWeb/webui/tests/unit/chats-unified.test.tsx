import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getAuthBalance, getAuthList } from '../../src/api/auths';
import { getChatMessages, getChats, sendChatMessage } from '../../src/api/chats';
import type { ChatInfo } from '../../src/api/types/chats';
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

// Two auths: row id 1 is site user 100 (@alpha), row id 2 is site user 200 (@beta).
const AUTHS = [
  { id: 1, user_id: 100, username: 'alpha' },
  { id: 2, user_id: 200, username: 'beta' },
];

function chat(id: number, authUserId: number, unread: number, minute: number): ChatInfo {
  return {
    id,
    auth_user_id: authUserId,
    user: { id, username: `creator${id}`, name: null, avatar_url: null },
    last_message_text: `hello from ${id}`,
    last_message_at: new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString(),
    unread_count: unread,
    has_purchased_feed: false,
    pinned_count: 0,
  };
}

const ALL_CHATS = [chat(7, 100, 2, 5), chat(7, 200, 0, 4), chat(8, 200, 1, 3)];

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
const authSelect = () => document.querySelector('select.auth-select') as HTMLSelectElement;

describe('unified chats', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    vi.mocked(getAuthList).mockResolvedValue({ auths: AUTHS } as unknown as Awaited<ReturnType<typeof getAuthList>>);
    vi.mocked(getAuthBalance).mockResolvedValue({ success: true, balance: 5 } as Awaited<ReturnType<typeof getAuthBalance>>);
    vi.mocked(getChats).mockImplementation(async (_site, authId, query = {}) => {
      const userId = AUTHS.find((auth) => auth.id === authId)?.user_id;
      // The backend applies the auth and unread filters.
      const chats = (userId ? ALL_CHATS.filter((item) => item.auth_user_id === userId) : ALL_CHATS)
        .filter((item) => !query.unreadOnly || item.unread_count > 0);
      return { success: true, chats, total: chats.length, source: 'db', syncing: false, error: null,
        unread_by_auth: { 100: 2, 200: 1 } };
    });
    vi.mocked(getChatMessages).mockResolvedValue(
      { success: true, messages: [], has_more: false } as unknown as Awaited<ReturnType<typeof getChatMessages>>,
    );
    vi.mocked(sendChatMessage).mockResolvedValue(
      { success: true } as unknown as Awaited<ReturnType<typeof sendChatMessage>>,
    );
  });

  it('lists every auth by default, one row per auth, each tagged with its auth', async () => {
    renderPage();

    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(getChats).toHaveBeenCalledWith('onlyfans', undefined, expect.objectContaining({ offset: 0 }));
    expect(authSelect().value).toBe('');
    expect(rows().map((row) => row.querySelector('.chat-auth-tag')?.textContent)).toEqual(['@alpha', '@beta', '@beta']);
    expect(within(rows()[0]).getByLabelText('2 unread')).toBeInTheDocument();
    // Unread totals per auth in the filter.
    expect(screen.getByRole('option', { name: /@alpha · 2 unread/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /@beta · 1 unread/ })).toBeInTheDocument();
  });

  it('filters to one auth, keeps that in the URL, and drops the tags', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(3));

    fireEvent.change(authSelect(), { target: { value: '2' } });

    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(getChats).toHaveBeenLastCalledWith('onlyfans', 2, expect.objectContaining({ offset: 0 }));
    expect(seen.location).toBe('/chats?auth=2');
    expect(document.querySelector('.chat-auth-tag')).toBeNull();
  });

  it('opens with the filter from the URL', async () => {
    renderPage('/chats?auth=1');

    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(getChats).toHaveBeenCalledWith('onlyfans', 1, expect.objectContaining({ offset: 0 }));
    expect(authSelect().value).toBe('1');
  });

  it("reads and sends through the open chat's own auth, and says which", async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(3));

    fireEvent.click(rows()[1]);

    await waitFor(() => expect(getChatMessages).toHaveBeenCalled());
    expect(vi.mocked(getChatMessages).mock.calls.at(-1)?.slice(0, 3)).toEqual(['onlyfans', 7, 2]);
    expect(screen.getByText('Sending as', { exact: false })).toHaveTextContent('Sending as @beta');

    fireEvent.change(screen.getByPlaceholderText('Type a message...'), { target: { value: 'hi' } });
    fireEvent.submit(screen.getByPlaceholderText('Type a message...').closest('form')!);
    await waitFor(() => expect(sendChatMessage).toHaveBeenCalledWith('onlyfans', 7, 'hi', 2));
  });

  it('shows only unread chats when the toggle is on', async () => {
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(3));

    fireEvent.click(screen.getByRole('checkbox', { name: 'Unread' }));

    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(seen.location).toBe('/chats?unread=1');
    expect(getChats).toHaveBeenLastCalledWith('onlyfans', undefined, expect.objectContaining({ unreadOnly: true }));
  });
});
