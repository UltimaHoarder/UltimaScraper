/** What the duplicate media scan found about each saved copy of a media item. */
export type DedupeFileState =
  | 'keep'
  | 'linkable'
  | 'linked'
  | 'already_linked'
  | 'other_filesystem'
  | 'differs'
  | 'missing'
  | 'recent'
  | 'ignored';

export interface DedupeGroupFile {
  path: string;
  state: DedupeFileState;
  size: number;
  reason: string;
}

export interface DedupeGroup {
  media_id: number;
  reclaimable_bytes: number;
  files: DedupeGroupFile[];
}

export interface DedupeReport {
  groups_checked: number;
  groups_with_duplicates: number;
  files: Partial<Record<DedupeFileState, number>>;
  bytes: Partial<Record<DedupeFileState, number>>;
  bytes_hashed: number;
  linked: number;
  freed_bytes: number;
  failed: Array<{ path: string; reason: string }>;
  failed_count: number;
  /** Per mount point: copies seen there and the space hardlinking frees there. */
  mounts?: Record<string, { files: number; reclaimable_bytes: number }>;
  top_groups: DedupeGroup[];
}

/** A scan (per site) or a link run (per backend): running state plus its report. */
export interface DedupeState {
  site_name?: string;
  running?: boolean;
  paused?: boolean;
  interrupted?: boolean;
  started_at?: number;
  finished_at?: number | null;
  cancelled_at?: number;
  error?: string;
  /** The running pass so far. */
  progress?: DedupeReport;
  /** The last finished pass. */
  result?: DedupeReport | null;
  /** How far a cancelled pass got. */
  partial?: DedupeReport;
  /** A run over chosen media: how many were chosen (null for every duplicate). */
  media_ids?: number | null;
  /** The mounts or folders this pass left alone. */
  ignored_mounts?: string[];
}

/** A filesystem the backend sees. */
export interface DedupeMount {
  path: string;
  fstype: string;
  source: string;
  ignored: boolean;
}

export interface DedupeMounts {
  mounts: DedupeMount[];
  /** Ignored mounts or folders, which may include folders that are not mount points. */
  ignored: string[];
}

export type DedupeCommand = 'pause' | 'resume' | 'cancel';
