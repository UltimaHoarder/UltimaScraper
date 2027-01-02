import type { RefObject } from 'react';
import { stripHtml } from '../../../utils/sanitize';
import '../../users/components/UsersToolbar.css';
import type { ChatInfo } from '../../../api/types/chats';
import { chatKey, formatChatTime } from '../lib/chatUtils';

interface ChatsSidebarProps {
  searchTerm: string;
  onSearchChange: (value: string) => void;
  chatsLoading: boolean;
  chatsError: unknown;
  isSyncing: boolean;
  sortedChats: ChatInfo[];
  selectedChatKey: string | null;
  onSelectChat: (chat: ChatInfo) => void;
  unreadOnly: boolean;
  onUnreadOnlyChange: (value: boolean) => void;
  /** Our auth's name for a row, or null when the list shows one auth only. */
  authLabel: (chat: ChatInfo) => string | null;
  /** Chats matching the search and filters across every page. */
  totalCount: number;
  hasMore: boolean;
  isFetchingMore: boolean;
  activeFilterCount: number;
  onOpenFilters: () => void;
  listRef: RefObject<HTMLDivElement | null>;
  /** Watched at the end of the list; reaching it loads the next page. */
  sentinelRef: RefObject<HTMLDivElement | null>;
}

export function ChatsSidebar({
  searchTerm,
  onSearchChange,
  chatsLoading,
  chatsError,
  isSyncing,
  sortedChats,
  selectedChatKey,
  onSelectChat,
  unreadOnly,
  onUnreadOnlyChange,
  authLabel,
  totalCount,
  hasMore,
  isFetchingMore,
  activeFilterCount,
  onOpenFilters,
  listRef,
  sentinelRef,
}: ChatsSidebarProps) {
  return (
    <div className="chat-list-panel">
      <div className="chat-list-header">
        <input
          type="text"
          placeholder="Search conversations..."
          value={searchTerm}
          onChange={(event) => onSearchChange(event.target.value)}
          className="chat-search"
        />
        <label className="chat-unread-toggle" title="Show only chats with unread messages">
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(event) => onUnreadOnlyChange(event.target.checked)}
          />
          <span>Unread</span>
        </label>
        <button
          type="button"
          className={`users-toolbar__btn chat-filters-btn ${activeFilterCount > 0 ? 'users-toolbar__btn--active' : ''}`}
          onClick={onOpenFilters}
          aria-label={`Filters${activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}`}
          title="Filter chats"
        >
          <span aria-hidden="true">⚙️</span>
          <span className="chat-filters-btn__label">Filters</span>
          {activeFilterCount > 0 ? <span className="users-toolbar__badge">{activeFilterCount}</span> : null}
        </button>
        {isSyncing && <span className="sync-indicator" title="Syncing chats from API...">⟳</span>}
      </div>

      {!chatsLoading && !chatsError && sortedChats.length > 0 ? (
        <div className="chat-list-count" aria-live="polite">
          {sortedChats.length.toLocaleString()} of {totalCount.toLocaleString()} chats
        </div>
      ) : null}

      <div className="chat-list" ref={listRef}>
        {chatsLoading ? (
          <div className="chat-list-loading">Loading chats...</div>
        ) : chatsError ? (
          <div className="chat-list-error">Failed to load chats</div>
        ) : sortedChats.length === 0 ? (
          <div className="chat-list-empty">
            {searchTerm || activeFilterCount > 0
              ? 'No matching chats'
              : unreadOnly
                ? 'No unread chats'
                : 'No chats found'}
          </div>
        ) : (
          sortedChats.map((chat) => {
            const label = authLabel(chat);
            return (
            <div
              key={chatKey(chat)}
              className={`chat-item ${selectedChatKey === chatKey(chat) ? 'selected' : ''}`}
              onClick={() => onSelectChat(chat)}
            >
              <div className="chat-avatar">
                {chat.user.avatar_url ? (
                  <img src={chat.user.avatar_url} alt={chat.user.username} />
                ) : (
                  <div className="avatar-placeholder">
                    {chat.user.username.charAt(0).toUpperCase()}
                  </div>
                )}
              </div>
              <div className="chat-info">
                <div className="chat-name">
                  <span className="username">@{chat.user.username}</span>
                  {chat.user.name && <span className="display-name">{chat.user.name}</span>}
                </div>
                {label && <span className="chat-auth-tag" title={`Chat on ${label}`}>{label}</span>}
                <div className="chat-preview">
                  {chat.last_message_text ? stripHtml(chat.last_message_text) : 'No messages yet'}
                </div>
              </div>
              <div className="chat-meta">
                {chat.last_message_at && (
                  <span className="chat-time">{formatChatTime(chat.last_message_at)}</span>
                )}
                {chat.unread_count > 0 && (
                  <span className="chat-unread-badge" aria-label={`${chat.unread_count} unread`}>
                    {chat.unread_count}
                  </span>
                )}
                {chat.pinned_count > 0 && (
                  <span className="pinned-badge" title={`${chat.pinned_count} pinned`}>
                    📌
                  </span>
                )}
              </div>
            </div>
            );
          })
        )}
        {hasMore ? <div ref={sentinelRef} className="chat-list-sentinel" aria-hidden="true" /> : null}
        {isFetchingMore ? <div className="chat-list-loading chat-list-more">Loading more chats...</div> : null}
      </div>
    </div>
  );
}
