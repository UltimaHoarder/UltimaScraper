import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { getAuthBalance, getAuthList } from '../../../api/auths';
import {
  buyChatMessage,
  getChatMessages,
  getChats,
  likeChatMessage,
  sendChatMessage,
} from '../../../api/chats';
import { appUrl, getWebSocketBaseUrl } from '../../../api/http';
import type { AuthCredential } from '../../../api/types/auths';
import type { ChatInfo, MediaItemInfo } from '../../../api/types/chats';
import { useWebSocket, type WebSocketEvent } from '../../../hooks/useWebSocket';
import {
  CHAT_PAGE_SIZE,
  activeChatFilterCount,
  chatFiltersFromParams,
  chatFiltersToQuery,
  writeChatFiltersToParams,
  type ChatFilterValues,
} from '../lib/chatFilters';
import { MESSAGE_PAGE_SIZE, chatKey } from '../lib/chatUtils';

const SEARCH_DEBOUNCE_MS = 300;

export function useChatsPageController() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSite = searchParams.get('site');
  const urlUserId = searchParams.get('userId');
  const deepLinkTarget = useRef<{ site: string; userId: number } | null>(
    urlSite && urlUserId ? { site: urlSite, userId: Number(urlUserId) } : null,
  );

  const [selectedSite, setSelectedSite] = useState<string>(urlSite || 'onlyfans');
  // The auth filter and unread-only toggle live in the URL; no auth means all auths.
  const urlAuthId = Number(searchParams.get('auth')) || null;
  const unreadOnly = searchParams.get('unread') === '1';
  const updateSearchParam = useCallback(
    (key: string, value: string | null) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value === null) next.delete(key);
          else next.set(key, value);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const setSelectedAuthId = useCallback(
    (authId: number | null) => updateSearchParam('auth', authId === null ? null : String(authId)),
    [updateSearchParam],
  );
  const setUnreadOnly = useCallback(
    (value: boolean) => updateSearchParam('unread', value ? '1' : null),
    [updateSearchParam],
  );
  // The filter button's filters also live in the URL.
  const chatFilters = useMemo(() => chatFiltersFromParams(searchParams), [searchParams]);
  const chatFilterQuery = useMemo(() => chatFiltersToQuery(chatFilters), [chatFilters]);
  const activeFilterCount = activeChatFilterCount(chatFilters);
  const setChatFilters = useCallback(
    (filters: ChatFilterValues) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          writeChatFiltersToParams(next, filters);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );
  const [selectedChat, setSelectedChat] = useState<ChatInfo | null>(null);
  const [messageText, setMessageText] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchTerm.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchTerm]);
  const [pendingBuyMessageId, setPendingBuyMessageId] = useState<number | null>(null);
  const [pendingBuyPrice, setPendingBuyPrice] = useState<number | null>(null);
  const [isChatListOpen, setIsChatListOpen] = useState(false);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [lightboxMedia, setLightboxMedia] = useState<MediaItemInfo | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messageListRef = useRef<HTMLDivElement>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const prevPageCountRef = useRef(0);
  const chatListRef = useRef<HTMLDivElement>(null);
  const chatListSentinelRef = useRef<HTMLDivElement>(null);
  const chatMenuRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();

  const openLightbox = useCallback((media: MediaItemInfo) => {
    setLightboxMedia(media);
  }, []);

  const closeLightbox = useCallback(() => {
    setLightboxMedia(null);
  }, []);

  useEffect(() => {
    if (!chatMenuOpen) return;
    const handler = (event: MouseEvent) => {
      if (chatMenuRef.current && !chatMenuRef.current.contains(event.target as Node)) {
        setChatMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [chatMenuOpen]);

  const { data: auths } = useQuery({
    queryKey: ['auths', 'chat-filter', selectedSite],
    queryFn: () => getAuthList(selectedSite, true),
  });
  const authOptions = useMemo(() => auths?.auths ?? [], [auths?.auths]);
  const selectedAuthId = urlAuthId;
  const filterAuth = authOptions.find((auth: AuthCredential) => auth.id === selectedAuthId) ?? null;
  const effectiveSelectedAuthId = filterAuth?.id ?? null;
  // The auth that owns the open chat; every message call goes through it.
  const chatAuth =
    authOptions.find((auth: AuthCredential) => auth.user_id === selectedChat?.auth_user_id)
    ?? filterAuth
    ?? authOptions[0]
    ?? null;
  const chatAuthId = chatAuth?.id ?? null;
  const authBalanceIds = useMemo(
    () => authOptions.map((auth: AuthCredential) => auth.id),
    [authOptions],
  );

  // Search, unread and the filter button all run on the server, one page at a time.
  const chatListQuery = useMemo(
    () => ({
      ...chatFilterQuery,
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
      ...(unreadOnly ? { unreadOnly: true } : {}),
    }),
    [chatFilterQuery, debouncedSearch, unreadOnly],
  );
  const {
    data: chatPages,
    isLoading: chatsLoading,
    error: chatsError,
    fetchNextPage: fetchNextChatPage,
    hasNextPage: hasMoreChats,
    isFetchingNextPage: isFetchingMoreChats,
  } = useInfiniteQuery({
    queryKey: ['chats', selectedSite, effectiveSelectedAuthId ?? 'all', chatListQuery],
    queryFn: ({ pageParam }) =>
      getChats(selectedSite, effectiveSelectedAuthId ?? undefined, {
        ...chatListQuery,
        limit: CHAT_PAGE_SIZE,
        offset: pageParam,
      }),
    enabled: authOptions.length > 0,
    initialPageParam: 0,
    getNextPageParam: (lastPage) =>
      lastPage.has_more && lastPage.next_offset != null ? lastPage.next_offset : undefined,
  });
  // The first page carries the sync state and unread totals.
  const chatsData = chatPages?.pages[0];
  const chatTotal = chatsData?.total ?? 0;
  const loadedChats = useMemo(() => {
    // Offset pages can overlap when new messages reorder the list mid-scroll.
    const byKey = new Map<string, ChatInfo>();
    for (const page of chatPages?.pages ?? []) {
      for (const chat of page.chats) {
        if (!byKey.has(chatKey(chat))) byKey.set(chatKey(chat), chat);
      }
    }
    return Array.from(byKey.values());
  }, [chatPages?.pages]);

  useEffect(() => {
    const target = deepLinkTarget.current;
    if (!target || !chatsData?.chats) return;
    // The list holds every auth's chats, so the first row with that user is the one to open.
    const match = loadedChats.find((chat) => chat.id === target.userId);
    deepLinkTarget.current = null;
    if (match) setSelectedChat(match);
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('site');
        next.delete('userId');
        return next;
      },
      { replace: true },
    );
  }, [chatsData, loadedChats, setSearchParams]);

  const {
    data: messagesData,
    isLoading: messagesLoading,
    isFetchingNextPage,
    fetchNextPage,
    hasNextPage,
  } = useInfiniteQuery({
    queryKey: ['chat-messages', selectedSite, selectedChat?.id, chatAuthId],
    queryFn: ({ pageParam }) =>
      getChatMessages(
        selectedSite,
        selectedChat!.id,
        chatAuthId ?? undefined,
        MESSAGE_PAGE_SIZE,
        typeof pageParam === 'number' ? pageParam : undefined,
      ),
    enabled: Boolean(selectedChat) && chatAuthId !== null,
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => {
      if (!lastPage.has_more || lastPage.messages.length === 0) {
        return undefined;
      }
      const oldestMessage = lastPage.messages.reduce((oldest, message) =>
        message.id < oldest.id ? message : oldest,
      );
      return oldestMessage.id;
    },
  });

  const {
    data: authBalances = {},
    isLoading: authBalancesLoading,
  } = useQuery({
    queryKey: ['chat-auth-balances', 'page', selectedSite, authBalanceIds],
    queryFn: async (): Promise<Record<number, number | null>> => {
      const entries = await Promise.all(
        authBalanceIds.map(async (authId) => {
          try {
            const response = await getAuthBalance(authId, selectedSite);
            if (response.success) {
              return [authId, response.balance ?? null] as const;
            }
          } catch {
            // Ignore per-auth balance errors.
          }
          return [authId, null] as const;
        }),
      );

      return Object.fromEntries(entries);
    },
    enabled: authBalanceIds.length > 0,
    staleTime: 30_000,
  });

  const handleWebSocketMessage = useCallback((wsEvent: WebSocketEvent) => {
    if (wsEvent.event === 'chats_synced') {
      const syncSite = (wsEvent as Record<string, unknown>).site as string | undefined;
      const syncAuthId = (wsEvent as Record<string, unknown>).auth_id as number | undefined;
      if (!syncSite || syncSite === selectedSite) {
        // The event names the auth's site user id; the list may show it filtered or not.
        const shown = filterAuth === null || syncAuthId === undefined || syncAuthId === null
          || syncAuthId === filterAuth.user_id;
        if (shown) {
          queryClient.invalidateQueries({ queryKey: ['chats', selectedSite] });
        }
      }
      return;
    }

    if (wsEvent.event === 'messages_synced') {
      const syncSite = (wsEvent as Record<string, unknown>).site as string | undefined;
      const syncUserId = (wsEvent as Record<string, unknown>).chat_user_id as number | undefined;
      if ((!syncSite || syncSite === selectedSite) && syncUserId === selectedChat?.id) {
        queryClient.invalidateQueries({
          queryKey: ['chat-messages', selectedSite, selectedChat?.id, chatAuthId],
        });
      }
      return;
    }

    if (wsEvent.event === 'chat_message_like') {
      queryClient.invalidateQueries({
        queryKey: ['chat-messages', selectedSite, selectedChat?.id, chatAuthId],
      });
      return;
    }

    const chatMessage = wsEvent.api2_chat_message || wsEvent.new_message;
    if (!chatMessage) return;
    const fromUserId = chatMessage.fromUser?.id || chatMessage.user_id;
    if (!fromUserId) return;

    const isRelevant =
      selectedChat !== null &&
      (fromUserId === selectedChat.id || chatMessage.userId === selectedChat.id);

    if (isRelevant) {
      queryClient.invalidateQueries({
        queryKey: ['chat-messages', selectedSite, selectedChat?.id, chatAuthId],
      });
    }

    queryClient.invalidateQueries({ queryKey: ['chats', selectedSite] });
  }, [chatAuthId, filterAuth, queryClient, selectedChat, selectedSite]);

  useWebSocket({
    url: `${getWebSocketBaseUrl()}/ws/events`,
    topics: ['chats'],
    onMessage: handleWebSocketMessage,
    reconnect: true,
  });

  const sendMessageMutation = useMutation({
    mutationFn: (text: string) => {
      if (!selectedChat || chatAuthId === null) {
        return Promise.reject(new Error('No chat selected'));
      }
      return sendChatMessage(selectedSite, selectedChat.id, text, chatAuthId);
    },
    onSuccess: () => {
      setMessageText('');
      queryClient.invalidateQueries({
        queryKey: ['chat-messages', selectedSite, selectedChat?.id, chatAuthId],
      });
    },
  });

  const buyMessageMutation = useMutation({
    mutationFn: async (messageId: number) => {
      if (!selectedChat || chatAuthId === null) {
        return Promise.reject(new Error('No chat selected'));
      }
      const response = await buyChatMessage(
        selectedSite,
        selectedChat.id,
        messageId,
        chatAuthId,
      );
      if (!response.success) {
        throw new Error(response.error || 'Purchase failed');
      }
      return response;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['chat-messages', selectedSite, selectedChat?.id, chatAuthId],
      });
      queryClient.invalidateQueries({ queryKey: ['chats', selectedSite] });
      setPendingBuyMessageId(null);
      setPendingBuyPrice(null);
    },
  });

  const likeMessageMutation = useMutation({
    mutationFn: async (messageId: number) => {
      if (!selectedChat || chatAuthId === null) {
        return Promise.reject(new Error('No chat selected'));
      }
      const response = await likeChatMessage(
        selectedSite,
        selectedChat.id,
        messageId,
        chatAuthId,
      );
      if (!response.success) {
        throw new Error(response.error || 'Like toggle failed');
      }
      return response;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ['chat-messages', selectedSite, selectedChat?.id, chatAuthId],
      });
    },
  });

  const openBuyConfirmation = (messageId: number, price: number | null | undefined) => {
    if (buyMessageMutation.isPending) return;
    setPendingBuyMessageId(messageId);
    setPendingBuyPrice(price ?? null);
  };

  const closeBuyConfirmation = () => {
    if (buyMessageMutation.isPending) return;
    setPendingBuyMessageId(null);
    setPendingBuyPrice(null);
  };

  const confirmBuy = () => {
    if (pendingBuyMessageId === null) return;
    buyMessageMutation.mutate(pendingBuyMessageId);
  };

  useEffect(() => {
    const pageCount = messagesData?.pages.length ?? 0;
    const container = messageListRef.current;

    if (pageCount <= 1) {
      if (container) {
        requestAnimationFrame(() => {
          container.scrollTop = container.scrollHeight;
        });
      }
    } else if (pageCount > prevPageCountRef.current && container) {
      const prevScrollHeight = container.scrollHeight;
      const prevScrollTop = container.scrollTop;
      requestAnimationFrame(() => {
        const newScrollHeight = container.scrollHeight;
        container.scrollTop = prevScrollTop + (newScrollHeight - prevScrollHeight);
      });
    }

    prevPageCountRef.current = pageCount;
  }, [messagesData, selectedChat?.id]);

  useEffect(() => {
    // Prevent accidental scroll on ancestor bounded containers when chat selection changes
    const chatsPage = document.querySelector('.chats-page');
    if (chatsPage && chatsPage.scrollTop > 0) {
      chatsPage.scrollTop = 0;
    }
    const slab = document.querySelector('.chats-slab');
    if (slab && slab.scrollTop > 0) {
      slab.scrollTop = 0;
    }
    const chatsContainer = document.querySelector('.chats-container');
    if (chatsContainer && chatsContainer.scrollTop > 0) {
      chatsContainer.scrollTop = 0;
    }
    if (window.scrollY > 0) {
      window.scrollTo({ top: 0 });
    }
  }, [selectedChat?.id]);

  useEffect(() => {
    const sentinel = chatListSentinelRef.current;
    const container = chatListRef.current;
    if (!sentinel || !container || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasMoreChats && !isFetchingMoreChats) {
          void fetchNextChatPage();
        }
      },
      { root: container, rootMargin: '0px 0px 300px 0px', threshold: 0 },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [fetchNextChatPage, hasMoreChats, isFetchingMoreChats, loadedChats.length]);

  useEffect(() => {
    const sentinel = topSentinelRef.current;
    const container = messageListRef.current;
    if (!sentinel || !container || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) {
          void fetchNextPage();
        }
      },
      {
        root: container,
        rootMargin: '200px 0px 0px 0px',
        threshold: 0,
      },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  const sortedChats = useMemo(
    () =>
      loadedChats
        .map((chat, index) => {
          const parsed = chat.last_message_at ? Date.parse(chat.last_message_at) : Number.NaN;
          const timestamp = Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
          return { chat, index, timestamp };
        })
        .sort((a, b) => (b.timestamp - a.timestamp) || (a.index - b.index))
        .map(({ chat }) => chat),
    [loadedChats],
  );

  const handleSendMessage = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (messageText.trim()) {
      sendMessageMutation.mutate(messageText.trim());
    }
  };

  const allMessages = useMemo(
    () => messagesData?.pages.flatMap((page) => page.messages) ?? [],
    [messagesData?.pages],
  );
  const dedupedMessages = useMemo(
    () => Array.from(new Map(allMessages.map((message) => [message.id, message])).values()),
    [allMessages],
  );
  const sortedMessages = useMemo(
    () =>
      [...dedupedMessages].sort((a, b) => {
        const timeDiff = Date.parse(a.created_at) - Date.parse(b.created_at);
        if (!Number.isNaN(timeDiff) && timeDiff !== 0) {
          return timeDiff;
        }
        return a.id - b.id;
      }),
    [dedupedMessages],
  );

  const selectedBalance = chatAuthId !== null ? authBalances[chatAuthId] : undefined;
  const authByUserId = useMemo(
    () => new Map(authOptions.map((auth: AuthCredential) => [auth.user_id, auth])),
    [authOptions],
  );
  const unreadByAuth = useMemo(() => {
    const totals: Record<number, number> = {};
    for (const [userId, count] of Object.entries(chatsData?.unread_by_auth ?? {})) {
      const auth = authByUserId.get(Number(userId));
      if (auth) totals[auth.id] = count;
    }
    return totals;
  }, [authByUserId, chatsData?.unread_by_auth]);
  const selectedChatKey = selectedChat ? chatKey(selectedChat) : null;
  const isAuthBalanceLoading = authOptions.length > 0 && authBalancesLoading;

  const handleSelectChat = (chat: ChatInfo) => {
    setSelectedChat(chat);
    setIsChatListOpen(false);
  };

  const handleSyncMessages = () => {
    setChatMenuOpen(false);
    queryClient.invalidateQueries({
      queryKey: ['chat-messages', selectedSite, selectedChat?.id, chatAuthId],
    });
  };

  const handleOpenProfile = () => {
    setChatMenuOpen(false);
    if (!selectedChat) return;
    window.open(appUrl(`/users/${selectedChat.id}?site=${encodeURIComponent(selectedSite)}`), '_blank');
  };

  return {
    activeFilterCount,
    authBalances,
    authByUserId,
    authOptions,
    chatAuth,
    chatAuthId,
    buyMessageMutation,
    chatFilters,
    chatListRef,
    chatListSentinelRef,
    chatMenuOpen,
    chatMenuRef,
    chatTotal,
    chatsData,
    chatsError,
    chatsLoading,
    closeBuyConfirmation,
    closeLightbox,
    confirmBuy,
    effectiveSelectedAuthId,
    handleOpenProfile,
    handleSelectChat,
    handleSendMessage,
    handleSyncMessages,
    hasMoreChats,
    isAuthBalanceLoading,
    isFetchingMoreChats,
    isChatListOpen,
    isFetchingNextPage,
    lightboxMedia,
    likeMessageMutation,
    messageListRef,
    messageText,
    messagesData,
    messagesEndRef,
    messagesLoading,
    onLikeMessage: likeMessageMutation.mutate,
    openBuyConfirmation,
    openLightbox,
    pendingBuyMessageId,
    pendingBuyPrice,
    searchTerm,
    selectedAuthId,
    selectedBalance,
    selectedChat,
    selectedChatKey,
    selectedSite,
    sendMessageMutation,
    setChatFilters,
    setChatMenuOpen,
    setIsChatListOpen,
    setLightboxMedia,
    setMessageText,
    setSearchTerm,
    setSelectedAuthId,
    setSelectedChat,
    setSelectedSite,
    setSearchParams,
    setUnreadOnly,
    sortedChats,
    sortedMessages,
    topSentinelRef,
    unreadByAuth,
    unreadOnly,
  };
}
