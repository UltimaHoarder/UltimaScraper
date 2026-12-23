/** Uploads of a performer's media to Mega / Gofile (backend `/api/v1/uploads`). */

export type UploadProviderName = 'mega' | 'gofile';

export interface UploadProviderInfo {
  name: UploadProviderName;
  label: string;
  /** Free space a new account gets; null when the host sets no limit. */
  default_quota: number | null;
  supports_auto_accounts: boolean;
  requires_mailbox: boolean;
  supports_folder_links: boolean;
  /** Whether the backend serving this request has the host's tools. */
  available_here: boolean;
}

export interface TempMailInfo {
  name: string;
  label: string;
  /** False: anyone who guesses the address can read the inbox. */
  private: boolean;
  available: boolean;
}

export interface UploadReference {
  providers: UploadProviderInfo[];
  temp_mail: TempMailInfo[];
  default_temp_mail: string;
  default_directory_format: string;
  directory_tokens: string[];
  content_types: string[];
  content_values: string[];
  media_types: string[];
}

export type UploadAccountStatus = 'creating' | 'pending_verification' | 'active' | 'full' | 'disabled' | 'error';

export interface UploadAccount {
  id: number;
  provider: UploadProviderName;
  label: string | null;
  email: string | null;
  origin: 'manual' | 'auto';
  temp_mail_provider: string | null;
  status: UploadAccountStatus;
  quota_bytes: number | null;
  used_bytes: number;
  cap_bytes: number | null;
  /** Room left after the safety reserve; null when the account has no limit. */
  free_bytes: number | null;
  has_password: boolean;
  has_token: boolean;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string | null;
}

export interface UploadAccountInput {
  provider: UploadProviderName;
  label?: string | null;
  email?: string | null;
  password?: string | null;
  token?: string | null;
  cap_bytes?: number | null;
  verify?: boolean;
}

export interface UploadAccountCredentials {
  id: number;
  provider: UploadProviderName;
  email: string | null;
  password: string | null;
  token: string | null;
  temp_mail_provider: string | null;
  temp_mail: Record<string, unknown> | null;
}

export interface ContentTypeFilter {
  content_values?: string[] | null;
  media_types?: string[] | null;
}

export interface UploadFilters {
  content_types?: string[] | null;
  content_values?: string[] | null;
  media_types?: string[] | null;
  by_content_type?: Record<string, ContentTypeFilter> | null;
}

export interface UploadBreakdownRow {
  content_type: string;
  content_value: string;
  media_type: string;
  count: number;
  bytes: number;
  /** Media whose size the archive does not know; read from disk when planned. */
  unknown_count: number;
}

export interface UploadTotals {
  count: number;
  bytes: number;
  unknown_count: number;
}

export interface UploadEstimate {
  site: string;
  user_id: number;
  username: string;
  breakdown: UploadBreakdownRow[];
  total: UploadTotals;
  selected: UploadTotals;
}

export type EncodeMode = 'fixed' | 'crf_search';
export type QualityMetric = 'vmaf' | 'xpsnr';

export interface EncodeOptions {
  enabled: boolean;
  /** fixed: one quality for every video; crf_search: ab-av1 finds each video's CRF. */
  mode?: EncodeMode;
  encoder: string;
  /** fixed mode: CRF / CQ / QP. */
  quality: number;
  preset?: string | null;
  audio?: string;
  audio_bitrate?: string;
  container?: 'mp4' | 'mkv';
  predicted_ratio?: number;
  min_source_bytes?: number;
  metric?: QualityMetric;
  min_vmaf?: number;
  min_xpsnr?: number;
  max_encoded_percent?: number;
  samples?: number | null;
  sample_duration?: string | null;
}

export interface UploadPlanRequest {
  site: string;
  user_id: number;
  provider: UploadProviderName;
  filters: UploadFilters;
  directory_format: string;
  encode?: EncodeOptions | null;
  account_ids?: number[] | null;
  allow_auto_accounts: boolean;
  temp_mail?: string | null;
  backend_ids?: string[] | null;
  /** Upload metadata.json into part 1's folder (default on). */
  metadata?: boolean;
  /** Also upload it as metadata.db (SQLite). */
  metadata_sqlite?: boolean;
}

export interface PlannedPartSummary {
  part_number: number;
  /** null: an account created automatically when the part starts. */
  account_id: number | null;
  account_label: string;
  capacity_bytes: number | null;
  planned_bytes: number;
  file_count: number;
  sample_path: string;
}

export interface UploadPlan {
  site: string;
  user_id: number;
  username: string;
  provider: UploadProviderName;
  directory_format: string;
  total_files: number;
  planned_files: number;
  planned_bytes: number;
  source_bytes: number;
  encode_files: number;
  missing_files: number;
  missing_media_ids: number[];
  auto_accounts_needed: number;
  shortfall_bytes: number;
  unplaceable: Array<{ media_id: number; path: string; bytes: number }>;
  unplaceable_count: number;
  parts: PlannedPartSummary[];
}

export type UploadPartStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'completed_with_errors'
  | 'failed'
  | 'cancelled'
  | 'spilled'
  /** The upload is being deleted from the host, or that failed (see its error). */
  | 'deleting'
  | 'delete_failed'
  | 'deleted';

export interface UploadPartView {
  id: number;
  part_number: number;
  account_id: number | null;
  backend_id: string | null;
  task_id: string | null;
  planned_bytes: number;
  uploaded_bytes: number;
  file_count: number;
  /** File counts by status (pending, running, done, failed). */
  files: Record<string, number>;
  remote_root: string | null;
  share_link: string | null;
  /** Metadata files uploaded beside this part's media (part 1 only). */
  metadata_files?: string[];
  status: UploadPartStatus;
  error: string | null;
  updated_at: string | null;
  /** What a running part is doing right now; absent when not running. */
  live?: UploadPartLive | null;
}

export type UploadPhase = 'searching' | 'encoding' | 'verifying' | 'uploading';

export interface UploadFileLive {
  file_id: number;
  media_id: number;
  name: string;
  /** 1-based position among the part's files left to do. */
  index: number;
  count: number;
  phase: UploadPhase;
  percent: number | null;
  detail: string | null;
  bytes_done: number;
  bytes_total: number;
  speed_bps: number | null;
  eta_seconds: number | null;
  started_at: number;
}

export interface UploadPartLive {
  part_id: number;
  files_done_here: number;
  bytes_done_here: number;
  current: UploadFileLive | null;
  updated_at: number;
}

export interface UploadView {
  id: number;
  job_id: string | null;
  provider: UploadProviderName;
  site: string;
  user_id: number;
  username: string;
  filters: UploadFilters;
  directory_format: string;
  encode: EncodeOptions | null;
  options: Record<string, unknown>;
  status: UploadPartStatus;
  planned_bytes: number;
  uploaded_bytes: number;
  error: string | null;
  created_at: string | null;
  updated_at: string | null;
  finished_at: string | null;
  parts: UploadPartView[];
}

export interface UploadCreated {
  id: number;
  job_id: string;
  parts: number;
  plan: UploadPlan;
}

export interface EncoderInfo {
  name: string;
  codec: string;
  hardware: boolean;
  family: string;
  description: string;
}

export interface GpuStats {
  index: number;
  vendor: string;
  name: string;
  utilization_percent: number | null;
  encoder_percent: number | null;
  memory_used_bytes: number | null;
  memory_total_bytes: number | null;
  temperature_c: number | null;
  encode_sessions: number | null;
  device: string | null;
}

export interface BackendMediaCapabilities {
  backend_id: string;
  encoders: EncoderInfo[];
  gpus: GpuStats[];
  megatools: boolean;
  ffmpeg: boolean;
  /** ab-av1 version, when installed. */
  ab_av1?: string | null;
  /** Scores this backend can run a CRF search with. */
  quality_metrics?: QualityMetric[];
  updated_at: string;
}

export interface UploadLinkResult {
  linked: number[];
  failed: { part: number; error: string | null }[];
  /** "uploaded", "failed: …", or null when the metadata was not missing. */
  metadata?: string | null;
}
