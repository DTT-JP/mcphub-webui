import type {
  AiTaskItem,
  ApprovalItem,
  AuditEntry,
  CallItem,
  ClientInfo,
  DeviceFileEntry,
  DeviceInfo,
  DeviceSign,
  Grant,
  IssuedTokenResult,
  JobStatus,
  MailItem,
  OAuthRequestDetail,
  PaginatedResponse,
  Principal,
  ScreenshotResult,
  SettingsMap,
  SharedFileItem,
  SignState,
  StopEntry,
  StopScope,
  VersionedGrants,
  WindowInfo,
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
    { seq: 103, at: agoIso(14), actor_id: 'ai_claude01', action: 'cmd.run', target: 'dev_win01', allowed: false, detail: 'approval_required -> apr_9c01' },
    { seq: 104, at: agoIso(6), actor_id: 'owner_01', action: 'device.sign', target: 'dev_sub02', allowed: true, detail: 'state=in_use' },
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
  };
  private oauthRequests = new Map<string, OAuthRequestDetail>();
  private lastCaptureId = 'cap_initial_1';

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
    const id = randomId('cli');
    this.clients.push({ id, name: `Paired Client (${code})`, created_at: new Date().toISOString() });
    this.pushAudit('owner_01', 'pairing.approve', id, true, code);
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

  async downloadSharedFile(_fileId: string, name: string) {
    const blob = new Blob([`Sandbox download for ${name}\n`], { type: 'text/plain;charset=utf-8' });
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
}
