/** What asking the site for a media item again came to. */
export type MediaRefreshStatus =
  | 'refreshed'
  | 'locked'
  | 'deleted'
  | 'signed_out'
  | 'unclear'
  | 'no_account'
  | 'unsupported'
  | 'failed';

export interface MediaRefreshResponse {
  status: MediaRefreshStatus;
  /** A link that can be streamed was saved. */
  playable: boolean;
}

/** What a check of the downloaded file found. */
export interface MediaFileCheckResponse {
  status: 'ok' | 'damaged' | 'unknown' | 'missing';
  /** Where in the video the damage starts, when that is known. */
  damaged_at_seconds: number | null;
  /** A fresh copy is being downloaded to replace the file. */
  repairing: boolean;
  /** The site's copy is protected: it plays through the DRM routes. */
  drm?: boolean;
}

/** What is on record about a media item; nothing is looked up on disk. */
export interface MediaSourceResponse {
  /** The site's copy is protected: it plays through the DRM routes. */
  drm: boolean;
  /** A downloaded file is on record. */
  saved: boolean;
}
