import { useState } from 'react';
import { useChatsPageController } from '../../../../features/chats/hooks/useChatsPageController';
import { ChatMessagePanel } from '../../../../features/chats/components/ChatMessagePanel';
import { ChatsFiltersModal } from '../../../../features/chats/components/ChatsFiltersModal';
import { ChatsSidebar } from '../../../../features/chats/components/ChatsSidebar';
import { WorkspacePageHeader } from '../../../../shared/ui/WorkspacePageHeader';
import { ToastPortal, type ToastPortalState } from '../../../../shared/ui/ToastPortal';
import { WarningPlate } from '../../patterns/InvestigationKit';
import './ChatsPage.css';

export function ChatsPage() {
  const {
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
    onLikeMessage,
    openBuyConfirmation,
    openLightbox,
    pendingBuyMessageId,
    pendingBuyPrice,
    searchTerm,
    selectedBalance,
    selectedChat,
    selectedChatKey,
    selectedSite,
    sendMessageMutation,
    setChatFilters,
    setChatMenuOpen,
    setIsChatListOpen,
    setMessageText,
    setSearchTerm,
    setSelectedAuthId,
    setSelectedSite,
    setUnreadOnly,
    sortedChats,
    sortedMessages,
    topSentinelRef,
    unreadByAuth,
    unreadOnly,
  } = useChatsPageController();

  const authName = (auth: { id: number; username: string | null }) =>
    `@${auth.username || `User ${auth.id}`}`;
  const filterAuth = authOptions.find((auth) => auth.id === effectiveSelectedAuthId) ?? null;
  const showsAllAuths = filterAuth === null && authOptions.length > 1;
  const chatAuthLabel = (chat: { auth_user_id?: number | null }) => {
    if (!showsAllAuths || chat.auth_user_id == null) return null;
    const auth = authByUserId.get(chat.auth_user_id);
    return auth ? authName(auth) : `User ${chat.auth_user_id}`;
  };
  const sendAsLabel = authOptions.length > 1 && chatAuth ? authName(chatAuth) : null;
  const chatsSyncing = chatsData?.syncing ?? false;
  const messageSyncing = messagesData?.pages[0]?.syncing ?? false;
  const sendError =
    sendMessageMutation.error instanceof Error ? sendMessageMutation.error.message : null;
  const buyError =
    buyMessageMutation.error instanceof Error ? buyMessageMutation.error.message : null;

  const [dismissedSyncKey, setDismissedSyncKey] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const currentSyncKey = messageSyncing
    ? 'messages'
    : chatsSyncing
      ? 'chats'
      : null;

  // A dismissed notice may show again at the next sync.
  if (!currentSyncKey && dismissedSyncKey) setDismissedSyncKey(null);

  const syncToast: ToastPortalState | null =
    currentSyncKey && dismissedSyncKey !== currentSyncKey
      ? {
          id: `chat-sync-${currentSyncKey}`,
          title: 'Chat sync in progress',
          message:
            currentSyncKey === 'messages'
              ? 'Refreshing the current conversation history.'
              : 'Refreshing the account chat list and conversation metadata.',
          type: 'info',
        }
      : null;

  const statusTone = authOptions.length > 0
    ? selectedChat
      ? 'live'
      : 'ok'
    : 'warn';
  const statusLabel = authOptions.length > 0
    ? `${chatTotal.toLocaleString()} chats · ${filterAuth ? authName(filterAuth) : 'All auths'}`
    : 'No account';

  return (
    <div className="chats-page ultimur-chats-v2">
      <ToastPortal toast={syncToast} onDismiss={() => setDismissedSyncKey(currentSyncKey)} />
      <ChatsFiltersModal
        isOpen={filtersOpen}
        filters={chatFilters}
        onClose={() => setFiltersOpen(false)}
        onApply={(filters) => {
          setChatFilters(filters);
          setFiltersOpen(false);
        }}
      />
      <WorkspacePageHeader
        eyebrow="People"
        title="Chats"
        subtitle="Conversations, account balances, and message history."
        icon="▤"
        meta={(
          <div className="ultimur-topbar__actions">
            <span className={`ultimur-topbar__status ultimur-topbar__status--${statusTone}`}>
              <span className="ultimur-topbar__dot" />
              {statusLabel}
            </span>
          <div className="ultimur-chats-v2__selectors">
            <select
              value={selectedSite}
              onChange={(event) => {
                setSelectedSite(event.target.value);
                setSelectedAuthId(null);
              }}
              className="site-select"
            >
              <option value="onlyfans">OnlyFans</option>
            </select>

            <select
              value={effectiveSelectedAuthId ?? ''}
              onChange={(event) => {
                setSelectedAuthId(event.target.value ? Number(event.target.value) : null);
              }}
              className="auth-select"
            >
              <option value="">All auths</option>
              {authOptions.map((auth) => (
                <option key={auth.id} value={auth.id}>
                  {authName(auth)}
                  {unreadByAuth[auth.id] ? ` · ${unreadByAuth[auth.id]} unread` : ''}
                  {isAuthBalanceLoading
                    ? ' (...)'
                    : authBalances[auth.id] !== undefined && authBalances[auth.id] !== null
                      ? ` ($${authBalances[auth.id]!.toFixed(2)})`
                      : ' ($--)'}
                </option>
              ))}
            </select>
            <span className="balance-badge">
              {isAuthBalanceLoading
                ? 'Balance: Loading\u2026'
                : selectedBalance !== undefined && selectedBalance !== null
                  ? `Balance: $${selectedBalance.toFixed(2)}`
                  : 'Balance: Unavailable'}
            </span>
          </div>
          </div>
        )}
      />

      {authOptions.length === 0 ? (
        <WarningPlate tone="warning" title="No active account for this site">
          Add or activate an auth to load chats and balances.
        </WarningPlate>
      ) : null}


      <section className="ultimur-v2-slab chats-slab">
        <div className="ultimur-v2-slab__body">
          <div className={`chats-container ${isChatListOpen ? 'sidebar-open' : ''}`}>
          <div
            className="chat-list-overlay"
            onClick={() => setIsChatListOpen(false)}
            role="presentation"
          />

          <ChatsSidebar
            searchTerm={searchTerm}
            onSearchChange={setSearchTerm}
            chatsLoading={chatsLoading}
            chatsError={chatsError}
            isSyncing={chatsSyncing}
            sortedChats={sortedChats}
            selectedChatKey={selectedChatKey}
            onSelectChat={handleSelectChat}
            unreadOnly={unreadOnly}
            onUnreadOnlyChange={setUnreadOnly}
            authLabel={chatAuthLabel}
            totalCount={chatTotal}
            hasMore={Boolean(hasMoreChats)}
            isFetchingMore={isFetchingMoreChats}
            activeFilterCount={activeFilterCount}
            onOpenFilters={() => setFiltersOpen(true)}
            listRef={chatListRef}
            sentinelRef={chatListSentinelRef}
          />

          <ChatMessagePanel
            selectedChat={selectedChat}
            selectedSite={selectedSite}
            chatAuthId={chatAuthId}
            sendAsLabel={sendAsLabel}
            isMessageSyncing={messageSyncing}
            chatMenuOpen={chatMenuOpen}
            onToggleChatMenu={() => setChatMenuOpen((open) => !open)}
            onCloseChatMenu={() => setChatMenuOpen(false)}
            onSyncMessages={handleSyncMessages}
            onOpenProfile={handleOpenProfile}
            chatMenuRef={chatMenuRef}
            messageListRef={messageListRef}
            topSentinelRef={topSentinelRef}
            messagesEndRef={messagesEndRef}
            messagesLoading={messagesLoading}
            sortedMessages={sortedMessages}
            isFetchingNextPage={isFetchingNextPage}
            likePending={likeMessageMutation.isPending}
            onLikeMessage={onLikeMessage}
            onOpenLightbox={openLightbox}
            onOpenBuyConfirmation={openBuyConfirmation}
            onOpenChatList={() => setIsChatListOpen(true)}
            messageText={messageText}
            onMessageTextChange={setMessageText}
            onSendMessage={handleSendMessage}
            sendPending={sendMessageMutation.isPending}
            sendError={sendError}
            buyError={buyError}
            lightboxMedia={lightboxMedia}
            onCloseLightbox={closeLightbox}
            pendingBuyMessageId={pendingBuyMessageId}
            pendingBuyPrice={pendingBuyPrice}
            onCloseBuyConfirmation={closeBuyConfirmation}
            onConfirmBuy={confirmBuy}
            buyPending={buyMessageMutation.isPending}
            isAuthBalanceLoading={isAuthBalanceLoading}
            selectedBalance={selectedBalance}
          />
          </div>
        </div>
      </section>
    </div>
  );
}
