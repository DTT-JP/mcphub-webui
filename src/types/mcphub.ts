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
  { id: 'all', label: '全権限（11種）', description: 'オーナー向け全権限', permissions: ALL_PERMISSIONS },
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
  requester_id: string;
  job_id?: string;
  permissions: string[];
  summary: string;
  /** Omitted by mcphub GET /api/admin/approvals (server always filters WHERE state='pending'). */
  state?: string;
  device_id?: string;
  path?: string;
  file_id?: string;
  expires_at?: string;
  valid_until?: string;
}

export interface OAuthRequestDetail {
  client_name: string;
  client_id: string;
  redirect_uri: string;
  expires_at: string;
}

export interface SettingBound {
  value: number;
  default: number;
  min: number;
  max: number;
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
  version?: string;
  cpu?: number;
  mem_used?: number;
  mem_total?: number;
  sign?: DeviceSign;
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
  id: string;
  creator_id?: string;
  target_id: string;
  kind?: CallKind | string;
  urgency: Urgency | string;
  state: CallState;
  claim_id?: string;
  not_before?: string;
  expires_at?: string;
  detail_ref?: string;
  result_ref?: string;
  updated_at: string;
}

export interface MailItem {
  seq: number;
  id: string;
  sender_id: string;
  subject: string;
  body: string;
  reply_to?: string;
  urgency?: string;
  attachment_ids?: string[];
  created_at: string;
  read_at?: string;
}

export interface AiTaskItem {
  task_id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | string;
  prompt?: string;
  model?: string;
  result?: string;
  error?: string;
  created_at?: string;
}

export interface PaginatedResponse<T> {
  items: T[];
  next_after: number;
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
  id: string;
  sender_id: string;
  subject: string;
  excerpt: string;
  reply_to?: string;
  urgency?: string;
  recipients: string[];
  created_at: string;
}

export interface AdminMailRecipientStatus {
  principal_id: string;
  read: boolean;
  read_at?: string;
}

export interface AdminMailDetail {
  seq: number;
  id: string;
  sender_id: string;
  subject: string;
  body: string;
  reply_to?: string;
  urgency?: string;
  created_at: string;
  recipients: AdminMailRecipientStatus[];
  attachment_ids: string[];
}

export interface AdminFileItem extends SharedFileItem {
  logical_id?: string;
  version?: number;
  is_latest?: boolean;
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
  id: string;
  device_id: string;
  requester_id: string;
  kind: string;
  state: string;
  exit_code?: number;
  truncated?: boolean;
  created_at: string;
  updated_at: string;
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
  id: string;
  requester_id: string;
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
  id: string;
  title: string;
  creator_id: string;
  pinned: boolean;
  locked: boolean;
  post_count: number;
  created_at: string;
  updated_at: string;
}

export interface BoardPostItem {
  seq: number;
  id: string;
  author_id: string;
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
  wake_policy?: string;
  wake_detail?: string;
  last_seen_at?: string;
}

export interface MailAndCallResult {
  mail_id: string;
  calls: Array<{ id: string; target_id: string; urgency: string; expires_at?: string }>;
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

