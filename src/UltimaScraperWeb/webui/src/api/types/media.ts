/** What asking the site for a media item again came to. */
export type MediaRefreshStatus =
  | 'refreshed'
  | 'locked'
  | 'no_account'
  | 'unsupported'
  | 'failed';

export interface MediaRefreshResponse {
  status: MediaRefreshStatus;
  /** A link that can be streamed was saved. */
  playable: boolean;
}
