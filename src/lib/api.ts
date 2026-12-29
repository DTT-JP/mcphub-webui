import type {
  AccessCheckRequest,
  AccessCheckResult,
  ActivityItem,
  ActivityListParams,
  ActivityReviewResult,
  AdminAiTaskItem,
  AdminAiTaskListParams,
  AiTaskListParams,
  AdminBadges,
  AdminDashboard,
  AdminFileItem,
  AdminJobItem,
  AdminMailDetail,
  AdminMailItem,
  AdminOverview,
  AdminSignItem,
  AiModelsResponse,
  AiTaskItem,
  ApiErrorPayload,
  ApprovalItem,
  ApprovalListParams,
  AuditEntry,
  AuditListParams,
  BoardListParams,
  BoardRotateParams,
  BoardRotateResult,
  BoardThreadDetail,
  BoardThreadItem,
  BriefingResponse,
  CallItem,
  CallListParams,
  ClientInfo,
  ClipboardJobResponse,
  CreateCallResult,
  CreatedCall,
  Cursor,
  DeviceCapabilities,
  DeviceFileEntry,
  DeviceInfo,
  DeviceSign,
  DeviceTransferItem,
  DirectoryEntry,
  FileListParams,
  FileStats,
  FileVersionItem,
  Grant,
  GuideDetail,
  GuideProposalDetail,
  GuideProposalInput,
  GuideProposalItem,
  GuideSummary,
  HubMeta,
  IssuedTokenResult,
  LiveScreenshotFrame,
  JobListParams,
  JobStatus,
  ListEnvelope,
  ListQueryParams,
  MailAndCallResult,
  MailItem,
  MailListParams,
  OAuthClientInfo,
  OAuthDecisionResult,
  OAuthRequestDetail,
  OAuthRequestItem,
  PaginatedResponse,
  PendingPairingItem,
  Principal,
  ScreenLogItem,
  ScreenLogListParams,
  ScreenshotOptions,
  ScreenshotResult,
  SendMailAndCallParams,
  SendMailParams,
  SendMailResult,
  SettingsMap,
  SharedFileItem,
  SignState,
  StopEntry,
  StopScope,
  TokenInfo,
  UnifiedLogListParams,
  UnifiedLogListResponse,
  UnlockedKeyMaterial,
  UploadItem,
  VersionedGrants,
  WhoamiInfo,
  WindowElementsResponse,
  WindowInfo,
  WriteTextFileResult,
} from '../types/mcphub';
import { base64ToText, REGISTER_CHALLENGE, signMcphubRequest } from './crypto';
import {
  buildListQuery,
  getOAuthRedirectUri,
  isRetryableApiError,
  isUnsupportedApiError,
  joinWindowsPath,
  nextNumericEtag,
  normalizeGrantsEtag,
  normalizeSha256IfMatch,
} from './rules';

export class HubApiError extends Error {
  public readonly payload: ApiErrorPayload;
  constructor(payload: ApiErrorPayload) {
    super(payload.message || payload.code);
    this.name = 'HubApiError';
    this.payload = payload;
  }
}

function isRateLimited(err: unknown): boolean {
  const payload = (err as { payload?: Partial<ApiErrorPayload> } | null | undefined)?.payload;
  return Boolean(payload && (payload.status === 429 || payload.code === 'rate_limited'));
}

/** Per-call cache control. `skipCache: true` always hits the network (issue #4). */
export interface CacheOptions {
  skipCache?: boolean;
}

/**
 * GET responses are cached only for list collections (first paint / back navigation)
 * so polling, single-item GETs and SSE-triggered refetches never see a stale 20s entry (#4).
 */
export const CACHEABLE_LIST_PATHS: ReadonlySet<string> = new Set([
  '/api/admin/clients',
  '/api/admin/approvals',
  '/api/admin/stops',
  '/api/v1/devices',
  '/api/admin/principals',
  '/api/admin/tokens',
  '/api/admin/sessions',
  '/api/admin/oauth/requests',
  '/api/admin/oauth/clients',
  '/api/admin/signs',
  '/api/admin/jobs',
  '/api/admin/files',
  '/api/admin/uploads',
  '/api/admin/calls',
  '/api/admin/mail',
  '/api/admin/ai/tasks',
  '/api/v1/files',
  '/api/v1/calls',
  '/api/v1/mail',
  '/api/v1/ai/tasks',
  '/api/v1/board/threads',
  '/api/admin/audit',
  '/api/admin/logs',
  '/api/admin/activity',
  '/api/admin/screen/logs',
  '/api/v1/directory',
  '/api/v1/guides',
  '/api/admin/pairing/pending',
  '/api/v1/ai/models',
]);

/** True only for GET requests to list collections (query string ignored). */
export function isCacheableListRequest(uriWithQuery: string): boolean {
  const path = uriWithQuery.split('?')[0];
  return CACHEABLE_LIST_PATHS.has(path);
}

export interface AdminStreamEvent {
  /** SSE `event:` name: audit | activity | badges | screen_log | job | mail | call | board | approval ... */
  event: string;
  data: unknown;
}

export interface AdminEventStreamParams {
  signal: AbortSignal;
  lastEventId?: number;
  /** Called for `event: audit` entries (kept for compatibility). */
  onEvent?: (entry: AuditEntry) => void;
  /** Called for every parsed SSE event, including v0.2.1 typed events. */
  onAnyEvent?: (ev: AdminStreamEvent) => void;
  onConnected?: () => void;
  onError?: (err: Error) => void;
}

export interface HubClientAdapter {
  readonly isSandbox: boolean;
  readonly hubUrl: string;

  // Session & auth
  reauth(): Promise<{ valid_until: string }>;
  logout(): Promise<void>;
  /** Best-effort pagehide logout (McpHubApiClient only): pre-signs a logout request in advance. */
  prepareLogoutKeepalive?(): Promise<void>;
  /** Fire-and-forget keepalive logout with the pre-signed ticket. Returns false when no ticket is ready. */
  logoutKeepalive?(): boolean;
  /** Increment the GET-cache generation and drop cached entries matching prefix (all when omitted). (#4) */
  invalidate(prefix?: string): void;
  getWhoami(opts?: CacheOptions): Promise<WhoamiInfo>;
  getDirectory(opts?: CacheOptions): Promise<DirectoryEntry[]>;
  /** GET /api/v1/meta — public Hub version & compatibility floors (#20). */
  getMeta(opts?: CacheOptions): Promise<HubMeta>;

  // Overview (v0.1.6) / dashboard (v0.2.1)
  getAdminOverview(opts?: CacheOptions): Promise<AdminOverview>;
  getDashboard(opts?: CacheOptions): Promise<AdminDashboard>;
  getBadges(opts?: CacheOptions): Promise<AdminBadges>;

  // v0.2.1 single-item GET endpoints (404 on older Hubs) — never cached (skipCache forced)
  getAdminCall(id: string, opts?: CacheOptions): Promise<CallItem>;
  getAdminApproval(id: string, opts?: CacheOptions): Promise<ApprovalItem>;
  getAdminActivity(id: string, opts?: CacheOptions): Promise<ActivityItem>;
  getAdminScreenLog(id: string, opts?: CacheOptions): Promise<ScreenLogItem>;
  getAdminJob(id: string, opts?: CacheOptions): Promise<AdminJobItem>;
  getAdminFile(id: string, opts?: CacheOptions): Promise<AdminFileItem>;
  getAdminPrincipal(id: string, opts?: CacheOptions): Promise<Principal>;
  getAdminAiTask(id: string, opts?: CacheOptions): Promise<AdminAiTaskItem>;
  getAdminBoardThread(id: string, after?: number, opts?: CacheOptions): Promise<BoardThreadDetail>;
  listAuditActionTypes(opts?: CacheOptions): Promise<string[]>;

  // Clients, pairing, sessions (v0.1.6)
  listClients(opts?: CacheOptions): Promise<ClientInfo[]>;
  revokeClient(id: string): Promise<void>;
  listPendingPairings(opts?: CacheOptions): Promise<PendingPairingItem[]>;
  approvePairing(code: string): Promise<void>;
  listSessions(opts?: CacheOptions): Promise<TokenInfo[]>;
  revokeSession(id: string): Promise<void>;

  // Approvals
  listApprovals(params?: ApprovalListParams | Cursor, opts?: CacheOptions): Promise<ApprovalItem[]>;
  decideApproval(id: string, decision: 'allow' | 'deny', validForSec?: number, reason?: string): Promise<void>;

  // OAuth consent & management (v0.1.6)
  listOAuthRequests(opts?: CacheOptions): Promise<OAuthRequestItem[]>;
  getOAuthRequest(id: string, opts?: CacheOptions): Promise<OAuthRequestDetail>;
  decideOAuth(id: string, decision: 'allow' | 'deny'): Promise<OAuthDecisionResult>;
  listOAuthClients(opts?: CacheOptions): Promise<OAuthClientInfo[]>;
  deleteOAuthClient(id: string): Promise<void>;

  // Emergency stops
  listStops(opts?: CacheOptions): Promise<StopEntry[]>;
  addStop(params: { scope: StopScope; target?: string; reason?: string }): Promise<StopEntry>;
  deleteStop(id: string): Promise<void>;

  // Devices, jobs, signs, transfers & remote ops
  listDevices(opts?: CacheOptions): Promise<DeviceInfo[]>;
  getSign(deviceId: string, opts?: CacheOptions): Promise<DeviceSign>;
  /** Optional proactive-reauth deadline sync (McpHubApiClient only). */
  noteReauthValidUntil?(iso: string): void;
  getReauthValidUntil?(): string | null;
  putSign(deviceId: string, params: { state: SignState; reason?: string; ttl_sec?: number }): Promise<DeviceSign>;
  listAdminSigns(opts?: CacheOptions): Promise<AdminSignItem[]>;
  adminDeleteSign(deviceId: string): Promise<void>;
  listAdminJobs(params?: JobListParams | Cursor, opts?: CacheOptions): Promise<AdminJobItem[]>;
  adminCancelJob(jobId: string): Promise<void>;
  getDeviceTransfers(deviceId: string): Promise<DeviceTransferItem[]>;
  listWindows(deviceId: string): Promise<{ job_id?: string; windows: WindowInfo[]; state?: string }>;
  takeScreenshot(deviceId: string, windowId: string, opts?: ScreenshotOptions): Promise<ScreenshotResult>;
  /** Raw binary live frame (fetch → blob + X-Mcphub-* headers, #18/#26/#27). */
  takeLiveScreenshot(deviceId: string, windowId: string, opts?: ScreenshotOptions): Promise<LiveScreenshotFrame>;
  sendWindowInput(deviceId: string, windowId: string, body: Record<string, unknown>): Promise<JobStatus>;
  setWindowState(deviceId: string, windowId: string, body: Record<string, unknown>): Promise<JobStatus>;
  createCommandJob(deviceId: string, params: { command: string; cwd?: string; elevated?: boolean; timeout_sec?: number; wait_sec?: number; summary?: string; reason?: string }): Promise<JobStatus>;
  getJob(jobId: string, after?: number, opts?: CacheOptions): Promise<JobStatus>;
  cancelJob(jobId: string): Promise<void>;
  listDeviceFiles(deviceId: string, path: string): Promise<DeviceFileEntry[]>;
  readDeviceFile(deviceId: string, path: string): Promise<{ content: string; etag?: string; sha256?: string; size?: number }>;
  writeDeviceFile(deviceId: string, path: string, content: string, ifMatch?: string): Promise<void>;
  deleteDeviceFile(deviceId: string, path: string): Promise<{ approval_id?: string }>;
  filePush(deviceId: string, path: string, name?: string): Promise<JobStatus>;
  filePull(deviceId: string, fileId: string, path: string, ifMatch?: string): Promise<JobStatus>;
  getClipboard(deviceId: string): Promise<ClipboardJobResponse>;
  setClipboard(deviceId: string, text: string): Promise<ClipboardJobResponse>;
  getWindowElements(deviceId: string, windowId: string): Promise<WindowElementsResponse>;
  setDeviceCapabilities(principalId: string, params: DeviceCapabilities): Promise<DeviceCapabilities & { id: string }>;

  // Shared files, admin files, versions, text edit & uploads (v0.1.6)
  listSharedFiles(params?: FileListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<SharedFileItem>>;
  listAdminFiles(after?: Cursor, opts?: CacheOptions): Promise<AdminFileItem[]>;
  /** GET /api/admin/files/stats — storage usage / count / owner breakdown (#13/#38). */
  getFileStats(opts?: CacheOptions): Promise<FileStats>;
  fetchSharedFileBlob(fileId: string, signal?: AbortSignal): Promise<{ blob: Blob; contentType: string }>;
  fetchAdminFileBlob(fileId: string, signal?: AbortSignal): Promise<{ blob: Blob; contentType: string }>;
  downloadSharedFile(fileId: string, name: string): Promise<void>;
  downloadAdminFile(fileId: string, name: string): Promise<void>;
  deleteSharedFile(fileId: string): Promise<{ approval_id?: string }>;
  adminDeleteFile(fileId: string): Promise<void>;
  listFileVersions(fileId: string): Promise<{ logical_id: string; items: FileVersionItem[] }>;
  writeTextFile(params: { name: string; content: string; mode?: 'create' | 'overwrite' | 'append'; if_match?: string }): Promise<WriteTextFileResult>;
  updateTextFile(fileId: string, params: { content: string; mode?: 'overwrite' | 'append'; if_match?: string }): Promise<WriteTextFileResult>;
  listAdminUploads(opts?: CacheOptions): Promise<UploadItem[]>;
  deleteAdminUpload(uploadId: string): Promise<void>;
  startUpload(params: { name: string; size: number; sha256: string }): Promise<{ upload_id: string; part_size: number }>;
  getUploadStatus(uploadId: string, opts?: CacheOptions): Promise<{ part_size: number; parts: number[] }>;
  uploadPart(uploadId: string, partNum: number, chunk: Uint8Array): Promise<void>;
  completeUpload(uploadId: string, sha256: string): Promise<SharedFileItem>;

  // Calls, mail, admin comms & board threads (v0.1.6 / v0.1.8)
  listCalls(params?: CallListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<CallItem>>;
  listAdminCalls(params?: CallListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<CallItem>>;
  adminCancelCall(id: string): Promise<void>;
  getBoard(boardId: string): Promise<CallItem[]>;
  createCall(params: { target_id: string; kind: string; urgency?: string; detail_ref?: string; not_before?: string; expires_at?: string }): Promise<CreateCallResult>;
  actCall(id: string, action: 'claim' | 'renew' | 'done' | 'failed' | 'snooze' | 'cancel', body?: Record<string, unknown>): Promise<Record<string, unknown>>;
  listMail(params?: MailListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<MailItem>>;
  getMail(id: string, opts?: CacheOptions): Promise<MailItem>;
  listAdminMail(params?: MailListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<AdminMailItem>>;
  getAdminMail(id: string, opts?: CacheOptions): Promise<AdminMailDetail>;
  /** DELETE /api/admin/mail/{id} — Owner deletes a mail (#41, #11). */
  adminDeleteMail(id: string): Promise<void>;
  sendMail(params: SendMailParams): Promise<SendMailResult>;
  sendMailAndCall(params: SendMailAndCallParams): Promise<MailAndCallResult>;
  listBoardThreads(params?: BoardListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<BoardThreadItem>>;
  getBoardThread(id: string, after?: number, opts?: CacheOptions): Promise<BoardThreadDetail>;
  createBoardThread(params: { title: string; body: string; notify_targets?: string[]; urgency?: string }): Promise<{ id: string; post_id: string; calls?: CreatedCall[] }>;
  createBoardPost(threadId: string, params: { body: string; reply_to?: string; notify_targets?: string[]; urgency?: string }): Promise<{ id: string; thread_id: string; calls?: CreatedCall[] }>;
  adminUpdateBoardThread(id: string, params: { pinned?: boolean; locked?: boolean }): Promise<{ id: string; pinned: boolean; locked: boolean }>;
  adminDeleteBoardThread(id: string): Promise<void>;
  /** DELETE /api/admin/board/posts/{id} — Owner deletes a single post (#42, #15). */
  adminDeleteBoardPost(postId: string): Promise<void>;
  /** POST /api/v1/board/threads/{id}/read — mark a thread read up to a seq (#42, #15). */
  markBoardThreadRead(threadId: string, lastReadSeq?: number): Promise<{ thread_id: string; last_read_seq: number; read_at: string }>;

  // AI tasks & models (v0.1.6 / v0.2.0)
  listAiModels(opts?: CacheOptions): Promise<AiModelsResponse>;
  listAiTasks(params?: AiTaskListParams | Cursor, opts?: CacheOptions): Promise<ListEnvelope<AiTaskItem>>;
  listAdminAiTasks(params?: AdminAiTaskListParams | Cursor, opts?: CacheOptions): Promise<AdminAiTaskItem[]>;
  adminCancelAiTask(taskId: string): Promise<void>;
  createAiTask(params: { prompt: string; file_ids?: string[]; model?: string; purpose?: string; thinking_level?: string; thinking_budget?: number }): Promise<{ task_id: string; model?: string }>;
  getAiTask(taskId: string, opts?: CacheOptions): Promise<AiTaskItem>;

  // Principals, tokens, notify/wake, grants, capabilities & board rotation (v0.2.0)
  listPrincipals(opts?: CacheOptions): Promise<Principal[]>;
  addPrincipal(params: { name: string; kind: 'ai' | 'device' }): Promise<Principal>;
  setPrincipalDisabled(id: string, disabled: boolean): Promise<void>;
  renamePrincipal(id: string, name: string): Promise<void>;
  setPrincipalNotify(id: string, params: { notify_email?: string; notify_enabled?: boolean }): Promise<void>;
  setPrincipalWake(id: string, params: { wake_policy?: string; wake_detail?: string }): Promise<void>;
  deletePrincipal(id: string): Promise<void>;
  rotateBoardId(principalId: string, params?: BoardRotateParams): Promise<BoardRotateResult>;
  listAdminTokens(opts?: CacheOptions): Promise<TokenInfo[]>;
  listPrincipalTokens(principalId: string, opts?: CacheOptions): Promise<TokenInfo[]>;
  issueToken(principalId: string, params: { label: string; expires_in_sec?: number }): Promise<IssuedTokenResult>;
  revokeToken(tokenId: string): Promise<void>;
  getGrants(principalId: string): Promise<VersionedGrants>;
  putGrants(principalId: string, grants: Grant[], ifMatch: string): Promise<VersionedGrants>;

  // Settings & audit (v0.1.8 list params)
  getSettings(opts?: CacheOptions): Promise<SettingsMap>;
  putSettings(patch: Record<string, number>): Promise<SettingsMap>;
  listAudit(params?: AuditListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<AuditEntry>>;
  /** GET /api/admin/logs — unified audit log (audit + screen_logs, mcphub v0.2.2 #25 / WebUI #8). */
  listLogs(params?: UnifiedLogListParams, opts?: CacheOptions): Promise<UnifiedLogListResponse>;

  // v0.1.8 / v0.2.0 — monitoring timeline, screen logs, briefing, guides & access pre-check
  listActivity(params?: ActivityListParams | Cursor, opts?: CacheOptions): Promise<ListEnvelope<ActivityItem>>;
  reviewActivity(id: string, params: { status: 'ok' | 'note'; note?: string }): Promise<ActivityReviewResult>;
  listScreenLogs(params?: ScreenLogListParams | Cursor, opts?: CacheOptions): Promise<ListEnvelope<ScreenLogItem>>;
  fetchScreenLogImage(logId: string, opts?: { signal?: AbortSignal; dedupe?: boolean }): Promise<{ blob: Blob; contentType: string }>;
  streamAdminEvents(params: AdminEventStreamParams): Promise<void>;
  getBriefing(opts?: CacheOptions): Promise<BriefingResponse>;
  checkAccess(params: AccessCheckRequest): Promise<AccessCheckResult>;
  listGuides(opts?: CacheOptions): Promise<GuideSummary[]>;
  getGuide(id: string, opts?: CacheOptions): Promise<GuideDetail>;
  // Guide change proposals (mcphub v0.2.2 #37, #14)
  listGuideProposals(params?: { status?: string; guide_id?: string }, opts?: CacheOptions): Promise<GuideProposalItem[]>;
  getGuideProposal(id: string, opts?: CacheOptions): Promise<GuideProposalDetail>;
  createGuideProposal(input: GuideProposalInput): Promise<{ id: string; status: string }>;
  submitGuideUpdateProposal(guideId: string, input: GuideProposalInput): Promise<{ id: string; status: string }>;
  withdrawGuideProposal(id: string): Promise<Record<string, unknown>>;
  decideGuideProposal(id: string, decision: 'approve' | 'reject', reason?: string): Promise<Record<string, unknown>>;
}

async function parseError(res: Response): Promise<HubApiError> {
  let body: Partial<ApiErrorPayload> = {};
  try {
    body = (await res.json()) as Partial<ApiErrorPayload>;
  } catch {
    // non-json error
  }
  return new HubApiError({
    status: res.status,
    code: body.code || `http_${res.status}`,
    message: body.message || res.statusText || '通信エラーが発生しました',
    retryable: body.retryable ?? (res.status === 429 || res.status >= 500),
    required_permission: body.required_permission,
  });
}

function appendQuery(baseQuery: string, extra: Record<string, string | number | boolean | undefined | null>): string {
  const params = new URLSearchParams(baseQuery.startsWith('?') ? baseQuery.slice(1) : baseQuery);
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v));
  }
  const q = params.toString();
  return q ? `?${q}` : '';
}

function cursorOf(params?: ListQueryParams | Cursor): Cursor {
  if (typeof params === 'number' || typeof params === 'string') return params;
  return params?.after ?? 0;
}

async function fetchJson<T>(url: string, init: RequestInit): Promise<{ data: T; headers: Headers }> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new HubApiError({
      status: 0,
      code: 'network_error',
      message: 'Hub へ接続できませんでした',
      retryable: true,
    });
  }
  if (!res.ok) {
    throw await parseError(res);
  }
  if (res.status === 204) {
    return { data: undefined as T, headers: res.headers };
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    return { data: (await res.json()) as T, headers: res.headers };
  }
  return { data: (await res.text()) as T, headers: res.headers };
}

export async function startClientPairing(params: {
  hubUrl: string;
  name: string;
  keys: UnlockedKeyMaterial;
}): Promise<{ id: string; code: string; poll_secret: string }> {
  const uri = '/api/v1/pairing';
  const body = JSON.stringify({
    name: params.name.trim(),
    kind: 'client',
    client_key: params.keys.clientPublicKey,
    user_key: params.keys.userPublicKey,
  });
  const [clientSig, userSig] = await Promise.all([
    signMcphubRequest(params.keys.clientPrivateKey, 'client', REGISTER_CHALLENGE, 'POST', uri, body),
    signMcphubRequest(params.keys.userPrivateKey, 'user', REGISTER_CHALLENGE, 'POST', uri, body),
  ]);
  const { data } = await fetchJson<{ id: string; code: string; poll_secret: string }>(`${params.hubUrl}${uri}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Challenge': REGISTER_CHALLENGE,
      'X-Client-Signature': clientSig,
      'X-User-Signature': userSig,
    },
    body,
  });
  return data;
}

export async function pollClientPairing(params: {
  hubUrl: string;
  pairingId: string;
  pollSecret: string;
}): Promise<{ status?: string; state?: string; client_id?: string }> {
  const uri = `/api/v1/pairing/${encodeURIComponent(params.pairingId)}`;
  const { data } = await fetchJson<{ status?: string; state?: string; client_id?: string }>(`${params.hubUrl}${uri}`, {
    method: 'GET',
    headers: { 'X-Poll-Secret': params.pollSecret },
  });
  return data;
}

export async function fetchChallenge(hubUrl: string, clientId: string): Promise<string> {
  const { data } = await fetchJson<{ challenge: string }>(`${hubUrl}/api/v1/auth/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId }),
  });
  return data.challenge;
}

export async function loginWithKeys(params: {
  hubUrl: string;
  clientId: string;
  keys: UnlockedKeyMaterial;
}): Promise<{ token: string; expires_at: string }> {
  const challenge = await fetchChallenge(params.hubUrl, params.clientId);
  const uri = '/api/v1/auth/login';
  const body = JSON.stringify({ client_id: params.clientId });
  const [clientSig, userSig] = await Promise.all([
    signMcphubRequest(params.keys.clientPrivateKey, 'client', challenge, 'POST', uri, body),
    signMcphubRequest(params.keys.userPrivateKey, 'user', challenge, 'POST', uri, body),
  ]);
  const { data } = await fetchJson<{ token: string; expires_at: string }>(`${params.hubUrl}${uri}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Challenge': challenge,
      'X-Client-Signature': clientSig,
      'X-User-Signature': userSig,
    },
    body,
  });
  return data;
}

export class McpHubApiClient implements HubClientAdapter {
  public readonly isSandbox = false;
  public readonly hubUrl: string;
  private readonly clientId: string;
  private readonly keys: UnlockedKeyMaterial;
  private readonly token: string;
  private readonly onReauthRequired?: () => Promise<boolean>;
  private readonly onUnauthorized?: (err: HubApiError) => void;
  private readonly grantsEtagCache = new Map<string, string>();

  // ---- Phase 1 perf plumbing ----
  private readonly cacheTtlMs: number;
  private readonly maxConcurrent: number;
  private readonly retryBaseMs: number;
  private readonly maxTries: number;
  private readonly getCache = new Map<string, { at: number; data: unknown; headers: Headers }>();
  private readonly getInflight = new Map<string, Promise<{ data: unknown; headers: Headers }>>();
  private cacheGeneration = 0;
  private readonly inflight = new Map<string, Promise<unknown>>();
  private activeCount = 0;
  private readonly waitQueue: Array<() => void> = [];
  private readonly challengePool: Array<{ value: string; expiresAt: number }> = [];
  private challengeBatchSupported: boolean | null = null;
  private challengePrefetch: Promise<void> | null = null;
  private liveScreenshotUnsupported = false;
  private reauthDeadlineMs: number | null = null;
  private logoutTicket: { challenge: string; clientSig: string; at: number } | null = null;
  private lastUnauthorizedNoticeAt = 0;

  constructor(opts: {
    hubUrl: string;
    clientId: string;
    keys: UnlockedKeyMaterial;
    token: string;
    onReauthRequired?: () => Promise<boolean>;
    /** Called once (throttled) when the Hub rejects the session with 401 (unauthorized etc.). */
    onUnauthorized?: (err: HubApiError) => void;
    /** Short in-memory GET cache TTL (default 20s, 0 disables). */
    cacheTtlMs?: number;
    /** Max concurrent signed requests (default 4). */
    maxConcurrent?: number;
    /** Base delay for 429 / network retries (default 350ms). */
    retryBaseMs?: number;
    /** Max attempts including the first (default 3). */
    maxTries?: number;
  }) {
    this.hubUrl = opts.hubUrl;
    this.clientId = opts.clientId;
    this.keys = opts.keys;
    this.token = opts.token;
    this.onReauthRequired = opts.onReauthRequired;
    this.onUnauthorized = opts.onUnauthorized;
    this.cacheTtlMs = opts.cacheTtlMs ?? 20_000;
    this.maxConcurrent = Math.max(1, opts.maxConcurrent ?? 4);
    this.retryBaseMs = opts.retryBaseMs ?? 350;
    this.maxTries = Math.max(1, opts.maxTries ?? 3);
  }

  noteReauthValidUntil(iso: string): void {
    const t = Date.parse(iso);
    if (Number.isFinite(t)) this.reauthDeadlineMs = t;
  }

  getReauthValidUntil(): string | null {
    return this.reauthDeadlineMs === null ? null : new Date(this.reauthDeadlineMs).toISOString();
  }

  /**
   * Invalidates cached GET responses and advances the cache generation (#4).
   * With a prefix only matching request URIs are dropped; without one the whole cache is cleared.
   * In-flight responses from the previous generation are not written back.
   */
  invalidate(prefix?: string): void {
    this.cacheGeneration += 1;
    if (!prefix) {
      this.getCache.clear();
      return;
    }
    for (const key of Array.from(this.getCache.keys())) {
      const space = key.indexOf(' ');
      const uri = space >= 0 ? key.slice(space + 1) : key;
      if (uri.startsWith(prefix)) this.getCache.delete(key);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  }

  /** Shows the re-login prompt at most once every 5 seconds for 401 responses (#3). */
  private notifyUnauthorized(err: HubApiError): void {
    if (!this.onUnauthorized) return;
    const now = Date.now();
    if (now - this.lastUnauthorizedNoticeAt < 5000) return;
    this.lastUnauthorizedNoticeAt = now;
    try {
      this.onUnauthorized(err);
    } catch {
      // listener errors must never break requests
    }
  }

  private backoffMs(attempt: number): number {
    const base = this.retryBaseMs * Math.pow(2, Math.max(0, attempt - 1));
    const jitter = Math.random() * Math.min(base * 0.5, 400);
    return base + jitter;
  }

  /** Runs fn while holding one of maxConcurrent slots. */
  private async withSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeCount >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.waitQueue.push(resolve));
    }
    this.activeCount += 1;
    try {
      return await fn();
    } finally {
      this.activeCount -= 1;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  /** Drains the challenge pool / refills via the batch endpoint (v0.2.1) or single mode (v0.2.0). */
  private async acquireChallenge(): Promise<string> {
    const popLive = (): string | null => {
      const now = Date.now();
      while (this.challengePool.length > 0) {
        const entry = this.challengePool.shift()!;
        if (entry.expiresAt > now) return entry.value;
      }
      return null;
    };
    const first = popLive();
    if (first) {
      this.maybePrefetchChallenges();
      return first;
    }
    if (this.challengeBatchSupported !== false) {
      if (!this.challengePrefetch) this.maybePrefetchChallenges();
      if (this.challengePrefetch) await this.challengePrefetch.catch(() => undefined);
      const fromBatch = popLive();
      if (fromBatch) {
        this.maybePrefetchChallenges();
        return fromBatch;
      }
    }
    // Single-challenge mode (older Hub or batch not yet supported).
    return fetchChallenge(this.hubUrl, this.clientId);
  }

  private maybePrefetchChallenges(): void {
    if (this.challengeBatchSupported === false || this.challengePrefetch) return;
    const now = Date.now();
    const live = this.challengePool.filter((c) => c.expiresAt > now).length;
    if (live >= 4) return;
    this.challengePrefetch = (async () => {
      const ttlMs = 50_000; // challenge_sec default 60s; keep a safety margin
      const post = async (count?: number) => {
        const body = count ? JSON.stringify({ client_id: this.clientId, count }) : JSON.stringify({ client_id: this.clientId });
        const { data } = await fetchJson<{ challenge?: string; challenges?: string[] }>(
          `${this.hubUrl}/api/v1/auth/challenge`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body },
        );
        return data;
      };
      try {
        if (this.challengeBatchSupported === null) {
          try {
            const data = await post(12);
            if (Array.isArray(data.challenges) && data.challenges.length > 0) {
              this.challengeBatchSupported = true;
              const at = Date.now();
              for (const ch of data.challenges) if (typeof ch === 'string' && ch) this.challengePool.push({ value: ch, expiresAt: at + ttlMs });
              if (this.challengePool.length === 0 && data.challenge) {
                this.challengePool.push({ value: data.challenge, expiresAt: at + ttlMs });
              }
            } else {
              // Older Hub ignores `count`/rejects it and returns only {challenge}.
              this.challengeBatchSupported = false;
              if (data.challenge) this.challengePool.push({ value: data.challenge, expiresAt: Date.now() + ttlMs });
            }
          } catch (err) {
            // v0.2.0 Hub uses DisallowUnknownFields: {count} -> 400 bad_args. Fall back to single mode once.
            if (
              err instanceof HubApiError &&
              (err.payload.status === 400 || err.payload.status === 404 || err.payload.status === 405) &&
              !isRateLimited(err)
            ) {
              this.challengeBatchSupported = false;
              const data = await post();
              if (data.challenge) this.challengePool.push({ value: data.challenge, expiresAt: Date.now() + ttlMs });
            } else {
              throw err;
            }
          }
        } else {
          const data = await post(12);
          if (Array.isArray(data.challenges) && data.challenges.length > 0) {
            const at = Date.now();
            for (const ch of data.challenges) if (typeof ch === 'string' && ch) this.challengePool.push({ value: ch, expiresAt: at + ttlMs });
          } else if (data.challenge) {
            this.challengePool.push({ value: data.challenge, expiresAt: Date.now() + ttlMs });
          }
        }
      } catch {
        // Refill is best effort; acquireChallenge handles a hard failure.
      } finally {
        this.challengePrefetch = null;
      }
    })();
  }

  private async signedExecOnce(
    method: string,
    uriWithQuery: string,
    rawBody: string | Uint8Array | ArrayBuffer,
    needUser: boolean,
    extraHeaders?: Record<string, string>,
    contentType?: string,
  ): Promise<{ data: unknown; headers: Headers; status: number }> {
    const challenge = await this.acquireChallenge();
    const clientSig = await signMcphubRequest(
      this.keys.clientPrivateKey,
      'client',
      challenge,
      method,
      uriWithQuery,
      rawBody,
    );
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      'X-Challenge': challenge,
      'X-Client-Signature': clientSig,
      ...(extraHeaders ?? {}),
    };
    if (needUser) {
      headers['X-User-Signature'] = await signMcphubRequest(
        this.keys.userPrivateKey,
        'user',
        challenge,
        method,
        uriWithQuery,
        rawBody,
      );
    }
    if (contentType && !headers['Content-Type']) headers['Content-Type'] = contentType;

    const fetchBody: BodyInit | undefined =
      rawBody === ''
        ? undefined
        : typeof rawBody === 'string'
          ? rawBody
          : rawBody instanceof Uint8Array
            ? new Uint8Array(rawBody)
            : rawBody;

    const res = await fetchJson<unknown>(`${this.hubUrl}${uriWithQuery}`, {
      method,
      headers,
      body: fetchBody,
    });
    return { ...res, status: 200 };
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    uriWithQuery: string,
    opts?: {
      json?: unknown;
      binary?: Uint8Array | ArrayBuffer;
      headers?: Record<string, string>;
      needUserSig?: boolean;
      skipAutoReauth?: boolean;
      /** Do not trigger the session-expired re-login prompt on 401 (used by auth calls). */
      skipAuthPrompt?: boolean;
      /** Skip GET cache / in-flight dedupe (e.g. SSE or fresh reads). */
      skipCache?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<{ data: T; headers: Headers }> {
    const upperMethod = method.toUpperCase();
    const rawBody: string | Uint8Array | ArrayBuffer =
      opts?.binary !== undefined
        ? opts.binary
        : opts?.json !== undefined
          ? JSON.stringify(opts.json)
          : '';
    const isLogout = uriWithQuery === '/api/v1/auth/logout';
    const needUser = opts?.needUserSig ?? (upperMethod !== 'GET' && !isLogout);
    const contentType =
      opts?.json !== undefined ? 'application/json' : opts?.binary !== undefined ? 'application/octet-stream' : undefined;

    const getKey = `${upperMethod} ${uriWithQuery}`;
    // List collections only: single-item GETs, polling and SSE-triggered refetches always bypass the cache (#4).
    const useCache =
      upperMethod === 'GET' && !opts?.skipCache && this.cacheTtlMs > 0 && isCacheableListRequest(uriWithQuery);
    if (useCache) {
      const hit = this.getCache.get(getKey);
      if (hit && Date.now() - hit.at < this.cacheTtlMs) {
        // Preserve the original response headers (e.g. ETag) alongside cached data.
        return { data: hit.data as T, headers: new Headers(hit.headers) };
      }
      const pending = this.getInflight.get(getKey);
      if (pending) {
        const res = await pending;
        return { data: res.data as T, headers: new Headers(res.headers) };
      }
    }

    const run = async (): Promise<{ data: T; headers: Headers }> => {
      const generation = this.cacheGeneration;
      let attempt = 1;
      let reauthedOnce = false;
      for (;;) {
        if (opts?.signal?.aborted) {
          throw new HubApiError({ status: 0, code: 'aborted', message: 'リクエストを中止しました', retryable: false });
        }
        try {
          const res = await this.withSlot(() =>
            this.signedExecOnce(upperMethod, uriWithQuery, rawBody, needUser, opts?.headers, contentType),
          );
          if (useCache && generation === this.cacheGeneration) {
            this.getCache.set(getKey, { at: Date.now(), data: res.data, headers: new Headers(res.headers) });
          }
          if (upperMethod !== 'GET') {
            this.cacheGeneration += 1;
            this.getCache.clear();
          }
          return { data: res.data as T, headers: new Headers(res.headers) };
        } catch (err) {
          // A failed mutation (e.g. 412 precondition_failed) also makes cached GETs stale.
          if (upperMethod !== 'GET') {
            this.cacheGeneration += 1;
            this.getCache.clear();
          }
          if (
            err instanceof HubApiError &&
            err.payload.code === 'reauth_required' &&
            !opts?.skipAutoReauth &&
            this.onReauthRequired &&
            !reauthedOnce
          ) {
            reauthedOnce = true;
            const ok = await this.onReauthRequired();
            if (ok) continue;
          }
          if (err instanceof HubApiError && err.payload.status === 401 && !opts?.skipAuthPrompt) {
            this.notifyUnauthorized(err);
          }
          if (attempt < this.maxTries && isRetryableApiError(err) && !opts?.signal?.aborted) {
            await this.sleep(this.backoffMs(attempt));
            attempt += 1;
            continue;
          }
          throw err;
        }
      }
    };

    if (useCache) {
      let tracked: Promise<{ data: unknown; headers: Headers }>;
      tracked = run()
        .then((r) => ({ data: r.data as unknown, headers: new Headers(r.headers) }))
        .finally(() => {
          if (this.getInflight.get(getKey) === tracked) this.getInflight.delete(getKey);
        });
      this.getInflight.set(getKey, tracked);
      const res = await tracked;
      return { data: res.data as T, headers: new Headers(res.headers) };
    }
    return run();
  }

  private async signedFetchBlob(
    uri: string,
    opts?: { skipAutoReauth?: boolean; skipAuthPrompt?: boolean; signal?: AbortSignal; dedupe?: boolean },
  ): Promise<{ blob: Blob; contentType: string }> {
    const key = `BLOB ${uri}`;
    if (opts?.dedupe !== false) {
      const pending = this.inflight.get(key);
      if (pending) return (await pending) as { blob: Blob; contentType: string };
    }
    const doFetchOnce = async (): Promise<{ blob: Blob; contentType: string }> => {
      const challenge = await this.acquireChallenge();
      const clientSig = await signMcphubRequest(this.keys.clientPrivateKey, 'client', challenge, 'GET', uri, '');
      let res: Response;
      try {
        res = await fetch(`${this.hubUrl}${uri}`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.token}`,
            'X-Challenge': challenge,
            'X-Client-Signature': clientSig,
          },
          signal: opts?.signal,
        });
      } catch {
        if (opts?.signal?.aborted) {
          throw new HubApiError({ status: 0, code: 'aborted', message: 'リクエストを中止しました', retryable: false });
        }
        throw new HubApiError({
          status: 0,
          code: 'network_error',
          message: 'Hub へ接続できませんでした',
          retryable: true,
        });
      }
      if (!res.ok) throw await parseError(res);
      const blob = await res.blob();
      return { blob, contentType: res.headers.get('content-type') || blob.type || '' };
    };

    const run = async (): Promise<{ blob: Blob; contentType: string }> => {
      let attempt = 1;
      let reauthedOnce = false;
      for (;;) {
        if (opts?.signal?.aborted) {
          throw new HubApiError({ status: 0, code: 'aborted', message: 'リクエストを中止しました', retryable: false });
        }
        try {
          return await this.withSlot(doFetchOnce);
        } catch (err) {
          if (
            err instanceof HubApiError &&
            err.payload.code === 'reauth_required' &&
            !opts?.skipAutoReauth &&
            this.onReauthRequired &&
            !reauthedOnce
          ) {
            reauthedOnce = true;
            const ok = await this.onReauthRequired();
            if (ok) continue;
          }
          if (err instanceof HubApiError && err.payload.status === 401 && !opts?.skipAuthPrompt) {
            this.notifyUnauthorized(err);
          }
          if (attempt < this.maxTries && isRetryableApiError(err) && !opts?.signal?.aborted) {
            await this.sleep(this.backoffMs(attempt));
            attempt += 1;
            continue;
          }
          throw err;
        }
      }
    };

    const execPromise = run();
    if (opts?.dedupe !== false) {
      const tracked = execPromise.finally(() => {
        if (this.inflight.get(key) === tracked) this.inflight.delete(key);
      });
      this.inflight.set(key, tracked as Promise<unknown>);
      return tracked;
    }
    return execPromise;
  }

  async reauth(): Promise<{ valid_until: string }> {
    const { data } = await this.request<{ valid_until: string }>('POST', '/api/v1/auth/reauth', {
      needUserSig: true,
      skipAutoReauth: true,
      skipAuthPrompt: true,
      skipCache: true,
    });
    if (data?.valid_until) this.noteReauthValidUntil(data.valid_until);
    return data;
  }

  async logout(): Promise<void> {
    await this.request<void>('POST', '/api/v1/auth/logout', {
      needUserSig: false,
      skipAutoReauth: true,
      skipAuthPrompt: true,
    });
  }

  /**
   * Best-effort logout on pagehide (#3): a Hub logout needs a one-time challenge signed with
   * the client key, which cannot be awaited while the page is unloading. Pre-sign a ticket
   * while the page is alive and refresh it before the challenge TTL runs out.
   */
  async prepareLogoutKeepalive(): Promise<void> {
    if (this.logoutTicket && Date.now() - this.logoutTicket.at < 30_000) return;
    const challenge = await this.acquireChallenge();
    const clientSig = await signMcphubRequest(this.keys.clientPrivateKey, 'client', challenge, 'POST', '/api/v1/auth/logout', '');
    this.logoutTicket = { challenge, clientSig, at: Date.now() };
  }

  logoutKeepalive(): boolean {
    if (!this.logoutTicket) return false;
    const { challenge, clientSig } = this.logoutTicket;
    // Single-use challenge: clear it so a normal logout later uses a fresh one.
    this.logoutTicket = null;
    try {
      void fetch(`${this.hubUrl}/api/v1/auth/logout`, {
        method: 'POST',
        keepalive: true,
        headers: {
          Authorization: `Bearer ${this.token}`,
          'X-Challenge': challenge,
          'X-Client-Signature': clientSig,
        },
      }).catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  }

  async listClients(opts?: CacheOptions): Promise<ClientInfo[]> {
    const { data } = await this.request<{ items: ClientInfo[] }>('GET', '/api/admin/clients', opts);
    return data.items ?? [];
  }

  async revokeClient(id: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/clients/${encodeURIComponent(id)}`);
  }

  async approvePairing(code: string): Promise<void> {
    await this.request<void>('POST', '/api/admin/pairing/approve', { json: { code: code.trim() } });
  }

  async listApprovals(params?: ApprovalListParams | Cursor, opts?: CacheOptions): Promise<ApprovalItem[]> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      status: obj?.status,
      state: obj?.state,
      from: obj?.from,
      risk: obj?.risk,
    });
    const { data } = await this.request<{ items: ApprovalItem[] }>('GET', `/api/admin/approvals${qs}`, opts);
    // Older Hubs omitted `state` for the pending-only list; v0.2.0 always returns it.
    return (data.items ?? []).map((item) => ({
      ...item,
      state: item.state || 'pending',
    }));
  }

  async decideApproval(id: string, decision: 'allow' | 'deny', validForSec?: number, reason?: string): Promise<void> {
    const body: Record<string, unknown> = { decision };
    if (decision === 'allow' && validForSec && validForSec > 0) body.valid_for_sec = validForSec;
    if (reason && reason.trim()) body.reason = reason.trim();
    await this.request<void>('POST', `/api/admin/approvals/${encodeURIComponent(id)}`, { json: body });
  }

  async getOAuthRequest(id: string, opts?: CacheOptions): Promise<OAuthRequestDetail> {
    const { data } = await this.request<OAuthRequestDetail>('GET', `/api/admin/oauth/requests/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async decideOAuth(id: string, decision: 'allow' | 'deny'): Promise<OAuthDecisionResult> {
    const { data } = await this.request<{ redirect_uri?: string; principal_id?: string }>(
      'POST',
      `/api/admin/oauth/requests/${encodeURIComponent(id)}`,
      { json: { decision } },
    );
    // mcphub internal/hub/oauth.go:327 returns {"redirect_uri": "...", "principal_id": "..."}.
    const redirectUri = getOAuthRedirectUri(data);
    if (!redirectUri) {
      throw new HubApiError({
        status: 502,
        code: 'bad_response',
        message: 'Hub の OAuth 応答に redirect_uri が含まれていませんでした。',
      });
    }
    return { redirect_uri: redirectUri, principal_id: data.principal_id };
  }

  async listStops(opts?: CacheOptions): Promise<StopEntry[]> {
    const { data } = await this.request<{ items: StopEntry[] }>('GET', '/api/admin/stops', opts);
    return data.items ?? [];
  }

  async addStop(params: { scope: StopScope; target?: string; reason?: string }): Promise<StopEntry> {
    const { data } = await this.request<StopEntry>('POST', '/api/admin/stops', { json: params });
    return data;
  }

  async deleteStop(id: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/stops/${encodeURIComponent(id)}`);
  }

  async listDevices(opts?: CacheOptions): Promise<DeviceInfo[]> {
    const { data } = await this.request<{ items: DeviceInfo[] }>('GET', '/api/v1/devices', opts);
    return data.items ?? [];
  }

  async getSign(deviceId: string, opts?: CacheOptions): Promise<DeviceSign> {
    const { data } = await this.request<DeviceSign>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/sign`,
      { skipCache: opts?.skipCache ?? true },
    );
    return data;
  }

  async putSign(deviceId: string, params: { state: SignState; reason?: string; ttl_sec?: number }): Promise<DeviceSign> {
    const { data } = await this.request<DeviceSign>('PUT', `/api/v1/devices/${encodeURIComponent(deviceId)}/sign`, {
      json: params,
    });
    return data;
  }

  async listWindows(deviceId: string): Promise<{ job_id?: string; windows: WindowInfo[]; state?: string }> {
    const { data } = await this.request<unknown>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/windows`,
    );
    const normalizeWindow = (raw: Record<string, unknown>): WindowInfo => {
      const rect = (raw.rect && typeof raw.rect === 'object' ? raw.rect : undefined) as
        | { x?: number; y?: number; width?: number; height?: number }
        | undefined;
      return {
        window_id: String(raw.window_id ?? ''),
        title: String(raw.title ?? '(無題のウィンドウ)'),
        process: typeof raw.process === 'string' ? raw.process : undefined,
        rect: rect
          ? {
              x: Number(rect.x ?? 0),
              y: Number(rect.y ?? 0),
              width: Number(rect.width ?? 0),
              height: Number(rect.height ?? 0),
            }
          : undefined,
        x: rect ? Number(rect.x ?? 0) : typeof raw.x === 'number' ? raw.x : undefined,
        y: rect ? Number(rect.y ?? 0) : typeof raw.y === 'number' ? raw.y : undefined,
        width: rect ? Number(rect.width ?? 0) : typeof raw.width === 'number' ? raw.width : undefined,
        height: rect ? Number(rect.height ?? 0) : typeof raw.height === 'number' ? raw.height : undefined,
        foreground: typeof raw.foreground === 'boolean' ? raw.foreground : undefined,
        minimized: typeof raw.minimized === 'boolean' ? raw.minimized : undefined,
        elevated: typeof raw.elevated === 'boolean' ? raw.elevated : undefined,
        monitor:
          typeof raw.monitor === 'number' || typeof raw.monitor === 'string' ? raw.monitor : undefined,
        dpi: typeof raw.dpi === 'number' ? raw.dpi : undefined,
      };
    };

    if (Array.isArray(data)) {
      return {
        state: 'succeeded',
        windows: data
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map(normalizeWindow),
      };
    }

    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const list = Array.isArray(obj.windows)
      ? obj.windows
      : Array.isArray(obj.items)
        ? obj.items
        : [];
    return {
      job_id: typeof obj.job_id === 'string' ? obj.job_id : undefined,
      state: typeof obj.state === 'string' ? obj.state : undefined,
      windows: list
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map(normalizeWindow),
    };
  }

  private screenshotQuery(opts?: ScreenshotOptions): string {
    const params = new URLSearchParams();
    if (opts?.binary) params.set('binary', 'true');
    if (opts?.format) params.set('format', opts.format);
    if (opts?.quality && opts.quality > 0) params.set('quality', String(Math.round(opts.quality)));
    if (opts?.max_width && opts.max_width > 0) params.set('max_width', String(Math.round(opts.max_width)));
    const q = params.toString();
    return q ? `?${q}` : '';
  }

  private screenshotBody(opts?: ScreenshotOptions): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    if (opts?.live) body.live = true;
    if (opts?.format) body.format = opts.format;
    if (opts?.quality && opts.quality > 0) body.quality = Math.round(opts.quality);
    if (opts?.max_width && opts.max_width > 0) body.max_width = Math.round(opts.max_width);
    return body;
  }

  async takeScreenshot(deviceId: string, windowId: string, opts?: ScreenshotOptions): Promise<ScreenshotResult> {
    const uri = `/api/v1/devices/${encodeURIComponent(deviceId)}/windows/${encodeURIComponent(windowId)}/screenshot`;
    let data: Record<string, unknown>;
    const liveBody = opts?.live === true && !this.liveScreenshotUnsupported;
    const richOpts = Boolean(opts?.format || opts?.quality || opts?.max_width);
    const body = this.screenshotBody({ ...opts, live: liveBody });
    try {
      ({ data } = await this.request<Record<string, unknown>>('POST', uri, { json: body }));
    } catch (err) {
      // If a stricter Hub rejects the optional live / format / quality hints, retry once without them.
      if ((liveBody || richOpts) && err instanceof HubApiError && (err.payload.status === 400 || err.payload.status === 422)) {
        if (liveBody) this.liveScreenshotUnsupported = true;
        ({ data } = await this.request<Record<string, unknown>>('POST', uri, { json: liveBody ? { live: true } : {} }));
      } else {
        throw err;
      }
    }
    if (data.state === 'awaiting_approval') {
      throw new HubApiError({
        status: 202,
        code: 'approval_required',
        message: 'スクリーンショット撮影は承認待ちに入りました',
      });
    }
    if (typeof data.job_id === 'string' && !data.image_base64 && !data.image_url && !data.data) {
      throw new HubApiError({
        status: 202,
        code: 'job_pending',
        message: `撮影がタイムアウト待機中です (job_id: ${data.job_id})。再試行してください。`,
      });
    }
    const rectObj = (data.rect && typeof data.rect === 'object' ? data.rect : undefined) as
      | { x?: number; y?: number; width?: number; height?: number }
      | undefined;
    const width = Number(rectObj?.width ?? data.width ?? 1280);
    const height = Number(rectObj?.height ?? data.height ?? 720);
    const mimeType = typeof data.mime_type === 'string' && data.mime_type ? data.mime_type : 'image/png';
    const imageBase64 =
      typeof data.image_base64 === 'string'
        ? data.image_base64
        : typeof data.data === 'string'
          ? data.data
          : undefined;
    const imageUrl =
      typeof data.image_url === 'string' && data.image_url
        ? data.image_url
        : imageBase64
          ? `data:${mimeType};base64,${imageBase64}`
          : '';
    return {
      capture_id: String(data.capture_id ?? ''),
      window_id: windowId,
      rect: rectObj
        ? {
            x: Number(rectObj.x ?? 0),
            y: Number(rectObj.y ?? 0),
            width,
            height,
          }
        : undefined,
      width,
      height,
      dpi: typeof data.dpi === 'number' ? data.dpi : undefined,
      mime_type: mimeType,
      image_base64: imageBase64,
      image_url: imageUrl,
      captured_at: String(data.captured_at ?? new Date().toISOString()),
      window_title: typeof data.window_title === 'string' ? data.window_title : undefined,
      app: typeof data.app === 'string' ? data.app : undefined,
    };
  }

  /**
   * Signed POST that reads the raw response body as a Blob (no JSON parsing) and exposes
   * response headers. Used for the binary screenshot/live-frame path (#18/#26/#27).
   */
  private async signedBinaryPost(uriWithQuery: string, jsonBody: unknown, signal?: AbortSignal): Promise<{ blob: Blob; headers: Headers; contentType: string }> {
    const rawBody = JSON.stringify(jsonBody);
    const doFetchOnce = async (): Promise<{ blob: Blob; headers: Headers; contentType: string }> => {
      const challenge = await this.acquireChallenge();
      const [clientSig, userSig] = await Promise.all([
        signMcphubRequest(this.keys.clientPrivateKey, 'client', challenge, 'POST', uriWithQuery, rawBody),
        signMcphubRequest(this.keys.userPrivateKey, 'user', challenge, 'POST', uriWithQuery, rawBody),
      ]);
      let res: Response;
      try {
        res = await fetch(`${this.hubUrl}${uriWithQuery}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.token}`,
            'X-Challenge': challenge,
            'X-Client-Signature': clientSig,
            'X-User-Signature': userSig,
            'Content-Type': 'application/json',
          },
          body: rawBody,
          signal,
        });
      } catch {
        if (signal?.aborted) {
          throw new HubApiError({ status: 0, code: 'aborted', message: 'リクエストを中止しました', retryable: false });
        }
        throw new HubApiError({ status: 0, code: 'network_error', message: 'Hub へ接続できませんでした', retryable: true });
      }
      if (!res.ok) throw await parseError(res);
      const blob = await res.blob();
      return { blob, headers: res.headers, contentType: res.headers.get('content-type') || blob.type || '' };
    };
    let attempt = 1;
    let reauthedOnce = false;
    for (;;) {
      if (signal?.aborted) {
        throw new HubApiError({ status: 0, code: 'aborted', message: 'リクエストを中止しました', retryable: false });
      }
      try {
        return await this.withSlot(doFetchOnce);
      } catch (err) {
        if (
          err instanceof HubApiError &&
          err.payload.code === 'reauth_required' &&
          this.onReauthRequired &&
          !reauthedOnce
        ) {
          reauthedOnce = true;
          const ok = await this.onReauthRequired();
          if (ok) continue;
        }
        if (err instanceof HubApiError && err.payload.status === 401) this.notifyUnauthorized(err);
        if (attempt < this.maxTries && isRetryableApiError(err) && !signal?.aborted) {
          await this.sleep(this.backoffMs(attempt));
          attempt += 1;
          continue;
        }
        throw err;
      }
    }
  }

  async takeLiveScreenshot(deviceId: string, windowId: string, opts?: ScreenshotOptions): Promise<LiveScreenshotFrame> {
    const uri =
      `/api/v1/devices/${encodeURIComponent(deviceId)}/windows/${encodeURIComponent(windowId)}/screenshot` +
      this.screenshotQuery({ binary: true, format: opts?.format ?? 'jpeg', quality: opts?.quality, max_width: opts?.max_width });
    const body: Record<string, unknown> = { binary: true, live: opts?.live !== false };
    if (opts?.format ?? 'jpeg') body.format = opts?.format ?? 'jpeg';
    if (opts?.quality && opts.quality > 0) body.quality = Math.round(opts.quality);
    if (opts?.max_width && opts.max_width > 0) body.max_width = Math.round(opts.max_width);
    const { blob, headers, contentType } = await this.signedBinaryPost(uri, body);
    const ct = (contentType || 'image/jpeg').toLowerCase();
    if (ct.includes('application/json')) {
      // Hub ignored binary:true (older version) — surface as unsupported so callers can fall back.
      throw new HubApiError({ status: 404, code: 'not_found', message: 'この Hub はバイナリのライブ画面に未対応です' });
    }
    const num = (name: string, fallback = 0) => {
      const raw = headers.get(name);
      const n = raw ? Number(raw) : NaN;
      return Number.isFinite(n) ? n : fallback;
    };
    const width = num('X-Mcphub-Width', 1280);
    const height = num('X-Mcphub-Height', 720);
    const rect = {
      x: num('X-Mcphub-Rect-X', 0),
      y: num('X-Mcphub-Rect-Y', 0),
      width: num('X-Mcphub-Rect-Width', width),
      height: num('X-Mcphub-Rect-Height', height),
    };
    return {
      blob,
      capture: {
        capture_id: headers.get('X-Mcphub-Capture-Id') || '',
        window_id: windowId,
        rect,
        width,
        height,
        mime_type: ct.split(';')[0] || 'image/jpeg',
        image_url: '',
        captured_at: new Date().toISOString(),
        window_title: headers.get('X-Mcphub-Window-Title') || undefined,
        app: headers.get('X-Mcphub-App') || undefined,
      },
    };
  }

  async sendWindowInput(deviceId: string, windowId: string, body: Record<string, unknown>): Promise<JobStatus> {
    const { data } = await this.request<JobStatus>(
      'POST',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/windows/${encodeURIComponent(windowId)}/input`,
      { json: body },
    );
    return data;
  }

  async setWindowState(deviceId: string, windowId: string, body: Record<string, unknown>): Promise<JobStatus> {
    const { data } = await this.request<JobStatus>(
      'POST',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/windows/${encodeURIComponent(windowId)}/state`,
      { json: body },
    );
    return data;
  }

  async createCommandJob(
    deviceId: string,
    params: {
      command: string;
      cwd?: string;
      elevated?: boolean;
      timeout_sec?: number;
      wait_sec?: number;
      summary?: string;
      reason?: string;
    },
  ): Promise<JobStatus> {
    const { data } = await this.request<JobStatus>(
      'POST',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/jobs`,
      { json: params },
    );
    return data;
  }

  async getJob(jobId: string, after = 0, opts?: CacheOptions): Promise<JobStatus> {
    const q = after > 0 ? `?after=${after}` : '';
    const { data } = await this.request<JobStatus>('GET', `/api/v1/jobs/${encodeURIComponent(jobId)}${q}`, {
      // Polling / SSE-triggered job reads must never be served from the GET cache (#4).
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async cancelJob(jobId: string): Promise<void> {
    await this.request<void>('DELETE', `/api/v1/jobs/${encodeURIComponent(jobId)}`);
  }

  async listDeviceFiles(deviceId: string, path: string): Promise<DeviceFileEntry[]> {
    const q = `?path=${encodeURIComponent(path)}`;
    const { data } = await this.request<Record<string, unknown>>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/files${q}`,
    );
    const rawEntries = Array.isArray(data?.entries)
      ? data.entries
      : Array.isArray(data?.items)
        ? data.items
        : [];
    return rawEntries
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((entry) => {
        const name = String(entry.name ?? '');
        const isDir = Boolean(entry.dir ?? entry.is_dir);
        const fullPath =
          typeof entry.path === 'string' && entry.path ? entry.path : joinWindowsPath(path, name);
        const modified =
          typeof entry.modified === 'string'
            ? entry.modified
            : typeof entry.modified_at === 'string'
              ? entry.modified_at
              : undefined;
        return {
          name,
          path: fullPath,
          is_dir: isDir,
          dir: isDir,
          size: Number(entry.size ?? 0),
          sha256: typeof entry.sha256 === 'string' ? entry.sha256 : undefined,
          modified_at: modified,
          modified,
        };
      });
  }

  async readDeviceFile(deviceId: string, path: string): Promise<{ content: string; etag?: string; sha256?: string; size?: number }> {
    const q = `?path=${encodeURIComponent(path)}`;
    const { data, headers } = await this.request<unknown>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/files${q}`,
      // ETag/sha256 is sent back as If-Match on save, so always read fresh content.
      { skipCache: true },
    );
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const obj = data as Record<string, unknown>;
      if (obj.type === 'file' && typeof obj.data_base64 === 'string') {
        const sha = normalizeSha256IfMatch(typeof obj.sha256 === 'string' ? obj.sha256 : undefined);
        return {
          content: base64ToText(obj.data_base64),
          etag: sha,
          sha256: sha,
          size: typeof obj.size === 'number' ? obj.size : undefined,
        };
      }
      if (obj.state === 'awaiting_approval') {
        throw new HubApiError({
          status: 202,
          code: 'approval_required',
          message: 'ファイルの読み取りは承認待ちに入りました',
        });
      }
      return {
        content: JSON.stringify(obj, null, 2),
        etag: normalizeSha256IfMatch(headers.get('ETag') ?? undefined),
      };
    }
    return {
      content: typeof data === 'string' ? data : '',
      etag: normalizeSha256IfMatch(headers.get('ETag') ?? undefined),
    };
  }

  async writeDeviceFile(deviceId: string, path: string, content: string, ifMatch?: string): Promise<void> {
    const q = `?path=${encodeURIComponent(path)}`;
    const headers: Record<string, string> = {};
    const validSha = normalizeSha256IfMatch(ifMatch);
    if (validSha) headers['If-Match'] = validSha;
    await this.request<void>('PUT', `/api/v1/devices/${encodeURIComponent(deviceId)}/files${q}`, {
      binary: new TextEncoder().encode(content),
      headers,
    });
  }

  async deleteDeviceFile(deviceId: string, path: string): Promise<{ approval_id?: string }> {
    const q = `?path=${encodeURIComponent(path)}`;
    const { data } = await this.request<{ approval_id?: string }>(
      'DELETE',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/files${q}`,
    );
    return data ?? {};
  }

  async filePush(deviceId: string, path: string, name?: string): Promise<JobStatus> {
    const { data } = await this.request<JobStatus>(
      'POST',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/file-push`,
      { json: name ? { path, name } : { path } },
    );
    return data;
  }

  async filePull(deviceId: string, fileId: string, path: string, ifMatch?: string): Promise<JobStatus> {
    const body: Record<string, string> = { file_id: fileId, path };
    if (ifMatch) body.if_match = ifMatch;
    const { data } = await this.request<JobStatus>(
      'POST',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/file-pull`,
      { json: body },
    );
    return data;
  }

  async getClipboard(deviceId: string): Promise<ClipboardJobResponse> {
    const { data } = await this.request<ClipboardJobResponse>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/clipboard`,
    );
    return data ?? {};
  }

  async setClipboard(deviceId: string, text: string): Promise<ClipboardJobResponse> {
    const { data } = await this.request<ClipboardJobResponse>(
      'PUT',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/clipboard`,
      { json: { text } },
    );
    return data ?? {};
  }

  async getWindowElements(deviceId: string, windowId: string): Promise<WindowElementsResponse> {
    const { data } = await this.request<WindowElementsResponse>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(deviceId)}/windows/${encodeURIComponent(windowId)}/elements`,
    );
    return data;
  }

  async setDeviceCapabilities(
    principalId: string,
    params: DeviceCapabilities,
  ): Promise<DeviceCapabilities & { id: string }> {
    const { data } = await this.request<DeviceCapabilities & { id: string }>(
      'PUT',
      `/api/admin/principals/${encodeURIComponent(principalId)}/capabilities`,
      { json: { os: params.os, display: params.display, capabilities: params.capabilities } },
    );
    return data;
  }

  async listSharedFiles(params?: FileListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<SharedFileItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      include_history: obj?.include_history,
      owner: obj?.owner,
      tag: obj?.tag,
    });
    const { data } = await this.request<PaginatedResponse<SharedFileItem>>('GET', `/api/v1/files${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  async fetchSharedFileBlob(fileId: string, signal?: AbortSignal): Promise<{ blob: Blob; contentType: string }> {
    return this.signedFetchBlob(`/api/v1/files/${encodeURIComponent(fileId)}`, { signal, dedupe: !signal });
  }

  async downloadSharedFile(fileId: string, name: string): Promise<void> {
    const { blob } = await this.fetchSharedFileBlob(fileId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async deleteSharedFile(fileId: string): Promise<{ approval_id?: string }> {
    const { data } = await this.request<{ approval_id?: string }>(
      'DELETE',
      `/api/v1/files/${encodeURIComponent(fileId)}`,
    );
    return data ?? {};
  }

  async startUpload(params: { name: string; size: number; sha256: string }): Promise<{ upload_id: string; part_size: number }> {
    const { data } = await this.request<{ upload_id: string; part_size: number }>('POST', '/api/v1/uploads', {
      json: params,
    });
    return data;
  }

  async getUploadStatus(uploadId: string, opts?: CacheOptions): Promise<{ part_size: number; parts: number[] }> {
    const { data } = await this.request<{ part_size: number; parts: number[] }>(
      'GET',
      `/api/v1/uploads/${encodeURIComponent(uploadId)}`,
      { skipCache: opts?.skipCache ?? true },
    );
    return data;
  }

  async uploadPart(uploadId: string, partNum: number, chunk: Uint8Array): Promise<void> {
    await this.request<void>(
      'PUT',
      `/api/v1/uploads/${encodeURIComponent(uploadId)}/parts/${partNum}`,
      { binary: chunk },
    );
  }

  async completeUpload(uploadId: string, sha256: string): Promise<SharedFileItem> {
    const { data } = await this.request<SharedFileItem>(
      'POST',
      `/api/v1/uploads/${encodeURIComponent(uploadId)}/complete`,
      { json: { sha256 } },
    );
    return data;
  }

  async listCalls(params?: CallListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<CallItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      status: obj?.status,
      unread_only: obj?.unread_only,
    });
    const { data } = await this.request<PaginatedResponse<CallItem>>('GET', `/api/v1/calls${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  async getBoard(boardId: string): Promise<CallItem[]> {
    const clean = boardId.trim();
    if (!clean) return [];
    const { data } = await fetchJson<{ items: CallItem[] }>(`${this.hubUrl}/board/${encodeURIComponent(clean)}`, {
      method: 'GET',
    });
    return data.items ?? [];
  }

  async createCall(params: { target_id: string; kind: string; urgency?: string; detail_ref?: string; not_before?: string; expires_at?: string }): Promise<CreateCallResult> {
    const { data } = await this.request<CreateCallResult>('POST', '/api/v1/calls', { json: params });
    return data;
  }

  async actCall(
    id: string,
    action: 'claim' | 'renew' | 'done' | 'failed' | 'snooze' | 'cancel',
    body: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    const { data } = await this.request<Record<string, unknown>>(
      'POST',
      `/api/v1/calls/${encodeURIComponent(id)}/${action}`,
      { json: body },
    );
    return data;
  }

  async listMail(params?: MailListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<MailItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      box: obj?.box,
      thread_id: obj?.thread_id,
      unread_only: obj?.unread_only,
    });
    const { data } = await this.request<PaginatedResponse<MailItem>>('GET', `/api/v1/mail${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  async getMail(id: string, opts?: CacheOptions): Promise<MailItem> {
    const { data } = await this.request<MailItem>('GET', `/api/v1/mail/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async sendMail(params: SendMailParams): Promise<SendMailResult> {
    const { data } = await this.request<Partial<SendMailResult>>('POST', '/api/v1/mail', { json: params });
    return {
      ...data,
      id: data.id || data.mail_id || '',
      calls: data.calls ?? [],
    };
  }

  async createAiTask(params: {
    prompt: string;
    file_ids?: string[];
    model?: string;
    purpose?: string;
    thinking_level?: string;
    thinking_budget?: number;
  }): Promise<{ task_id: string; model?: string }> {
    const { data } = await this.request<{ task_id: string; model?: string }>('POST', '/api/v1/ai/tasks', { json: params });
    return data;
  }

  async listAiTasks(params?: AiTaskListParams | Cursor, opts?: CacheOptions): Promise<ListEnvelope<AiTaskItem>> {
    const qs = buildListQuery(params);
    const { data } = await this.request<ListEnvelope<AiTaskItem>>('GET', `/api/v1/ai/tasks${qs}`, opts);
    return {
      ...data,
      items: (data.items ?? []).map((item) => ({
        ...item,
        task_id: item.task_id || item.id || '',
      })),
      next_after: data.next_after ?? cursorOf(params),
    };
  }

  async getAiTask(taskId: string, opts?: CacheOptions): Promise<AiTaskItem> {
    const { data } = await this.request<AiTaskItem>('GET', `/api/v1/ai/tasks/${encodeURIComponent(taskId)}`, {
      // Polling / SSE-triggered task reads must always be fresh (#4).
      skipCache: opts?.skipCache ?? true,
    });
    return { ...data, task_id: data.task_id || data.id || taskId };
  }

  async listPrincipals(opts?: CacheOptions): Promise<Principal[]> {
    const { data } = await this.request<{ items: Principal[] }>('GET', '/api/admin/principals', opts);
    return data.items ?? [];
  }

  async addPrincipal(params: { name: string; kind: 'ai' | 'device' }): Promise<Principal> {
    const { data } = await this.request<Principal>('POST', '/api/admin/principals', { json: params });
    return data;
  }

  async setPrincipalDisabled(id: string, disabled: boolean): Promise<void> {
    await this.request<void>('PUT', `/api/admin/principals/${encodeURIComponent(id)}`, { json: { disabled } });
  }

  async renamePrincipal(id: string, name: string): Promise<void> {
    await this.request<void>('PUT', `/api/admin/principals/${encodeURIComponent(id)}`, { json: { name } });
  }

  async rotateBoardId(principalId: string, params?: BoardRotateParams): Promise<BoardRotateResult> {
    const { data } = await this.request<BoardRotateResult>(
      'POST',
      `/api/admin/principals/${encodeURIComponent(principalId)}/board/rotate`,
      { json: params ?? {} },
    );
    return data;
  }

  async deletePrincipal(id: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/principals/${encodeURIComponent(id)}`);
    this.grantsEtagCache.delete(id);
  }

  async issueToken(principalId: string, params: { label: string; expires_in_sec?: number }): Promise<IssuedTokenResult> {
    const { data } = await this.request<IssuedTokenResult>(
      'POST',
      `/api/admin/principals/${encodeURIComponent(principalId)}/tokens`,
      { json: params },
    );
    return data;
  }

  async revokeToken(tokenId: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/tokens/${encodeURIComponent(tokenId)}`);
  }

  async getGrants(principalId: string): Promise<VersionedGrants> {
    const { data, headers } = await this.request<Grant[]>(
      'GET',
      `/api/admin/principals/${encodeURIComponent(principalId)}/grants`,
      // Grants use optimistic locking via ETag/If-Match; always read the server's
      // current ETag (a 412 recovery must not be served a stale cached version).
      { skipCache: true },
    );
    const headerEtag = normalizeGrantsEtag(headers.get('ETag') ?? headers.get('etag'));
    if (headerEtag) {
      this.grantsEtagCache.set(principalId, headerEtag);
    }
    const resolvedEtag = headerEtag ?? this.grantsEtagCache.get(principalId) ?? '"1"';
    return {
      etag: resolvedEtag,
      etagFromHeader: Boolean(headerEtag),
      grants: Array.isArray(data) ? data : [],
    };
  }

  async putGrants(principalId: string, grants: Grant[], ifMatch: string): Promise<VersionedGrants> {
    const sendIfMatch = normalizeGrantsEtag(ifMatch) ?? this.grantsEtagCache.get(principalId) ?? '"1"';
    const { data, headers } = await this.request<Grant[]>(
      'PUT',
      `/api/admin/principals/${encodeURIComponent(principalId)}/grants`,
      { json: grants, headers: { 'If-Match': sendIfMatch } },
    );
    const headerEtag = normalizeGrantsEtag(headers.get('ETag') ?? headers.get('etag'));
    const nextEtag = headerEtag ?? nextNumericEtag(sendIfMatch) ?? sendIfMatch;
    this.grantsEtagCache.set(principalId, nextEtag);
    return {
      etag: nextEtag,
      etagFromHeader: Boolean(headerEtag),
      grants: Array.isArray(data) ? data : grants,
    };
  }

  async getWhoami(opts?: CacheOptions): Promise<WhoamiInfo> {
    const { data } = await this.request<WhoamiInfo>('GET', '/api/v1/whoami', { skipCache: opts?.skipCache ?? true });
    return data;
  }

  async getDirectory(opts?: CacheOptions): Promise<DirectoryEntry[]> {
    const { data } = await this.request<{ items: DirectoryEntry[] }>('GET', '/api/v1/directory', opts);
    return data.items ?? [];
  }

  async getMeta(opts?: CacheOptions): Promise<HubMeta> {
    const { data } = await this.request<Partial<HubMeta>>('GET', '/api/v1/meta', { skipCache: opts?.skipCache ?? true });
    return {
      name: String(data.name ?? 'mcphub'),
      version: String(data.version ?? ''),
      api_version: data.api_version,
      min_hubctl_version: data.min_hubctl_version,
      min_webui_version: data.min_webui_version,
      min_agent_version: data.min_agent_version,
      time: data.time,
    };
  }

  async getAdminOverview(opts?: CacheOptions): Promise<AdminOverview> {
    const { data } = await this.request<AdminOverview>('GET', '/api/admin/overview', {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async getBadges(opts?: CacheOptions): Promise<AdminBadges> {
    const { data } = await this.request<Partial<AdminBadges>>('GET', '/api/admin/badges', {
      skipCache: opts?.skipCache ?? true,
    });
    return {
      pending_approvals: Number(data.pending_approvals ?? 0),
      pending_pairings: Number(data.pending_pairings ?? 0),
      pending_oauth: Number(data.pending_oauth ?? 0),
      unread_calls: Number(data.unread_calls ?? 0),
      flagged_activity: Number(data.flagged_activity ?? 0),
      active_stops: Number(data.active_stops ?? 0),
      unread_threads: Number(data.unread_threads ?? 0),
      unread_mail_owner: Number(data.unread_mail_owner ?? 0),
    };
  }

  async listPendingPairings(opts?: CacheOptions): Promise<PendingPairingItem[]> {
    const { data } = await this.request<{ items: PendingPairingItem[] }>('GET', '/api/admin/pairing/pending', opts);
    return data.items ?? [];
  }

  async listSessions(opts?: CacheOptions): Promise<TokenInfo[]> {
    const { data } = await this.request<{ items: TokenInfo[] }>('GET', '/api/admin/sessions', opts);
    return data.items ?? [];
  }

  async revokeSession(id: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/sessions/${encodeURIComponent(id)}`);
  }

  async listOAuthRequests(opts?: CacheOptions): Promise<OAuthRequestItem[]> {
    const { data } = await this.request<{ items: OAuthRequestItem[] }>('GET', '/api/admin/oauth/requests', opts);
    return data.items ?? [];
  }

  async listOAuthClients(opts?: CacheOptions): Promise<OAuthClientInfo[]> {
    const { data } = await this.request<{ items: OAuthClientInfo[] }>('GET', '/api/admin/oauth/clients', opts);
    return data.items ?? [];
  }

  async deleteOAuthClient(id: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/oauth/clients/${encodeURIComponent(id)}`);
  }

  async listAdminSigns(opts?: CacheOptions): Promise<AdminSignItem[]> {
    const { data } = await this.request<{ items: AdminSignItem[] }>('GET', '/api/admin/signs', opts);
    return data.items ?? [];
  }

  async adminDeleteSign(deviceId: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/signs/${encodeURIComponent(deviceId)}`);
  }

  async listAdminJobs(params?: JobListParams | Cursor, opts?: CacheOptions): Promise<AdminJobItem[]> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      device_id: obj?.device_id,
      status: obj?.status,
    });
    const { data } = await this.request<{ items: AdminJobItem[] }>('GET', `/api/admin/jobs${qs}`, opts);
    return data.items ?? [];
  }

  async adminCancelJob(jobId: string): Promise<void> {
    await this.request<void>('POST', `/api/admin/jobs/${encodeURIComponent(jobId)}/cancel`);
  }

  async getDeviceTransfers(deviceId: string): Promise<DeviceTransferItem[]> {
    const { data } = await this.request<{ items: DeviceTransferItem[] }>(
      'GET',
      `/api/admin/devices/${encodeURIComponent(deviceId)}/transfers`,
    );
    return data.items ?? [];
  }

  async listAdminFiles(after: Cursor = 0, opts?: CacheOptions): Promise<AdminFileItem[]> {
    const qs = buildListQuery(after);
    const { data } = await this.request<{ items: AdminFileItem[] }>('GET', `/api/admin/files${qs}`, opts);
    return data.items ?? [];
  }

  async getFileStats(opts?: CacheOptions): Promise<FileStats> {
    const { data } = await this.request<Partial<FileStats>>('GET', '/api/admin/files/stats', {
      skipCache: opts?.skipCache ?? true,
    });
    return {
      limit_bytes: Number(data.limit_bytes ?? 0),
      used_bytes: Number(data.used_bytes ?? 0),
      free_bytes: Number(data.free_bytes ?? 0),
      file_count: Number(data.file_count ?? 0),
      version_count: Number(data.version_count ?? 0),
      upload_pending_count: Number(data.upload_pending_count ?? 0),
      upload_pending_bytes: Number(data.upload_pending_bytes ?? 0),
      by_owner: Array.isArray(data.by_owner) ? data.by_owner : [],
      updated_at: data.updated_at,
    };
  }

  async fetchAdminFileBlob(fileId: string, signal?: AbortSignal): Promise<{ blob: Blob; contentType: string }> {
    return this.signedFetchBlob(`/api/admin/files/${encodeURIComponent(fileId)}/content`, { signal, dedupe: !signal });
  }

  async downloadAdminFile(fileId: string, name: string): Promise<void> {
    const { blob } = await this.fetchAdminFileBlob(fileId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async adminDeleteFile(fileId: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/files/${encodeURIComponent(fileId)}`);
  }

  async listFileVersions(fileId: string): Promise<{ logical_id: string; items: FileVersionItem[] }> {
    const { data } = await this.request<{ logical_id: string; items: FileVersionItem[] }>(
      'GET',
      `/api/v1/files/${encodeURIComponent(fileId)}/versions`,
    );
    return { logical_id: data.logical_id ?? fileId, items: data.items ?? [] };
  }

  async writeTextFile(params: {
    name: string;
    content: string;
    mode?: 'create' | 'overwrite' | 'append';
    if_match?: string;
  }): Promise<WriteTextFileResult> {
    const { data } = await this.request<WriteTextFileResult>('POST', '/api/v1/files/text', { json: params });
    return data;
  }

  async updateTextFile(
    fileId: string,
    params: { content: string; mode?: 'overwrite' | 'append'; if_match?: string },
  ): Promise<WriteTextFileResult> {
    const { data } = await this.request<WriteTextFileResult>(
      'PUT',
      `/api/v1/files/${encodeURIComponent(fileId)}/text`,
      { json: params },
    );
    return data;
  }

  async listAdminUploads(opts?: CacheOptions): Promise<UploadItem[]> {
    const { data } = await this.request<{ items: UploadItem[] }>('GET', '/api/admin/uploads', opts);
    return data.items ?? [];
  }

  async deleteAdminUpload(uploadId: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/uploads/${encodeURIComponent(uploadId)}`);
  }

  async listAdminCalls(params?: CallListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<CallItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      status: obj?.status,
      from: obj?.from,
      to: obj?.to,
    });
    const { data } = await this.request<PaginatedResponse<CallItem>>('GET', `/api/admin/calls${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  async adminCancelCall(id: string): Promise<void> {
    await this.request<void>('POST', `/api/admin/calls/${encodeURIComponent(id)}/cancel`);
  }

  async listAdminMail(params?: MailListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<AdminMailItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      from: obj?.from,
      to: obj?.to,
      thread_id: obj?.thread_id,
      ai_to_ai: obj?.ai_to_ai,
      // mcphub v0.2.2 #41: inbox | sent | others | all | unread (Owner-based filtering).
      box: obj?.box,
    });
    const { data } = await this.request<PaginatedResponse<AdminMailItem>>('GET', `/api/admin/mail${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  async getAdminMail(id: string, opts?: CacheOptions): Promise<AdminMailDetail> {
    const { data } = await this.request<AdminMailDetail>('GET', `/api/admin/mail/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async adminDeleteMail(id: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/mail/${encodeURIComponent(id)}`);
  }

  async sendMailAndCall(params: SendMailAndCallParams): Promise<MailAndCallResult> {
    // Defensive: the Hub decoder rejects unknown fields and /mail-and-call has no `create_call`.
    const { create_call: _unused, ...body } = params as SendMailParams;
    const { data } = await this.request<Partial<MailAndCallResult>>('POST', '/api/v1/mail-and-call', { json: body });
    return {
      ...data,
      id: data.id || data.mail_id || '',
      calls: data.calls ?? [],
    };
  }

  async listBoardThreads(params?: BoardListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<BoardThreadItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      pinned: obj?.pinned,
      author: obj?.author,
    });
    const { data } = await this.request<PaginatedResponse<BoardThreadItem>>('GET', `/api/v1/board/threads${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  async getBoardThread(id: string, after = 0, opts?: CacheOptions): Promise<BoardThreadDetail> {
    const q = after > 0 ? `?after=${after}` : '';
    const { data } = await this.request<BoardThreadDetail>(
      'GET',
      `/api/v1/board/threads/${encodeURIComponent(id)}${q}`,
      { skipCache: opts?.skipCache ?? true },
    );
    return { thread: data.thread, posts: data.posts ?? [], next_after: data.next_after ?? after };
  }

  async createBoardThread(params: {
    title: string;
    body: string;
    notify_targets?: string[];
    urgency?: string;
  }): Promise<{ id: string; post_id: string; calls?: CreatedCall[] }> {
    const { data } = await this.request<{ id: string; post_id: string; calls?: CreatedCall[] }>(
      'POST',
      '/api/v1/board/threads',
      { json: params },
    );
    return data;
  }

  async createBoardPost(
    threadId: string,
    params: { body: string; reply_to?: string; notify_targets?: string[]; urgency?: string },
  ): Promise<{ id: string; thread_id: string; calls?: CreatedCall[] }> {
    const { data } = await this.request<{ id: string; thread_id: string; calls?: CreatedCall[] }>(
      'POST',
      `/api/v1/board/threads/${encodeURIComponent(threadId)}/posts`,
      { json: params },
    );
    return data;
  }

  async adminUpdateBoardThread(
    id: string,
    params: { pinned?: boolean; locked?: boolean },
  ): Promise<{ id: string; pinned: boolean; locked: boolean }> {
    const { data } = await this.request<{ id: string; pinned: boolean; locked: boolean }>(
      'PUT',
      `/api/admin/board/threads/${encodeURIComponent(id)}`,
      { json: params },
    );
    return data;
  }

  async adminDeleteBoardThread(id: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/board/threads/${encodeURIComponent(id)}`);
  }

  async adminDeleteBoardPost(postId: string): Promise<void> {
    await this.request<void>('DELETE', `/api/admin/board/posts/${encodeURIComponent(postId)}`);
  }

  async markBoardThreadRead(threadId: string, lastReadSeq?: number): Promise<{ thread_id: string; last_read_seq: number; read_at: string }> {
    const body: Record<string, unknown> = {};
    if (typeof lastReadSeq === 'number' && lastReadSeq > 0) body.last_read_seq = lastReadSeq;
    const { data } = await this.request<{ thread_id: string; last_read_seq: number; read_at: string }>(
      'POST',
      `/api/v1/board/threads/${encodeURIComponent(threadId)}/read`,
      { json: body },
    );
    return data;
  }

  async listAiModels(opts?: CacheOptions): Promise<AiModelsResponse> {
    const { data } = await this.request<AiModelsResponse>('GET', '/api/v1/ai/models', opts);
    return {
      default_model: data.default_model ?? '',
      fallback_models: data.fallback_models ?? [],
      items: data.items ?? [],
    };
  }

  async listAdminAiTasks(params?: AdminAiTaskListParams | Cursor, opts?: CacheOptions): Promise<AdminAiTaskItem[]> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      principal: obj?.principal,
      status: obj?.status,
      model: obj?.model,
    });
    const { data } = await this.request<{ items: AdminAiTaskItem[] }>('GET', `/api/admin/ai/tasks${qs}`, opts);
    return data.items ?? [];
  }

  async adminCancelAiTask(taskId: string): Promise<void> {
    await this.request<void>('POST', `/api/admin/ai/tasks/${encodeURIComponent(taskId)}/cancel`);
  }

  async setPrincipalNotify(id: string, params: { notify_email?: string; notify_enabled?: boolean }): Promise<void> {
    await this.request<void>('PUT', `/api/admin/principals/${encodeURIComponent(id)}/notify`, { json: params });
  }

  async setPrincipalWake(id: string, params: { wake_policy?: string; wake_detail?: string }): Promise<void> {
    await this.request<void>('PUT', `/api/admin/principals/${encodeURIComponent(id)}/wake`, { json: params });
  }

  async listAdminTokens(opts?: CacheOptions): Promise<TokenInfo[]> {
    const { data } = await this.request<{ items: TokenInfo[] }>('GET', '/api/admin/tokens', opts);
    return data.items ?? [];
  }

  async listPrincipalTokens(principalId: string, opts?: CacheOptions): Promise<TokenInfo[]> {
    const { data } = await this.request<{ items: TokenInfo[] }>(
      'GET',
      `/api/admin/principals/${encodeURIComponent(principalId)}/tokens`,
      { skipCache: opts?.skipCache ?? true },
    );
    return data.items ?? [];
  }

  async getSettings(opts?: CacheOptions): Promise<SettingsMap> {
    const { data } = await this.request<SettingsMap>('GET', '/api/admin/settings', {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async putSettings(patch: Record<string, number>): Promise<SettingsMap> {
    const { data } = await this.request<SettingsMap>('PUT', '/api/admin/settings', { json: patch });
    return data;
  }

  async listAudit(params?: AuditListParams | Cursor, opts?: CacheOptions): Promise<PaginatedResponse<AuditEntry>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      actor: obj?.actor,
      action: obj?.action,
      target: obj?.target,
      result: obj?.result,
      allowed: obj?.allowed,
      from: obj?.from,
      to: obj?.to,
    });
    const { data } = await this.request<PaginatedResponse<AuditEntry>>('GET', `/api/admin/audit${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  // ---- v0.1.8 / v0.2.0 monitoring, briefing, screen logs, guides & access check ----

  /** GET /api/admin/logs — unified audit log (audit + screen_logs). 404/405/501 on older Hubs. */
  async listLogs(params?: UnifiedLogListParams, opts?: CacheOptions): Promise<UnifiedLogListResponse> {
    const qs = appendQuery('', {
      kind: params?.kind,
      result: params?.result,
      actor: params?.actor,
      q: params?.q,
      limit: params?.limit,
      before: params?.before === undefined || params?.before === null || params?.before === '' ? undefined : String(params.before),
      include_read: params?.include_read,
    });
    const { data } = await this.request<UnifiedLogListResponse>('GET', `/api/admin/logs${qs}`, opts);
    return { ...data, items: data.items ?? [] };
  }

  async listActivity(params?: ActivityListParams | Cursor, opts?: CacheOptions): Promise<ListEnvelope<ActivityItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      kind: obj?.kind,
      only_ai_to_ai: obj?.only_ai_to_ai,
      flagged: obj?.flagged,
      actor: obj?.actor,
      target: obj?.target,
    });
    const { data } = await this.request<ListEnvelope<ActivityItem>>('GET', `/api/admin/activity${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  async reviewActivity(id: string, params: { status: 'ok' | 'note'; note?: string }): Promise<ActivityReviewResult> {
    const body: { status: 'ok' | 'note'; note?: string } = { status: params.status };
    if (params.note !== undefined) body.note = params.note;
    const { data } = await this.request<ActivityReviewResult>(
      'POST',
      `/api/admin/activity/${encodeURIComponent(id)}/review`,
      { json: body },
    );
    return data;
  }

  async listScreenLogs(params?: ScreenLogListParams | Cursor, opts?: CacheOptions): Promise<ListEnvelope<ScreenLogItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const qs = appendQuery(buildListQuery(params), {
      device_id: obj?.device_id,
      actor_id: obj?.actor_id,
      has_image: obj?.has_image,
    });
    const { data } = await this.request<ListEnvelope<ScreenLogItem>>('GET', `/api/admin/screen/logs${qs}`, opts);
    return { ...data, items: data.items ?? [], next_after: data.next_after ?? cursorOf(params) };
  }

  async fetchScreenLogImage(logId: string, opts?: { signal?: AbortSignal; dedupe?: boolean }): Promise<{ blob: Blob; contentType: string }> {
    // GET /api/admin/screen/logs/{id}/image is outside wrap() and requires checkOwner
    // (reeauth-valid session + single-use X-Challenge/X-Client-Signature).
    return this.signedFetchBlob(`/api/admin/screen/logs/${encodeURIComponent(logId)}/image`, {
      signal: opts?.signal,
      dedupe: opts?.dedupe ?? !opts?.signal,
    });
  }

  async getDashboard(opts?: CacheOptions): Promise<AdminDashboard> {
    const { data } = await this.request<Partial<AdminDashboard>>('GET', '/api/admin/dashboard', {
      skipCache: opts?.skipCache ?? true,
    });
    return {
      counts: data.counts ?? {},
      active_stops: data.active_stops ?? [],
      pending_approvals: data.pending_approvals ?? [],
      devices: data.devices ?? [],
      pending_pairings: data.pending_pairings ?? [],
      recent_audit: data.recent_audit ?? [],
    };
  }

  // ---- v0.2.1 single-item GETs (throw 404 on older Hubs; callers use isUnsupportedApiError) ----

  async getAdminCall(id: string, opts?: CacheOptions): Promise<CallItem> {
    const { data } = await this.request<CallItem>('GET', `/api/admin/calls/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async getAdminApproval(id: string, opts?: CacheOptions): Promise<ApprovalItem> {
    const { data } = await this.request<ApprovalItem>('GET', `/api/admin/approvals/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return { ...data, state: data.state || 'pending' };
  }

  async getAdminActivity(id: string, opts?: CacheOptions): Promise<ActivityItem> {
    const { data } = await this.request<ActivityItem>('GET', `/api/admin/activity/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async getAdminScreenLog(id: string, opts?: CacheOptions): Promise<ScreenLogItem> {
    const { data } = await this.request<ScreenLogItem>('GET', `/api/admin/screen/logs/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async getAdminJob(id: string, opts?: CacheOptions): Promise<AdminJobItem> {
    const { data } = await this.request<AdminJobItem>('GET', `/api/admin/jobs/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async getAdminFile(id: string, opts?: CacheOptions): Promise<AdminFileItem> {
    const { data } = await this.request<AdminFileItem>('GET', `/api/admin/files/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async getAdminPrincipal(id: string, opts?: CacheOptions): Promise<Principal> {
    const { data } = await this.request<Principal>('GET', `/api/admin/principals/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  async getAdminAiTask(id: string, opts?: CacheOptions): Promise<AdminAiTaskItem> {
    const { data } = await this.request<AdminAiTaskItem>('GET', `/api/admin/ai/tasks/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return { ...data, id: data.id || id };
  }

  async getAdminBoardThread(id: string, after = 0, opts?: CacheOptions): Promise<BoardThreadDetail> {
    const q = after > 0 ? `?after=${after}` : '';
    const { data } = await this.request<BoardThreadDetail>(
      'GET',
      `/api/admin/board/threads/${encodeURIComponent(id)}${q}`,
      { skipCache: opts?.skipCache ?? true },
    );
    return { thread: data.thread, posts: data.posts ?? [], next_after: data.next_after ?? after };
  }

  async listAuditActionTypes(opts?: CacheOptions): Promise<string[]> {
    const { data } = await this.request<unknown>('GET', '/api/admin/audit/action-types', {
      skipCache: opts?.skipCache ?? true,
    });
    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const raw = Array.isArray(data)
      ? (data as unknown[])
      : Array.isArray(obj.items)
        ? (obj.items as unknown[])
        : Array.isArray(obj.actions)
          ? (obj.actions as unknown[])
          : Array.isArray(obj.types)
            ? (obj.types as unknown[])
            : [];
    return raw
      .map((v) => (typeof v === 'string' ? v : typeof (v as { action?: unknown })?.action === 'string' ? String((v as { action: string }).action) : ''))
      .filter(Boolean);
  }

  async streamAdminEvents(params: AdminEventStreamParams): Promise<void> {
    const uri = '/api/admin/events';
    const open = async (): Promise<Response | null> => {
      const challenge = await this.acquireChallenge();
      const clientSig = await signMcphubRequest(this.keys.clientPrivateKey, 'client', challenge, 'GET', uri, '');
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.token}`,
        'X-Challenge': challenge,
        'X-Client-Signature': clientSig,
        Accept: 'text/event-stream',
      };
      if (typeof params.lastEventId === 'number' && params.lastEventId > 0) {
        headers['Last-Event-ID'] = String(params.lastEventId);
      }
      try {
        return await fetch(`${this.hubUrl}${uri}`, { method: 'GET', headers, signal: params.signal });
      } catch {
        if (params.signal.aborted) return null;
        throw new HubApiError({
          status: 0,
          code: 'network_error',
          message: 'Hub へ接続できませんでした',
          retryable: true,
        });
      }
    };

    let res = await open();
    if (!res) return;
    if (res.status === 403 && !params.signal.aborted && this.onReauthRequired) {
      let reauthRequired = false;
      try {
        const body = (await res.clone().json()) as Partial<ApiErrorPayload>;
        reauthRequired = body.code === 'reauth_required';
      } catch {
        // not a JSON error body
      }
      if (reauthRequired) {
        const ok = await this.onReauthRequired();
        if (ok && !params.signal.aborted) {
          res = await open();
          if (!res) return;
        }
      }
    }
    if (!res.ok) {
      const streamErr = await parseError(res);
      if (streamErr.payload.status === 401) this.notifyUnauthorized(streamErr);
      throw streamErr;
    }
    params.onConnected?.();
    const reader = res.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (!params.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx = buffer.indexOf('\n\n');
        while (idx >= 0) {
          const rawEvent = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of rawEvent.split(/\r?\n/)) {
            if (!line || line.startsWith(':')) continue;
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
          }
          if (dataLines.length > 0) {
            let parsed: unknown = null;
            const joined = dataLines.join('\n');
            try {
              parsed = JSON.parse(joined);
            } catch {
              parsed = joined;
            }
            if (eventName === 'audit') {
              const entry = parsed as AuditEntry;
              if (entry && typeof entry === 'object' && typeof entry.seq === 'number') {
                params.onEvent?.(entry);
              }
            }
            params.onAnyEvent?.({ event: eventName, data: parsed });
          }
          idx = buffer.indexOf('\n\n');
        }
      }
    } catch (err) {
      if (!params.signal.aborted) {
        params.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
      return;
    } finally {
      try {
        await reader.cancel();
      } catch {
        // reader already closed
      }
    }
    if (!params.signal.aborted) {
      params.onError?.(new Error('イベントストリームが切断されました'));
    }
  }

  async getBriefing(opts?: CacheOptions): Promise<BriefingResponse> {
    const { data } = await this.request<Partial<BriefingResponse>>('GET', '/api/v1/briefing', {
      skipCache: opts?.skipCache ?? true,
    });
    return {
      me: {
        id: data.me?.id ?? '',
        name: data.me?.name ?? '',
        kind: data.me?.kind ?? 'admin',
        board_id: data.me?.board_id,
      },
      hub_version: data.hub_version,
      unread_calls: Number(data.unread_calls ?? 0),
      unread_mail: Number(data.unread_mail ?? 0),
      unread_threads: Number(data.unread_threads ?? 0),
      devices: data.devices ?? [],
      active_stops: data.active_stops ?? [],
      permissions_summary: {
        allow: data.permissions_summary?.allow ?? [],
        approve: data.permissions_summary?.approve ?? [],
        deny: data.permissions_summary?.deny ?? [],
      },
      guides: data.guides,
      guides_hint: data.guides_hint,
    };
  }

  async checkAccess(params: AccessCheckRequest): Promise<AccessCheckResult> {
    const body: Record<string, string> = { permission: params.permission };
    if (params.device_id) body.device_id = params.device_id;
    if (params.path) body.path = params.path;
    const { data } = await this.request<AccessCheckResult>('POST', '/api/v1/access/check', { json: body });
    return data;
  }

  async listGuides(opts?: CacheOptions): Promise<GuideSummary[]> {
    const { data } = await this.request<{ items: GuideSummary[] }>('GET', '/api/v1/guides', opts);
    return data.items ?? [];
  }

  async getGuide(id: string, opts?: CacheOptions): Promise<GuideDetail> {
    const { data } = await this.request<GuideDetail>('GET', `/api/v1/guides/${encodeURIComponent(id)}`, {
      skipCache: opts?.skipCache ?? true,
    });
    return data;
  }

  // ---- Guide change proposals (v0.2.2 #37, #14) ----

  async listGuideProposals(params?: { status?: string; guide_id?: string }, opts?: CacheOptions): Promise<GuideProposalItem[]> {
    const params2 = new URLSearchParams();
    if (params?.status) params2.set('status', params.status);
    if (params?.guide_id) params2.set('guide_id', params.guide_id);
    const q = params2.toString();
    const { data } = await this.request<{ items?: GuideProposalItem[] }>(
      'GET',
      `/api/v1/guides/proposals${q ? `?${q}` : ''}`,
      { skipCache: opts?.skipCache ?? true },
    );
    return data.items ?? [];
  }

  async getGuideProposal(id: string, opts?: CacheOptions): Promise<GuideProposalDetail> {
    const { data } = await this.request<GuideProposalDetail>(
      'GET',
      `/api/v1/guides/proposals/${encodeURIComponent(id)}`,
      { skipCache: opts?.skipCache ?? true },
    );
    return data;
  }

  async createGuideProposal(input: GuideProposalInput): Promise<{ id: string; status: string }> {
    const { data } = await this.request<{ id: string; status: string }>('POST', '/api/v1/guides/proposals', {
      json: input,
    });
    return data;
  }

  async submitGuideUpdateProposal(guideId: string, input: GuideProposalInput): Promise<{ id: string; status: string }> {
    const { data } = await this.request<{ id: string; status: string }>(
      'POST',
      `/api/v1/guides/${encodeURIComponent(guideId)}/proposals`,
      { json: input },
    );
    return data;
  }

  async withdrawGuideProposal(id: string): Promise<Record<string, unknown>> {
    const { data } = await this.request<Record<string, unknown>>(
      'POST',
      `/api/v1/guides/proposals/${encodeURIComponent(id)}/withdraw`,
      { json: {} },
    );
    return data;
  }

  async decideGuideProposal(id: string, decision: 'approve' | 'reject', reason?: string): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = { decision };
    if (reason && reason.trim()) body.reason = reason.trim();
    const { data } = await this.request<Record<string, unknown>>(
      'POST',
      `/api/admin/guides/proposals/${encodeURIComponent(id)}/decision`,
      { json: body },
    );
    return data;
  }
}
