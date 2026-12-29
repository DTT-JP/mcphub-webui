export type PrincipalKind = 'admin' | 'human' | 'ai' | 'device';

export type PermissionName =
  | 'device.view'
  | 'screen.view'
  | 'input.control'
  | 'file.read'
  | 'file.write'
  | 'file.delete'
  | 'cmd.run'
  | 'cmd.admin'
  | 'call.create'
  | 'mail.use'
  | 'ai.invoke';

export const ALL_PERMISSIONS: readonly PermissionName[] = [
  'device.view',
  'screen.view',
  'input.control',
  'file.read',
  'file.write',
  'file.delete',
  'cmd.run',
  'cmd.admin',
  'call.create',
  'mail.use',
  'ai.invoke',
] as const;

export const PERMISSION_LABELS: Record<PermissionName, { label: string; description: string }> = {
  'device.view': { label: 'PC一覧・表札', description: 'PCの一覧と表札（空き/使用中/禁止）の参照・更新' },
  'screen.view': { label: '画面・ウィンドウ閲覧', description: 'ウィンドウ一覧の取得および原寸スクリーンショット撮影' },
  'input.control': { label: 'マウス・キー・窓操作', description: 'クリック・文字入力・ウィンドウ移動/最小化/閉じる' },
  'file.read': { label: 'ファイル読取', description: 'PC内および共有ファイルの一覧・閲覧・ダウンロード' },
  'file.write': { label: 'ファイル作成・編集', description: 'PC内および共有ファイルの作成・上書き・アップロード' },
  'file.delete': { label: 'ファイル削除', description: 'PC内および共有ファイルの削除（AIは承認必須）' },
  'cmd.run': { label: 'コマンド実行（通常）', description: 'サインイン中ユーザーの通常権限でコマンドを実行' },
  'cmd.admin': { label: 'コマンド実行（管理者）', description: '管理者権限（elevated）でコマンドを実行（常に承認必須）' },
  'call.create': { label: '呼び出し作成', description: '人間・AIへの呼び出しを作成' },
  'mail.use': { label: 'メール送受信', description: '自分宛のメール閲覧および送信' },
  'ai.invoke': { label: '外部AI呼び出し', description: 'Hub経由のGemini APIタスク実行' },
};

export interface Principal {
  id: string;
  name: string;
  kind: PrincipalKind;
  disabled: boolean;
  /** mcphub v0.2.1 enriched principal fields (optional for v0.2.0). */
  online?: boolean;
  last_seen_at?: string | null;
  wake_policy?: string;
  wake_detail?: string;
  notify_email?: string;
  notify_enabled?: boolean;
  os?: string;
  display?: string;
  capabilities?: string[];
}

export interface ClientInfo {
  id: string;
  name: string;
  created_at: string;
}

export type GrantEffect = 'allow' | 'deny' | 'approve';

export interface Grant {
  permission: PermissionName;
  effect: GrantEffect;
  device_id?: string;
  path_prefix?: string;
  expires_at?: string;
}

export interface VersionedGrants {
  etag: string;
  grants: Grant[];
  /** True when ETag came directly from the HTTP response header. */
  etagFromHeader?: boolean;
}

export interface GrantPreset {
  id: string;
  label: string;
  description: string;
  permissions: readonly PermissionName[];
}

export const GRANT_PRESETS: readonly GrantPreset[] = [
  { id: 'pc-view', label: 'PC閲覧', description: 'PCの一覧と画面撮影', permissions: ['device.view', 'screen.view'] },
  {
    id: 'pc-full',
    label: 'PC操作一式',
    description: 'PC閲覧・画面・入力・通常コマンド・ファイル操作',
    permissions: ['device.view', 'screen.view', 'input.control', 'cmd.run', 'file.read', 'file.write', 'file.delete'],
  },
  { id: 'files', label: 'ファイル一式', description: '読取・書込・削除', permissions: ['file.read', 'file.write', 'file.delete'] },
  { id: 'mail', label: 'メール', description: 'Hubメール送受信', permissions: ['mail.use'] },
  { id: 'all', label: '全権限（11種）', description: 'オーナー (Owner) 向け全権限', permissions: ALL_PERMISSIONS },
] as const;

export type StopScope = 'all' | 'principal' | 'device' | 'permission';

export interface StopEntry {
  id: string;
  scope: StopScope;
  target?: string;
  reason?: string;
  created_at?: string;
}

export interface ApprovalItem {
  id: string;
  cursor?: Cursor;
  requester_id: string;
  requester_name?: string;
  device_name?: string;
  file_name?: string;
  /** Human-readable command line awaiting approval (v0.2.1). */
  command?: string;
  /** Summary of the action payload (v0.2.1). */
  payload_summary?: string;
  /** Structured detail of window_input / command payload (v0.2.1). */
  action_detail?: unknown;
  /** v0.2.1 window target metadata (mcphub #33) for readable labels (#22). */
  window_id?: string;
  window_title?: string;
  app?: string;
  job_id?: string;
  permissions: string[];
  summary: string;
  /** v0.2.0 returns state (pending/allowed/denied/expired). Older Hubs omitted it for pending-only lists. */
  state?: string;
  device_id?: string;
  path?: string;
  file_id?: string;
  expires_at?: string;
  valid_until?: string;
  /** v0.2.0 approval metadata */
  reason?: string;
  risk?: 'low' | 'medium' | 'high' | 'critical' | string;
  decided_by?: string;
  decided_at?: string;
  decision_reason?: string;
}

export interface OAuthRequestDetail {
  client_name: string;
  client_id: string;
  redirect_uri: string;
  expires_at: string;
}

/**
 * Response from POST /api/admin/oauth/requests/{id} in mcphub v0.1.6+.
 * Hub internal/hub/oauth.go returns {"redirect_uri": "...", "principal_id": "..."}.
 */
export interface OAuthDecisionResult {
  redirect_uri: string;
  principal_id?: string;
}

export interface SettingBound {
  value: number;
  default: number;
  min: number;
  max: number;
  /** mcphub v0.2.2 #36: Japanese display metadata. Optional for older Hubs / sandbox. */
  title?: string;
  description?: string;
  unit?: string;
  category?: string;
  deprecated?: boolean;
}

export type SettingsMap = Record<string, SettingBound>;

export interface AuditEntry {
  seq: number;
  at: string;
  actor_id: string;
  action: string;
  target: string;
  allowed: boolean;
  detail: string;
  /** mcphub v0.2.1 enrichment (optional). */
  actor_name?: string;
  actor_kind?: string;
  target_type?: string;
  target_label?: string;
  /** True for read-only admin API access logs (noise). */
  read?: boolean;
}

export type SignState = 'free' | 'in_use' | 'forbidden';

export interface DeviceSign {
  state: SignState;
  reason?: string;
  set_by?: string;
  expires_at?: string;
  warning?: string;
}

export interface DeviceInfo {
  id: string;
  name: string;
  kind?: PrincipalKind;
  disabled?: boolean;
  warning?: string;
  online?: boolean;
  stopped?: boolean;
  /** Legacy alias. v0.2.2 Hubs send `agent_version` (#30). */
  version?: string;
  /** Agent binary version reported by mcphub v0.2.2 (#30, #20). */
  agent_version?: string;
  cpu?: number;
  mem_used?: number;
  mem_total?: number;
  sign?: DeviceSign;
  /** mcphub v0.2.1 enrichment (optional). */
  os?: string;
  display?: string;
  capabilities?: string[];
  last_seen_at?: string | null;
}

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowInfo {
  window_id: string;
  title: string;
  process?: string;
  rect?: WindowRect;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  foreground?: boolean;
  minimized?: boolean;
  elevated?: boolean;
  monitor?: number | string;
  dpi?: number;
}

export interface ScreenshotResult {
  capture_id: string;
  window_id: string;
  rect?: WindowRect;
  width: number;
  height: number;
  dpi?: number;
  mime_type?: string;
  image_base64?: string;
  image_url: string;
  captured_at: string;
  window_title?: string;
  app?: string;
}

/** Options for POST .../screenshot (mcphub v0.2.2 #26/#27). */
export interface ScreenshotOptions {
  live?: boolean;
  /** Force a raw binary response (image/*) with X-Mcphub-* metadata headers. */
  binary?: boolean;
  format?: 'png' | 'jpeg';
  /** JPEG quality 1..100 (only for format=jpeg). */
  quality?: number;
  /** Downscale so the width is at most this (320..3840). */
  max_width?: number;
}

/** A binary live frame: Blob + parsed X-Mcphub-* metadata. */
export interface LiveScreenshotFrame {
  blob: Blob;
  capture: ScreenshotResult;
}

export interface JobOutputChunk {
  seq: number;
  stream: 'stdout' | 'stderr' | string;
  data: string; // base64
}

export interface JobStatus {
  job_id: string;
  state: 'awaiting_approval' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown' | string;
  truncated?: boolean;
  exit_code?: number;
  approval_id?: string;
  output: JobOutputChunk[];
  next_after: number;
  result?: Record<string, unknown>;
}

export interface DeviceFileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  dir?: boolean;
  size: number;
  sha256?: string;
  modified_at?: string;
  modified?: string;
}

export interface SharedFileItem {
  seq?: number;
  id: string;
  owner_id: string;
  name: string;
  size: number;
  sha256: string;
  created_at?: string;
  version?: number;
}

export type CallState = 'pending' | 'claimed' | 'done' | 'failed' | 'cancelled' | 'expired';

export type CallKind = 'mail' | 'task' | 'board' | 'approval' | 'human_call' | 'job_done';

export const CALL_KINDS: readonly CallKind[] = [
  'task',
  'human_call',
  'mail',
  'approval',
  'board',
  'job_done',
] as const;

export const CALL_KIND_LABELS: Record<CallKind, string> = {
  task: 'タスク (task)',
  human_call: '人間呼び出し (human_call)',
  mail: 'メール (mail)',
  approval: '承認 (approval)',
  board: 'ボード (board)',
  job_done: 'ジョブ完了 (job_done)',
};

export type Urgency = 'low' | 'normal' | 'high' | 'urgent';

export const URGENCY_OPTIONS: readonly Urgency[] = ['low', 'normal', 'high', 'urgent'] as const;

export type WindowInputMode = 'text' | 'paste' | 'type_keys';

export interface CallItem {
  seq: number;
  cursor?: Cursor;
  id: string;
  creator_id?: string;
  creator_name?: string;
  target_id: string;
  target_name?: string;
  kind?: CallKind | string;
  urgency: Urgency | string;
  state: CallState;
  claim_id?: string;
  not_before?: string;
  expires_at?: string;
  detail_ref?: string;
  detail_ref_label?: string;
  result_ref?: string;
  /** Resolved references (v0.2.1). */
  refs?: MailRef[];
  updated_at: string;
}

export interface CreatedCall {
  id: string;
  target_id: string;
  urgency: string;
  requested_urgency?: string;
  downgraded_reason?: string;
  expires_at?: string;
}

export interface CreateCallResult {
  id: string;
  call_id?: string;
  urgency?: string;
  expires_at?: string;
  requested_urgency?: string;
  downgraded_reason?: string;
}

export type MailRefType =
  | 'file'
  | 'device'
  | 'call'
  | 'mail'
  | 'board'
  | 'job'
  | 'approval'
  | 'principal'
  | 'other';

export const MAIL_REF_TYPES: readonly MailRefType[] = [
  'file',
  'device',
  'call',
  'mail',
  'board',
  'job',
  'approval',
  'principal',
  'other',
] as const;

export interface MailRef {
  type: MailRefType | string;
  id: string;
  label?: string;
  /** Server-resolved label (v0.2.1). */
  resolved_label?: string;
  sub?: string;
}

export type MailPriority = 'info' | 'normal' | 'urgent';
export const MAIL_PRIORITIES: readonly MailPriority[] = ['info', 'normal', 'urgent'] as const;

export type MailStatusTag = '' | 'started' | 'progress' | 'blocked' | 'done';
export const MAIL_STATUS_TAGS: readonly MailStatusTag[] = ['', 'started', 'progress', 'blocked', 'done'] as const;

export interface MailAttachmentInfo {
  id: string;
  name: string;
  size: number;
  version?: number;
}

export interface MailItem {
  seq: number;
  cursor?: Cursor;
  id: string;
  sender_id: string;
  sender_name?: string;
  from_id?: string;
  subject: string;
  body: string;
  reply_to?: string;
  urgency?: string;
  thread_id?: string;
  priority?: MailPriority | string;
  status_tag?: MailStatusTag | string;
  refs?: MailRef[];
  sent_at?: string;
  attachment_ids?: string[];
  attachments?: MailAttachmentInfo[];
  to?: string[];
  cc?: string[];
  bcc?: string[];
  to_names?: Record<string, string>;
  cc_names?: Record<string, string>;
  bcc_names?: Record<string, string>;
  is_bcc?: boolean;
  created_at: string;
  read_at?: string;
}

export type ThinkingLevel = '' | 'minimal' | 'low' | 'medium' | 'high';
export const THINKING_LEVELS: readonly Exclude<ThinkingLevel, ''>[] = ['minimal', 'low', 'medium', 'high'] as const;

export interface AiTaskItem {
  id?: string;
  cursor?: Cursor;
  task_id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | string;
  prompt?: string;
  model?: string;
  result?: string;
  error?: string;
  created_at?: string;
}

/** mcphub v0.1.8+ list envelopes return opaque `cur_...` strings for next_after/next_before. */
export type Cursor = string | number;

export interface ListEnvelope<T> {
  items: T[];
  order?: 'asc' | 'desc' | string;
  has_more?: boolean;
  next_before?: Cursor;
  next_after?: Cursor;
}

export type PaginatedResponse<T> = ListEnvelope<T>;

export interface ListQueryParams {
  order?: 'asc' | 'desc';
  limit?: number;
  before?: Cursor;
  after?: Cursor;
  q?: string;
  since?: string;
  until?: string;
}

export interface ApprovalListParams extends ListQueryParams {
  status?: 'pending' | 'allowed' | 'denied' | 'expired' | 'all';
  state?: string;
  from?: string;
  risk?: string;
}

export interface CallListParams extends ListQueryParams {
  status?: string;
  unread_only?: boolean;
  from?: string;
  to?: string;
}

export type MailBox = 'inbox' | 'sent' | 'others' | 'all' | 'unread';

export interface MailListParams extends ListQueryParams {
  box?: MailBox;
  thread_id?: string;
  unread_only?: boolean;
  from?: string;
  to?: string;
  ai_to_ai?: boolean;
}

export interface AuditListParams extends ListQueryParams {
  actor?: string;
  action?: string;
  target?: string;
  result?: 'allow' | 'deny' | 'all' | string;
  allowed?: string;
  from?: string;
  to?: string;
}

export interface BoardListParams extends ListQueryParams {
  pinned?: boolean;
  author?: string;
}

export interface FileListParams extends ListQueryParams {
  include_history?: boolean;
  owner?: string;
  tag?: string;
}

export interface JobListParams extends ListQueryParams {
  device_id?: string;
  status?: string;
}

export interface AdminAiTaskListParams extends ListQueryParams {
  principal?: string;
  status?: string;
  model?: string;
}

export interface AiTaskListParams extends ListQueryParams {
  status?: string;
  model?: string;
}

export interface ApiErrorPayload {
  status: number;
  code: string;
  message: string;
  retryable?: boolean;
  required_permission?: string;
}

export type ThemePreference = 'light' | 'dark' | 'system';

export interface KeyProfile {
  id: string;
  hubUrl: string;
  clientId: string;
  name: string;
  clientPublicKey: string; // SPKI DER base64url
  userPublicKey: string; // SPKI DER base64url
  encryptedClientKey: string; // base64url
  encryptedUserKey: string; // base64url
  salt: string; // base64url
  ivClient: string; // base64url
  ivUser: string; // base64url
  iterations: number;
  createdAt: string;
}

export interface KeyBackupBundle {
  format: 'mcphub-web-key-backup-v1';
  exportedAt: string;
  profile: KeyProfile;
}

export interface UnlockedKeyMaterial {
  clientPrivateKey: CryptoKey;
  userPrivateKey: CryptoKey;
  clientPublicKey: string;
  userPublicKey: string;
}

export interface PairingSession {
  id: string;
  code: string;
  poll_secret: string;
  hubUrl: string;
  name: string;
  passphraseTemp?: never;
  profileDraft: KeyProfile;
}

export interface IssuedTokenResult {
  id: string;
  token: string;
}

export interface HubRouteState {
  path: string;
  search: string;
}

/* ---- mcphub v0.1.6 Admin & Resource Types ---- */

export interface AdminOverview {
  principals: number;
  calls_active: number;
  approvals_pending: number;
  jobs_active: number;
  ai_tasks_running: number;
  files_latest: number;
  uploads_pending: number;
  mail_total: number;
  board_threads: number;
}

export interface AdminMailItem {
  seq: number;
  cursor?: Cursor;
  id: string;
  sender_id: string;
  sender_name?: string;
  from_id?: string;
  subject: string;
  excerpt: string;
  reply_to?: string;
  reply_to_subject?: string;
  thread_subject?: string;
  urgency?: string;
  thread_id?: string;
  priority?: MailPriority | string;
  status_tag?: MailStatusTag | string;
  refs?: MailRef[];
  sent_at?: string;
  attachment_ids?: string[];
  attachments?: MailAttachmentInfo[];
  recipients: string[];
  to?: string[];
  cc?: string[];
  bcc?: string[];
  to_names?: Record<string, string>;
  cc_names?: Record<string, string>;
  bcc_names?: Record<string, string>;
  is_bcc?: boolean;
  /** mcphub v0.2.2 #41: Owner already read this mail (as a recipient). */
  read_by_owner?: boolean;
  /** mcphub v0.2.2 #41: Number of mails in the same thread (>=1). */
  thread_count?: number;
  /** mcphub v0.2.2 #41: Mail carries at least one attachment. */
  has_attachments?: boolean;
  created_at: string;
}

export interface AdminMailRecipientStatus {
  principal_id: string;
  role?: 'to' | 'cc' | 'bcc' | string;
  name?: string;
  read: boolean;
  read_at?: string;
}

export interface AdminMailDetail {
  seq: number;
  cursor?: Cursor;
  id: string;
  sender_id: string;
  sender_name?: string;
  from_id?: string;
  subject: string;
  body: string;
  reply_to?: string;
  reply_to_subject?: string;
  thread_subject?: string;
  urgency?: string;
  thread_id?: string;
  priority?: MailPriority | string;
  status_tag?: MailStatusTag | string;
  refs?: MailRef[];
  sent_at?: string;
  created_at: string;
  recipients: AdminMailRecipientStatus[];
  read_status?: AdminMailRecipientStatus[];
  my_read_at?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  to_names?: Record<string, string>;
  cc_names?: Record<string, string>;
  bcc_names?: Record<string, string>;
  is_bcc?: boolean;
  attachment_ids: string[];
  attachments?: MailAttachmentInfo[];
}

export interface MailNotificationSummary {
  to: boolean;
  cc: boolean;
  bcc: boolean;
  notified_ids: string[];
  call_ids: string[];
}

export interface SendMailResult {
  id: string;
  mail_id?: string;
  thread_id?: string;
  from_id?: string;
  sent_at?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  attachment_ids?: string[];
  refs?: MailRef[];
  calls: CreatedCall[];
  notification?: MailNotificationSummary;
}

export interface SendMailParams {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  body: string;
  attachment_ids?: string[];
  reply_to?: string;
  urgency?: string;
  priority?: MailPriority | string;
  thread_id?: string;
  status_tag?: MailStatusTag | string;
  notify_to?: boolean;
  notify_cc?: boolean;
  notify_bcc?: boolean;
  refs?: MailRef[];
  create_call?: boolean;
  not_before?: string;
  expires_at?: string;
  detail_ref?: string;
}

// /api/v1/mail-and-call does NOT accept `create_call` (calls are always created for notify targets).
export type SendMailAndCallParams = Omit<SendMailParams, 'create_call'>;

export interface AdminFileItem extends SharedFileItem {
  logical_id?: string;
  version?: number;
  is_latest?: boolean;
  /** Resolved owner display name (v0.2.2 #38 stats / directory fallback). */
  owner_name?: string;
}

export interface FileOwnerStats {
  owner_id: string;
  owner_name?: string;
  file_count: number;
  used_bytes: number;
}

/** GET /api/admin/files/stats (mcphub v0.2.2 #38). */
export interface FileStats {
  limit_bytes: number;
  used_bytes: number;
  free_bytes: number;
  file_count: number;
  version_count: number;
  upload_pending_count: number;
  upload_pending_bytes: number;
  by_owner: FileOwnerStats[];
  updated_at?: string;
}

export interface FileVersionItem {
  id: string;
  owner_id: string;
  name: string;
  size: number;
  sha256: string;
  created_at: string;
  logical_id: string;
  version: number;
  is_latest: boolean;
}

export interface UploadItem {
  id: string;
  owner_id: string;
  name: string;
  size: number;
  part_size: number;
  received_parts: number;
  created_at: string;
}

export interface AdminJobItem {
  cursor?: Cursor;
  id: string;
  device_id: string;
  device_name?: string;
  requester_id: string;
  requester_name?: string;
  kind: string;
  state: string;
  exit_code?: number;
  truncated?: boolean;
  created_at: string;
  updated_at: string;
  /** v0.2.1 readable payload details. */
  command?: string;
  payload_summary?: string;
  action_detail?: unknown;
  summary?: string;
  shell?: string;
  cwd?: string;
  timeout_sec?: number;
  elevated?: boolean;
  /** Window target metadata returned by adminGetJob / listAdminJobs (mcphub #33, #22). */
  window_id?: string;
  window_title?: string;
  app?: string;
}

export interface AdminSignItem {
  device_id: string;
  state: SignState | string;
  reason?: string;
  set_by: string;
  expired: boolean;
  expires_at?: string;
}

export interface AdminAiTaskItem {
  cursor?: Cursor;
  id: string;
  requester_id: string;
  requester_name?: string;
  state: string;
  model?: string;
  created_at: string;
}

export interface DeviceTransferItem {
  job_id: string;
  kind: string;
  requester_id: string;
  path: string;
  name?: string;
  file_id?: string;
  size: number;
  sha256?: string;
  received: number;
  created_at: string;
}

export interface TokenInfo {
  id: string;
  principal_id: string;
  type: string;
  label?: string;
  client_id?: string;
  created_at: string;
  revoked: boolean;
  reauth_until?: string;
  expires_at?: string;
  revoked_at?: string;
}

export interface OAuthRequestItem {
  id: string;
  client_id: string;
  client_name: string;
  redirect_uri: string;
  expires_at: string;
}

export interface OAuthClientInfo {
  id: string;
  name: string;
  redirect_uris: string[];
  principal_id?: string;
  created_at: string;
}

export interface PendingPairingItem {
  id: string;
  name: string;
  expires_at: string;
}

export interface BoardThreadItem {
  seq: number;
  cursor?: Cursor;
  id: string;
  title: string;
  creator_id: string;
  creator_name?: string;
  pinned: boolean;
  locked: boolean;
  post_count: number;
  created_at: string;
  updated_at: string;
  /** Optional last-post preview fields (sandbox / future Hub enrichment, #15). */
  last_post_excerpt?: string;
  last_post_author_id?: string;
  last_post_author_name?: string;
  last_post_at?: string;
  /** True when the Owner has unread posts in this thread (#15). */
  unread?: boolean;
  unread_count?: number;
}

export interface BoardPostItem {
  seq: number;
  id: string;
  author_id: string;
  author_name?: string;
  body: string;
  reply_to?: string;
  created_at: string;
}

export interface BoardThreadDetail {
  thread: Omit<BoardThreadItem, 'post_count'>;
  posts: BoardPostItem[];
  next_after: number;
}

export interface AiModelInfo {
  id: string;
  name: string;
  thinking: boolean;
}

export interface AiModelsResponse {
  default_model: string;
  fallback_models: string[];
  items: AiModelInfo[];
}

export interface WhoamiInfo {
  id: string;
  name: string;
  kind: PrincipalKind;
  disabled: boolean;
  wake_policy?: string;
  wake_detail?: string;
  board_id?: string;
  last_seen_at?: string;
}

export interface DirectoryEntry {
  id: string;
  name: string;
  kind: PrincipalKind;
  disabled: boolean;
  online?: boolean;
  mail_enabled?: boolean;
  wake_policy?: string;
  wake_detail?: string;
  last_seen_at?: string | null;
}

export type MailAndCallResult = SendMailResult;

/* ---- mcphub v0.1.8 / v0.2.0 Monitoring, Briefing, Screen Logs & Access ---- */

export type ActivityKind = 'mail' | 'call' | 'board' | 'file' | 'cmd' | 'input' | 'approval' | 'stop';

export const ACTIVITY_KINDS: readonly ActivityKind[] = [
  'mail',
  'call',
  'board',
  'file',
  'cmd',
  'input',
  'approval',
  'stop',
] as const;

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  mail: 'メール',
  call: '呼び出し',
  board: '掲示板',
  file: 'ファイル',
  cmd: 'コマンド',
  input: '画面入力',
  approval: '承認',
  stop: '緊急停止',
};

export interface ActivityItem {
  id: string;
  cursor?: Cursor;
  kind: ActivityKind | string;
  at: string;
  actor_id: string;
  actor_name?: string;
  actor_kind?: string;
  target_id: string;
  target_name?: string;
  target_kind?: string;
  ai_to_ai: boolean;
  flagged: boolean;
  flag_reason?: string;
  summary: string;
  ref_type?: string;
  ref_id?: string;
  /** v0.2.1 resolved label of the referenced object (mail subject, call label, file name ...). */
  ref_label?: string;
  ref_sub?: string;
  ref_target?: string | { type?: string; id?: string; route?: string; exists?: boolean };
  /** v0.2.1 optional action details when an activity row carries command / input info. */
  command?: string;
  payload_summary?: string;
  action_detail?: unknown;
  reviewed: boolean;
  review_status?: 'ok' | 'note' | string;
  review_note?: string;
  reviewed_by?: string;
  reviewed_by_name?: string;
  reviewed_at?: string;
}

export interface ActivityListParams extends ListQueryParams {
  kind?: string;
  only_ai_to_ai?: boolean;
  flagged?: boolean;
  actor?: string;
  target?: string;
}

export interface ActivityReviewResult {
  id: string;
  reviewed: boolean;
  review_status: 'ok' | 'note' | string;
  review_note: string;
  reviewed_by: string;
  reviewed_by_name?: string;
  reviewed_at: string;
}

export interface AdminBadges {
  pending_approvals: number;
  pending_pairings: number;
  pending_oauth: number;
  unread_calls: number;
  flagged_activity: number;
  active_stops: number;
  /** mcphub v0.2.2 #42: board threads with unread posts for the Owner (#15). */
  unread_threads?: number;
  /** mcphub v0.2.2 #41: unread mails addressed to the Owner. */
  unread_mail_owner?: number;
}

export interface ScreenLogItem {
  seq: number;
  cursor?: Cursor;
  id: string;
  at: string;
  actor_id: string;
  actor_kind: string;
  actor_name?: string;
  device_id: string;
  device_name?: string;
  window_id: string;
  window_title?: string;
  /** Application/process name paired with window_title in the unified label (#22). */
  app?: string;
  capture_id: string;
  action: string;
  /** v0.2.1 structured input detail (coordinates, keys, text, window info ...). */
  action_detail?: unknown;
  payload_summary?: string;
  command?: string;
  has_image: boolean;
  size: number;
  mime?: string;
  width?: number;
  height?: number;
  image_url?: string;
}

/** GET /api/admin/dashboard response (mcphub v0.2.1). */
export interface AdminDashboard {
  counts: Partial<AdminOverview> & { active_stops?: number; devices?: number; devices_online?: number; flagged_activity?: number };
  active_stops: StopEntry[];
  pending_approvals: ApprovalItem[];
  devices: DeviceInfo[];
  pending_pairings: PendingPairingItem[];
  recent_audit: AuditEntry[];
}

export interface ScreenLogListParams extends ListQueryParams {
  device_id?: string;
  actor_id?: string;
  has_image?: boolean;
}

export interface BriefingDevice {
  id: string;
  name: string;
  online: boolean;
  stopped: boolean;
  sign: string;
  os: string;
  display: string;
  capabilities: string[];
}

export interface BriefingStop {
  scope: string;
  target?: string;
  reason?: string;
}

export interface BriefingPermissionsSummary {
  allow: string[];
  approve: string[];
  deny: string[];
}

export interface BriefingResponse {
  me: {
    id: string;
    name: string;
    kind: PrincipalKind;
    board_id?: string;
  };
  /** mcphub v0.2.2: Hub version included in the briefing (#31/#20). */
  hub_version?: string;
  unread_calls: number;
  unread_mail: number;
  unread_threads?: number;
  devices: BriefingDevice[];
  active_stops: BriefingStop[];
  permissions_summary: BriefingPermissionsSummary;
  /** Headings only (progressive retrieval, v0.2.2 #37). */
  guides?: GuideSummary[];
  guides_hint?: string;
}

/** GET /api/v1/meta (public Hub identity & compatibility, mcphub v0.2.2 #31). */
export interface HubMeta {
  name: string;
  version: string;
  api_version?: string;
  min_hubctl_version?: string;
  min_webui_version?: string;
  min_agent_version?: string;
  time?: string;
}

export interface AccessCheckRequest {
  permission: PermissionName | string;
  device_id?: string;
  path?: string;
}

export interface AccessCheckResult {
  decision: 'allow' | 'require_approval' | 'deny' | 'stopped' | string;
  allowed_now: boolean;
  needs_approval: boolean;
  stopped: boolean;
  reason: string;
}

export interface GuideSummary {
  id: string;
  title: string;
  summary: string;
  when_to_use?: string;
}

export interface GuideDetail extends GuideSummary {
  body: string;
  kind?: string;
  sort_order?: number;
  version?: number;
  updated_at?: string;
  updated_by?: string;
}

export type GuideProposalStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';

export interface GuideProposalItem {
  id: string;
  guide_id: string;
  action: 'update' | 'create' | string;
  base_version: number;
  title: string;
  summary: string;
  when_to_use: string;
  status: GuideProposalStatus | string;
  author_id: string;
  author_name?: string;
  note: string;
  created_at: string;
  decided_by?: string;
  decided_by_name?: string;
  decided_at?: string;
  decision_reason?: string;
  revised_from?: string;
  applied_version?: number;
}

export interface GuideProposalDetail extends GuideProposalItem {
  body: string;
  /** Current guide when the proposal targets an existing guide (or null). */
  current_guide?: GuideDetail | null;
  /** True when current_guide.version > base_version (#37). */
  base_version_stale?: boolean;
}

export interface GuideProposalInput {
  guide_id?: string;
  title: string;
  summary?: string;
  when_to_use?: string;
  body: string;
  base_version?: number;
  note?: string;
  revised_from?: string;
}

export interface ClipboardJobResponse {
  text?: string;
  job_id?: string;
  state?: string;
  approval_id?: string;
}

export interface UIElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UIElement {
  id: string;
  role: string;
  name?: string;
  value?: string;
  enabled: boolean;
  focused?: boolean;
  bounds?: UIElementRect;
  bounds_norm?: UIElementRect;
  center?: { x: number; y: number };
  children?: UIElement[];
}

export type WindowElementsResponse = UIElement[] | { job_id?: string; state?: string; approval_id?: string };

export type DeviceOS = '' | 'windows' | 'macos' | 'linux' | 'android' | 'ios';
export const DEVICE_OS_OPTIONS: readonly DeviceOS[] = ['', 'windows', 'macos', 'linux', 'android', 'ios'] as const;

export type DeviceDisplay = '' | 'desktop' | 'x11' | 'wayland' | 'mobile' | 'headless';
export const DEVICE_DISPLAY_OPTIONS: readonly DeviceDisplay[] = ['', 'desktop', 'x11', 'wayland', 'mobile', 'headless'] as const;

export interface DeviceCapabilities {
  os: DeviceOS | string;
  display: DeviceDisplay | string;
  capabilities: string[];
}

export interface BoardRotateParams {
  notify_mail?: boolean;
  notify_call?: boolean;
  subject?: string;
  body?: string;
  message?: string;
  urgency?: Urgency | string;
}

export interface BoardRotateResult {
  principal_id: string;
  board_id: string;
  mail_id?: string;
  call_id?: string;
  notified_mail: boolean;
  notified_call: boolean;
}

export interface WriteTextFileResult {
  id: string;
  name: string;
  size: number;
  sha256: string;
  logical_id: string;
  version: number;
  is_latest: boolean;
  created_at: string;
}

/* ---- mcphub v0.2.2 #25: unified audit log (GET /api/admin/logs) — WebUI #8 ---- */

/** Kind vocabulary accepted by GET /api/admin/logs (kind=). */
export type UnifiedLogKind =
  | 'all'
  | 'op'
  | 'command'
  | 'mail'
  | 'call'
  | 'board'
  | 'file'
  | 'approval'
  | 'stop'
  | 'security'
  | 'admin';

export interface UnifiedLogRef {
  type: string;
  id: string;
  exists?: boolean;
  label?: string;
  sub?: string;
  route?: string;
}

export interface UnifiedLogImage {
  /** GET /api/admin/screen/logs/{logId}/image (blob; fetched through the signed client). */
  url: string;
  mime?: string;
  width?: number;
  height?: number;
}

export interface UnifiedLogDetail {
  text?: string;
  action?: string;
  target?: string;
  command?: string;
  cwd?: string;
  elevated?: boolean;
  exit_code?: number;
  job_id?: string;
  job_state?: string;
  payload_summary?: string;
  action_detail?: unknown;
  app?: string;
  capture_id?: string;
  [key: string]: unknown;
}

/** One row of the unified audit log (audit + screen_logs merged by the Hub). */
export interface UnifiedLogItem {
  /** `audit:<seq>` for audit rows, the screen log id for op/command rows. */
  id: string;
  seq: number;
  at: string;
  source: 'audit' | 'op' | string;
  kind: UnifiedLogKind | string;
  summary: string;
  actor_id?: string;
  actor_name?: string;
  actor_kind?: string;
  device_id?: string;
  device_name?: string;
  window_id?: string;
  window_title?: string;
  /** `タイトル（アプリ名） #ID` (Hub-computed, optional). */
  window_label?: string;
  ref?: UnifiedLogRef | null;
  allowed?: boolean;
  read?: boolean;
  detail?: UnifiedLogDetail | null;
  image?: UnifiedLogImage | null;
  action?: string;
  target?: string;
  has_image?: boolean;
  /** Opaque composite cursor (`lcur_...`) of this row. */
  cursor?: Cursor;
  job_id?: string;
  app?: string;
}

export interface UnifiedLogListParams {
  kind?: UnifiedLogKind | string;
  /** ok/fail (allow/deny alias) — rows with allowed=false are 拒否. */
  result?: string;
  /** Actor id or principal name. */
  actor?: string;
  q?: string;
  limit?: number;
  before?: Cursor;
  include_read?: boolean;
}

export interface UnifiedLogListResponse extends ListEnvelope<UnifiedLogItem> {
  items: UnifiedLogItem[];
  order?: 'asc' | 'desc' | string;
  has_more?: boolean;
  next_before?: Cursor;
  limit?: number;
  kind?: string;
  include_read?: boolean;
}

