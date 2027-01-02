import { backendUrl, createHttpClient, getApiBaseUrl } from './http';
import type {
  MediaFileCheckResponse,
  MediaRefreshResponse,
  MediaSourceResponse,
} from './types/media';

const http = createHttpClient();

export function getMediaFileUrl(siteName: string, mediaId: number): string {
  const base = getApiBaseUrl();
  return backendUrl(
    `${base}/api/v1/media/stream/${encodeURIComponent(siteName)}/${mediaId}`,
  );
}

/** A still made from the file on disk; the site is never asked for one. */
export function getLocalThumbnailUrl(siteName: string, mediaId: number): string {
  const base = getApiBaseUrl();
  return backendUrl(
    `${base}/api/v1/media/thumbnail/${encodeURIComponent(siteName)}/${mediaId}?local_only=true`,
  );
}

const STREAM_PATH = /\/api\/v1\/media\/stream\/([^/?#]+)\/(\d+)$/;

/** The site and media a plain stream URL plays, or null for any other URL. */
export function parseMediaStreamUrl(
  url: string | null | undefined,
): { site: string; mediaId: number } | null {
  const match = STREAM_PATH.exec(url ?? '');
  return match ? { site: decodeURIComponent(match[1]), mediaId: Number(match[2]) } : null;
}

/** The stream URL limited to the site's copy or to the file on disk. */
export function streamUrlFrom(streamUrl: string, source: 'remote' | 'local'): string {
  return `${streamUrl}?${source}_only=true`;
}

/** What is on record about a media item, to pick the first source by. */
export async function getMediaSource(
  site: string,
  mediaId: number,
): Promise<MediaSourceResponse> {
  const response = await http.get<MediaSourceResponse>(
    `/api/v1/media/source/${encodeURIComponent(site)}/${mediaId}`,
  );
  return response.data;
}

/** Checks the downloaded file for damage; the backend replaces it if it can. */
export async function checkMediaFile(
  site: string,
  mediaId: number,
): Promise<MediaFileCheckResponse> {
  const response = await http.post<MediaFileCheckResponse>(
    `/api/v1/media/check/${encodeURIComponent(site)}/${mediaId}`,
    undefined,
    // It reads the whole file the first time, after any checks before it.
    { timeout: 600_000 },
  );
  return response.data;
}

/** Has the backend fetch the media's post or message from the site again. */
export async function refreshMedia(
  site: string,
  mediaId: number,
): Promise<MediaRefreshResponse> {
  const response = await http.post<MediaRefreshResponse>(
    `/api/v1/media/refresh/${encodeURIComponent(site)}/${mediaId}`,
    undefined,
    // It waits for a worker, for up to three accounts.
    { timeout: 200_000 },
  );
  return response.data;
}

export function getJobTaskResultFileUrl(
  jobId: string,
  taskId: string,
  resultIndex: number,
): string {
  const base = getApiBaseUrl();
  return backendUrl(
    `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/tasks/${encodeURIComponent(taskId)}/files/${resultIndex}`,
  );
}

export function getDrmManifestUrl(siteName: string, mediaId: number): string {
  const base = getApiBaseUrl();
  return backendUrl(
    `${base}/api/v1/media/drm/${encodeURIComponent(siteName)}/${mediaId}/manifest.mpd`,
  );
}

export function getDrmLicenseUrl(siteName: string, mediaId: number): string {
  const base = getApiBaseUrl();
  return backendUrl(
    `${base}/api/v1/media/drm/${encodeURIComponent(siteName)}/${mediaId}/license`,
  );
}

/** True when the current browser can play Widevine-protected DASH via EME. */
export function browserSupportsWidevine(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.requestMediaKeySystemAccess === 'function'
  );
}

export function getMediaProxyUrl(
  cdnUrl: string | null | undefined,
  site: string,
  authId?: number | null,
): string | null {
  if (!cdnUrl) return null;

  const params = new URLSearchParams({ url: cdnUrl, site });
  if (authId != null) {
    params.set('auth_id', authId.toString());
  }
  return backendUrl(`/api/v1/media/proxy?${params.toString()}`);
}
