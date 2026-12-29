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
  ApprovalItem,
  ApprovalListParams,
  AuditEntry,
  AuditListParams,
  BoardListParams,
  BoardPostItem,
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
  JobListParams,
  JobStatus,
  ListEnvelope,
  ListQueryParams,
  LiveScreenshotFrame,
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
  UIElement,
  UnifiedLogListParams,
  UnifiedLogListResponse,
  UnifiedLogItem,
  UploadItem,
  VersionedGrants,
  WhoamiInfo,
  WindowElementsResponse,
  WindowInfo,
  WriteTextFileResult,
} from '../types/mcphub';
import { ALL_PERMISSIONS, MAIL_PRIORITIES } from '../types/mcphub';
import { HubApiError, type AdminEventStreamParams, type AdminStreamEvent, type HubClientAdapter } from './api';
import { bytesToBase64Url, sha256Hex } from './crypto';
import {
  defaultLogFilters,
  filterLogItems,
  isLogItemBeforeCursor,
  decodeLogCursor,
  logItemCursor,
  logKindGroupForKind,
  mergeLogItems,
  unifiedLogFromAudit,
  unifiedLogFromScreenLog,
} from './logs';
import {
  buildCreateCallPayload,
  decodeCursorSeq,
  encodeCursorSeq,
  isScreenTarget,
  normalizeGrantsEtag,
  normalizePathPrefix,
  validateWindowTextInput,
} from './rules';

function afterSeq(input?: ListQueryParams | Cursor): number {
  if (typeof input === 'number') return input;
  if (typeof input === 'string') return decodeCursorSeq(input) ?? 0;
  if (input && typeof input === 'object') return decodeCursorSeq(input.after) ?? 0;
  return 0;
}

function matchesQ(q: string | undefined, ...fields: Array<string | undefined>): boolean {
  const needle = (q ?? '').trim().toLowerCase();
  if (!needle) return true;
  return fields.some((f) => (f ?? '').toLowerCase().includes(needle));
}

function agoIso(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function futureIso(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function makePreviewScreenshotDataUrl(windowTitle: string, width: number, height: number, frame = 0): string {
  const safeTitle = windowTitle.replace(/[<>&"]/g, '');
  const phase = frame % 40;
  const barX = 64 + Math.round((Math.max(0, width - 320) * phase) / 39);
  const barY = 196 + (frame % 2 === 0 ? 0 : 14);
  const clock = new Date().toLocaleTimeString('ja-JP', { hour12: false });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="#0f172a"/>
    <rect x="0" y="0" width="100%" height="44" fill="#1e293b"/>
    <circle cx="24" cy="22" r="6" fill="#64748b"/>
    <circle cx="44" cy="22" r="6" fill="#64748b"/>
    <circle cx="64" cy="22" r="6" fill="#64748b"/>
    <text x="88" y="27" fill="#e2e8f0" font-family="sans-serif" font-size="14">${safeTitle}</text>
    <rect x="32" y="76" width="${width - 64}" height="120" rx="8" fill="#1e293b" stroke="#334155"/>
    <rect x="${barX}" y="${barY}" width="220" height="18" rx="6" fill="${frame % 2 === 0 ? '#f59e0b' : '#22c55e'}"/>
    <text x="${Math.max(16, width - 250)}" y="${height - 18}" fill="#94a3b8" font-family="monospace" font-size="13">LIVE ${clock} · frame #${frame}</text>
    <text x="56" y="114" fill="#f8fafc" font-family="monospace" font-size="18">mcphub-agent desktop capture preview</text>
    <text x="56" y="146" fill="#94a3b8" font-family="monospace" font-size="14">Resolution: ${width} x ${height} px  |  Click anywhere to send mapped pixel coordinates</text>
    <text x="56" y="172" fill="#60a5fa" font-family="monospace" font-size="13">Note: Sandbox capture image (connect a live Hub for real Windows.Graphics.Capture frames)</text>
    <rect x="32" y="220" width="${Math.floor((width - 96) / 2)}" height="${height - 260}" rx="8" fill="#111827" stroke="#334155"/>
    <rect x="${64 + Math.floor((width - 96) / 2)}" y="220" width="${Math.floor((width - 96) / 2)}" height="${height - 260}" rx="8" fill="#111827" stroke="#334155"/>
    <text x="56" y="256" fill="#cbd5e1" font-family="monospace" font-size="14">Workspace Files</text>
    <text x="56" y="290" fill="#94a3b8" font-family="monospace" font-size="13">  /docs/quarterly-report.md</text>
    <text x="56" y="318" fill="#94a3b8" font-family="monospace" font-size="13">  /temp/export-2026.csv</text>
    <text x="56" y="346" fill="#94a3b8" font-family="monospace" font-size="13">  /scripts/check-backup.ps1</text>
    <text x="${88 + Math.floor((width - 96) / 2)}" y="256" fill="#cbd5e1" font-family="monospace" font-size="14">Active Terminal Output</text>
    <text x="${88 + Math.floor((width - 96) / 2)}" y="290" fill="#4ade80" font-family="monospace" font-size="13">PS C:\\Users\\owner&gt; git status</text>
    <text x="${88 + Math.floor((width - 96) / 2)}" y="318" fill="#94a3b8" font-family="monospace" font-size="13">On branch main</text>
    <text x="${88 + Math.floor((width - 96) / 2)}" y="346" fill="#94a3b8" font-family="monospace" font-size="13">nothing to commit, working tree clean</text>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** Japanese display metadata mirroring mcphub v0.2.2 #36 settings_meta (sandbox preview, #12). */
const SANDBOX_SETTING_META: Record<string, { title: string; description: string; unit: string; category: string; deprecated?: boolean }> = {
  challenge_sec: { title: '署名チャレンジ有効期間', description: 'ログイン・管理者署名に使うワンタイムチャレンジの有効秒数。', unit: '秒', category: 'auth' },
  admin_session_sec: { title: '管理者セッション有効期間', description: '管理者 WebUI ログインセッションの有効秒数。', unit: '秒', category: 'auth' },
  reauth_valid_sec: { title: '再認証の有効期間', description: '重要操作の本人再認証（reauth）が有効な秒数。', unit: '秒', category: 'auth' },
  ai_token_max_sec: { title: 'AI トークン最大有効期間', description: 'AI 主体向けトークン発行時に指定できる最大有効秒数。', unit: '秒', category: 'auth' },
  bootstrap_code_sec: { title: '旧ブーストラップコード有効期間（廃止・非推奨）', description: '廃止された旧ブートストラップ登録のコード有効秒数（現在は使用されません）。', unit: '秒', category: 'auth', deprecated: true },
  oauth_access_sec: { title: 'OAuth アクセストークン有効期間', description: 'OAuth 2.0 アクセストークンの有効秒数。', unit: '秒', category: 'oauth' },
  oauth_refresh_sec: { title: 'OAuth リフレッシュトークン有効期間', description: 'OAuth 2.0 リフレッシュトークンの有効秒数。', unit: '秒', category: 'oauth' },
  oauth_unused_client_hours: { title: '未使用 OAuth クライアント保持時間', description: '一度も承認されなかった動的登録 OAuth クライアントを削除するまでの時間。', unit: '時間', category: 'oauth' },
  oauth_register_per_min: { title: 'OAuth 動的登録レート上限', description: '同一 IP あたりの OAuth クライアント動的登録（/register）の毎分上限回数。', unit: '回/分', category: 'oauth' },
  agent_offline_stop_sec: { title: 'エージェントオフライン判定', description: 'エージェントをオフラインとみなすまでの秒数。', unit: '秒', category: 'device' },
  agent_poll_sec: { title: 'エージェントポーリング間隔', description: 'エージェントが Hub にポーリングする間隔の秒数。', unit: '秒', category: 'device' },
  upload_part_bytes: { title: 'アップロード分割サイズ', description: '共有ファイル分割アップロードの 1 パートあたりの最大バイト数。', unit: 'バイト', category: 'files' },
  transfer_max_bytes: { title: 'ファイル転送の最大サイズ', description: '直接ファイル転送で許可する 1 ファイルの最大バイト数。', unit: 'バイト', category: 'files' },
  shared_storage_max_bytes: { title: '共有ストレージ上限', description: '共有ファイルが使用できるストレージの上限バイト数。', unit: 'バイト', category: 'files' },
  shared_text_max_bytes: { title: '共有テキスト最大サイズ', description: 'テキストファイル作成・編集で受け付ける最大バイト数。', unit: 'バイト', category: 'files' },
  rate_limit_per_sec: { title: 'レート制限（毎秒）', description: '1 クライアントあたりの毎秒リクエスト上限。', unit: '回/秒', category: 'rate_limit' },
  rate_limit_burst: { title: 'レート制限バースト', description: '短時間にまとめて許可するリクエストのバースト上限。', unit: '回', category: 'rate_limit' },
  mcp_listen_keepalive_sec: { title: 'MCP リスニング Keepalive', description: 'MCP ストリームの keepalive 間隔の秒数。', unit: '秒', category: 'mcp' },
  mcp_listen_max_total: { title: 'MCP 同時リスニング上限', description: '同時に開ける MCP リスニングストリームの最大数。', unit: '本', category: 'mcp' },
  cimd_timeout_sec: { title: 'CIMD 取得タイムアウト', description: 'OAuth Client ID Metadata Document の外部取得タイムアウト秒数。', unit: '秒', category: 'oauth' },
  cimd_cache_sec: { title: 'CIMD キャッシュ保持期間', description: '取得済み CIMD メタデータをキャッシュする秒数（0 で無効）。', unit: '秒', category: 'oauth' },
  audit_retention_days: { title: '監査ログ保持日数', description: '監査ログ（audit）を保持する日数。古い記録は自動で削除されます。', unit: '日', category: 'retention' },
  activity_retention_days: { title: 'アクティビティ保持日数', description: '見守りアクティビティの記録を保持する日数。', unit: '日', category: 'retention' },
  screen_log_retention_days: { title: '画面操作ログ保持日数', description: '画面操作ログ（画像付き）を保持する日数。', unit: '日', category: 'retention' },
  screen_log_max_count: { title: '画面操作ログ最大件数', description: '保存する画面操作ログの最大件数。超えた分は古い順に削除されます。', unit: '件', category: 'retention' },
  call_expire_low_sec: { title: '呼び出し期限（low）', description: '重要度 low の呼び出しの既定の期限秒数。', unit: '秒', category: 'calls' },
  call_expire_normal_sec: { title: '呼び出し期限（normal）', description: '重要度 normal の呼び出しの既定の期限秒数。', unit: '秒', category: 'calls' },
  call_expire_high_sec: { title: '呼び出し期限（high）', description: '重要度 high の呼び出しの既定の期限秒数。', unit: '秒', category: 'calls' },
  call_expire_urgent_sec: { title: '呼び出し期限（urgent）', description: '重要度 urgent の呼び出しの既定の期限秒数。', unit: '秒', category: 'calls' },
  call_high_quota_per_window: { title: 'high 呼び出しクォータ', description: '1 ウィンドウ内で作成できる high 呼び出しの上限回数。', unit: '回', category: 'calls' },
  call_urgent_quota_per_window: { title: 'urgent 呼び出しクォータ', description: '1 ウィンドウ内で作成できる urgent 呼び出しの上限回数。', unit: '回', category: 'calls' },
  call_urgency_window_sec: { title: '呼び出しクォータ集計時間', description: '呼び出しクォータを集計するウィンドウの秒数。', unit: '秒', category: 'calls' },
  call_remind_before_sec: { title: '呼び出し期限前リマインド', description: '期限の何秒前にリマインドするか。', unit: '秒', category: 'calls' },
  board_title_max_chars: { title: '掲示板タイトル最大文字数', description: '掲示板スレッドタイトルの最大文字数。', unit: '文字', category: 'board' },
  board_body_max_bytes: { title: '掲示板本文最大サイズ', description: '掲示板投稿本文の最大バイト数。', unit: 'バイト', category: 'board' },
  ai_daily_token_budget: { title: 'AI 日次トークン予算', description: '1 日あたりの AI タスクで使えるトークン予算。', unit: 'トークン', category: 'ai' },
  ai_models_cache_sec: { title: 'AI モデル一覧キャッシュ', description: '利用可能 AI モデル一覧をキャッシュする秒数。', unit: '秒', category: 'ai' },
  ai_reserve_tokens_per_task: { title: 'AI タスクごとの予約トークン', description: '1 タスクごとに確保する予約トークン数。', unit: 'トークン', category: 'ai' },
  admin_events_max_total: { title: '管理 SSE 接続上限', description: '同時に開ける管理イベントストリーム（SSE）の最大数。', unit: '本', category: 'mcp' },
  list_limit_default: { title: '一覧の既定件数', description: '一覧 API の既定 limit 件数。', unit: '件', category: 'list' },
  list_limit_max: { title: '一覧の最大件数', description: '一覧 API で指定できる limit の上限件数。', unit: '件', category: 'list' },
};

/**
 * Opt-in local sandbox adapter (OFF by default). Lets users preview every screen and interaction
 * when a live DTT-JP/mcphub server URL is not yet connected.
 */
export class SandboxHubClient implements HubClientAdapter {
  public readonly isSandbox = true;
  public readonly hubUrl = 'sandbox://local-preview';

  private seq = 120;
  /** SSE listeners (mirrors /api/admin/events subscribers). */
  private adminStreamListeners = new Set<(ev: AdminStreamEvent) => void>();

  /** Sandbox keeps no GET cache: nothing to invalidate (API parity with McpHubApiClient #4). */
  invalidate(_prefix?: string): void {
    // no-op
  }

  /** Emits a typed Hub v0.2.2 domain event ({id,state,at}) + fresh badges to open SSE streams. */
  private emitDomainEvent(event: string, id: string, state: string): void {
    const payload = { id, state, at: new Date().toISOString() };
    for (const listener of this.adminStreamListeners) {
      try {
        listener({ event, data: payload });
      } catch {
        // ignore listener errors
      }
    }
    void this.getBadges()
      .then((badges) => {
        for (const listener of this.adminStreamListeners) {
          try {
            listener({ event: 'badges', data: badges });
          } catch {
            // ignore
          }
        }
      })
      .catch(() => undefined);
  }
  private clients: ClientInfo[] = [
    { id: 'cli_desktop01', name: 'Main Browser (Cloudflare Pages)', created_at: agoIso(4320) },
    { id: 'cli_hubctl02', name: 'hubctl (ThinkPad Ubuntu)', created_at: agoIso(1440) },
  ];
  private principals: Principal[] = [
    { id: 'owner_01', name: 'owner', kind: 'admin', disabled: false },
    { id: 'dev_win01', name: 'workstation-win11', kind: 'device', disabled: false },
    { id: 'dev_sub02', name: 'home-nas-pc', kind: 'device', disabled: false },
    { id: 'ai_claude01', name: 'oauth:Claude Desktop 8f2a19c0', kind: 'ai', disabled: false },
    { id: 'ai_gemini01', name: 'gemini-batch-worker', kind: 'ai', disabled: false },
  ];
  private grantsByPrincipal = new Map<string, { version: number; grants: Grant[] }>([
    [
      'owner_01',
      {
        version: 1,
        grants: ALL_PERMISSIONS.map((permission) => ({ permission, effect: 'allow' as const })),
      },
    ],
    [
      'ai_claude01',
      {
        version: 3,
        grants: [
          { permission: 'device.view', effect: 'allow' },
          { permission: 'file.read', effect: 'deny', path_prefix: '/' },
          { permission: 'file.read', effect: 'allow', device_id: 'dev_win01', path_prefix: 'C:/workspace' },
          { permission: 'file.write', effect: 'approve', device_id: 'dev_win01', path_prefix: 'C:/workspace/out' },
          { permission: 'cmd.run', effect: 'approve', device_id: 'dev_win01' },
        ],
      },
    ],
    [
      'ai_gemini01',
      {
        version: 1,
        grants: [
          { permission: 'ai.invoke', effect: 'allow' },
          { permission: 'mail.use', effect: 'allow' },
        ],
      },
    ],
  ]);
  private stops: StopEntry[] = [];
  private approvals: ApprovalItem[] = [
    {
      id: 'apr_9c01',
      requester_id: 'ai_claude01',
      job_id: 'job_4421',
      requester_name: 'oauth:Claude Desktop 8f2a19c0',
      permissions: ['cmd.run'],
      summary: 'workstation-win11 で `git diff --stat` を実行',
      state: 'pending',
      device_id: 'dev_win01',
      device_name: 'workstation-win11',
      command: 'git diff --stat',
      payload_summary: 'git diff --stat（cwd: C:/workspace）',
      action_detail: { command: 'git diff --stat', cwd: 'C:/workspace', shell: 'powershell', timeout_sec: 60, elevated: false },
      expires_at: futureIso(42),
    },
    {
      id: 'apr_9c02',
      requester_id: 'ai_claude01',
      requester_name: 'oauth:Claude Desktop 8f2a19c0',
      permissions: ['file.delete'],
      summary: '共有ファイル temp-export-old.csv を削除',
      state: 'pending',
      file_id: 'fil_old02',
      file_name: 'temp-export-old.csv',
      expires_at: futureIso(55),
    },
    {
      id: 'apr_9c03',
      requester_id: 'ai_claude01',
      requester_name: 'oauth:Claude Desktop 8f2a19c0',
      job_id: 'job_4422',
      permissions: ['input.control'],
      summary: 'workstation-win11 の「mcphub - Visual Studio Code」で 左クリック (540, 320) → キー送信: Ctrl+C',
      state: 'pending',
      device_id: 'dev_win01',
      device_name: 'workstation-win11',
      payload_summary: '左クリック (540, 320) → キー送信: Ctrl+C',
      window_id: 'hwnd_1042',
      window_title: 'mcphub - Visual Studio Code',
      app: 'Code',
      action_detail: {
        window_id: 'hwnd_1042',
        window_title: 'mcphub - Visual Studio Code',
        app: 'Code',
        actions: [
          { action: 'click', button: 'left', at: { x: 540, y: 320 } },
          { action: 'keys', keys: ['Ctrl', 'C'] },
        ],
      },
      expires_at: futureIso(30),
    },
  ];
  private devices: DeviceInfo[] = [
    {
      id: 'dev_win01',
      name: 'workstation-win11',
      online: true,
      stopped: false,
      version: '0.2.2',
      agent_version: '0.2.2',
      cpu: 18,
      mem_used: 12.4 * 1024 ** 3,
      mem_total: 32 * 1024 ** 3,
      sign: { state: 'free', set_by: 'owner_01' },
      os: 'windows',
      display: 'desktop',
      capabilities: ['screenshot', 'input', 'command', 'files', 'clipboard'],
      last_seen_at: agoIso(0.2),
    },
    {
      id: 'dev_sub02',
      name: 'home-nas-pc',
      online: true,
      stopped: false,
      version: '0.1.0',
      agent_version: '0.1.0',
      cpu: 6,
      mem_used: 5.1 * 1024 ** 3,
      mem_total: 16 * 1024 ** 3,
      sign: { state: 'in_use', reason: '夜間バックアップ実行中', set_by: 'owner_01', expires_at: futureIso(120) },
      os: 'linux',
      display: 'headless',
      capabilities: ['command', 'files', 'clipboard'],
      last_seen_at: agoIso(0.6),
    },
  ];
  private windowsByDevice = new Map<string, WindowInfo[]>([
    [
      'dev_win01',
      [
        {
          window_id: 'hwnd_1042',
          title: 'mcphub - Visual Studio Code',
          process: 'Code.exe',
          rect: { x: 0, y: 0, width: 1280, height: 720 },
          x: 0,
          y: 0,
          width: 1280,
          height: 720,
          foreground: true,
          minimized: false,
          elevated: false,
          monitor: 0,
          dpi: 120,
        },
        {
          window_id: 'hwnd_2088',
          title: 'Windows PowerShell',
          process: 'pwsh.exe',
          rect: { x: 120, y: 90, width: 960, height: 600 },
          x: 120,
          y: 90,
          width: 960,
          height: 600,
          foreground: false,
          minimized: false,
          elevated: false,
          monitor: 0,
          dpi: 120,
        },
        {
          window_id: 'hwnd_3011',
          title: 'エクスプローラー - workspace',
          process: 'explorer.exe',
          rect: { x: 1920, y: 60, width: 1024, height: 640 },
          x: 1920,
          y: 60,
          width: 1024,
          height: 640,
          foreground: false,
          minimized: true,
          elevated: false,
          monitor: 1,
          dpi: 96,
        },
      ],
    ],
  ]);
  private deviceFiles = new Map<string, string>([
    ['C:/workspace/README.md', '# Local Workspace\n\nSandbox sample file for previewing DTT-JP/mcphub v0.1.5 file editing.\n'],
    ['C:/workspace/config.toml', 'listen = "127.0.0.1:8080"\npublic_url = "https://hub.example.com"\n'],
  ]);
  private sharedFiles: SharedFileItem[] = [
    { seq: 11, id: 'fil_rep01', owner_id: 'owner_01', name: 'security-checklist-2026.md', size: 18420, sha256: '4a9f0b12e4c7d8819a22f3c4e5b6a7d80123456789abcdef0123456789abcdef', created_at: agoIso(210) },
    { seq: 12, id: 'fil_old02', owner_id: 'ai_claude01', name: 'temp-export-old.csv', size: 1048576, sha256: '9c1d2e3f4a5b6c7d8e9f00112233445566778899aabbccddeeff001122334455', created_at: agoIso(95) },
  ];
  private calls: CallItem[] = [
    { seq: 21, id: 'call_a01', creator_id: 'ai_claude01', target_id: 'owner_01', kind: 'approval', urgency: 'high', state: 'pending', detail_ref: 'apr_9c01', expires_at: futureIso(40), updated_at: agoIso(4) },
    { seq: 22, id: 'call_a02', creator_id: 'owner_01', target_id: 'ai_gemini01', kind: 'task', urgency: 'normal', state: 'claimed', claim_id: 'clm_88', detail_ref: 'fil_rep01', expires_at: futureIso(180), updated_at: agoIso(18) },
  ];
  private mail: MailItem[] = [
    {
      seq: 31,
      id: 'mail_001',
      sender_id: 'ai_claude01',
      subject: 'バックアップ検証の完了報告',
      body: 'workstation-win11 側のファイル整合性チェックが完了しました。\nエラーは 0 件です。詳細は添付の security-checklist-2026.md をご確認ください。',
      urgency: 'normal',
      attachment_ids: ['fil_rep01'],
      created_at: agoIso(32),
    },
    {
      seq: 32,
      id: 'mail_002',
      sender_id: 'ai_gemini01',
      subject: '設定値レビューの提案',
      body: 'reauth_valid_sec は既定の 300 秒のままで問題ありませんが、Cloudflare Tunnel のタイムアウト対策として mcp_listen_keepalive_sec を 15 秒以下に保つことを推奨します。',
      urgency: 'low',
      created_at: agoIso(160),
    },
    {
      seq: 33,
      id: 'mail_003',
      sender_id: 'owner_01',
      sender_name: 'owner',
      subject: 'バックアップ手順の確認依頼',
      body: '夜間バックアップの手順をガイドにまとめたいので、現在の設定と注意点を返信で教えてください。',
      urgency: 'normal',
      to: ['ai_claude01'],
      thread_id: 'mail_003',
      created_at: agoIso(45),
      read_at: agoIso(40),
    },
    {
      seq: 34,
      id: 'mail_004',
      sender_id: 'ai_claude01',
      sender_name: 'oauth:Claude Desktop 8f2a19c0',
      subject: 'Re: バックアップ手順の確認依頼',
      body: '手順をまとめました。\n1. 前夜の差分を確認\n2. SHA-256 を照合\n3. 失敗時は再実行',
      urgency: 'normal',
      to: ['owner_01'],
      reply_to: 'mail_003',
      thread_id: 'mail_003',
      created_at: agoIso(20),
    },
  ];
  /** Owner (owner_01) が読んだメール ID（read_by_owner の再現用）。 */
  private ownerReadMailIds = new Set<string>(['mail_001']);
  /** スレッドごとの Owner の既読 seq（board_reads の再現用）。 */
  private boardReads = new Map<string, number>();
  private jobs = new Map<string, JobStatus>([
    [
      'job_4418',
      {
        job_id: 'job_4418',
        state: 'succeeded',
        exit_code: 0,
        output: [
          { seq: 1, stream: 'stdout', data: btoa('[sandbox] capture saved to C:/workspace/out/screen-1.png\n') },
          { seq: 2, stream: 'stdout', data: btoa('exit code 0\n') },
        ],
        next_after: 2,
      },
    ],
    ['job_4421', { job_id: 'job_4421', state: 'awaiting_approval', output: [], next_after: 0 }],
  ]);
  private aiTasks = new Map<string, AiTaskItem>();
  private audit: AuditEntry[] = [
    { seq: 101, at: agoIso(48), actor_id: 'owner_01', action: 'auth.login', target: 'cli_desktop01', allowed: true, detail: 'ECDSA P-256 dual-signature' },
    { seq: 102, at: agoIso(31), actor_id: 'ai_claude01', action: 'file.read', target: 'fil_rep01', allowed: true, detail: 'shared file download' },
    { seq: 103, at: agoIso(22), actor_id: 'ai_gemini01', action: 'mail.send', target: 'ai_claude01', allowed: true, detail: 'subject="レビュー確認依頼" (mail_002)' },
    { seq: 104, at: agoIso(18), actor_id: 'ai_claude01', action: 'call.create', target: 'ai_gemini01', allowed: true, detail: 'kind=task urgency=normal' },
    { seq: 105, at: agoIso(14), actor_id: 'ai_claude01', action: 'cmd.run', target: 'dev_win01', allowed: false, detail: 'approval_required -> apr_9c01' },
    { seq: 106, at: agoIso(14), actor_id: 'ai_claude01', action: 'approval.request', target: 'apr_9c01', allowed: true, detail: 'cmd.run on dev_win01 pending' },
    { seq: 107, at: agoIso(6), actor_id: 'owner_01', action: 'device.sign', target: 'dev_sub02', allowed: true, detail: 'state=in_use' },
  ];
  private settings: SettingsMap = {
    challenge_sec: { value: 60, default: 60, min: 10, max: 300 },
    admin_session_sec: { value: 43200, default: 43200, min: 300, max: 86400 },
    reauth_valid_sec: { value: 300, default: 300, min: 60, max: 900 },
    ai_token_max_sec: { value: 7776000, default: 7776000, min: 3600, max: 31536000 },
    bootstrap_code_sec: { value: 600, default: 600, min: 60, max: 3600, deprecated: true },
    oauth_access_sec: { value: 3600, default: 3600, min: 300, max: 86400 },
    oauth_refresh_sec: { value: 2592000, default: 2592000, min: 3600, max: 7776000 },
    agent_offline_stop_sec: { value: 30, default: 30, min: 10, max: 300 },
    agent_poll_sec: { value: 25, default: 25, min: 5, max: 60 },
    upload_part_bytes: { value: 8388608, default: 8388608, min: 1048576, max: 52428800 },
    transfer_max_bytes: { value: 1073741824, default: 1073741824, min: 1048576, max: 10737418240 },
    shared_storage_max_bytes: { value: 32212254720, default: 32212254720, min: 1073741824, max: 1099511627776 },
    rate_limit_per_sec: { value: 10, default: 10, min: 1, max: 100 },
    rate_limit_burst: { value: 20, default: 20, min: 1, max: 200 },
    mcp_listen_keepalive_sec: { value: 15, default: 15, min: 5, max: 120 },
    mcp_listen_max_total: { value: 64, default: 64, min: 1, max: 1024 },
    cimd_timeout_sec: { value: 5, default: 5, min: 1, max: 15 },
    cimd_cache_sec: { value: 600, default: 600, min: 0, max: 86400 },
    audit_retention_days: { value: 90, default: 90, min: 7, max: 365 },
    call_expire_low_sec: { value: 604800, default: 604800, min: 60, max: 604800 },
    call_expire_normal_sec: { value: 86400, default: 86400, min: 60, max: 604800 },
    call_expire_high_sec: { value: 14400, default: 14400, min: 60, max: 604800 },
    call_expire_urgent_sec: { value: 3600, default: 3600, min: 60, max: 604800 },
    call_high_quota_per_window: { value: 10, default: 10, min: 0, max: 1000 },
    call_urgent_quota_per_window: { value: 3, default: 3, min: 0, max: 1000 },
    call_urgency_window_sec: { value: 86400, default: 86400, min: 60, max: 604800 },
    call_remind_before_sec: { value: 1800, default: 1800, min: 60, max: 86400 },
    board_title_max_chars: { value: 200, default: 200, min: 1, max: 500 },
    board_body_max_bytes: { value: 65536, default: 65536, min: 1024, max: 1048576 },
    shared_text_max_bytes: { value: 1048576, default: 1048576, min: 1024, max: 10485760 },
    ai_daily_token_budget: { value: 500000, default: 500000, min: 0, max: 100000000 },
    ai_models_cache_sec: { value: 3600, default: 3600, min: 60, max: 86400 },
    ai_reserve_tokens_per_task: { value: 8192, default: 8192, min: 256, max: 65536 },
    oauth_unused_client_hours: { value: 12, default: 12, min: 1, max: 168 },
    oauth_register_per_min: { value: 10, default: 10, min: 1, max: 120 },
    admin_events_max_total: { value: 16, default: 16, min: 1, max: 128 },
    list_limit_default: { value: 50, default: 50, min: 1, max: 200 },
    list_limit_max: { value: 200, default: 200, min: 1, max: 500 },
    activity_retention_days: { value: 90, default: 90, min: 7, max: 365 },
    screen_log_retention_days: { value: 7, default: 7, min: 1, max: 90 },
    screen_log_max_count: { value: 200, default: 200, min: 10, max: 2000 },
  };
  private oauthRequests = new Map<string, OAuthRequestDetail>();
  private lastCaptureId = 'cap_initial_1';
  private pendingPairings: PendingPairingItem[] = [
    { id: 'ABCD-1234', name: 'New MacBook Pro (Safari)', expires_at: futureIso(8) },
    { id: 'WXYZ-9876', name: 'hubctl (Home Server Linux)', expires_at: futureIso(5) },
  ];
  private sessions: TokenInfo[] = [
    { id: 'ses_cur01', principal_id: 'owner_01', type: 'session', label: 'Main Browser', client_id: 'cli_desktop01', created_at: agoIso(25), reauth_until: futureIso(5), expires_at: futureIso(695), revoked: false },
    { id: 'ses_cli02', principal_id: 'owner_01', type: 'session', label: 'hubctl', client_id: 'cli_hubctl02', created_at: agoIso(180), expires_at: futureIso(540), revoked: false },
  ];
  private tokens: TokenInfo[] = [
    { id: 'tok_ai01', principal_id: 'ai_gemini01', type: 'api', label: 'nightly-batch', created_at: agoIso(4200), expires_at: futureIso(60000), revoked: false },
    { id: 'tok_dev01', principal_id: 'dev_win01', type: 'device', label: 'win11-agent', created_at: agoIso(12000), revoked: false },
  ];
  private oauthClients: OAuthClientInfo[] = [
    { id: 'oauth_claude_01', name: 'Claude Desktop', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], principal_id: 'ai_claude01', created_at: agoIso(3200) },
  ];
  private oauthPendingList: OAuthRequestItem[] = [
    { id: 'oar_demo01', client_id: 'https://mcp-client.example.com/.well-known/oauth-client.json', client_name: 'Sample MCP Client', redirect_uri: 'https://mcp-client.example.com/oauth/callback', expires_at: futureIso(9) },
  ];
  private boardThreads: BoardThreadItem[] = [
    { seq: 41, id: 'brd_01', title: 'v0.1.6 運用ルールと緊急度クォータについて', creator_id: 'owner_01', creator_name: 'owner', pinned: true, locked: false, post_count: 2, created_at: agoIso(240), updated_at: agoIso(35) },
    { seq: 42, id: 'brd_02', title: '夜間バックアップ完了報告（workstation-win11）', creator_id: 'ai_claude01', creator_name: 'oauth:Claude Desktop 8f2a19c0', pinned: false, locked: false, post_count: 1, created_at: agoIso(90), updated_at: agoIso(90) },
  ];
  private boardPosts = new Map<string, BoardPostItem[]>([
    [
      'brd_01',
      [
        { seq: 1, id: 'pst_01', author_id: 'owner_01', author_name: 'owner', body: 'v0.1.6 から重要度別の呼び出し期限と上限クォータが有効です。緊急（urgent）は本当に停止を伴う障害時のみ使ってください。', created_at: agoIso(240) },
        { seq: 2, id: 'pst_02', author_id: 'ai_gemini01', author_name: 'gemini-batch-worker', body: '了解しました。定期レポート通知は low / normal を使用します。', reply_to: 'pst_01', created_at: agoIso(35) },
      ],
    ],
    [
      'brd_02',
      [
        { seq: 1, id: 'pst_03', author_id: 'ai_claude01', author_name: 'oauth:Claude Desktop 8f2a19c0', body: '全 142 ファイルの整合性チェックを完了しました。差分エラーは 0 件です。', created_at: agoIso(90) },
      ],
    ],
  ]);
  private fileVersions = new Map<string, FileVersionItem[]>([
    [
      'fil_rep01',
      [
        { id: 'fil_rep01', owner_id: 'owner_01', name: 'security-checklist-2026.md', size: 18420, sha256: '4a9f0b12e4c7d8819a22f3c4e5b6a7d80123456789abcdef0123456789abcdef', created_at: agoIso(210), logical_id: 'fil_rep01', version: 2, is_latest: true },
        { id: 'fil_rep01_v1', owner_id: 'owner_01', name: 'security-checklist-2026.md', size: 14100, sha256: '11110b12e4c7d8819a22f3c4e5b6a7d80123456789abcdef0123456789abcdef', created_at: agoIso(1440), logical_id: 'fil_rep01', version: 1, is_latest: false },
      ],
    ],
  ]);
  private adminUploadsList: UploadItem[] = [
    { id: 'up_stale01', owner_id: 'ai_claude01', name: 'large-archive.tar.gz', size: 256 * 1024 * 1024, part_size: 8 * 1024 * 1024, received_parts: 3, created_at: agoIso(420) },
  ];
  private adminJobsList: AdminJobItem[] = [
    {
      id: 'job_4421',
      device_id: 'dev_win01',
      device_name: 'workstation-win11',
      requester_id: 'ai_claude01',
      requester_name: 'oauth:Claude Desktop 8f2a19c0',
      kind: 'command',
      state: 'awaiting_approval',
      command: 'git diff --stat',
      payload_summary: 'git diff --stat（cwd: C:/workspace）',
      action_detail: { command: 'git diff --stat', cwd: 'C:/workspace', shell: 'powershell', timeout_sec: 60, elevated: false },
      cwd: 'C:/workspace',
      shell: 'powershell',
      timeout_sec: 60,
      elevated: false,
      created_at: agoIso(14),
      updated_at: agoIso(14),
    },
    {
      id: 'job_4422',
      device_id: 'dev_win01',
      device_name: 'workstation-win11',
      requester_id: 'ai_claude01',
      requester_name: 'oauth:Claude Desktop 8f2a19c0',
      kind: 'input',
      state: 'awaiting_approval',
      payload_summary: '左クリック (540, 320) → キー送信: Ctrl+C',
      window_id: 'hwnd_1042',
      window_title: 'mcphub - Visual Studio Code',
      app: 'Code',
      action_detail: {
        window_id: 'hwnd_1042',
        window_title: 'mcphub - Visual Studio Code',
        app: 'Code',
        actions: [
          { action: 'click', button: 'left', at: { x: 540, y: 320 } },
          { action: 'keys', keys: ['Ctrl', 'C'] },
        ],
      },
      created_at: agoIso(5),
      updated_at: agoIso(5),
    },
    { id: 'job_4418', device_id: 'dev_win01', device_name: 'workstation-win11', requester_id: 'owner_01', requester_name: 'owner', kind: 'screenshot', state: 'succeeded', exit_code: 0, command: 'mcphub screenshot --save C:/workspace/out/screen-1.png', cwd: 'C:/workspace', elevated: false, window_id: 'hwnd_1042', window_title: 'mcphub - Visual Studio Code', app: 'Code', payload_summary: 'スクリーンショット撮影（mcphub - Visual Studio Code）', created_at: agoIso(48), updated_at: agoIso(47) },
  ];
  private adminAiTasksList: AdminAiTaskItem[] = [
    { id: 'ai_run01', requester_id: 'ai_claude01', requester_name: 'oauth:Claude Desktop 8f2a19c0', state: 'running', model: 'gemini-2.5-flash', created_at: agoIso(2) },
    { id: 'ai_done02', requester_id: 'owner_01', requester_name: 'owner', state: 'succeeded', model: 'gemini-2.5-pro', created_at: agoIso(110) },
  ];
  private ownAiTasks: AiTaskItem[] = [
    {
      task_id: 'ai_done02',
      id: 'ai_done02',
      state: 'succeeded',
      model: 'gemini-2.5-pro',
      prompt: 'セキュリティチェックリストの要点を3行で整理してください。',
      result: '1. ECDSA P-256 二重署名\n2. 緊急停止の多層防御\n3. 監査ログの90日保持',
      created_at: agoIso(110),
    },
  ];
  private activities: ActivityItem[] = [
    {
      id: 'act_demo01',
      cursor: 1,
      kind: 'mail',
      at: agoIso(32),
      actor_id: 'ai_claude01',
      actor_name: 'oauth:Claude Desktop 8f2a19c0',
      actor_kind: 'ai',
      target_id: 'owner_01',
      target_name: 'owner',
      target_kind: 'admin',
      ai_to_ai: false,
      flagged: false,
      flag_reason: '',
      summary: 'バックアップ検証の完了報告',
      ref_type: 'mail',
      ref_id: 'mail_001',
      ref_label: 'バックアップ検証の完了報告',
      ref_sub: 'メール · 2分前',
      ref_target: 'mail',
      reviewed: false,
    },
    {
      id: 'act_demo02',
      cursor: 2,
      kind: 'call',
      at: agoIso(18),
      actor_id: 'ai_claude01',
      actor_name: 'oauth:Claude Desktop 8f2a19c0',
      actor_kind: 'ai',
      target_id: 'ai_gemini01',
      target_name: 'gemini-batch-worker',
      target_kind: 'ai',
      ai_to_ai: true,
      flagged: true,
      flag_reason: 'ai_to_ai_call',
      summary: '呼び出し(task/normal): fil_rep01',
      ref_type: 'call',
      ref_id: 'call_a02',
      ref_label: '呼び出し（task / normal）',
      ref_sub: 'gemini-batch-worker 宛て',
      ref_target: 'call',
      reviewed: false,
    },
    {
      id: 'act_demo03',
      cursor: 3,
      kind: 'approval',
      at: agoIso(14),
      actor_id: 'ai_claude01',
      actor_name: 'oauth:Claude Desktop 8f2a19c0',
      actor_kind: 'ai',
      target_id: 'dev_win01',
      target_name: 'workstation-win11',
      target_kind: 'device',
      ai_to_ai: false,
      flagged: true,
      flag_reason: 'approval_pending_high',
      summary: '承認待ち: workstation-win11 で `git diff --stat` を実行',
      ref_type: 'approval',
      ref_id: 'apr_9c01',
      ref_label: 'workstation-win11 で `git diff --stat` を実行',
      ref_sub: '承認待ち（cmd.run）',
      ref_target: 'approval',
      reviewed: false,
    },
  ];
  private screenLogs: ScreenLogItem[] = [
    {
      seq: 1,
      cursor: 1,
      id: 'slog_demo01',
      at: agoIso(12),
      actor_id: 'ai_claude01',
      actor_kind: 'ai',
      actor_name: 'oauth:Claude Desktop 8f2a19c0',
      device_id: 'dev_win01',
      device_name: 'workstation-win11',
      window_id: 'hwnd_1042',
      window_title: 'mcphub - Visual Studio Code',
      capture_id: 'cap_initial_1',
      action: 'screenshot',
      payload_summary: 'ウィンドウのスクリーンショット撮影（1280×720）',
      has_image: true,
      size: 24576,
      mime: 'image/png',
      width: 1280,
      height: 720,
      image_url: '/api/admin/screen/logs/slog_demo01/image',
    },
    {
      seq: 2,
      cursor: 2,
      id: 'slog_demo02',
      at: agoIso(11),
      actor_id: 'ai_claude01',
      actor_kind: 'ai',
      actor_name: 'oauth:Claude Desktop 8f2a19c0',
      device_id: 'dev_win01',
      device_name: 'workstation-win11',
      window_id: 'hwnd_1042',
      window_title: 'mcphub - Visual Studio Code',
      capture_id: 'cap_initial_1',
      action: 'click',
      action_detail: { action: 'click', button: 'left', at: { x: 540, y: 320 }, window_id: 'hwnd_1042', window_title: 'mcphub - Visual Studio Code' },
      payload_summary: '左クリック (540, 320)',
      has_image: false,
      size: 0,
    },
    {
      seq: 3,
      cursor: 3,
      id: 'slog_demo03',
      at: agoIso(9),
      actor_id: 'owner_01',
      actor_kind: 'admin',
      actor_name: 'owner',
      device_id: 'dev_win01',
      device_name: 'workstation-win11',
      window_id: '',
      capture_id: '',
      action: 'command',
      command: 'git status --short',
      payload_summary: 'git status --short',
      action_detail: { command: 'git status --short', cwd: 'C:\\work\\mcphub', elevated: false },
      has_image: false,
      size: 0,
      ...({ job_id: 'job_demo_cmd' } as object),
    },
  ];
  private deviceCapabilities = new Map<string, DeviceCapabilities>([
    ['dev_win01', { os: 'windows', display: 'desktop', capabilities: ['screenshot', 'input', 'command', 'files', 'clipboard'] }],
    ['dev_sub02', { os: 'linux', display: 'headless', capabilities: ['command', 'files', 'clipboard'] }],
  ]);
  private guides: GuideDetail[] = [
    {
      id: 'window_control',
      title: '画面・UI操作（低トークン順）',
      summary: 'windows_list/window_elements(element_id)優先、画像が必要な時のみcapture_id使用',
      when_to_use: 'PCの画面を見る・クリックや入力をしたいとき',
      kind: 'builtin',
      sort_order: 1,
      version: 2,
      updated_at: agoIso(900),
      updated_by: 'owner_01',
      body: '# 画面・UI操作（低トークン優先）\n1. windows_list → window_elements\n2. 要素操作は element_id\n3. 座標操作は capture_id と coord_mode\n4. 連続入力は actions 配列',
    },
    {
      id: 'device_ops',
      title: 'PC・端末操作（低トークン順）',
      summary: 'briefing確認、wait_secで1往復化、直接転送とクリップボードの使い分け',
      when_to_use: '端末でコマンド実行・ファイル転送・クリップボードを使うとき',
      kind: 'builtin',
      sort_order: 2,
      version: 1,
      updated_at: agoIso(1500),
      updated_by: 'owner_01',
      body: '# 端末操作\n1. briefing で capabilities・online・sign・stopped を確認\n2. 転送は device_file_to_hub / from_hub\n3. クリップボードは clipboard_get / clipboard_set',
    },
    {
      id: 'mail',
      title: 'メール（ID応答・通知制御）',
      summary: 'mail_id/thread_id返却、notify制御、添付は共有ファイルID、refs活用',
      when_to_use: '個別の相手に連絡・返信・添付を送るとき',
      kind: 'builtin',
      sort_order: 3,
      version: 3,
      updated_at: agoIso(200),
      updated_by: 'owner_01',
      body: '# メール\n- mail_send は to/cc/bcc、priority、refs、create_call に対応\n- 返信は reply_to に元 mail_id\n- 既読は mail_get で自動既化',
    },
  ];
  private guideProposals: GuideProposalDetail[] = [
    {
      id: 'gpr_001',
      guide_id: 'mail',
      action: 'update',
      base_version: 2,
      title: 'メール（ID応答・通知制御）',
      summary: 'mail_id/thread_id返却、notify制御、添付は共有ファイルID、refs活用（box 絞込追記）',
      when_to_use: '個別の相手に連絡・返信・添付を送るとき',
      body: '# メール\n- mail_send は to/cc/bcc、priority、refs、create_call に対応\n- 返信は reply_to に元 mail_id\n- 既読は mail_get で自動既化\n- 受信箱は box=inbox / sent / others / unread で絞り込む。',
      status: 'pending',
      author_id: 'ai_claude01',
      author_name: 'oauth:Claude Desktop 8f2a19c0',
      note: 'box 絞込の使い方を追記しました',
      created_at: agoIso(25),
      revised_from: '',
    },
    {
      id: 'gpr_002',
      guide_id: 'device_ops',
      action: 'update',
      base_version: 1,
      title: 'PC・端末操作（低トークン順）',
      summary: 'briefing確認、wait_secで1往復化、直接転送とクリップボードの使い分け',
      when_to_use: '端末でコマンド実行・ファイル転送・クリップボードを使うとき',
      body: '# 端末操作\n1. briefing で capabilities・online・sign・stopped を確認\n2. 転送は device_file_to_hub / from_hub\n3. クリップボードは clipboard_get / clipboard_set\n4. 長いコマンドは timeout_sec を明示',
      status: 'rejected',
      author_id: 'ai_gemini01',
      author_name: 'gemini-batch-worker',
      note: 'timeout_sec の追記提案',
      created_at: agoIso(300),
      decided_by: 'owner_01',
      decided_by_name: 'owner',
      decided_at: agoIso(280),
      decision_reason: '現行のままにする。timeout_sec の既定値が未確定のため。',
      revised_from: '',
    },
  ];
  private nextGuideProposalSeq = 3;
  private boardIds = new Map<string, string>([
    ['owner_01', 'sandbox_board_owner_01'],
    ['ai_claude01', 'sandbox_board_claude01'],
    ['ai_gemini01', 'sandbox_board_gemini01'],
  ]);
  private principalMeta = new Map<string, { notify_email?: string; notify_enabled?: boolean; wake_policy?: string; wake_detail?: string }>([
    ['owner_01', { notify_email: 'owner@example.com', notify_enabled: true, wake_policy: 'manual', wake_detail: 'Webコンソール/通知メール' }],
    ['ai_claude01', { notify_email: '', notify_enabled: false, wake_policy: 'poll', wake_detail: 'Claude Desktop MCP接続中' }],
    ['ai_gemini01', { notify_email: 'ops@example.com', notify_enabled: true, wake_policy: 'webhook', wake_detail: 'バッチスケジューラ(15分毎)' }],
  ]);

  private pushAudit(actor: string, action: string, target: string, allowed: boolean, detail: string) {
    this.audit.push({
      seq: ++this.seq,
      at: new Date().toISOString(),
      actor_id: actor,
      action,
      target,
      allowed,
      detail,
    });
  }

  private pushActivity(
    kind: ActivityItem['kind'],
    actorId: string,
    targetId: string,
    summary: string,
    refType: string,
    refId: string,
    flagged = false,
    flagReason = '',
    extra?: Partial<ActivityItem>,
  ) {
    const actor = this.principals.find((p) => p.id === actorId);
    const target = this.principals.find((p) => p.id === targetId);
    const aiToAi = actor?.kind === 'ai' && target?.kind === 'ai';
    const nextCursor = this.activities.reduce((m, a) => Math.max(m, decodeCursorSeq(a.cursor) ?? 0), 0) + 1;
    this.activities.unshift({
      id: randomId('act'),
      cursor: nextCursor,
      kind,
      at: new Date().toISOString(),
      actor_id: actorId,
      actor_name: actor?.name ?? actorId,
      actor_kind: actor?.kind ?? '',
      target_id: targetId,
      target_name: target?.name ?? targetId,
      target_kind: target?.kind ?? '',
      ai_to_ai: aiToAi,
      flagged: flagged || (aiToAi && (kind === 'mail' || kind === 'call' || kind === 'file')),
      flag_reason: flagReason || (aiToAi ? `ai_to_ai_${kind}` : ''),
      summary,
      ref_type: refType,
      ref_id: refId,
      ref_label: extra?.ref_label ?? this.resolveRefLabel(refType, refId),
      reviewed: false,
      ...extra,
    });
  }

  async reauth() {
    this.pushAudit('owner_01', 'auth.reauth', 'cli_desktop01', true, 'sandbox reauth');
    return { valid_until: futureIso(5) };
  }

  async logout() {
    this.pushAudit('owner_01', 'auth.logout', 'cli_desktop01', true, 'sandbox logout');
  }

  async listClients() {
    return [...this.clients];
  }

  async revokeClient(id: string) {
    this.clients = this.clients.filter((c) => c.id !== id);
    this.pushAudit('owner_01', 'client.revoke', id, true, '');
  }

  async approvePairing(code: string) {
    const normalized = code.trim().toUpperCase();
    const pending = this.pendingPairings.find((p) => p.id.toUpperCase() === normalized);
    if (pending) {
      this.pendingPairings = this.pendingPairings.filter((p) => p.id !== pending.id);
    }
    const id = randomId('cli');
    this.clients.push({
      id,
      name: pending ? pending.name : `Paired Client (${normalized})`,
      created_at: new Date().toISOString(),
    });
    this.pushAudit('owner_01', 'pairing.approve', id, true, normalized);
    this.emitDomainEvent('pairing', pending?.id ?? id, 'approved');
  }

  async listApprovals(params?: ApprovalListParams | Cursor) {
    const obj = params && typeof params === 'object' ? params : undefined;
    return this.approvals.filter((a) => {
      if (obj?.status && obj.status !== 'all') {
        if ((a.state || 'pending') !== obj.status) return false;
      }
      if (obj?.risk && (a.risk || 'medium') !== obj.risk) return false;
      if (obj?.from && a.requester_id !== obj.from) return false;
      if (!matchesQ(obj?.q, a.summary, a.id, a.requester_id, a.reason)) return false;
      return true;
    });
  }

  async decideApproval(id: string, decision: 'allow' | 'deny', validForSec?: number, reason?: string) {
    this.approvals = this.approvals.map((a) =>
      a.id === id
        ? {
            ...a,
            state: decision === 'allow' ? 'allowed' : 'denied',
            decided_by: 'owner_01',
            decided_at: new Date().toISOString(),
            decision_reason: reason,
            valid_until: decision === 'allow' && validForSec ? new Date(Date.now() + validForSec * 1000).toISOString() : undefined,
          }
        : a,
    );
    this.pushActivity('approval', 'owner_01', id, `承認${decision === 'allow' ? '許可' : '拒否'}: ${id}`, 'approval', id, decision === 'deny', decision === 'deny' ? 'approval_denied' : '');
    this.pushAudit('owner_01', `approval.${decision}`, id, decision === 'allow', reason || (validForSec ? `valid_for=${validForSec}s` : 'once'));
    this.emitDomainEvent('approval', id, decision === 'allow' ? 'allowed' : 'denied');
  }

  async getOAuthRequest(id: string): Promise<OAuthRequestDetail> {
    if (!this.oauthRequests.has(id)) {
      this.oauthRequests.set(id, {
        client_name: 'Sample MCP Client',
        client_id: 'https://mcp-client.example.com/.well-known/oauth-client.json',
        redirect_uri: 'https://mcp-client.example.com/oauth/callback',
        expires_at: futureIso(10),
      });
    }
    return this.oauthRequests.get(id)!;
  }

  async decideOAuth(id: string, decision: 'allow' | 'deny'): Promise<OAuthDecisionResult> {
    const req = await this.getOAuthRequest(id);
    this.pushAudit('owner_01', `oauth.${decision}`, req.client_id, decision === 'allow', id);
    const sep = req.redirect_uri.includes('?') ? '&' : '?';
    return {
      redirect_uri:
        decision === 'allow'
          ? `${req.redirect_uri}${sep}code=sandbox_code_ok&state=demo`
          : `${req.redirect_uri}${sep}error=access_denied&state=demo`,
      principal_id: decision === 'allow' ? 'ai_oauth_sandbox' : undefined,
    };
  }

  async listStops() {
    return [...this.stops];
  }

  async addStop(params: { scope: StopScope; target?: string; reason?: string }) {
    const entry: StopEntry = {
      id: randomId('stop'),
      scope: params.scope,
      target: params.target,
      reason: params.reason,
      created_at: new Date().toISOString(),
    };
    this.stops.unshift(entry);
    this.pushAudit('owner_01', 'stop.add', `${params.scope}:${params.target || '*'}`, true, params.reason || '');
    this.emitDomainEvent('stop', entry.id, 'created');
    return entry;
  }

  async deleteStop(id: string) {
    this.stops = this.stops.filter((s) => s.id !== id);
    this.pushAudit('owner_01', 'stop.delete', id, true, '');
    this.emitDomainEvent('stop', id, 'deleted');
  }

  async listDevices() {
    return this.devices.map((d) => {
      const caps = this.deviceCapabilities.get(d.id);
      return {
        ...d,
        sign: d.sign ? { ...d.sign } : undefined,
        os: d.os ?? caps?.os,
        display: d.display ?? caps?.display,
        capabilities: d.capabilities ?? caps?.capabilities,
        last_seen_at: d.last_seen_at ?? agoIso(1),
      };
    });
  }

  async getSign(deviceId: string) {
    const d = this.devices.find((x) => x.id === deviceId);
    return d?.sign ?? { state: 'free' };
  }

  async putSign(deviceId: string, params: { state: SignState; reason?: string; ttl_sec?: number }) {
    const sign: DeviceSign = {
      state: params.state,
      reason: params.reason,
      set_by: 'owner_01',
      expires_at: params.ttl_sec ? new Date(Date.now() + params.ttl_sec * 1000).toISOString() : undefined,
    };
    this.devices = this.devices.map((d) => (d.id === deviceId ? { ...d, sign } : d));
    this.pushAudit('owner_01', 'device.sign', deviceId, true, `state=${params.state}`);
    this.emitDomainEvent('sign', deviceId, params.state);
    return sign;
  }

  async listWindows(deviceId: string) {
    return { windows: this.windowsByDevice.get(deviceId) ?? [], state: 'succeeded' };
  }

  private liveFrame = 0;

  async takeScreenshot(deviceId: string, windowId: string, opts?: ScreenshotOptions): Promise<ScreenshotResult> {
    const win = (this.windowsByDevice.get(deviceId) ?? []).find((w) => w.window_id === windowId);
    if (opts?.live) this.liveFrame += 1;
    const baseWidth =
      windowId === 'screen:all' ? 3840 : isScreenTarget(windowId) ? 1920 : (win?.width ?? 1280);
    const width = opts?.max_width ? Math.min(baseWidth, opts.max_width) : baseWidth;
    const height = Math.round((isScreenTarget(windowId) ? 1080 : (win?.height ?? 720)) * (width / baseWidth));
    const title =
      windowId === 'screen'
        ? '主モニタ全体 (screen)'
        : windowId === 'screen:all'
          ? '全モニタ仮想デスクトップ (screen:all)'
          : windowId.startsWith('monitor:')
            ? `モニタ ${windowId.slice('monitor:'.length)} (${windowId})`
            : (win?.title ?? windowId);
    this.lastCaptureId = randomId('cap');
    if (!opts?.live) this.pushAudit('owner_01', 'screen.capture', `${deviceId}/${windowId}`, true, this.lastCaptureId);
    return {
      capture_id: this.lastCaptureId,
      window_id: windowId,
      rect: { x: win?.x ?? 0, y: win?.y ?? 0, width: baseWidth, height: isScreenTarget(windowId) ? 1080 : (win?.height ?? 720) },
      width,
      height,
      dpi: win?.dpi ?? 120,
      mime_type: 'image/svg+xml',
      image_url: makePreviewScreenshotDataUrl(title, Math.min(width, 1920), Math.min(height, 1080), opts?.live ? this.liveFrame : 0),
      captured_at: new Date().toISOString(),
      window_title: title,
    };
  }

  async takeLiveScreenshot(deviceId: string, windowId: string, opts?: ScreenshotOptions): Promise<LiveScreenshotFrame> {
    const res = await this.takeScreenshot(deviceId, windowId, { ...opts, live: opts?.live !== false });
    // Sandbox frames are SVG previews; wrap them in a Blob so callers exercise the binary path.
    const svg = res.image_url.startsWith('data:')
      ? decodeURIComponent(res.image_url.slice(res.image_url.indexOf(',') + 1))
      : `<svg xmlns="http://www.w3.org/2000/svg" width="${res.width}" height="${res.height}"/>`;
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    return { blob, capture: { ...res, mime_type: 'image/svg+xml' } };
  }

  async sendWindowInput(deviceId: string, windowId: string, body: Record<string, unknown>): Promise<JobStatus> {
    // v0.2.2 #7: screen / screen:all / monitor:N accept input too (desktop coordinates).
    const actions = Array.isArray(body.actions) ? (body.actions as Array<Record<string, unknown>>) : [body];
    const actionList = actions.map((a) => String(a.action ?? a.type ?? ''));
    for (const a of actions) {
      const act = String(a.action ?? a.type ?? '');
      if (act === 'paste' || act === 'type_keys' || act === 'type_text') {
        const check = validateWindowTextInput(act === 'type_text' ? 'text' : (act as 'paste' | 'type_keys'), String(a.text ?? ''), typeof a.delay_ms === 'number' ? a.delay_ms : undefined);
        if (!check.ok) {
          throw new HubApiError({ status: 400, code: 'bad_args', message: check.error });
        }
      }
    }
    const id = randomId('job');
    const label = actionList.length > 1 ? `batch:${actionList.join(',')}` : actionList[0] || 'input';
    const st: JobStatus = {
      job_id: id,
      state: 'succeeded',
      output: [{ seq: 1, stream: 'stdout', data: btoa(`sandbox input sent: ${JSON.stringify(body)}`) }],
      next_after: 1,
    };
    this.jobs.set(id, st);
    this.pushAudit('owner_01', 'input.control', `${deviceId}/${windowId}`, true, label);
    this.pushActivity('input', 'owner_01', deviceId, `ウィンドウ操作: ${label}`, 'job', id, false, '', {
      action_detail: body,
      payload_summary: `ウィンドウ ${windowId} への入力`,
      ref_label: `ジョブ（${label}）`,
    });
    const curLogSeq = this.screenLogs.reduce((m, l) => Math.max(m, l.seq), 0) + 1;
    this.screenLogs.unshift({
      seq: curLogSeq,
      cursor: curLogSeq,
      id: randomId('slog'),
      at: new Date().toISOString(),
      actor_id: 'owner_01',
      actor_kind: 'admin',
      device_id: deviceId,
      window_id: windowId,
      capture_id: String(body.capture_id ?? ''),
      action: actionList.length > 1 ? 'batch' : actionList[0] || '',
      has_image: false,
      size: 0,
    });
    return st;
  }

  async setWindowState(deviceId: string, windowId: string, body: Record<string, unknown>): Promise<JobStatus> {
    if (isScreenTarget(windowId)) {
      throw new HubApiError({
        status: 400,
        code: 'bad_args',
        message: '画面全体の指定にはウィンドウ操作を行えません。',
      });
    }
    const id = randomId('job');
    const st: JobStatus = { job_id: id, state: 'succeeded', output: [], next_after: 0 };
    this.jobs.set(id, st);
    this.pushAudit('owner_01', 'window.state', `${deviceId}/${windowId}`, true, String(body.action ?? ''));
    return st;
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
    const id = randomId('job');
    const encoded = new TextEncoder().encode(
      `[sandbox] Executed on ${deviceId}${params.elevated ? ' (elevated)' : ''}\n> ${params.command}\nOK (exit code 0)\n`,
    );
    const st: JobStatus = {
      job_id: id,
      state: 'succeeded',
      exit_code: 0,
      output: [{ seq: 1, stream: 'stdout', data: btoa(String.fromCharCode(...encoded)) }],
      next_after: 1,
    };
    this.jobs.set(id, st);
    this.pushAudit('owner_01', params.elevated ? 'cmd.admin' : 'cmd.run', deviceId, true, params.command);
    // #25 parity: Hub records a command row in screen_logs (action='command') for the unified log.
    const cmdLogSeq = this.screenLogs.reduce((m, l) => Math.max(m, l.seq), 0) + 1;
    this.screenLogs.unshift({
      seq: cmdLogSeq,
      cursor: cmdLogSeq,
      id,
      at: new Date().toISOString(),
      actor_id: 'owner_01',
      actor_kind: 'admin',
      device_id: deviceId,
      window_id: '',
      capture_id: '',
      action: 'command',
      command: params.command,
      action_detail: {
        command: params.command,
        cwd: params.cwd ?? '',
        elevated: Boolean(params.elevated),
      },
      payload_summary: params.command,
      has_image: false,
      size: 0,
      ...({ job_id: id } as object),
    });
    return st;
  }

  async getJob(jobId: string, after = 0): Promise<JobStatus> {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new HubApiError({ status: 404, code: 'not_found', message: 'ジョブが見つかりません' });
    }
    return {
      ...job,
      output: job.output.filter((o) => o.seq > after),
    };
  }

  async cancelJob(jobId: string) {
    const job = this.jobs.get(jobId);
    if (job) job.state = 'cancelled';
    this.pushAudit('owner_01', 'job.cancel', jobId, true, '');
  }

  async listDeviceFiles(_deviceId: string, path: string): Promise<DeviceFileEntry[]> {
    const normalized = normalizePathPrefix(path || 'C:/').toLowerCase();
    if (normalized === 'c:/') {
      return [
        { name: 'workspace', path: 'C:/workspace', is_dir: true, dir: true, size: 0, modified_at: agoIso(50) },
        { name: 'Users', path: 'C:/Users', is_dir: true, dir: true, size: 0, modified_at: agoIso(2400) },
      ];
    }
    if (normalized === 'c:/workspace') {
      return [
        { name: 'README.md', path: 'C:/workspace/README.md', is_dir: false, dir: false, size: 84, modified_at: agoIso(50) },
        { name: 'config.toml', path: 'C:/workspace/config.toml', is_dir: false, dir: false, size: 68, modified_at: agoIso(120) },
        { name: 'out', path: 'C:/workspace/out', is_dir: true, dir: true, size: 0, modified_at: agoIso(300) },
      ];
    }
    return [];
  }

  async readDeviceFile(_deviceId: string, path: string) {
    const key = normalizePathPrefix(path);
    const content = this.deviceFiles.get(key) ?? `// ${key}\n`;
    const sha256 = await sha256Hex(content);
    return { content, etag: sha256, sha256, size: new TextEncoder().encode(content).length };
  }

  async writeDeviceFile(deviceId: string, path: string, content: string) {
    const key = normalizePathPrefix(path);
    this.deviceFiles.set(key, content);
    this.pushAudit('owner_01', 'file.write', `${deviceId}:${key}`, true, `${content.length} bytes`);
  }

  async deleteDeviceFile(deviceId: string, path: string) {
    this.deviceFiles.delete(path);
    this.pushAudit('owner_01', 'file.delete', `${deviceId}:${path}`, true, '');
    return {};
  }

  async filePush(deviceId: string, path: string, name?: string) {
    const id = randomId('job');
    const st: JobStatus = { job_id: id, state: 'succeeded', output: [], next_after: 0 };
    this.jobs.set(id, st);
    this.sharedFiles.unshift({
      seq: ++this.seq,
      id: randomId('fil'),
      owner_id: 'owner_01',
      name: name || path.split('/').pop() || 'pushed.bin',
      size: 4096,
      sha256: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      created_at: new Date().toISOString(),
    });
    this.pushAudit('owner_01', 'file.push', `${deviceId}:${path}`, true, '');
    return st;
  }

  async filePull(deviceId: string, fileId: string, path: string) {
    const id = randomId('job');
    const st: JobStatus = { job_id: id, state: 'succeeded', output: [], next_after: 0 };
    this.jobs.set(id, st);
    this.pushAudit('owner_01', 'file.pull', `${deviceId}:${fileId}->${path}`, true, '');
    return st;
  }

  async getClipboard(deviceId: string): Promise<ClipboardJobResponse> {
    this.pushAudit('owner_01', 'clipboard.get', deviceId, true, '');
    return { text: `sandbox clipboard from ${deviceId}` };
  }

  async setClipboard(deviceId: string, text: string): Promise<ClipboardJobResponse> {
    this.pushAudit('owner_01', 'clipboard.set', deviceId, true, `${text.length} chars`);
    return {};
  }

  async getWindowElements(deviceId: string, windowId: string): Promise<WindowElementsResponse> {
    const win = (this.windowsByDevice.get(deviceId) ?? []).find((w) => w.window_id === windowId);
    if (!win) {
      return [{ id: windowId, role: 'window', name: windowId, enabled: true }];
    }
    const rect = win.rect ?? { x: 0, y: 0, width: win.width ?? 1280, height: win.height ?? 720 };
    const elements: UIElement[] = [
      {
        id: 'el_editor',
        role: 'edit',
        name: '本文エディタ',
        value: '',
        enabled: true,
        focused: true,
        bounds: { x: rect.x + 16, y: rect.y + 56, width: rect.width - 32, height: rect.height - 120 },
        bounds_norm: { x: 13, y: 78, width: 974, height: 787 },
        center: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
      },
      {
        id: 'el_save_button',
        role: 'button',
        name: '保存',
        enabled: true,
        bounds: { x: rect.x + rect.width - 132, y: rect.y + 12, width: 116, height: 32 },
        bounds_norm: { x: 893, y: 17, width: 91, height: 44 },
        center: { x: rect.x + rect.width - 74, y: rect.y + 28 },
      },
    ];
    this.pushAudit('owner_01', 'window.elements', `${deviceId}/${windowId}`, true, '');
    return elements;
  }

  async setDeviceCapabilities(
    principalId: string,
    params: DeviceCapabilities,
  ): Promise<DeviceCapabilities & { id: string }> {
    const next: DeviceCapabilities = {
      os: params.os,
      display: params.display,
      capabilities: [...params.capabilities],
    };
    this.deviceCapabilities.set(principalId, next);
    this.pushAudit('owner_01', 'admin.device.capabilities', principalId, true, `${params.os}/${params.display}`);
    return { id: principalId, ...next };
  }

  async listSharedFiles(params?: FileListParams | Cursor): Promise<PaginatedResponse<SharedFileItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const filtered = this.sharedFiles.filter((f) => {
      if ((f.seq ?? 0) <= after) return false;
      if (obj?.owner && f.owner_id !== obj.owner) return false;
      return matchesQ(obj?.q, f.name, f.owner_id, f.id);
    });
    return {
      items: filtered,
      next_after: filtered.reduce((m, f) => Math.max(m, f.seq ?? 0), after),
      order: obj?.order ?? 'desc',
      has_more: false,
    };
  }

  async fetchSharedFileBlob(fileId: string): Promise<{ blob: Blob; contentType: string }> {
    const found = this.sharedFiles.find((f) => f.id === fileId);
    const name = found?.name ?? fileId;
    if (name.endsWith('.md')) {
      const content = `# ${name}\n\n- 更新者: ${found?.owner_id ?? 'owner_01'}\n- SHA-256: ${found?.sha256 ?? ''}\n\n## チェック項目\n- [x] ECDSA P-256 二重署名を有効化\n- [x] 無操作2分ロック / 有操作30分ロック / 1分後メモリ消去\n- [ ] 定期バックアップの確認\n`;
      return { blob: new Blob([content], { type: 'text/markdown;charset=utf-8' }), contentType: 'text/markdown;charset=utf-8' };
    }
    if (name.endsWith('.csv')) {
      const content = `timestamp,actor,action,result\n2026-12-26T09:00:00Z,owner_01,auth.login,allow\n2026-12-26T09:12:00Z,ai_claude01,file.read,allow\n2026-12-26T09:25:00Z,ai_claude01,cmd.run,approve\n`;
      return { blob: new Blob([content], { type: 'text/csv;charset=utf-8' }), contentType: 'text/csv;charset=utf-8' };
    }
    const blob = new Blob([`Sandbox preview for ${name}\n`], { type: 'text/plain;charset=utf-8' });
    return { blob, contentType: 'text/plain;charset=utf-8' };
  }

  async downloadSharedFile(fileId: string, name: string) {
    const { blob } = await this.fetchSharedFileBlob(fileId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  async deleteSharedFile(fileId: string) {
    this.sharedFiles = this.sharedFiles.filter((f) => f.id !== fileId);
    this.pushAudit('owner_01', 'file.delete', fileId, true, '');
    this.emitDomainEvent('file', fileId, 'deleted');
    return {};
  }

  private pendingUploads = new Map<string, { name: string; size: number; sha256: string; parts: Set<number> }>();

  async startUpload(params: { name: string; size: number; sha256: string }) {
    const upload_id = randomId('up');
    this.pendingUploads.set(upload_id, { ...params, parts: new Set() });
    return { upload_id, part_size: 8 * 1024 * 1024 };
  }

  async getUploadStatus(uploadId: string) {
    const u = this.pendingUploads.get(uploadId);
    return { part_size: 8 * 1024 * 1024, parts: u ? Array.from(u.parts) : [] };
  }

  async uploadPart(uploadId: string, partNum: number) {
    this.pendingUploads.get(uploadId)?.parts.add(partNum);
  }

  async completeUpload(uploadId: string, sha256: string): Promise<SharedFileItem> {
    const u = this.pendingUploads.get(uploadId);
    if (!u) throw new HubApiError({ status: 404, code: 'not_found', message: 'upload が見つかりません' });
    const item: SharedFileItem = {
      seq: ++this.seq,
      id: randomId('fil'),
      owner_id: 'owner_01',
      name: u.name,
      size: u.size,
      sha256,
      created_at: new Date().toISOString(),
    };
    this.sharedFiles.unshift(item);
    this.pendingUploads.delete(uploadId);
    this.pushAudit('owner_01', 'file.upload', item.id, true, item.name);
    this.emitDomainEvent('file', item.id, 'completed');
    return item;
  }

  async listCalls(params?: CallListParams | Cursor): Promise<PaginatedResponse<CallItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const items = this.calls.filter((c) => {
      if (c.seq <= after) return false;
      if (obj?.status && c.state !== obj.status) return false;
      if (obj?.unread_only && c.state !== 'pending') return false;
      return matchesQ(obj?.q, c.detail_ref, c.result_ref, c.kind, c.id);
    });
    return { items, next_after: items.reduce((m, c) => Math.max(m, c.seq), after), order: obj?.order ?? 'asc', has_more: false };
  }

  async getBoard(boardId: string): Promise<CallItem[]> {
    if (!boardId.trim()) return [];
    // Mirrors internal/hub/calls.go board() minimal projection across all principals
    return this.calls.map((c) => ({
      seq: c.seq,
      id: c.id,
      target_id: c.target_id,
      urgency: c.urgency,
      state: c.state,
      updated_at: c.updated_at,
    }));
  }

  async createCall(params: { target_id: string; kind: string; urgency?: string; detail_ref?: string; not_before?: string; expires_at?: string }): Promise<CreateCallResult> {
    const built = buildCreateCallPayload(params);
    if (!built.ok) {
      throw new HubApiError({ status: 400, code: 'bad_args', message: built.error });
    }
    const targetId = built.payload.target_id === 'owner' ? 'owner_01' : built.payload.target_id;
    const target = this.principals.find((p) => p.id === targetId);
    if (!target || target.kind === 'device' || target.disabled) {
      throw new HubApiError({ status: 404, code: 'not_found', message: '指定された宛先は呼び出しを受け取れません。' });
    }
    const item: CallItem = {
      seq: ++this.seq,
      id: randomId('call'),
      creator_id: 'owner_01',
      target_id: targetId,
      kind: built.payload.kind,
      urgency: built.payload.urgency,
      state: 'pending',
      not_before: built.payload.not_before,
      detail_ref: built.payload.detail_ref,
      expires_at: built.payload.expires_at || futureIso(60),
      updated_at: new Date().toISOString(),
    };
    this.calls.unshift(item);
    this.pushAudit('owner_01', 'call.create', item.id, true, targetId);
    this.pushActivity('call', 'owner_01', targetId, `呼び出し(${item.kind}/${item.urgency}): ${item.detail_ref ?? ''}`, 'call', item.id);
    this.emitDomainEvent('call', item.id, 'pending');
    return { id: item.id, call_id: item.id, urgency: item.urgency, expires_at: item.expires_at! };
  }

  async actCall(id: string, action: 'claim' | 'renew' | 'done' | 'failed' | 'snooze' | 'cancel', body: Record<string, unknown> = {}) {
    let claimId: string | undefined;
    let leaseUntil: string | undefined;
    let nextState = '';
    this.calls = this.calls.map((c) => {
      if (c.id !== id) return c;
      const now = new Date().toISOString();
      if (action === 'claim') {
        claimId = randomId('clm');
        leaseUntil = futureIso(5);
        nextState = 'claimed';
        return { ...c, state: 'claimed', claim_id: claimId, updated_at: now };
      }
      if (action === 'renew') {
        leaseUntil = futureIso(5);
        nextState = 'claimed';
        return { ...c, updated_at: now };
      }
      if (action === 'done') {
        nextState = 'done';
        return { ...c, state: 'done', result_ref: String(body.result_ref ?? ''), updated_at: now };
      }
      if (action === 'failed') {
        nextState = 'failed';
        return { ...c, state: 'failed', result_ref: String(body.result_ref ?? ''), updated_at: now };
      }
      if (action === 'cancel') {
        nextState = 'cancelled';
        return { ...c, state: 'cancelled', updated_at: now };
      }
      if (action === 'snooze') {
        nextState = 'pending';
        return { ...c, state: 'pending', not_before: String(body.not_before ?? ''), updated_at: now };
      }
      return { ...c, updated_at: now };
    });
    this.pushAudit('owner_01', `call.${action}`, id, true, '');
    if (nextState) this.emitDomainEvent('call', id, nextState);
    const out: Record<string, unknown> = { id };
    if (nextState) out.state = nextState;
    if (claimId) out.claim_id = claimId;
    if (leaseUntil) out.lease_until = leaseUntil;
    return out;
  }

  async listMail(params?: MailListParams | Cursor): Promise<PaginatedResponse<MailItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const items = this.mail.filter((m) => {
      if (m.seq <= after) return false;
      if (obj?.thread_id && (m.thread_id || m.id) !== obj.thread_id) return false;
      if (obj?.unread_only && m.read_at) return false;
      return matchesQ(obj?.q, m.subject, m.body, m.id);
    });
    return { items, next_after: items.reduce((m, x) => Math.max(m, x.seq), after), order: obj?.order ?? 'asc', has_more: false };
  }

  async getMail(id: string): Promise<MailItem> {
    const m = this.mail.find((x) => x.id === id);
    if (!m) throw new HubApiError({ status: 404, code: 'not_found', message: 'メールが見つかりません' });
    if (!m.read_at) {
      this.mail = this.mail.map((x) => (x.id === id ? { ...x, read_at: new Date().toISOString() } : x));
    }
    return { ...m };
  }

  private async createMailRecord(params: SendMailParams): Promise<SendMailResult> {
    const id = randomId('mail');
    const threadId = params.thread_id || params.reply_to || id;
    const priority = params.priority || 'normal';
    const urgency =
      params.urgency || (priority === 'info' ? 'low' : priority === 'urgent' ? 'urgent' : 'normal');
    const createdAt = new Date().toISOString();
    this.mail.unshift({
      seq: ++this.seq,
      id,
      sender_id: 'owner_01',
      sender_name: 'owner',
      from_id: 'owner_01',
      subject: params.subject,
      body: params.body,
      urgency,
      priority,
      status_tag: params.status_tag || '',
      thread_id: threadId,
      refs: params.refs,
      sent_at: createdAt,
      attachment_ids: params.attachment_ids,
      reply_to: params.reply_to,
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      created_at: createdAt,
    });
    this.pushAudit('owner_01', 'mail.send', id, true, `to=${params.to.join(',')}`);
    this.pushActivity('mail', 'owner_01', params.to[0] || '', params.subject || '通知付きメール', 'mail', id);
    this.emitDomainEvent('mail', id, 'sent');

    const nTo = params.notify_to ?? true;
    const nCC = params.notify_cc ?? false;
    const nBCC = params.notify_bcc ?? false;
    const notifyTargets = [
      ...(nTo ? params.to : []),
      ...(nCC ? params.cc ?? [] : []),
      ...(nBCC ? params.bcc ?? [] : []),
    ];
    const calls: CreatedCall[] = [];
    const shouldCreateCalls = params.create_call === true;
    if (shouldCreateCalls) {
      for (const target of notifyTargets) {
        const targetId = target === 'owner' ? 'owner_01' : target;
        const c = await this.createCall({
          target_id: targetId,
          kind: 'mail',
          urgency,
          detail_ref: params.detail_ref || `mail:${id}`,
          not_before: params.not_before,
          expires_at: params.expires_at,
        });
        calls.push({ id: c.id, target_id: targetId, urgency: c.urgency || urgency, expires_at: c.expires_at });
      }
    }
    return {
      id,
      mail_id: id,
      thread_id: threadId,
      from_id: 'owner_01',
      sent_at: createdAt,
      to: params.to,
      cc: params.cc ?? [],
      bcc: params.bcc ?? [],
      attachment_ids: params.attachment_ids ?? [],
      refs: params.refs ?? [],
      calls,
      notification: {
        to: nTo,
        cc: nCC,
        bcc: nBCC,
        notified_ids: notifyTargets,
        call_ids: calls.map((c) => c.id),
      },
    };
  }

  async sendMail(params: SendMailParams): Promise<SendMailResult> {
    return this.createMailRecord(params);
  }

  async createAiTask(params: {
    prompt: string;
    file_ids?: string[];
    model?: string;
    purpose?: string;
    thinking_level?: string;
    thinking_budget?: number;
  }) {
    const task_id = randomId('ai');
    const model = params.model || 'gemini-2.5-flash';
    const thinking = params.thinking_budget !== undefined
      ? `thinking_budget=${params.thinking_budget}`
      : params.thinking_level
        ? `thinking_level=${params.thinking_level}`
        : 'default';
    const item: AiTaskItem = {
      task_id,
      id: task_id,
      state: 'succeeded',
      prompt: params.prompt,
      model,
      result: `【ローカル体験モード応答】\n受信プロンプト: ${params.prompt}\n目的: ${params.purpose || '—'} / 思考: ${thinking}\n添付ファイル数: ${params.file_ids?.length ?? 0}\n\n実 Hub に接続すると、サーバー側の GEMINI_API_KEY を使って Gemini API の応答を取得します。`,
      created_at: new Date().toISOString(),
    };
    this.aiTasks.set(task_id, item);
    this.ownAiTasks.unshift(item);
    this.adminAiTasksList.unshift({ id: task_id, requester_id: 'owner_01', state: 'succeeded', model, created_at: item.created_at! });
    this.pushAudit('owner_01', 'ai.invoke', task_id, true, `model=${model} think=${thinking} purpose=${params.purpose || ''}`);
    this.emitDomainEvent('ai_task', task_id, 'succeeded');
    return { task_id, model };
  }

  async listAiTasks(params?: AiTaskListParams | Cursor): Promise<ListEnvelope<AiTaskItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const items = this.ownAiTasks.filter((t) => {
      if (obj?.status && t.state !== obj.status) return false;
      if (obj?.model && t.model !== obj.model) return false;
      return matchesQ(obj?.q, t.id, t.model, t.result, t.error);
    });
    return { items, next_after: items.length, order: obj?.order ?? 'desc', has_more: false };
  }

  async getAiTask(taskId: string) {
    const task = this.aiTasks.get(taskId);
    if (!task) throw new HubApiError({ status: 404, code: 'not_found', message: 'タスクが見つかりません' });
    return { ...task };
  }

  async listPrincipals() {
    return this.principals.map((p) => {
      const meta = this.principalMeta.get(p.id);
      const caps = this.deviceCapabilities.get(p.id);
      const dev = this.devices.find((d) => d.id === p.id);
      return {
        ...p,
        online: p.kind === 'device' ? Boolean(dev?.online) : true,
        last_seen_at: p.kind === 'device' ? (dev?.last_seen_at ?? agoIso(1)) : agoIso(5),
        wake_policy: meta?.wake_policy,
        wake_detail: meta?.wake_detail,
        notify_email: meta?.notify_email,
        notify_enabled: meta?.notify_enabled,
        os: caps?.os,
        display: caps?.display,
        capabilities: caps?.capabilities,
      };
    });
  }

  async addPrincipal(params: { name: string; kind: 'ai' | 'device' }) {
    const p: Principal = { id: randomId(params.kind === 'ai' ? 'ai' : 'dev'), name: params.name, kind: params.kind, disabled: false };
    this.principals.push(p);
    this.pushAudit('owner_01', 'principal.create', p.id, true, params.kind);
    this.emitDomainEvent('principal', p.id, 'created');
    return p;
  }

  async setPrincipalDisabled(id: string, disabled: boolean) {
    this.principals = this.principals.map((p) => (p.id === id ? { ...p, disabled } : p));
    this.pushAudit('owner_01', 'principal.disable', id, true, String(disabled));
    this.emitDomainEvent('principal', id, disabled ? 'disabled' : 'enabled');
  }

  async renamePrincipal(id: string, name: string): Promise<void> {
    this.principals = this.principals.map((p) => (p.id === id ? { ...p, name } : p));
    this.pushAudit('owner_01', 'principal.rename', id, true, '');
    this.emitDomainEvent('principal', id, 'updated');
  }

  async rotateBoardId(principalId: string, params?: BoardRotateParams): Promise<BoardRotateResult> {
    const target = this.principals.find((p) => p.id === principalId);
    if (!target) throw new HubApiError({ status: 404, code: 'not_found', message: '主体が見つかりません' });
    if (target.kind === 'device') {
      throw new HubApiError({ status: 400, code: 'bad_request', message: '端末には個別ボードIDはありません' });
    }
    const newBoardId = randomId('board').replace('board_', '') + randomId('b').slice(2);
    this.boardIds.set(principalId, newBoardId);
    let mailId: string | undefined;
    let callId: string | undefined;
    if (params?.notify_mail) {
      const sent = await this.createMailRecord({
        to: [principalId],
        subject: params.subject?.trim() || '個別ボードIDが再発行されました',
        body:
          params.body?.trim() ||
          `個別ボードIDが再発行されました。以前のURLは無効です。\n新しい board_id: ${newBoardId}\nパス: /board/${newBoardId}\nbriefing の me.board_id でも確認できます。${params.message ? `\n\n${params.message}` : ''}`,
        urgency: params.urgency || 'normal',
      });
      mailId = sent.id;
    }
    if (params?.notify_call) {
      const c = await this.createCall({
        target_id: principalId,
        kind: mailId ? 'mail' : 'board',
        urgency: params.urgency || 'normal',
        detail_ref: mailId ? `mail:${mailId}` : 'board_idが再発行されました（briefingで確認してください）',
      });
      callId = c.id;
    }
    this.pushAudit('owner_01', 'admin.principal.board.rotate', principalId, true, `mail=${Boolean(params?.notify_mail)} call=${Boolean(params?.notify_call)}`);
    return {
      principal_id: principalId,
      board_id: newBoardId,
      mail_id: mailId,
      call_id: callId,
      notified_mail: Boolean(params?.notify_mail),
      notified_call: Boolean(params?.notify_call),
    };
  }

  async deletePrincipal(id: string) {
    const target = this.principals.find((p) => p.id === id);
    if (!target) {
      throw new HubApiError({ status: 404, code: 'not_found', message: '見つかりません' });
    }
    if (target.kind === 'admin') {
      throw new HubApiError({ status: 403, code: 'forbidden', message: 'オーナー (Owner) は削除できません' });
    }
    this.principals = this.principals.filter((p) => p.id !== id);
    this.grantsByPrincipal.delete(id);
    this.devices = this.devices.filter((d) => d.id !== id);
    this.stops = this.stops.filter((s) => !((s.scope === 'principal' || s.scope === 'device') && s.target === id));
    this.approvals = this.approvals.map((a) =>
      a.state === 'pending' && (a.requester_id === id || a.device_id === id) ? { ...a, state: 'denied' } : a,
    );
    this.pushAudit('owner_01', 'principal.delete', id, true, `${target.kind} ${target.name}`);
    this.emitDomainEvent('principal', id, 'deleted');
  }

  async issueToken(principalId: string, params: { label: string; expires_in_sec?: number }): Promise<IssuedTokenResult> {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const id = randomId('tok');
    this.pushAudit('owner_01', 'token.create', id, true, `${principalId} ${params.label}`);
    return { id, token: bytesToBase64Url(bytes) };
  }

  async revokeToken(tokenId: string) {
    this.pushAudit('owner_01', 'token.revoke', tokenId, true, '');
  }

  async getGrants(principalId: string): Promise<VersionedGrants> {
    const entry = this.grantsByPrincipal.get(principalId) ?? { version: 1, grants: [] };
    return { etag: `"${entry.version}"`, etagFromHeader: true, grants: [...entry.grants] };
  }

  async putGrants(principalId: string, grants: Grant[], ifMatch: string): Promise<VersionedGrants> {
    const entry = this.grantsByPrincipal.get(principalId) ?? { version: 1, grants: [] };
    const normalized = normalizeGrantsEtag(ifMatch);
    if (!normalized) {
      throw new HubApiError({ status: 428, code: 'precondition_required', message: 'If-Matchが必要です' });
    }
    if (normalized !== `"${entry.version}"`) {
      throw new HubApiError({ status: 412, code: 'precondition_failed', message: '他で更新されています' });
    }
    const nextVer = entry.version + 1;
    this.grantsByPrincipal.set(principalId, { version: nextVer, grants: [...grants] });
    this.pushAudit('owner_01', 'grants.replace', principalId, true, `count=${grants.length}`);
    this.emitDomainEvent('principal', principalId, 'grants_updated');
    return { etag: `"${nextVer}"`, etagFromHeader: true, grants: [...grants] };
  }

  async getSettings(): Promise<SettingsMap> {
    return Object.fromEntries(
      Object.entries(this.settings).map(([k, v]) => {
        const meta = SANDBOX_SETTING_META[k];
        return [k, { ...v, ...(meta ? { ...meta } : {}) }];
      }),
    );
  }

  async putSettings(patch: Record<string, number>): Promise<SettingsMap> {
    for (const [k, v] of Object.entries(patch)) {
      const b = this.settings[k];
      if (!b || v < b.min || v > b.max) {
        throw new HubApiError({ status: 400, code: 'bad_request', message: `設定値 ${k} が範囲外です` });
      }
    }
    for (const [k, v] of Object.entries(patch)) {
      this.settings[k] = { ...this.settings[k], value: v };
    }
    this.pushAudit('owner_01', 'settings.update', Object.keys(patch).join(','), true, JSON.stringify(patch));
    this.emitDomainEvent('settings', 'settings', 'updated');
    return this.getSettings();
  }

  private resolveRefLabel(type?: string, id?: string): string | undefined {
    const t = (type ?? '').toLowerCase();
    const idv = (id ?? '').trim();
    if (!idv) return undefined;
    if (t === 'mail') return this.mail.find((m) => m.id === idv)?.subject;
    if (t === 'call') {
      const c = this.calls.find((x) => x.id === idv);
      return c ? `呼び出し（${c.kind || 'task'} / ${c.urgency}）` : undefined;
    }
    if (t === 'board_thread' || t === 'board') return this.boardThreads.find((x) => x.id === idv)?.title;
    if (t === 'file') return this.sharedFiles.find((f) => f.id === idv)?.name;
    if (t === 'approval') return this.approvals.find((a) => a.id === idv)?.summary;
    if (t === 'stop') return this.stops.find((s) => s.id === idv)?.reason || '緊急停止';
    if (t === 'job') return this.adminJobsList.find((j) => j.id === idv)?.payload_summary;
    if (t === 'device' || t === 'principal') return this.principals.find((p) => p.id === idv)?.name;
    if (t === 'screen_log') return this.screenLogs.find((l) => l.id === idv)?.payload_summary;
    return undefined;
  }

  private enrichAudit(row: AuditEntry): AuditEntry {
    const actor = this.principals.find((p) => p.id === row.actor_id);
    const device = this.devices.find((d) => d.id === row.target);
    const label =
      device?.name ||
      this.principals.find((p) => p.id === row.target)?.name ||
      this.approvals.find((a) => a.id === row.target)?.summary ||
      this.mail.find((m) => m.id === row.target)?.subject ||
      this.sharedFiles.find((f) => f.id === row.target)?.name ||
      this.calls.find((c) => c.id === row.target) && `呼び出し（${this.calls.find((c) => c.id === row.target)?.kind}）` ||
      undefined;
    return {
      ...row,
      actor_name: actor?.name,
      actor_kind: actor?.kind,
      target_label: label,
      read: /^admin\./.test(row.action) && (row.action.endsWith('.list') || row.action === 'admin.badges' || row.action === 'admin.overview' || row.action === 'admin.events.open' || row.action === 'admin.settings.read'),
    };
  }

  async listAudit(params?: AuditListParams | Cursor): Promise<PaginatedResponse<AuditEntry>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const filterResult = (obj?.result ?? obj?.allowed ?? '').toLowerCase();
    const items = this.audit.filter((a) => {
      if (a.seq <= after) return false;
      if (obj?.actor && a.actor_id !== obj.actor) return false;
      if (obj?.action && !a.action.startsWith(obj.action)) return false;
      if (obj?.target && a.target !== obj.target) return false;
      if (['true', '1', 'allow', 'allowed', 'ok'].includes(filterResult) && !a.allowed) return false;
      if (['false', '0', 'deny', 'denied', 'fail', 'failed'].includes(filterResult) && a.allowed) return false;
      return matchesQ(obj?.q, a.action, a.target, a.detail, a.actor_id);
    });
    const ordered = (obj?.order === 'desc' ? [...items].reverse() : items).map((r) => this.enrichAudit(r));
    return { items: ordered, next_after: items.reduce((m, a) => Math.max(m, a.seq), after), order: obj?.order ?? 'desc', has_more: false };
  }

  /* ---- mcphub v0.1.6 methods ---- */

  async getMeta(): Promise<HubMeta> {
    return {
      name: 'mcphub',
      version: '0.2.2',
      api_version: 'v1',
      min_hubctl_version: '0.2.0',
      min_webui_version: '0.2.0',
      min_agent_version: '0.2.0',
      time: new Date().toISOString(),
    };
  }

  async getWhoami(): Promise<WhoamiInfo> {
    const meta = this.principalMeta.get('owner_01');
    return {
      id: 'owner_01',
      name: 'owner',
      kind: 'admin',
      disabled: false,
      wake_policy: meta?.wake_policy ?? '',
      wake_detail: meta?.wake_detail ?? '',
      board_id: 'sandbox_board_owner_01',
      last_seen_at: new Date().toISOString(),
    };
  }

  async getDirectory(): Promise<DirectoryEntry[]> {
    return this.principals
      .filter((p) => p.kind !== 'device')
      .map((p) => {
        const meta = this.principalMeta.get(p.id);
        return {
          ...p,
          online: true,
          mail_enabled: true,
          wake_policy: meta?.wake_policy ?? '',
          wake_detail: meta?.wake_detail ?? '',
          last_seen_at: agoIso(5),
        };
      });
  }

  async getBadges(): Promise<AdminBadges> {
    return {
      pending_approvals: this.approvals.filter((a) => !a.state || a.state === 'pending').length,
      pending_pairings: this.pendingPairings.length,
      pending_oauth: this.oauthPendingList.length,
      unread_calls: this.calls.filter((c) => c.target_id === 'owner_01' && c.state === 'pending').length,
      unread_threads: this.boardThreads.filter((t) => this.isThreadUnread(t)).length,
      unread_mail_owner: this.mail.filter(
        (m) => m.sender_id !== 'owner_01' && !this.ownerReadMailIds.has(m.id),
      ).length,
      flagged_activity: this.activities.filter((a) => a.flagged && !a.reviewed).length,
      active_stops: this.stops.length,
    };
  }

  async getAdminOverview(): Promise<AdminOverview> {
    return {
      principals: this.principals.length,
      calls_active: this.calls.filter((c) => c.state === 'pending' || c.state === 'claimed').length,
      approvals_pending: this.approvals.filter((a) => !a.state || a.state === 'pending').length,
      jobs_active: this.adminJobsList.filter((j) => ['queued', 'running', 'awaiting_approval'].includes(j.state)).length,
      ai_tasks_running: this.adminAiTasksList.filter((t) => t.state === 'running').length,
      files_latest: this.sharedFiles.length,
      uploads_pending: this.adminUploadsList.length,
      mail_total: this.mail.length,
      board_threads: this.boardThreads.length,
    };
  }

  async listPendingPairings(): Promise<PendingPairingItem[]> {
    return [...this.pendingPairings];
  }

  async listSessions(): Promise<TokenInfo[]> {
    return this.sessions.filter((s) => !s.revoked);
  }

  async revokeSession(id: string): Promise<void> {
    this.sessions = this.sessions.map((s) => (s.id === id ? { ...s, revoked: true, revoked_at: new Date().toISOString() } : s));
    this.pushAudit('owner_01', 'admin.sessions.delete', id, true, '');
    this.emitDomainEvent('session', id, 'revoked');
  }

  async listOAuthRequests(): Promise<OAuthRequestItem[]> {
    return [...this.oauthPendingList];
  }

  async listOAuthClients(): Promise<OAuthClientInfo[]> {
    return [...this.oauthClients];
  }

  async deleteOAuthClient(id: string): Promise<void> {
    this.oauthClients = this.oauthClients.filter((c) => c.id !== id);
    this.pushAudit('owner_01', 'admin.oauth.clients.delete', id, true, '');
  }

  async listAdminSigns(): Promise<AdminSignItem[]> {
    return this.devices
      .filter((d) => d.sign)
      .map((d) => ({
        device_id: d.id,
        state: d.sign!.state,
        reason: d.sign!.reason,
        set_by: d.sign!.set_by || 'owner_01',
        expired: Boolean(d.sign!.expires_at && Date.parse(d.sign!.expires_at) <= Date.now()),
        expires_at: d.sign!.expires_at,
      }));
  }

  async adminDeleteSign(deviceId: string): Promise<void> {
    this.devices = this.devices.map((d) => (d.id === deviceId ? { ...d, sign: { state: 'free', set_by: 'owner_01' } } : d));
    this.pushAudit('owner_01', 'admin.signs.delete', deviceId, true, '');
    this.emitDomainEvent('sign', deviceId, 'cleared');
  }

  async listAdminJobs(params?: JobListParams | Cursor): Promise<AdminJobItem[]> {
    const obj = params && typeof params === 'object' ? params : undefined;
    return this.adminJobsList.map((j) => ({
      ...j,
      device_name: j.device_name ?? this.devices.find((d) => d.id === j.device_id)?.name,
      requester_name: j.requester_name ?? this.principals.find((p) => p.id === j.requester_id)?.name,
    })).filter((j) => {
      if (obj?.device_id && j.device_id !== obj.device_id) return false;
      if (obj?.status && j.state !== obj.status) return false;
      return matchesQ(obj?.q, j.id, j.kind, j.requester_id);
    });
  }

  async adminCancelJob(jobId: string): Promise<void> {
    this.adminJobsList = this.adminJobsList.map((j) =>
      j.id === jobId ? { ...j, state: 'cancelled', updated_at: new Date().toISOString() } : j,
    );
    await this.cancelJob(jobId);
  }

  async getDeviceTransfers(deviceId: string): Promise<DeviceTransferItem[]> {
    return [
      {
        job_id: 'job_tr01',
        kind: 'file_push',
        requester_id: 'owner_01',
        path: 'C:/workspace/README.md',
        name: 'README.md',
        file_id: 'fil_rep01',
        size: 18420,
        received: 18420,
        created_at: agoIso(75),
      },
      {
        job_id: 'job_tr02',
        kind: 'file_pull',
        requester_id: 'ai_claude01',
        path: 'C:/workspace/out/export.csv',
        name: 'temp-export-old.csv',
        file_id: 'fil_old02',
        size: 1048576,
        received: 1048576,
        created_at: agoIso(190),
      },
    ].filter(() => Boolean(deviceId));
  }

  async listAdminFiles(after: Cursor = 0): Promise<AdminFileItem[]> {
    const from = afterSeq(after);
    return this.sharedFiles
      .filter((f) => (f.seq ?? 0) > from)
      .map((f) => ({
        ...f,
        logical_id: f.id,
        version: this.fileVersions.get(f.id)?.[0]?.version ?? 1,
        is_latest: true,
        owner_name: this.principals.find((p) => p.id === f.owner_id)?.name,
      }));
  }

  async getFileStats(): Promise<FileStats> {
    const limit = this.settings.shared_storage_max_bytes?.value ?? 30 * 1024 ** 3;
    const used = this.sharedFiles.reduce((sum, f) => sum + (f.size || 0), 0);
    const pending = this.adminUploadsList.reduce((sum, u) => sum + (u.size || 0), 0);
    const byOwnerMap = new Map<string, { owner_id: string; file_count: number; used_bytes: number }>();
    for (const f of this.sharedFiles) {
      const cur = byOwnerMap.get(f.owner_id) ?? { owner_id: f.owner_id, file_count: 0, used_bytes: 0 };
      cur.file_count += 1;
      cur.used_bytes += f.size || 0;
      byOwnerMap.set(f.owner_id, cur);
    }
    const by_owner = Array.from(byOwnerMap.values())
      .map((o) => ({
        ...o,
        owner_name: this.principals.find((p) => p.id === o.owner_id)?.name ?? o.owner_id,
      }))
      .sort((a, b) => b.used_bytes - a.used_bytes);
    return {
      limit_bytes: limit,
      used_bytes: used,
      free_bytes: Math.max(0, limit - used - pending),
      file_count: this.sharedFiles.length,
      version_count: Array.from(this.fileVersions.values()).reduce((n, items) => n + items.length, this.sharedFiles.length),
      upload_pending_count: this.adminUploadsList.length,
      upload_pending_bytes: pending,
      by_owner,
      updated_at: new Date().toISOString(),
    };
  }

  async fetchAdminFileBlob(fileId: string): Promise<{ blob: Blob; contentType: string }> {
    return this.fetchSharedFileBlob(fileId);
  }

  async downloadAdminFile(fileId: string, name: string): Promise<void> {
    return this.downloadSharedFile(fileId, name);
  }

  async adminDeleteFile(fileId: string): Promise<void> {
    await this.deleteSharedFile(fileId);
    this.pushAudit('owner_01', 'admin.files.delete', fileId, true, '');
  }

  async listFileVersions(fileId: string): Promise<{ logical_id: string; items: FileVersionItem[] }> {
    const existing = this.fileVersions.get(fileId);
    if (existing) return { logical_id: fileId, items: [...existing] };
    const found = this.sharedFiles.find((f) => f.id === fileId);
    if (!found) return { logical_id: fileId, items: [] };
    return {
      logical_id: found.id,
      items: [
        {
          id: found.id,
          owner_id: found.owner_id,
          name: found.name,
          size: found.size,
          sha256: found.sha256,
          created_at: found.created_at || new Date().toISOString(),
          logical_id: found.id,
          version: 1,
          is_latest: true,
        },
      ],
    };
  }

  async writeTextFile(params: {
    name: string;
    content: string;
    mode?: 'create' | 'overwrite' | 'append';
    if_match?: string;
  }): Promise<WriteTextFileResult> {
    const id = randomId('fil');
    const sha256 = await sha256Hex(params.content);
    const size = new TextEncoder().encode(params.content).length;
    const now = new Date().toISOString();
    this.sharedFiles.unshift({ seq: ++this.seq, id, owner_id: 'owner_01', name: params.name, size, sha256, created_at: now });
    this.fileVersions.set(id, [{ id, owner_id: 'owner_01', name: params.name, size, sha256, created_at: now, logical_id: id, version: 1, is_latest: true }]);
    this.pushAudit('owner_01', `file.text.${params.mode || 'overwrite'}`, id, true, params.name);
    this.emitDomainEvent('file', id, 'updated');
    return { id, name: params.name, size, sha256, logical_id: id, version: 1, is_latest: true, created_at: now };
  }

  async updateTextFile(
    fileId: string,
    params: { content: string; mode?: 'overwrite' | 'append'; if_match?: string },
  ): Promise<WriteTextFileResult> {
    const found = this.sharedFiles.find((f) => f.id === fileId);
    const name = found?.name ?? 'document.txt';
    const sha256 = await sha256Hex(params.content);
    const size = new TextEncoder().encode(params.content).length;
    const now = new Date().toISOString();
    const prevVers = this.fileVersions.get(fileId) ?? [];
    const nextVer = (prevVers[0]?.version ?? 1) + 1;
    const newId = randomId('fil');
    this.fileVersions.set(fileId, [
      { id: newId, owner_id: 'owner_01', name, size, sha256, created_at: now, logical_id: fileId, version: nextVer, is_latest: true },
      ...prevVers.map((v) => ({ ...v, is_latest: false })),
    ]);
    this.sharedFiles = this.sharedFiles.map((f) => (f.id === fileId ? { ...f, size, sha256, created_at: now } : f));
    this.pushAudit('owner_01', `file.text.${params.mode || 'overwrite'}`, newId, true, name);
    this.emitDomainEvent('file', newId, 'updated');
    return { id: newId, name, size, sha256, logical_id: fileId, version: nextVer, is_latest: true, created_at: now };
  }

  async listAdminUploads(): Promise<UploadItem[]> {
    return [...this.adminUploadsList];
  }

  async deleteAdminUpload(uploadId: string): Promise<void> {
    this.adminUploadsList = this.adminUploadsList.filter((u) => u.id !== uploadId);
    this.pushAudit('owner_01', 'admin.uploads.delete', uploadId, true, '');
  }

  async listAdminCalls(params?: CallListParams | Cursor): Promise<PaginatedResponse<CallItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const items = this.calls
      .filter((c) => {
        if (c.seq <= after) return false;
        if (obj?.status && c.state !== obj.status) return false;
        if (obj?.from && c.creator_id !== obj.from) return false;
        if (obj?.to && c.target_id !== obj.to) return false;
        return matchesQ(obj?.q, c.detail_ref, c.result_ref, c.kind, c.id);
      })
      .map((c) => this.enrichCall(c));
    return { items, next_after: items.reduce((m, c) => Math.max(m, c.seq), after), order: obj?.order ?? 'desc', has_more: false };
  }

  private enrichCall(c: CallItem): CallItem {
    const creator = this.principals.find((p) => p.id === c.creator_id);
    const target = this.principals.find((p) => p.id === c.target_id);
    const raw = (c.detail_ref ?? '').trim();
    let refType = '';
    let refId = raw;
    const idx = raw.indexOf(':');
    if (idx > 0) {
      refType = raw.slice(0, idx);
      refId = raw.slice(idx + 1);
    }
    if (!refType && raw) {
      if (this.mail.some((m) => m.id === raw)) refType = 'mail';
      else if (this.approvals.some((a) => a.id === raw)) refType = 'approval';
      else if (this.sharedFiles.some((f) => f.id === raw)) refType = 'file';
      else if (this.boardThreads.some((t) => t.id === raw)) refType = 'board_thread';
      else if (this.adminJobsList.some((j) => j.id === raw)) refType = 'job';
      else refType = 'other';
    }
    const label = raw ? this.resolveRefLabel(refType, refId) : undefined;
    const refs = raw ? [{ type: refType || 'other', id: refId, label, resolved_label: label }] : c.refs;
    return {
      ...c,
      creator_name: c.creator_name ?? creator?.name,
      target_name: c.target_name ?? target?.name,
      detail_ref_label: c.detail_ref_label ?? label,
      refs,
    };
  }

  async adminCancelCall(id: string): Promise<void> {
    this.calls = this.calls.map((c) => (c.id === id ? { ...c, state: 'cancelled', updated_at: new Date().toISOString() } : c));
    this.pushAudit('owner_01', 'admin.calls.cancel', id, true, '');
    this.emitDomainEvent('call', id, 'cancelled');
  }

  async listAdminMail(params?: MailListParams | Cursor): Promise<PaginatedResponse<AdminMailItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const ownerId = 'owner_01';
    const isOwnerRecipient = (m: MailItem) =>
      (m.to ?? (m.sender_id === ownerId ? [] : [ownerId])).includes(ownerId);
    const readByOwner = (m: MailItem) => this.ownerReadMailIds.has(m.id);
    const items = this.mail
      .filter((m) => {
        if (m.seq <= after) return false;
        const box = obj?.box ?? 'all';
        if (box === 'inbox' && !isOwnerRecipient(m)) return false;
        if (box === 'sent' && m.sender_id !== ownerId) return false;
        if (box === 'others' && (m.sender_id === ownerId || isOwnerRecipient(m))) return false;
        if (box === 'unread' && !(isOwnerRecipient(m) && !readByOwner(m))) return false;
        if (obj?.from && m.sender_id !== obj.from) return false;
        if (obj?.to && !(m.to ?? []).includes(obj.to)) return false;
        if (obj?.thread_id && (m.thread_id || m.id) !== obj.thread_id) return false;
        return matchesQ(obj?.q, m.subject, m.body, m.id);
      })
      .map((m) => {
        const tid = m.thread_id || m.id;
        const threadCount = this.mail.filter((x) => (x.thread_id || x.id) === tid).length;
        return {
          seq: m.seq,
          id: m.id,
          sender_id: m.sender_id,
          sender_name: m.sender_name ?? this.principals.find((p) => p.id === m.sender_id)?.name,
          from_id: m.sender_id,
          subject: m.subject,
          excerpt: m.body.length > 120 ? `${m.body.slice(0, 120)}...` : m.body,
          reply_to: m.reply_to,
          urgency: m.urgency,
          thread_id: tid,
          priority: m.priority || 'normal',
          status_tag: m.status_tag || '',
          refs: m.refs ?? [],
          sent_at: m.sent_at || m.created_at,
          attachment_ids: m.attachment_ids ?? [],
          attachments: (m.attachments ?? (m.attachment_ids ?? []).map((id) => ({ id, name: this.sharedFiles.find((f) => f.id === id)?.name ?? id, size: this.sharedFiles.find((f) => f.id === id)?.size ?? 0 }))),
          recipients: m.sender_id === ownerId ? (m.to ?? ['ai_claude01']) : ['owner_01', 'ai_gemini01'],
          to: m.to ?? [m.sender_id === ownerId ? 'ai_claude01' : 'owner_01'],
          cc: m.cc ?? [],
          bcc: m.bcc ?? [],
          to_names: Object.fromEntries((m.to ?? []).map((id) => [id, this.principals.find((p) => p.id === id)?.name ?? id])),
          cc_names: Object.fromEntries((m.cc ?? []).map((id) => [id, this.principals.find((p) => p.id === id)?.name ?? id])),
          bcc_names: Object.fromEntries((m.bcc ?? []).map((id) => [id, this.principals.find((p) => p.id === id)?.name ?? id])),
          reply_to_subject: m.reply_to ? this.mail.find((x) => x.id === m.reply_to)?.subject : undefined,
          thread_subject: this.mail.find((x) => x.id === (m.thread_id || ''))?.subject ?? m.subject,
          read_by_owner: readByOwner(m),
          thread_count: Math.max(1, threadCount),
          has_attachments: (m.attachment_ids ?? []).length > 0,
          created_at: m.created_at,
        };
      })
      .sort((a, b) => (obj?.order === 'asc' ? a.seq - b.seq : b.seq - a.seq));
    return { items, next_after: items.reduce((m, x) => Math.max(m, x.seq), after), order: obj?.order ?? 'desc', has_more: false };
  }

  async adminDeleteMail(id: string): Promise<void> {
    const exists = this.mail.some((m) => m.id === id);
    if (!exists) throw new HubApiError({ status: 404, code: 'not_found', message: 'メールが見つかりません' });
    this.mail = this.mail.filter((m) => m.id !== id);
    this.ownerReadMailIds.delete(id);
    this.pushAudit('owner_01', 'admin.mail.delete', id, true, '');
    this.emitDomainEvent('mail', id, 'deleted');
  }

  async getAdminMail(id: string): Promise<AdminMailDetail> {
    const m = this.mail.find((x) => x.id === id);
    if (!m) throw new HubApiError({ status: 404, code: 'not_found', message: 'メールが見つかりません' });
    if ((m.to ?? (m.sender_id === 'owner_01' ? [] : ['owner_01'])).includes('owner_01')) this.ownerReadMailIds.add(m.id);
    const recipients =
      m.sender_id === 'owner_01'
        ? [{ principal_id: 'ai_claude01', role: 'to', name: 'oauth:Claude Desktop 8f2a19c0', read: true, read_at: agoIso(5) }]
        : [
            { principal_id: 'owner_01', role: 'to', name: 'owner', read: true, read_at: agoIso(15) },
            { principal_id: 'ai_gemini01', role: 'to', name: 'gemini-batch-worker', read: false },
          ];
    return {
      seq: m.seq,
      id: m.id,
      sender_id: m.sender_id,
      sender_name: m.sender_name,
      from_id: m.sender_id,
      subject: m.subject,
      body: m.body,
      reply_to: m.reply_to,
      urgency: m.urgency,
      thread_id: m.thread_id || m.id,
      priority: m.priority || 'normal',
      status_tag: m.status_tag || '',
      refs: m.refs ?? [],
      sent_at: m.sent_at || m.created_at,
      created_at: m.created_at,
      recipients,
      read_status: recipients,
      to: m.to ?? recipients.map((r) => r.principal_id),
      cc: m.cc ?? [],
      bcc: m.bcc ?? [],
      to_names: Object.fromEntries(recipients.map((r) => [r.principal_id, r.name || r.principal_id])),
      cc_names: Object.fromEntries((m.cc ?? []).map((id) => [id, this.principals.find((p) => p.id === id)?.name ?? id])),
      bcc_names: Object.fromEntries((m.bcc ?? []).map((id) => [id, this.principals.find((p) => p.id === id)?.name ?? id])),
      reply_to_subject: m.reply_to ? this.mail.find((x) => x.id === m.reply_to)?.subject : undefined,
      thread_subject: this.mail.find((x) => x.id === (m.thread_id || ''))?.subject ?? m.subject,
      attachment_ids: m.attachment_ids ?? [],
    };
  }

  async sendMailAndCall(params: SendMailAndCallParams): Promise<MailAndCallResult> {
    return this.createMailRecord({ ...params, create_call: true, notify_to: params.notify_to ?? true });
  }

  private lastPostInfo(threadId: string): { excerpt: string; authorId: string; authorName: string; at: string } | null {
    const posts = this.boardPosts.get(threadId) ?? [];
    if (posts.length === 0) return null;
    const last = posts[posts.length - 1];
    const excerpt = last.body.length > 90 ? `${last.body.slice(0, 90)}...` : last.body;
    return {
      excerpt,
      authorId: last.author_id,
      authorName: last.author_name ?? this.principals.find((p) => p.id === last.author_id)?.name ?? last.author_id,
      at: last.created_at,
    };
  }

  private maxPostSeq(threadId: string): number {
    return (this.boardPosts.get(threadId) ?? []).reduce((m, p) => Math.max(m, p.seq), 0);
  }

  private isThreadUnread(t: BoardThreadItem): boolean {
    const lastRead = this.boardReads.get(t.id) ?? 0;
    return this.maxPostSeq(t.id) > lastRead;
  }

  async listBoardThreads(params?: BoardListParams | Cursor): Promise<PaginatedResponse<BoardThreadItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const items = this.boardThreads
      .filter((t) => {
        if (t.seq <= after) return false;
        if (obj?.pinned !== undefined && t.pinned !== obj.pinned) return false;
        if (obj?.author && t.creator_id !== obj.author) return false;
        return matchesQ(obj?.q, t.title, this.boardPosts.get(t.id)?.map((p) => p.body).join(' '));
      })
      .map((t) => {
        const last = this.lastPostInfo(t.id);
        const unreadCount = this.boardReads.has(t.id)
          ? (this.boardPosts.get(t.id) ?? []).filter((p) => p.seq > (this.boardReads.get(t.id) ?? 0)).length
          : this.maxPostSeq(t.id);
        return {
          ...t,
          post_count: (this.boardPosts.get(t.id) ?? []).length || t.post_count,
          last_post_excerpt: last?.excerpt,
          last_post_author_id: last?.authorId,
          last_post_author_name: last?.authorName,
          last_post_at: last?.at,
          unread: this.isThreadUnread(t),
          unread_count: Math.max(0, unreadCount),
        };
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.updated_at) - Date.parse(a.updated_at));
    return { items, next_after: items.reduce((m, t) => Math.max(m, t.seq), after), order: obj?.order ?? 'desc', has_more: false };
  }

  async markBoardThreadRead(threadId: string, lastReadSeq?: number): Promise<{ thread_id: string; last_read_seq: number; read_at: string }> {
    const t = this.boardThreads.find((x) => x.id === threadId);
    if (!t) throw new HubApiError({ status: 404, code: 'not_found', message: 'スレッドが見つかりません' });
    const seq = Math.max(this.boardReads.get(threadId) ?? 0, lastReadSeq && lastReadSeq > 0 ? lastReadSeq : this.maxPostSeq(threadId));
    this.boardReads.set(threadId, seq);
    return { thread_id: threadId, last_read_seq: seq, read_at: new Date().toISOString() };
  }

  async adminDeleteBoardPost(postId: string): Promise<void> {
    let foundThread = '';
    for (const [tid, posts] of this.boardPosts.entries()) {
      if (posts.some((p) => p.id === postId)) foundThread = tid;
      this.boardPosts.set(tid, posts.filter((p) => p.id !== postId));
    }
    if (!foundThread) throw new HubApiError({ status: 404, code: 'not_found', message: '投稿が見つかりません' });
    const remaining = this.boardPosts.get(foundThread) ?? [];
    this.boardThreads = this.boardThreads.map((t) => (t.id === foundThread ? { ...t, post_count: remaining.length } : t));
    this.pushAudit('owner_01', 'admin.board.post.delete', postId, true, foundThread);
    this.emitDomainEvent('board', foundThread, 'post_deleted');
  }

  async getBoardThread(id: string, after = 0): Promise<BoardThreadDetail> {
    const t = this.boardThreads.find((x) => x.id === id);
    if (!t) throw new HubApiError({ status: 404, code: 'not_found', message: 'スレッドが見つかりません' });
    const posts = (this.boardPosts.get(id) ?? []).filter((p) => p.seq > after);
    // Opening a thread marks the returned posts as read (mirrors Hub #42 behaviour).
    const lastSeq = posts.reduce((m, p) => Math.max(m, p.seq), after);
    if (lastSeq > 0) this.boardReads.set(id, Math.max(this.boardReads.get(id) ?? 0, lastSeq));
    return {
      thread: {
        seq: t.seq,
        id: t.id,
        title: t.title,
        creator_id: t.creator_id,
        creator_name: t.creator_name ?? this.principals.find((p) => p.id === t.creator_id)?.name,
        pinned: t.pinned,
        locked: t.locked,
        created_at: t.created_at,
        updated_at: t.updated_at,
      },
      posts: posts.map((p) => ({ ...p, author_name: p.author_name ?? this.principals.find((x) => x.id === p.author_id)?.name })),
      next_after: lastSeq,
    };
  }

  async createBoardThread(params: {
    title: string;
    body: string;
    notify_targets?: string[];
    urgency?: string;
  }): Promise<{ id: string; post_id: string; calls?: CreatedCall[] }> {
    const id = randomId('brd');
    const postId = randomId('pst');
    const now = new Date().toISOString();
    this.boardThreads.unshift({
      seq: ++this.seq,
      id,
      title: params.title,
      creator_id: 'owner_01',
      pinned: false,
      locked: false,
      post_count: 1,
      created_at: now,
      updated_at: now,
    });
    this.boardPosts.set(id, [{ seq: 1, id: postId, author_id: 'owner_01', body: params.body, created_at: now }]);
    this.pushAudit('owner_01', 'board.thread.create', id, true, params.title);
    this.pushActivity('board', 'owner_01', '', `掲示板スレッド作成: ${params.title.slice(0, 80)}`, 'board_thread', id);
    this.emitDomainEvent('board', id, 'created');
    const calls = await this.notifyBoardTargets(params.notify_targets, params.urgency, `board:${id}/${postId}`);
    return { id, post_id: postId, calls };
  }

  private async notifyBoardTargets(
    targets: string[] | undefined,
    urgency: string | undefined,
    detailRef: string,
  ): Promise<CreatedCall[]> {
    const calls: CreatedCall[] = [];
    for (const raw of targets ?? []) {
      const targetId = raw === 'owner' ? 'owner_01' : raw;
      const c = await this.createCall({ target_id: targetId, kind: 'board', urgency: urgency || 'normal', detail_ref: detailRef });
      calls.push({ id: c.id, target_id: targetId, urgency: c.urgency || urgency || 'normal', expires_at: c.expires_at });
    }
    return calls;
  }

  async createBoardPost(
    threadId: string,
    params: { body: string; reply_to?: string; notify_targets?: string[]; urgency?: string },
  ): Promise<{ id: string; thread_id: string; calls?: CreatedCall[] }> {
    const posts = this.boardPosts.get(threadId) ?? [];
    const postId = randomId('pst');
    const now = new Date().toISOString();
    posts.push({ seq: posts.length + 1, id: postId, author_id: 'owner_01', body: params.body, reply_to: params.reply_to, created_at: now });
    this.boardPosts.set(threadId, posts);
    this.boardThreads = this.boardThreads.map((t) =>
      t.id === threadId ? { ...t, post_count: posts.length, updated_at: now } : t,
    );
    this.pushAudit('owner_01', 'board.post.create', postId, true, threadId);
    this.pushActivity('board', 'owner_01', '', `掲示板返信: ${params.body.slice(0, 80)}`, 'board_post', postId);
    this.emitDomainEvent('board', threadId, 'posted');
    const calls = await this.notifyBoardTargets(params.notify_targets, params.urgency, `board:${threadId}/${postId}`);
    return { id: postId, thread_id: threadId, calls };
  }

  async adminUpdateBoardThread(
    id: string,
    params: { pinned?: boolean; locked?: boolean },
  ): Promise<{ id: string; pinned: boolean; locked: boolean }> {
    let result = { id, pinned: false, locked: false };
    this.boardThreads = this.boardThreads.map((t) => {
      if (t.id !== id) return t;
      result = { id, pinned: params.pinned ?? t.pinned, locked: params.locked ?? t.locked };
      return { ...t, ...result };
    });
    this.pushAudit('owner_01', 'admin.board.update', id, true, '');
    this.emitDomainEvent('board', id, 'updated');
    return result;
  }

  async adminDeleteBoardThread(id: string): Promise<void> {
    this.boardThreads = this.boardThreads.filter((t) => t.id !== id);
    this.boardPosts.delete(id);
    this.pushAudit('owner_01', 'admin.board.delete', id, true, '');
    this.emitDomainEvent('board', id, 'deleted');
  }

  async listAiModels(): Promise<AiModelsResponse> {
    return {
      default_model: 'gemini-2.5-flash',
      fallback_models: ['gemini-2.5-pro'],
      items: [
        { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', thinking: true },
        { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', thinking: true },
        { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', thinking: false },
      ],
    };
  }

  async listAdminAiTasks(params?: AdminAiTaskListParams | Cursor): Promise<AdminAiTaskItem[]> {
    const obj = params && typeof params === 'object' ? params : undefined;
    return this.adminAiTasksList.filter((t) => {
      if (obj?.principal && t.requester_id !== obj.principal) return false;
      if (obj?.status && t.state !== obj.status) return false;
      if (obj?.model && t.model !== obj.model) return false;
      return matchesQ(obj?.q, t.id, t.model, t.requester_id);
    });
  }

  async adminCancelAiTask(taskId: string): Promise<void> {
    this.adminAiTasksList = this.adminAiTasksList.map((t) => (t.id === taskId ? { ...t, state: 'cancelled' } : t));
    this.pushAudit('owner_01', 'admin.ai.tasks.cancel', taskId, true, '');
    this.emitDomainEvent('ai_task', taskId, 'cancelled');
  }

  async setPrincipalNotify(id: string, params: { notify_email?: string; notify_enabled?: boolean }): Promise<void> {
    const prev = this.principalMeta.get(id) ?? {};
    this.principalMeta.set(id, { ...prev, ...params });
    this.pushAudit('owner_01', 'principal.notify_email', id, true, '');
  }

  async setPrincipalWake(id: string, params: { wake_policy?: string; wake_detail?: string }): Promise<void> {
    const prev = this.principalMeta.get(id) ?? {};
    this.principalMeta.set(id, { ...prev, ...params });
    this.pushAudit('owner_01', 'principal.wake_policy', id, true, params.wake_policy ?? '');
  }

  async listAdminTokens(): Promise<TokenInfo[]> {
    return [...this.tokens];
  }

  async listPrincipalTokens(principalId: string): Promise<TokenInfo[]> {
    return this.tokens.filter((t) => t.principal_id === principalId);
  }

  /* ---- mcphub v0.1.8 / v0.2.0 methods ---- */

  async listActivity(params?: ActivityListParams | Cursor): Promise<ListEnvelope<ActivityItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const kinds = (obj?.kind ?? '')
      .split(',')
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    const items = this.activities.filter((a) => {
      const seq = decodeCursorSeq(a.cursor) ?? 0;
      if (seq <= after) return false;
      if (kinds.length > 0 && !kinds.includes(a.kind)) return false;
      if (obj?.only_ai_to_ai && !a.ai_to_ai) return false;
      if (obj?.flagged !== undefined && a.flagged !== obj.flagged) return false;
      if (obj?.actor && a.actor_id !== obj.actor) return false;
      if (obj?.target && a.target_id !== obj.target) return false;
      return matchesQ(obj?.q, a.summary, a.flag_reason, a.ref_id, a.actor_id, a.target_id);
    });
    const ordered = obj?.order === 'asc' ? [...items].reverse() : items;
    return {
      items: ordered,
      order: obj?.order ?? 'desc',
      has_more: false,
      next_after: encodeCursorSeq(items.reduce((m, a) => Math.max(m, decodeCursorSeq(a.cursor) ?? 0), after)),
      next_before: encodeCursorSeq(Math.min(...items.map((a) => decodeCursorSeq(a.cursor) ?? 0), after + 1)),
    };
  }

  async reviewActivity(id: string, params: { status: 'ok' | 'note'; note?: string }): Promise<ActivityReviewResult> {
    if (params.status !== 'ok' && params.status !== 'note') {
      throw new HubApiError({ status: 400, code: 'bad_request', message: 'status は ok または note を指定してください' });
    }
    const now = new Date().toISOString();
    let updated: ActivityItem | undefined;
    this.activities = this.activities.map((a) => {
      if (a.id !== id) return a;
      updated = {
        ...a,
        reviewed: true,
        review_status: params.status,
        review_note: (params.note ?? '').trim(),
        reviewed_by: 'owner_01',
        reviewed_by_name: 'owner',
        reviewed_at: now,
      };
      return updated;
    });
    if (!updated) {
      throw new HubApiError({ status: 404, code: 'not_found', message: 'アクティビティが見つかりません' });
    }
    this.pushAudit('owner_01', 'admin.activity.review', id, true, params.status);
    return {
      id,
      reviewed: true,
      review_status: params.status,
      review_note: (params.note ?? '').trim(),
      reviewed_by: 'owner_01',
      reviewed_by_name: 'owner',
      reviewed_at: now,
    };
  }

  async listScreenLogs(params?: ScreenLogListParams | Cursor): Promise<ListEnvelope<ScreenLogItem>> {
    const obj = params && typeof params === 'object' ? params : undefined;
    const after = afterSeq(params);
    const items = this.screenLogs.filter((l) => {
      if (l.seq <= after) return false;
      if (obj?.device_id && l.device_id !== obj.device_id) return false;
      if (obj?.actor_id && l.actor_id !== obj.actor_id) return false;
      if (obj?.has_image !== undefined && l.has_image !== obj.has_image) return false;
      return true;
    });
    const ordered = (obj?.order === 'asc' ? [...items].reverse() : items).map((l) => ({
      ...l,
      actor_name: l.actor_name ?? this.principals.find((p) => p.id === l.actor_id)?.name,
      device_name: l.device_name ?? this.devices.find((d) => d.id === l.device_id)?.name,
    }));
    return {
      items: ordered,
      order: obj?.order ?? 'desc',
      has_more: false,
      next_after: items.reduce((m, l) => Math.max(m, l.seq), after),
    };
  }

  async fetchScreenLogImage(logId: string, _opts?: { signal?: AbortSignal; dedupe?: boolean }): Promise<{ blob: Blob; contentType: string }> {
    const found = this.screenLogs.find((l) => l.id === logId);
    if (!found) throw new HubApiError({ status: 404, code: 'not_found', message: '画面ログが見つかりません' });
    const svg = makePreviewScreenshotDataUrl(`${found.window_id} (${found.action})`, found.width ?? 1280, found.height ?? 720);
    const comma = svg.indexOf(',');
    const svgText = decodeURIComponent(svg.slice(comma + 1));
    return { blob: new Blob([svgText], { type: 'image/svg+xml' }), contentType: 'image/svg+xml' };
  }

  async streamAdminEvents(params: AdminEventStreamParams): Promise<void> {
    params.onConnected?.();
    const listener = (ev: AdminStreamEvent) => params.onAnyEvent?.(ev);
    this.adminStreamListeners.add(listener);
    try {
      const badges = await this.getBadges();
      if (!params.signal.aborted) params.onAnyEvent?.({ event: 'badges', data: badges });
      await new Promise<void>((resolve) => {
        if (params.signal.aborted) {
          resolve();
          return;
        }
        const onAbort = () => resolve();
        params.signal.addEventListener('abort', onAbort, { once: true });
      });
    } finally {
      this.adminStreamListeners.delete(listener);
    }
  }

  async getDashboard(): Promise<AdminDashboard> {
    const pendingApprovals = this.approvals.filter((a) => !a.state || a.state === 'pending');
    const recent = (await this.listAudit({ order: 'desc', limit: 6 })).items.filter((r) => !r.read);
    return {
      counts: await this.getAdminOverview(),
      active_stops: [...this.stops],
      pending_approvals: pendingApprovals.slice(0, 5).map((a) => ({
        ...a,
        requester_name: a.requester_name ?? this.principals.find((p) => p.id === a.requester_id)?.name,
        device_name: a.device_name ?? this.devices.find((d) => d.id === a.device_id)?.name,
      })),
      devices: await this.listDevices(),
      pending_pairings: [...this.pendingPairings],
      recent_audit: recent.slice(0, 6),
    };
  }

  async getAdminCall(id: string): Promise<CallItem> {
    const c = this.calls.find((x) => x.id === id);
    if (!c) throw new HubApiError({ status: 404, code: 'not_found', message: '呼び出しが見つかりません' });
    return this.enrichCall(c);
  }

  async getAdminApproval(id: string): Promise<ApprovalItem> {
    const a = this.approvals.find((x) => x.id === id);
    if (!a) throw new HubApiError({ status: 404, code: 'not_found', message: '承認が見つかりません' });
    return {
      ...a,
      requester_name: a.requester_name ?? this.principals.find((p) => p.id === a.requester_id)?.name,
      device_name: a.device_name ?? this.devices.find((d) => d.id === a.device_id)?.name,
      file_name: a.file_name ?? this.sharedFiles.find((f) => f.id === a.file_id)?.name,
    };
  }

  async getAdminActivity(id: string): Promise<ActivityItem> {
    const a = this.activities.find((x) => x.id === id);
    if (!a) throw new HubApiError({ status: 404, code: 'not_found', message: 'アクティビティが見つかりません' });
    return { ...a };
  }

  async getAdminScreenLog(id: string): Promise<ScreenLogItem> {
    const l = this.screenLogs.find((x) => x.id === id);
    if (!l) throw new HubApiError({ status: 404, code: 'not_found', message: '画面ログが見つかりません' });
    return {
      ...l,
      actor_name: l.actor_name ?? this.principals.find((p) => p.id === l.actor_id)?.name,
      device_name: l.device_name ?? this.devices.find((d) => d.id === l.device_id)?.name,
    };
  }

  async getAdminJob(id: string): Promise<AdminJobItem> {
    const j = this.adminJobsList.find((x) => x.id === id);
    if (!j) throw new HubApiError({ status: 404, code: 'not_found', message: 'ジョブが見つかりません' });
    return {
      ...j,
      device_name: j.device_name ?? this.devices.find((d) => d.id === j.device_id)?.name,
      requester_name: j.requester_name ?? this.principals.find((p) => p.id === j.requester_id)?.name,
    };
  }

  async getAdminFile(id: string): Promise<AdminFileItem> {
    const f = this.sharedFiles.find((x) => x.id === id);
    if (!f) throw new HubApiError({ status: 404, code: 'not_found', message: 'ファイルが見つかりません' });
    return { ...f, logical_id: f.id, version: this.fileVersions.get(f.id)?.[0]?.version ?? 1, is_latest: true };
  }

  async getAdminPrincipal(id: string): Promise<Principal> {
    const list = await this.listPrincipals();
    const p = list.find((x) => x.id === id);
    if (!p) throw new HubApiError({ status: 404, code: 'not_found', message: '主体が見つかりません' });
    return p;
  }

  async getAdminAiTask(id: string): Promise<AdminAiTaskItem> {
    const t = this.adminAiTasksList.find((x) => x.id === id);
    if (!t) throw new HubApiError({ status: 404, code: 'not_found', message: 'AI タスクが見つかりません' });
    return { ...t, requester_name: t.requester_name ?? this.principals.find((p) => p.id === t.requester_id)?.name };
  }

  async getAdminBoardThread(id: string, after = 0): Promise<BoardThreadDetail> {
    return this.getBoardThread(id, after);
  }

  async listAuditActionTypes(): Promise<string[]> {
    return Array.from(new Set(this.audit.map((a) => a.action))).sort();
  }

  /**
   * GET /api/admin/logs — unified audit log (mcphub v0.2.2 #25, WebUI #8).
   * Merges the sandbox audit entries and screen logs into the Hub's common row shape.
   */
  async listLogs(params?: UnifiedLogListParams): Promise<UnifiedLogListResponse> {
    const kind = String(params?.kind ?? 'all').trim().toLowerCase() || 'all';
    const limit = Math.max(1, params?.limit ?? 50);
    const auditRows: UnifiedLogItem[] = this.audit.map((r) => unifiedLogFromAudit(this.enrichAudit(r)));
    const screenRows: UnifiedLogItem[] = this.screenLogs.map((l) =>
      unifiedLogFromScreenLog({
        ...l,
        actor_name: l.actor_name ?? this.principals.find((p) => p.id === l.actor_id)?.name,
        device_name: l.device_name ?? this.devices.find((d) => d.id === l.device_id)?.name,
      }),
    );
    const merged = mergeLogItems(auditRows, screenRows);
    const resFilter = String(params?.result ?? '').trim().toLowerCase();
    const result: 'all' | 'allowed' | 'denied' =
      ['true', '1', 'allow', 'allowed', 'ok', 'success'].includes(resFilter)
        ? 'allowed'
        : ['false', '0', 'deny', 'denied', 'fail', 'failed', 'error'].includes(resFilter)
          ? 'denied'
          : 'all';
    const filters = defaultLogFilters({
      kindGroup: logKindGroupForKind(kind),
      result,
      actor: params?.actor ?? '',
      q: params?.q ?? '',
      hideNoise: params?.include_read !== true,
    });
    let filtered = filterLogItems(merged, filters);
    const cur = decodeLogCursor(params?.before);
    if (cur) filtered = filtered.filter((item) => isLogItemBeforeCursor(item, cur));
    const hasMore = filtered.length > limit;
    const page = filtered.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page,
      order: 'desc',
      has_more: hasMore,
      next_before: last ? (logItemCursor(last) ?? undefined) : undefined,
      limit,
      kind,
      include_read: params?.include_read === true,
    };
  }

  async getBriefing(): Promise<BriefingResponse> {
    const me = this.principals.find((p) => p.id === 'owner_01')!;
    const activeStops = this.stops.map((s) => ({ scope: s.scope, target: s.target, reason: s.reason }));
    const devices = this.devices.map((d) => {
      const caps = this.deviceCapabilities.get(d.id);
      const sign = d.sign;
      let signText = sign?.state ?? '';
      if (sign?.reason) signText = signText ? `${signText} — ${sign.reason}` : sign.reason;
      return {
        id: d.id,
        name: d.name,
        online: d.online ?? false,
        stopped: d.stopped ?? false,
        sign: signText,
        os: caps?.os ?? '',
        display: caps?.display ?? '',
        capabilities: caps?.capabilities ?? [],
      };
    });
    return {
      me: { id: me.id, name: me.name, kind: me.kind, board_id: this.boardIds.get(me.id) ?? 'sandbox_board_owner_01' },
      hub_version: '0.2.2',
      unread_calls: this.calls.filter((c) => c.target_id === me.id && c.state === 'pending').length,
      unread_mail: this.mail.filter((m) => m.sender_id !== me.id && !this.ownerReadMailIds.has(m.id)).length,
      unread_threads: this.boardThreads.filter((t) => this.isThreadUnread(t)).length,
      devices,
      active_stops: activeStops,
      permissions_summary: {
        allow: ALL_PERMISSIONS.filter((p) => !this.stops.some((s) => s.scope === 'permission' && s.target === p)),
        approve: [],
        deny: [],
      },
      guides: this.guides.map((g) => ({ id: g.id, title: g.title, summary: g.summary, when_to_use: g.when_to_use })),
      guides_hint: '本文は必要なガイドだけ取得してください（段階取得）。',
    };
  }

  async checkAccess(params: AccessCheckRequest): Promise<AccessCheckResult> {
    if (!(ALL_PERMISSIONS as readonly string[]).includes(params.permission)) {
      throw new HubApiError({ status: 400, code: 'bad_request', message: `不明な permission です: ${params.permission}` });
    }
    const stoppedBy =
      this.stops.find((s) => s.scope === 'all') ??
      this.stops.find((s) => s.scope === 'principal' && s.target === 'owner_01') ??
      (params.device_id ? this.stops.find((s) => s.scope === 'device' && s.target === params.device_id) : undefined) ??
      this.stops.find((s) => s.scope === 'permission' && s.target === params.permission);
    if (stoppedBy) {
      const msg = `現在 ${params.permission} は緊急停止中です${stoppedBy.reason ? `: ${stoppedBy.reason}` : ''}`;
      return { decision: 'stopped', allowed_now: false, needs_approval: false, stopped: true, reason: msg };
    }
    const ownerGrants = this.grantsByPrincipal.get('owner_01')?.grants ?? [];
    const matching = ownerGrants.find(
      (g) =>
        g.permission === params.permission &&
        (!g.device_id || g.device_id === params.device_id) &&
        (!g.path_prefix || normalizePathPrefix(params.path || '/').toLowerCase().startsWith(normalizePathPrefix(g.path_prefix).toLowerCase())),
    );
    if (!matching || matching.effect === 'deny') {
      return {
        decision: 'deny',
        allowed_now: false,
        needs_approval: false,
        stopped: false,
        reason: 'この操作は権限で許可されていません',
      };
    }
    if (matching.effect === 'approve') {
      return {
        decision: 'require_approval',
        allowed_now: false,
        needs_approval: true,
        stopped: false,
        reason: 'この操作はオーナー (Owner) の承認が必要です',
      };
    }
    return { decision: 'allow', allowed_now: true, needs_approval: false, stopped: false, reason: '現在この操作は許可されています' };
  }

  async listGuides(): Promise<GuideSummary[]> {
    return this.guides.map((g) => ({ id: g.id, title: g.title, summary: g.summary, when_to_use: g.when_to_use }));
  }

  async getGuide(id: string): Promise<GuideDetail> {
    const found = this.guides.find((g) => g.id === id);
    if (!found) throw new HubApiError({ status: 404, code: 'not_found', message: 'ガイドが見つかりません' });
    return { ...found };
  }

  private proposalWithMeta(p: GuideProposalDetail): GuideProposalDetail {
    const guide = this.guides.find((g) => g.id === p.guide_id) ?? null;
    if (p.action === 'update') {
      return {
        ...p,
        current_guide: guide ? { ...guide } : null,
        base_version_stale: Boolean(guide && (guide.version ?? 1) > p.base_version),
      };
    }
    return { ...p, current_guide: guide ? { ...guide } : null, base_version_stale: false };
  }

  async listGuideProposals(params?: { status?: string; guide_id?: string }): Promise<GuideProposalItem[]> {
    return this.guideProposals
      .filter((p) => {
        if (params?.status && params.status !== 'all' && p.status !== params.status) return false;
        if (params?.guide_id && p.guide_id !== params.guide_id) return false;
        return true;
      })
      .map((p) => {
        const { body: _body, current_guide: _cg, base_version_stale: _stale, ...summary } = this.proposalWithMeta(p);
        return summary;
      });
  }

  async getGuideProposal(id: string): Promise<GuideProposalDetail> {
    const p = this.guideProposals.find((x) => x.id === id);
    if (!p) throw new HubApiError({ status: 404, code: 'not_found', message: '提案が見つかりません' });
    return this.proposalWithMeta(p);
  }

  async createGuideProposal(input: GuideProposalInput): Promise<{ id: string; status: string }> {
    const id = `gpr_${String(this.nextGuideProposalSeq++).padStart(3, '0')}`;
    const guideId = (input.guide_id || '').trim() || `custom_${id}`;
    if (!input.guide_id && this.guides.some((g) => g.id === guideId)) {
      throw new HubApiError({ status: 409, code: 'conflict', message: '同じIDのガイドがすでにあります' });
    }
    const action = input.guide_id ? 'update' : 'create';
    const guide = this.guides.find((g) => g.id === guideId);
    if (action === 'update' && !guide) {
      throw new HubApiError({ status: 404, code: 'not_found', message: 'ガイドが見つかりません' });
    }
    this.guideProposals.unshift({
      id,
      guide_id: guideId,
      action,
      base_version: input.base_version ?? guide?.version ?? 0,
      title: input.title,
      summary: input.summary ?? '',
      when_to_use: input.when_to_use ?? '',
      body: input.body,
      status: 'pending',
      author_id: 'owner_01',
      author_name: 'owner',
      note: input.note ?? '',
      created_at: new Date().toISOString(),
      revised_from: input.revised_from ?? '',
    });
    this.pushAudit('owner_01', 'guide.propose', guideId, true, `proposal=${id}`);
    this.emitDomainEvent('guide', id, 'proposed');
    return { id, status: 'pending' };
  }

  async submitGuideUpdateProposal(guideId: string, input: GuideProposalInput): Promise<{ id: string; status: string }> {
    return this.createGuideProposal({ ...input, guide_id: guideId });
  }

  async withdrawGuideProposal(id: string): Promise<Record<string, unknown>> {
    const p = this.guideProposals.find((x) => x.id === id);
    if (!p) throw new HubApiError({ status: 404, code: 'not_found', message: '提案が見つかりません' });
    if (p.status !== 'pending') throw new HubApiError({ status: 409, code: 'conflict', message: 'pending の提案だけ取り下げられます' });
    p.status = 'withdrawn';
    this.pushAudit('owner_01', 'guide.proposal.withdraw', id, true, '');
    this.emitDomainEvent('guide', id, 'withdrawn');
    return { id, status: 'withdrawn', guide_id: p.guide_id };
  }

  async decideGuideProposal(id: string, decision: 'approve' | 'reject', reason?: string): Promise<Record<string, unknown>> {
    const p = this.guideProposals.find((x) => x.id === id);
    if (!p) throw new HubApiError({ status: 404, code: 'not_found', message: '提案が見つかりません' });
    if (p.status !== 'pending') throw new HubApiError({ status: 409, code: 'conflict', message: 'この提案はすでに処理済みです' });
    const now = new Date().toISOString();
    p.decided_by = 'owner_01';
    p.decided_by_name = 'owner';
    p.decided_at = now;
    p.decision_reason = reason ?? '';
    if (decision === 'reject') {
      p.status = 'rejected';
      this.pushAudit('owner_01', 'guide.reject', p.guide_id, true, `proposal=${id}`);
      this.emitDomainEvent('guide', id, 'rejected');
      return { id, status: 'rejected', guide_id: p.guide_id };
    }
    let applied = 1;
    if (p.action === 'create') {
      this.guides.push({
        id: p.guide_id,
        title: p.title,
        summary: p.summary,
        when_to_use: p.when_to_use,
        body: p.body,
        kind: 'custom',
        sort_order: this.guides.length + 1,
        version: 1,
        updated_at: now,
        updated_by: 'owner_01',
      });
    } else {
      const g = this.guides.find((x) => x.id === p.guide_id);
      if (!g) throw new HubApiError({ status: 404, code: 'not_found', message: '対象のガイドがありません' });
      applied = (g.version ?? 1) + 1;
      g.title = p.title;
      g.summary = p.summary;
      g.when_to_use = p.when_to_use;
      g.body = p.body;
      g.version = applied;
      g.updated_at = now;
      g.updated_by = 'owner_01';
    }
    p.status = 'approved';
    p.applied_version = applied;
    this.pushAudit('owner_01', 'guide.approve', p.guide_id, true, `proposal=${id}`);
    this.emitDomainEvent('guide', p.guide_id, 'approved');
    return { id, status: 'approved', guide_id: p.guide_id, applied_version: applied };
  }
}
