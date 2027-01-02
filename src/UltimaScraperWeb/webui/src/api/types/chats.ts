export interface ChatUserInfo {
  id: number;
  username: string;
  name: string | null;
  avatar_url: string | null;
}

export interface ChatInfo {
  id: number;
  user: ChatUserInfo;
  /** The site user id of our auth in this conversation. */
  auth_user_id?: number | null;
  last_message_text: string | null;
  last_message_at: string | null;
  unread_count: number;
  has_purchased_feed: boolean;
  pinned_count: number;
}

export type ChatFilterState = 'include' | 'exclude';

/** Chat list filters; the backend applies them in SQL, so paging stays correct. */
export interface ChatListFilters {
  /** Partner username, display name or numeric id. */
  search?: string;
  unreadOnly?: boolean;
  /** The chat has message media and all of it is downloaded. */
  downloaded?: ChatFilterState;
  /** The chat's auth has an active subscription to the partner. */
  subscribed?: ChatFilterState;
  /** The partner's subscription price; a missing price counts as free. */
  minPrice?: number;
  maxPrice?: number;
}

export interface ChatListQuery extends ChatListFilters {
  limit?: number;
  offset?: number;
}

export interface ChatListResponse {
  success: boolean;
  chats: ChatInfo[];
  /** Chats matching the filters across every page. */
  total: number;
  has_more?: boolean;
  next_offset?: number | null;
  source: 'db' | 'api';
  syncing: boolean;
  error: string | null;
  /** Unread messages per auth, keyed by the auth's site user id. */
  unread_by_auth?: Record<string, number>;
}

export interface MediaItemInfo {
  id: number;
  media_type: 'image' | 'video' | 'audio' | 'gif' | 'photo';
  url: string | null;
  thumb_url: string | null;
  preview_url: string | null;
  local_url: string | null;
  width: number | null;
  height: number | null;
  duration: number | null;
  can_view: boolean;
  has_drm: boolean;
  is_ready: boolean;
  already_owned: boolean;
}

export interface MessageInfo {
  id: number;
  text: string;
  from_user_id: number;
  from_username: string;
  is_from_me: boolean;
  created_at: string;
  is_tip: boolean;
  is_free: boolean | null;
  price: number | null;
  media_count: number;
  media: MediaItemInfo[];
  is_opened: boolean | null;
  is_liked: boolean;
  has_rebundled_media: boolean;
}

export interface MessageListResponse {
  success: boolean;
  messages: MessageInfo[];
  has_more: boolean;
  source: 'db' | 'api';
  syncing: boolean;
  error: string | null;
}

export interface SendMessageRequest {
  text: string;
  price?: number | null;
  locked_text?: boolean | null;
}

export interface SendMessageResponse {
  success: boolean;
  message: MessageInfo | null;
  error: string | null;
}

export interface BuyMessageResponse {
  success: boolean;
  message: MessageInfo | null;
  error: string | null;
}

export interface LikeMessageResponse {
  success: boolean;
  is_liked: boolean;
  error: string | null;
}
