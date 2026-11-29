import { createHttpClient } from './http';
import type { DedupeCommand, DedupeState } from './types/dedupe';

export type { DedupeCommand, DedupeFileState, DedupeGroup, DedupeReport, DedupeState } from './types/dedupe';

const http = createHttpClient();

/** Look for media saved under more than one path; reads the files, so it can take hours. */
export async function startDedupeScan(siteName: string): Promise<{ started: boolean }> {
  const response = await http.post<{ started: boolean }>('/api/v1/dedupe/scan', undefined, {
    params: { site_name: siteName },
  });
  return response.data;
}

export async function commandDedupeScan(command: DedupeCommand, siteName: string): Promise<void> {
  await http.post(`/api/v1/dedupe/scan/${command}`, undefined, { params: { site_name: siteName } });
}

export async function getDedupeScan(siteName: string): Promise<DedupeState> {
  const response = await http.get<DedupeState>('/api/v1/dedupe/scan', { params: { site_name: siteName } });
  return response.data;
}

/** Hardlink the duplicates of the chosen media ids, or every duplicate on the site when none are given. */
export async function startDedupeApply(siteName: string, mediaIds?: number[]): Promise<void> {
  await http.post('/api/v1/dedupe/apply', { site_name: siteName, media_ids: mediaIds ?? null });
}

export async function commandDedupeApply(command: DedupeCommand): Promise<void> {
  await http.post(`/api/v1/dedupe/apply/${command}`);
}

export async function getDedupeStatus(): Promise<DedupeState> {
  const response = await http.get<DedupeState>('/api/v1/dedupe/status');
  return response.data;
}
