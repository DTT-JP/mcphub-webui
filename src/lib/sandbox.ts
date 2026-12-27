import type {
  AdminAiTaskItem,
  AdminFileItem,
  AdminJobItem,
  AdminMailDetail,
  AdminMailItem,
  AdminOverview,
  AdminSignItem,
  AiModelsResponse,
  AiTaskItem,
  ApprovalItem,
  AuditEntry,
  BoardPostItem,
  BoardThreadDetail,
  BoardThreadItem,
  CallItem,
  ClientInfo,
  DeviceFileEntry,
  DeviceInfo,
  DeviceSign,
  DeviceTransferItem,
  DirectoryEntry,
  FileVersionItem,
  Grant,
  IssuedTokenResult,
  JobStatus,
  MailAndCallResult,
  MailItem,
  OAuthClientInfo,
  OAuthRequestDetail,
  OAuthRequestItem,
  PaginatedResponse,
  PendingPairingItem,
  Principal,
  ScreenshotResult,
  SettingsMap,
  SharedFileItem,
  SignState,
  StopEntry,
  StopScope,
  TokenInfo,
  UploadItem,
  VersionedGrants,
  WhoamiInfo,
  WindowInfo,
  WriteTextFileResult,
} from '../types/mcphub';
import { ALL_PERMISSIONS } from '../types/mcphub';
import { HubApiError, type HubClientAdapter } from './api';
import { bytesToBase64Url, sha256Hex } from './crypto';
import {
  buildCreateCallPayload,
  isScreenTarget,
  normalizeGrantsEtag,
  normalizePathPrefix,
  validateWindowTextInput,
} from './rules';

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

function makePreviewScreenshotDataUrl(windowTitle: string, width: number, height: number): string {
  const safeTitle = windowTitle.replace(/[<>&"]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="#0f172a"/>
    <rect x="0" y="0" width="100%" height="44" fill="#1e293b"/>
    <circle cx="24" cy="22" r="6" fill="#64748b"/>
    <circle cx="44" cy="22" r="6" fill="#64748b"/>
    <circle cx="64" cy="22" r="6" fill="#64748b"/>
    <text x="88" y="27" fill="#e2e8f0" font-family="sans-serif" font-size="14">${safeTitle}</text>
    <rect x="32" y="76" width="${width - 64}" height="120" rx="8" fill="#1e293b" stroke="#334155"/>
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

/**
 * Opt-in local sandbox adapter (OFF by default). Lets users preview every screen and interaction
 * when a live DTT-JP/mcphub server URL is not yet connected.
 */
export class SandboxHubClient implements HubClientAdapter {
  public readonly isSandbox = true;
  public readonly hubUrl = 'sandbox://local-preview';

  private seq = 120;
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
      permissions: ['cmd.run'],
      summary: 'workstation-win11 で `git diff --stat` を実行',
      state: 'pending',
      device_id: 'dev_win01',
      expires_at: futureIso(42),
    },
    {
      id: 'apr_9c02',
      requester_id: 'ai_claude01',
      permissions: ['file.delete'],
      summary: '共有ファイル temp-export-old.csv を削除',
      state: 'pending',
      file_id: 'fil_old02',
      expires_at: futureIso(55),
    },
  ];
  private devices: DeviceInfo[] = [
    {
      id: 'dev_win01',
      name: 'workstation-win11',
      online: true,
      stopped: false,
      version: '0.1.0',
      cpu: 18,
      mem_used: 12.4 * 1024 ** 3,
      mem_total: 32 * 1024 ** 3,
      sign: { state: 'free', set_by: 'owner_01' },
    },
    {
      id: 'dev_sub02',
      name: 'home-nas-pc',
      online: true,
      stopped: false,
      version: '0.1.0',
      cpu: 6,
      mem_used: 5.1 * 1024 ** 3,
      mem_total: 16 * 1024 ** 3,
      sign: { state: 'in_use', reason: '夜間バックアップ実行中', set_by: 'owner_01', expires_at: futureIso(120) },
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
  ];
  private jobs = new Map<string, JobStatus>();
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
    oauth_access_sec: { value: 3600, default: 3600, min: 300, max: 86400 },
    oauth_refresh_sec: { value: 2592000, default: 2592000, min: 3600, max: 7776000 },
    agent_offline_stop_sec: { value: 30, default: 30, min: 10, max: 300 },
    agent_poll_sec: { value: 25, default: 25, min: 5, max: 60 },
    upload_part_bytes: { value: 8388608, default: 8388608, min: 1048576, max: 52428800 },
    transfer_max_bytes: { value: 1073741824, default: 1073741824, min: 1048576, max: 10737418240 },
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
    { seq: 41, id: 'brd_01', title: 'v0.1.6 運用ルールと緊急度クォータについて', creator_id: 'owner_01', pinned: true, locked: false, post_count: 2, created_at: agoIso(240), updated_at: agoIso(35) },
    { seq: 42, id: 'brd_02', title: '夜間バックアップ完了報告（workstation-win11）', creator_id: 'ai_claude01', pinned: false, locked: false, post_count: 1, created_at: agoIso(90), updated_at: agoIso(90) },
  ];
  private boardPosts = new Map<string, BoardPostItem[]>([
    [
      'brd_01',
      [
        { seq: 1, id: 'pst_01', author_id: 'owner_01', body: 'v0.1.6 から重要度別の呼び出し期限と上限クォータが有効です。緊急（urgent）は本当に停止を伴う障害時のみ使ってください。', created_at: agoIso(240) },
        { seq: 2, id: 'pst_02', author_id: 'ai_gemini01', body: '了解しました。定期レポート通知は low / normal を使用します。', reply_to: 'pst_01', created_at: agoIso(35) },
      ],
    ],
    [
      'brd_02',
      [
        { seq: 1, id: 'pst_03', author_id: 'ai_claude01', body: '全 142 ファイルの整合性チェックを完了しました。差分エラーは 0 件です。', created_at: agoIso(90) },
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
    { id: 'job_4421', device_id: 'dev_win01', requester_id: 'ai_claude01', kind: 'command', state: 'awaiting_approval', created_at: agoIso(14), updated_at: agoIso(14) },
    { id: 'job_4418', device_id: 'dev_win01', requester_id: 'owner_01', kind: 'screenshot', state: 'succeeded', exit_code: 0, created_at: agoIso(48), updated_at: agoIso(47) },
  ];
  private adminAiTasksList: AdminAiTaskItem[] = [
    { id: 'ai_run01', requester_id: 'ai_claude01', state: 'running', model: 'gemini-2.5-flash', created_at: agoIso(2) },
    { id: 'ai_done02', requester_id: 'owner_01', state: 'succeeded', model: 'gemini-2.5-pro', created_at: agoIso(110) },
  ];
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
  }

  async listApprovals() {
    return [...this.approvals];
  }

  async decideApproval(id: string, decision: 'allow' | 'deny', validForSec?: number) {
    this.approvals = this.approvals.map((a) =>
      a.id === id
        ? {
            ...a,
            state: decision === 'allow' ? 'allowed' : 'denied',
            valid_until: decision === 'allow' && validForSec ? new Date(Date.now() + validForSec * 1000).toISOString() : undefined,
          }
        : a,
    );
    this.pushAudit('owner_01', `approval.${decision}`, id, decision === 'allow', validForSec ? `valid_for=${validForSec}s` : 'once');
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

  async decideOAuth(id: string, decision: 'allow' | 'deny') {
    const req = await this.getOAuthRequest(id);
    this.pushAudit('owner_01', `oauth.${decision}`, req.client_id, decision === 'allow', id);
    const sep = req.redirect_uri.includes('?') ? '&' : '?';
    return {
      redirect_url:
        decision === 'allow'
          ? `${req.redirect_uri}${sep}code=sandbox_code_ok&state=demo`
          : `${req.redirect_uri}${sep}error=access_denied&state=demo`,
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
    return entry;
  }

  async deleteStop(id: string) {
    this.stops = this.stops.filter((s) => s.id !== id);
    this.pushAudit('owner_01', 'stop.delete', id, true, '');
  }

  async listDevices() {
    return this.devices.map((d) => ({ ...d, sign: d.sign ? { ...d.sign } : undefined }));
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
    return sign;
  }

  async listWindows(deviceId: string) {
    return { windows: this.windowsByDevice.get(deviceId) ?? [], state: 'succeeded' };
  }

  async takeScreenshot(deviceId: string, windowId: string): Promise<ScreenshotResult> {
    const win = (this.windowsByDevice.get(deviceId) ?? []).find((w) => w.window_id === windowId);
    const width =
      windowId === 'screen:all' ? 3840 : isScreenTarget(windowId) ? 1920 : (win?.width ?? 1280);
    const height = isScreenTarget(windowId) ? 1080 : (win?.height ?? 720);
    const title =
      windowId === 'screen'
        ? '主モニタ全体 (screen)'
        : windowId === 'screen:all'
          ? '全モニタ仮想デスクトップ (screen:all)'
          : windowId.startsWith('monitor:')
            ? `モニタ ${windowId.slice('monitor:'.length)} (${windowId})`
            : (win?.title ?? windowId);
    this.lastCaptureId = randomId('cap');
    this.pushAudit('owner_01', 'screen.capture', `${deviceId}/${windowId}`, true, this.lastCaptureId);
    return {
      capture_id: this.lastCaptureId,
      window_id: windowId,
      rect: { x: win?.x ?? 0, y: win?.y ?? 0, width, height },
      width,
      height,
      dpi: win?.dpi ?? 120,
      mime_type: 'image/svg+xml',
      image_url: makePreviewScreenshotDataUrl(title, Math.min(width, 1920), Math.min(height, 1080)),
      captured_at: new Date().toISOString(),
    };
  }

  async sendWindowInput(deviceId: string, windowId: string, body: Record<string, unknown>): Promise<JobStatus> {
    if (isScreenTarget(windowId)) {
      throw new HubApiError({
        status: 400,
        code: 'bad_args',
        message: '画面全体の撮影は入力に使えません。操作するウィンドウを選択してください。',
      });
    }
    const action = String(body.action ?? '');
    if (action === 'paste' || action === 'type_keys') {
      const check = validateWindowTextInput(
        action,
        String(body.text ?? ''),
        typeof body.delay_ms === 'number' ? body.delay_ms : undefined,
      );
      if (!check.ok) {
        throw new HubApiError({ status: 400, code: 'bad_args', message: check.error });
      }
    }
    const id = randomId('job');
    const st: JobStatus = {
      job_id: id,
      state: 'succeeded',
      output: [{ seq: 1, stream: 'stdout', data: btoa(`sandbox input sent: ${JSON.stringify(body)}`) }],
      next_after: 1,
    };
    this.jobs.set(id, st);
    this.pushAudit('owner_01', 'input.control', `${deviceId}/${windowId}`, true, String(body.action ?? 'input'));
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
    params: { command: string; cwd?: string; elevated?: boolean; timeout_sec?: number },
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

  async listSharedFiles(after = 0): Promise<PaginatedResponse<SharedFileItem>> {
    const filtered = this.sharedFiles.filter((f) => (f.seq ?? 0) > after);
    return { items: filtered, next_after: filtered.reduce((m, f) => Math.max(m, f.seq ?? 0), after) };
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
    return item;
  }

  async listCalls(after = 0): Promise<PaginatedResponse<CallItem>> {
    const items = this.calls.filter((c) => c.seq > after);
    return { items, next_after: items.reduce((m, c) => Math.max(m, c.seq), after) };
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

  async createCall(params: { target_id: string; kind: string; urgency?: string; detail_ref?: string; not_before?: string; expires_at?: string }) {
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
    return { id: item.id, expires_at: item.expires_at! };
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
    const out: Record<string, unknown> = { id };
    if (nextState) out.state = nextState;
    if (claimId) out.claim_id = claimId;
    if (leaseUntil) out.lease_until = leaseUntil;
    return out;
  }

  async listMail(after = 0): Promise<PaginatedResponse<MailItem>> {
    const items = this.mail.filter((m) => m.seq > after);
    return { items, next_after: items.reduce((m, x) => Math.max(m, x.seq), after) };
  }

  async sendMail(params: { to: string[]; subject: string; body: string; attachment_ids?: string[]; reply_to?: string; urgency?: string }) {
    const id = randomId('mail');
    this.mail.unshift({
      seq: ++this.seq,
      id,
      sender_id: 'owner_01',
      subject: params.subject,
      body: params.body,
      urgency: params.urgency || 'normal',
      attachment_ids: params.attachment_ids,
      reply_to: params.reply_to,
      created_at: new Date().toISOString(),
    });
    this.pushAudit('owner_01', 'mail.send', id, true, `to=${params.to.join(',')}`);
    return { id };
  }

  async createAiTask(params: { prompt: string; file_ids?: string[]; model?: string }) {
    const task_id = randomId('ai');
    this.aiTasks.set(task_id, {
      task_id,
      state: 'succeeded',
      prompt: params.prompt,
      model: params.model || 'gemini-3.8-flash',
      result: `【ローカル体験モード応答】\n受信プロンプト: ${params.prompt}\n添付ファイル数: ${params.file_ids?.length ?? 0}\n\n実 Hub に接続すると、サーバー側の GEMINI_API_KEY を使って Gemini API の応答を取得します。`,
      created_at: new Date().toISOString(),
    });
    this.pushAudit('owner_01', 'ai.invoke', task_id, true, params.model || 'default');
    return { task_id };
  }

  async getAiTask(taskId: string) {
    const task = this.aiTasks.get(taskId);
    if (!task) throw new HubApiError({ status: 404, code: 'not_found', message: 'タスクが見つかりません' });
    return { ...task };
  }

  async listPrincipals() {
    return [...this.principals];
  }

  async addPrincipal(params: { name: string; kind: 'ai' | 'device' }) {
    const p: Principal = { id: randomId(params.kind === 'ai' ? 'ai' : 'dev'), name: params.name, kind: params.kind, disabled: false };
    this.principals.push(p);
    this.pushAudit('owner_01', 'principal.create', p.id, true, params.kind);
    return p;
  }

  async setPrincipalDisabled(id: string, disabled: boolean) {
    this.principals = this.principals.map((p) => (p.id === id ? { ...p, disabled } : p));
    this.pushAudit('owner_01', 'principal.disable', id, true, String(disabled));
  }

  async deletePrincipal(id: string) {
    const target = this.principals.find((p) => p.id === id);
    if (!target) {
      throw new HubApiError({ status: 404, code: 'not_found', message: '見つかりません' });
    }
    if (target.kind === 'admin') {
      throw new HubApiError({ status: 403, code: 'forbidden', message: '管理者は削除できません' });
    }
    this.principals = this.principals.filter((p) => p.id !== id);
    this.grantsByPrincipal.delete(id);
    this.devices = this.devices.filter((d) => d.id !== id);
    this.stops = this.stops.filter((s) => !((s.scope === 'principal' || s.scope === 'device') && s.target === id));
    this.approvals = this.approvals.map((a) =>
      a.state === 'pending' && (a.requester_id === id || a.device_id === id) ? { ...a, state: 'denied' } : a,
    );
    this.pushAudit('owner_01', 'principal.delete', id, true, `${target.kind} ${target.name}`);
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
    return { etag: `"${nextVer}"`, etagFromHeader: true, grants: [...grants] };
  }

  async getSettings(): Promise<SettingsMap> {
    return Object.fromEntries(Object.entries(this.settings).map(([k, v]) => [k, { ...v }]));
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
    return this.getSettings();
  }

  async listAudit(after = 0): Promise<PaginatedResponse<AuditEntry>> {
    const items = this.audit.filter((a) => a.seq > after);
    return { items, next_after: items.reduce((m, a) => Math.max(m, a.seq), after) };
  }

  /* ---- mcphub v0.1.6 methods ---- */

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
          wake_policy: meta?.wake_policy ?? '',
          wake_detail: meta?.wake_detail ?? '',
          last_seen_at: agoIso(5),
        };
      });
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
  }

  async listAdminJobs(): Promise<AdminJobItem[]> {
    return [...this.adminJobsList];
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

  async listAdminFiles(): Promise<AdminFileItem[]> {
    return this.sharedFiles.map((f) => ({
      ...f,
      logical_id: f.id,
      version: this.fileVersions.get(f.id)?.[0]?.version ?? 1,
      is_latest: true,
    }));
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
    return { id: newId, name, size, sha256, logical_id: fileId, version: nextVer, is_latest: true, created_at: now };
  }

  async listAdminUploads(): Promise<UploadItem[]> {
    return [...this.adminUploadsList];
  }

  async deleteAdminUpload(uploadId: string): Promise<void> {
    this.adminUploadsList = this.adminUploadsList.filter((u) => u.id !== uploadId);
    this.pushAudit('owner_01', 'admin.uploads.delete', uploadId, true, '');
  }

  async listAdminCalls(after = 0): Promise<PaginatedResponse<CallItem>> {
    const items = this.calls.filter((c) => c.seq > after);
    return { items, next_after: items.reduce((m, c) => Math.max(m, c.seq), after) };
  }

  async adminCancelCall(id: string): Promise<void> {
    this.calls = this.calls.map((c) => (c.id === id ? { ...c, state: 'cancelled', updated_at: new Date().toISOString() } : c));
    this.pushAudit('owner_01', 'admin.calls.cancel', id, true, '');
  }

  async listAdminMail(after = 0): Promise<PaginatedResponse<AdminMailItem>> {
    const items = this.mail
      .filter((m) => m.seq > after)
      .map((m) => ({
        seq: m.seq,
        id: m.id,
        sender_id: m.sender_id,
        subject: m.subject,
        excerpt: m.body.length > 120 ? `${m.body.slice(0, 120)}...` : m.body,
        reply_to: m.reply_to,
        urgency: m.urgency,
        recipients: m.sender_id === 'owner_01' ? ['ai_claude01'] : ['owner_01', 'ai_gemini01'],
        created_at: m.created_at,
      }));
    return { items, next_after: items.reduce((m, x) => Math.max(m, x.seq), after) };
  }

  async getAdminMail(id: string): Promise<AdminMailDetail> {
    const m = this.mail.find((x) => x.id === id);
    if (!m) throw new HubApiError({ status: 404, code: 'not_found', message: 'メールが見つかりません' });
    return {
      seq: m.seq,
      id: m.id,
      sender_id: m.sender_id,
      subject: m.subject,
      body: m.body,
      reply_to: m.reply_to,
      urgency: m.urgency,
      created_at: m.created_at,
      recipients:
        m.sender_id === 'owner_01'
          ? [{ principal_id: 'ai_claude01', read: true, read_at: agoIso(5) }]
          : [
              { principal_id: 'owner_01', read: true, read_at: agoIso(15) },
              { principal_id: 'ai_gemini01', read: false },
            ],
      attachment_ids: m.attachment_ids ?? [],
    };
  }

  async sendMailAndCall(params: {
    to: string[];
    subject: string;
    body: string;
    attachment_ids?: string[];
    reply_to?: string;
    urgency?: string;
    not_before?: string;
    expires_at?: string;
    detail_ref?: string;
  }): Promise<MailAndCallResult> {
    const { id: mailId } = await this.sendMail(params);
    const calls = [];
    for (const target of params.to) {
      const c = await this.createCall({
        target_id: target,
        kind: 'mail',
        urgency: params.urgency || 'normal',
        detail_ref: params.detail_ref || `mail:${mailId}`,
        not_before: params.not_before,
        expires_at: params.expires_at,
      });
      calls.push({ id: c.id, target_id: target, urgency: params.urgency || 'normal', expires_at: c.expires_at });
    }
    return { mail_id: mailId, calls };
  }

  async listBoardThreads(after = 0): Promise<PaginatedResponse<BoardThreadItem>> {
    const items = this.boardThreads
      .filter((t) => t.seq > after)
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.updated_at) - Date.parse(a.updated_at));
    return { items, next_after: items.reduce((m, t) => Math.max(m, t.seq), after) };
  }

  async getBoardThread(id: string, after = 0): Promise<BoardThreadDetail> {
    const t = this.boardThreads.find((x) => x.id === id);
    if (!t) throw new HubApiError({ status: 404, code: 'not_found', message: 'スレッドが見つかりません' });
    const posts = (this.boardPosts.get(id) ?? []).filter((p) => p.seq > after);
    return {
      thread: {
        seq: t.seq,
        id: t.id,
        title: t.title,
        creator_id: t.creator_id,
        pinned: t.pinned,
        locked: t.locked,
        created_at: t.created_at,
        updated_at: t.updated_at,
      },
      posts,
      next_after: posts.reduce((m, p) => Math.max(m, p.seq), after),
    };
  }

  async createBoardThread(params: {
    title: string;
    body: string;
    notify_targets?: string[];
    urgency?: string;
  }): Promise<{ id: string; post_id: string }> {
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
    return { id, post_id: postId };
  }

  async createBoardPost(
    threadId: string,
    params: { body: string; reply_to?: string; notify_targets?: string[]; urgency?: string },
  ): Promise<{ id: string; thread_id: string }> {
    const posts = this.boardPosts.get(threadId) ?? [];
    const postId = randomId('pst');
    const now = new Date().toISOString();
    posts.push({ seq: posts.length + 1, id: postId, author_id: 'owner_01', body: params.body, reply_to: params.reply_to, created_at: now });
    this.boardPosts.set(threadId, posts);
    this.boardThreads = this.boardThreads.map((t) =>
      t.id === threadId ? { ...t, post_count: posts.length, updated_at: now } : t,
    );
    this.pushAudit('owner_01', 'board.post.create', postId, true, threadId);
    return { id: postId, thread_id: threadId };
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
    return result;
  }

  async adminDeleteBoardThread(id: string): Promise<void> {
    this.boardThreads = this.boardThreads.filter((t) => t.id !== id);
    this.boardPosts.delete(id);
    this.pushAudit('owner_01', 'admin.board.delete', id, true, '');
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

  async listAdminAiTasks(): Promise<AdminAiTaskItem[]> {
    return [...this.adminAiTasksList];
  }

  async adminCancelAiTask(taskId: string): Promise<void> {
    this.adminAiTasksList = this.adminAiTasksList.map((t) => (t.id === taskId ? { ...t, state: 'cancelled' } : t));
    this.pushAudit('owner_01', 'admin.ai.tasks.cancel', taskId, true, '');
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
}
