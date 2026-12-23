import { createHttpClient } from './http';
import type {
  BackendMediaCapabilities,
  UploadAccount,
  UploadAccountCredentials,
  UploadAccountInput,
  UploadCreated,
  UploadEstimate,
  UploadLinkResult,
  UploadFilters,
  UploadPlan,
  UploadPlanRequest,
  UploadProviderName,
  UploadReference,
  UploadView,
} from './types/uploads';

export type * from './types/uploads';

const http = createHttpClient();
// Planning reads every selected file's size on disk; large performers take a while.
const PLAN_TIMEOUT_MS = 10 * 60 * 1000;

export async function getUploadReference(): Promise<UploadReference> {
  return (await http.get<UploadReference>('/api/v1/uploads/providers')).data;
}

export async function getUploadEncoders(): Promise<BackendMediaCapabilities[]> {
  return (await http.get<{ backends: BackendMediaCapabilities[] }>('/api/v1/uploads/encoders', { timeout: 60_000 })).data.backends;
}

export async function listUploadAccounts(provider?: UploadProviderName): Promise<UploadAccount[]> {
  return (await http.get<UploadAccount[]>('/api/v1/uploads/accounts', { params: provider ? { provider } : {} })).data;
}

export async function addUploadAccount(input: UploadAccountInput): Promise<UploadAccount> {
  return (await http.post<UploadAccount>('/api/v1/uploads/accounts', input, { timeout: 90_000 })).data;
}

export async function updateUploadAccount(id: number, changes: Partial<Omit<UploadAccountInput, 'provider' | 'verify'>> & { status?: 'active' | 'disabled' }): Promise<UploadAccount> {
  return (await http.patch<UploadAccount>(`/api/v1/uploads/accounts/${id}`, changes)).data;
}

export async function deleteUploadAccount(id: number): Promise<void> {
  await http.delete(`/api/v1/uploads/accounts/${id}`);
}

export async function syncUploadAccount(id: number): Promise<UploadAccount> {
  return (await http.post<UploadAccount>(`/api/v1/uploads/accounts/${id}/sync`, {}, { timeout: 90_000 })).data;
}

export async function getUploadAccountCredentials(id: number): Promise<UploadAccountCredentials> {
  return (await http.get<UploadAccountCredentials>(`/api/v1/uploads/accounts/${id}/credentials`)).data;
}

export async function createAutoAccounts(provider: UploadProviderName, count: number, tempMail?: string | null): Promise<number[]> {
  return (
    await http.post<{ account_ids: number[] }>('/api/v1/uploads/accounts/auto', { provider, count, temp_mail: tempMail ?? null })
  ).data.account_ids;
}

export async function estimateUpload(site: string, userId: number, filters: UploadFilters): Promise<UploadEstimate> {
  return (
    await http.post<UploadEstimate>('/api/v1/uploads/estimate', { site, user_id: userId, filters }, { timeout: 120_000 })
  ).data;
}

export async function planUpload(request: UploadPlanRequest): Promise<UploadPlan> {
  return (await http.post<UploadPlan>('/api/v1/uploads/plan', request, { timeout: PLAN_TIMEOUT_MS })).data;
}

export async function startUpload(request: UploadPlanRequest): Promise<UploadCreated> {
  return (await http.post<UploadCreated>('/api/v1/uploads', request, { timeout: PLAN_TIMEOUT_MS })).data;
}

export async function listUploads(params: { limit?: number; offset?: number; site?: string; user_id?: number } = {}): Promise<{ total: number; items: UploadView[] }> {
  return (await http.get<{ total: number; items: UploadView[] }>('/api/v1/uploads', { params })).data;
}

/** Delete the upload's files from the host, then the upload; runs in the background. */
export async function deleteUpload(id: number): Promise<void> {
  await http.delete(`/api/v1/uploads/${id}`);
}

/** Run the upload's stopped parts again as a new job; parts still running are left alone. */
export async function resumeUpload(id: number): Promise<{ id: number; job_id: string | null; parts: number }> {
  return (await http.post<{ id: number; job_id: string | null; parts: number }>(`/api/v1/uploads/${id}/resume`, {})).data;
}

/** Create the share links finished parts are missing, and the metadata if it is missing. */
export async function linkUploadParts(id: number): Promise<UploadLinkResult> {
  return (
    await http.post<UploadLinkResult>(`/api/v1/uploads/${id}/links`, {}, { timeout: PLAN_TIMEOUT_MS })
  ).data;
}

export async function getUpload(id: number): Promise<UploadView> {
  return (await http.get<UploadView>(`/api/v1/uploads/${id}`)).data;
}
