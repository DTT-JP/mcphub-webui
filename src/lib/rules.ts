import {
  CALL_KINDS,
  URGENCY_OPTIONS,
  type ApiErrorPayload,
  type CallKind,
  type Grant,
  type GrantEffect,
  type PermissionName,
  type PrincipalKind,
  type SettingBound,
  type SettingsMap,
  type Urgency,
  type WindowInputMode,
} from '../types/mcphub';

export function normalizeHubUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { ok: false, error: 'Hub の URL を入力してください。' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '有効な URL を入力してください（例: https://hub.example.com）。' };
  }
  const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    return { ok: false, error: 'Hub の URL は https:// で指定してください（ローカル検証のみ http://localhost を許可）。' };
  }
  if (parsed.search || parsed.hash || (parsed.pathname && parsed.pathname !== '/')) {
    return { ok: false, error: 'Hub のオリジン URL のみを指定してください（例: https://hub.example.com）。' };
  }
  return { ok: true, url: parsed.origin };
}

export function isSafeRedirectUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:') {
      return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
    }
    return false;
  } catch {
    return false;
  }
}

export function isCimdClientId(clientId: string): boolean {
  return clientId.startsWith('https://');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatDurationSec(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${Math.floor(seconds)}秒`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return s > 0 ? `${m}分${s}秒` : `${m}分`;
  }
  if (seconds < 86400) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return m > 0 ? `${h}時間${m}分` : `${h}時間`;
  }
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  return h > 0 ? `${d}日${h}時間` : `${d}日`;
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatRelativeTime(iso?: string, nowMs = Date.now()): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.round((nowMs - date.getTime()) / 1000);
  if (diffSec < 0) return `${formatDurationSec(-diffSec)}後`;
  if (diffSec < 10) return 'たった今';
  if (diffSec < 60) return `${diffSec}秒前`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}時間前`;
  return `${Math.floor(diffSec / 86400)}日前`;
}

export function validateSettingPatch(
  current: SettingsMap,
  draftValues: Record<string, string>,
): { patch: Record<string, number>; errors: Record<string, string> } {
  const patch: Record<string, number> = {};
  const errors: Record<string, string> = {};
  for (const [key, bound] of Object.entries(current) as [string, SettingBound][]) {
    const raw = draftValues[key];
    if (raw === undefined) continue;
    const trimmed = raw.trim();
    if (!/^-?\d+$/.test(trimmed)) {
      errors[key] = '整数で入力してください。';
      continue;
    }
    const num = Number(trimmed);
    if (!Number.isSafeInteger(num)) {
      errors[key] = '有効な整数範囲を超えています。';
      continue;
    }
    if (num < bound.min || num > bound.max) {
      errors[key] = `${bound.min}〜${bound.max} の範囲で指定してください。`;
      continue;
    }
    if (num !== bound.value) {
      patch[key] = num;
    }
  }
  return { patch, errors };
}

export function normalizePathPrefix(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\\/g, '/');
  if (!trimmed || trimmed === '/') return '/';
  const isWindowsAbs = /^[A-Za-z]:(?:\/|$)/.test(trimmed);
  const cleaned = trimmed.replace(/\/+/g, '/');
  if (isWindowsAbs) {
    const drive = cleaned.slice(0, 2);
    const rest = cleaned.slice(2).replace(/\/+$/, '');
    return rest ? `${drive}${rest.startsWith('/') ? rest : `/${rest}`}` : `${drive}/`;
  }
  const withLead = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  const normalized = withLead.replace(/\/+$/, '');
  return normalized || '/';
}

export function isValidWindowsPath(raw: string): boolean {
  const p = raw.trim().replace(/\\/g, '/');
  if (!p || p.length > 4096) return false;
  if (!/^[A-Za-z]:\//.test(p) && !/^[A-Za-z]:$/.test(p)) return false;
  if (p.slice(2).includes(':')) return false;
  const segs = p.split('/').filter(Boolean);
  if (segs.some((seg) => seg === '.' || seg === '..')) return false;
  if (segs.slice(1).some((seg) => /[*?"<>|\x00-\x1f\x7f]/.test(seg) || seg.endsWith('.') || seg.endsWith(' '))) {
    return false;
  }
  return true;
}

export function joinWindowsPath(dir: string, name: string): string {
  const cleanDir = normalizePathPrefix(dir);
  const cleanName = name.replace(/^[/\\]+/, '').replace(/\\/g, '/');
  if (!cleanName) return cleanDir;
  if (cleanDir.endsWith('/')) return `${cleanDir}${cleanName}`;
  return `${cleanDir}/${cleanName}`;
}

export function parentWindowsPath(dir: string): string {
  const cleanDir = normalizePathPrefix(dir);
  if (/^[A-Za-z]:\/$/.test(cleanDir) || cleanDir === '/') return cleanDir;
  const idx = cleanDir.lastIndexOf('/');
  if (idx <= 2 && /^[A-Za-z]:\//.test(cleanDir)) {
    return `${cleanDir.slice(0, 2)}/`;
  }
  return idx > 0 ? cleanDir.slice(0, idx) : '/';
}

export function isScreenTarget(windowId: string): boolean {
  if (windowId === 'screen' || windowId === 'screen:all') return true;
  return /^monitor:\d{1,3}$/.test(windowId);
}

export function normalizeSha256IfMatch(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/^"+|"+$/g, '').toLowerCase();
  if (/^[0-9a-f]{64}$/.test(cleaned)) return cleaned;
  return undefined;
}

function pathMatches(prefix: string, target: string): boolean {
  const p = normalizePathPrefix(prefix).toLowerCase();
  const t = normalizePathPrefix(target).toLowerCase();
  if (p === '/') return true;
  if (target === '' || target === '/') return false;
  return t === p || t.startsWith(`${p.replace(/\/$/, '')}/`);
}

function pathDepth(prefix: string): number {
  const p = normalizePathPrefix(prefix);
  if (p === '/') return 0;
  return p.split('/').filter(Boolean).length;
}

const DEFAULT_HUMAN_PERMISSIONS = new Set<PermissionName>(['device.view', 'call.create', 'mail.use']);
const DEFAULT_AI_PERMISSIONS = new Set<PermissionName>(['mail.use']);

const EFFECT_STRENGTH: Record<GrantEffect, number> = {
  allow: 1,
  approve: 2,
  deny: 3,
};

function isGrantActive(g: Grant, nowMs: number): boolean {
  if (!g.expires_at) return true;
  const exp = Date.parse(g.expires_at);
  return !Number.isNaN(exp) && exp > nowMs;
}

function matchGrants(
  grants: Grant[],
  permission: PermissionName,
  deviceId: string | undefined,
  targetPath: string,
  nowMs: number,
): { effect: GrantEffect | ''; depth: number; count: number } {
  let bestEffect: GrantEffect | '' = '';
  let bestDepth = 0;
  let count = 0;
  for (const g of grants) {
    if (g.permission !== permission || !isGrantActive(g, nowMs)) continue;
    if (g.device_id && g.device_id !== deviceId) continue;
    const prefix = g.path_prefix ? normalizePathPrefix(g.path_prefix) : '/';
    let depth = 0;
    if (prefix !== '/') {
      if (!pathMatches(prefix, targetPath)) continue;
      depth = pathDepth(prefix);
    }
    if (bestEffect === '' || depth > bestDepth) {
      bestEffect = g.effect;
      bestDepth = depth;
      count = 1;
    } else if (depth === bestDepth) {
      if (EFFECT_STRENGTH[g.effect] > EFFECT_STRENGTH[bestEffect]) {
        bestEffect = g.effect;
      }
      count++;
    }
  }
  return { effect: bestEffect, depth: bestDepth, count };
}

export function getMissingGlobalPermissions(
  grants: Grant[],
  required: readonly PermissionName[],
  nowMs = Date.now(),
): PermissionName[] {
  const missing: PermissionName[] = [];
  for (const perm of required) {
    const hasGlobalAllow = grants.some((g) => {
      if (g.permission !== perm || g.effect !== 'allow' || !isGrantActive(g, nowMs)) return false;
      if (g.device_id) return false;
      const prefix = (g.path_prefix ?? '').trim();
      return prefix === '' || prefix === '/';
    });
    if (!hasGlobalAllow) missing.push(perm);
  }
  return missing;
}

export function mergeGlobalAllowGrants(existing: Grant[], toAdd: readonly PermissionName[], nowMs = Date.now()): Grant[] {
  const missing = getMissingGlobalPermissions(existing, toAdd, nowMs);
  if (missing.length === 0) return existing;
  const next = [...existing];
  for (const perm of missing) {
    next.push({ permission: perm, effect: 'allow' });
  }
  return next;
}

/**
 * Mirrors DTT-JP/mcphub v0.1.5 internal/hub/authz.go exactly:
 * 1) Disabled / emergency stop / forbidden sign (AI only, non device.view) -> deny
 * 2) Matching grants (device, case-insensitive path prefix, expiry): deepest wins; ties: deny > approve > allow
 *    file.delete falls back to file.write when unmatched (AI becomes approve), and denies if child write is denied
 * 3) admin has NO entry in defaults — explicit grants are required for /api/v1/* endpoints
 * 4) Default table fallback (human: device.view/call.create/mail.use; ai: mail.use; admin: none)
 */
export function simulatePermission(input: {
  principalKind: PrincipalKind;
  disabled: boolean;
  stopped: boolean;
  signForbidden: boolean;
  permission: PermissionName;
  deviceId?: string;
  path?: string;
  grants: Grant[];
  nowMs?: number;
}): { decision: GrantEffect; reason: string } {
  if (input.stopped) return { decision: 'deny', reason: '緊急停止が有効なため拒否されます。' };
  if (input.disabled) return { decision: 'deny', reason: '主体が無効化されているため拒否されます。' };
  if (input.signForbidden && input.principalKind === 'ai' && input.permission !== 'device.view') {
    return { decision: 'deny', reason: 'PC の表札が「禁止」のため AI 操作は拒否されます。' };
  }

  const nowMs = input.nowMs ?? Date.now();
  const targetPath = input.path ? normalizePathPrefix(input.path) : '';
  let matched = matchGrants(input.grants, input.permission, input.deviceId, targetPath, nowMs);
  let inheritedFromWrite = false;

  if (input.permission === 'file.delete') {
    const writeMatch = matchGrants(input.grants, 'file.write', input.deviceId, targetPath, nowMs);
    if (matched.effect === '') {
      if (writeMatch.effect === 'allow' && input.principalKind === 'ai') {
        return { decision: 'approve', reason: 'file.delete 未指定のため file.write の許可に従い、AI は承認必須になります。' };
      }
      matched = writeMatch;
      inheritedFromWrite = writeMatch.effect !== '';
    } else if (writeMatch.effect === 'deny' && writeMatch.depth > matched.depth) {
      return { decision: 'deny', reason: 'より深い階層で file.write が拒否されているため file.delete も拒否されます。' };
    }
  }

  if (matched.effect !== '') {
    let effect: GrantEffect = matched.effect;
    if (effect === 'allow' && input.principalKind === 'ai' && input.permission === 'cmd.admin') {
      effect = 'approve';
    }
    return {
      decision: effect,
      reason: inheritedFromWrite
        ? `file.write の階層深さ ${matched.depth} のルールを継承しました。`
        : `階層深さ ${matched.depth} の一致ルール（${matched.count}件）を適用しました。`,
    };
  }

  if (input.principalKind === 'human' && DEFAULT_HUMAN_PERMISSIONS.has(input.permission)) {
    return { decision: 'allow', reason: '人間の初期値ルールにより許可されます。' };
  }
  if (input.principalKind === 'ai' && DEFAULT_AI_PERMISSIONS.has(input.permission)) {
    return { decision: 'allow', reason: 'AI の初期値ルールにより許可されます。' };
  }
  if (input.principalKind === 'admin') {
    return {
      decision: 'deny',
      reason: 'mcphub v0.1.5 では持ち主（admin）にも /api/v1/* の初期権限がありません。明示的な許可付与が必要です。',
    };
  }
  return { decision: 'deny', reason: '一致する付与がなく、初期値で拒否されます。' };
}

/**
 * Normalizes a grants ETag for DTT-JP/mcphub's exact `If-Match` string check (`"N"`).
 * Proxies/CDNs (e.g. Cloudflare gzip/brotli) may weaken strong ETags (`"2"` -> `W/"2"`),
 * which Go's strict `r.Header.Get("If-Match") == etag(v)` rejects with 412.
 */
export function normalizeGrantsEtag(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  let s = raw.trim();
  if (!s) return undefined;
  s = s.replace(/^[wW]\/\s*/, '').trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return undefined;
  return `"${s.replace(/"/g, '')}"`;
}

/** Computes the next numeric quoted ETag (`"1"` -> `"2"`) when a proxy strips ETag on PUT. */
export function nextNumericEtag(current?: string | null): string | undefined {
  const norm = normalizeGrantsEtag(current);
  if (!norm) return undefined;
  const inner = norm.slice(1, -1);
  if (!/^\d+$/.test(inner)) return undefined;
  return `"${BigInt(inner) + 1n}"`;
}

export function classifyApiError(err: ApiErrorPayload): {
  title: string;
  guidance: string;
  tone: 'error' | 'warning';
} {
  switch (err.code) {
    case 'reauth_required':
      return {
        title: '本人確認の有効期限切れ',
        guidance: '本人鍵の署名で再認証すると操作を再開できます。',
        tone: 'warning',
      };
    case 'approval_required':
      return {
        title: '承認待ちへ登録されました',
        guidance: '承認待ち画面で許可または拒否を実行してください。',
        tone: 'warning',
      };
    case 'signature_required':
      return {
        title: 'Hub 側の署名拒否 (401)',
        guidance: 'チャレンジ期限切れ・鍵の不一致・端末失効・端末時刻ズレを確認してください。',
        tone: 'error',
      };
    case 'unauthorized':
      return {
        title: 'Hub 側のトークン拒否 (401)',
        guidance: 'セッション期限切れまたは失効の可能性があります。再ログインしてください。',
        tone: 'error',
      };
    case 'stale_capture':
      return {
        title: '撮影情報が古くなっています',
        guidance: 'ウィンドウが移動・サイズ変更・終了されました。再撮影してください。',
        tone: 'warning',
      };
    case 'obscured':
      return {
        title: '操作座標が別ウィンドウに隠れています',
        guidance: '対象ウィンドウを前面化してから再度操作してください。',
        tone: 'warning',
      };
    case 'secure_desktop':
      return {
        title: 'UAC / ロック画面は操作できません',
        guidance: 'PC の手元で UAC 確認またはロック解除を行ってください。',
        tone: 'warning',
      };
    case 'precondition_failed':
      return {
        title: '他の操作で更新されています（競合）',
        guidance: '最新の ETag / データを再取得してから再保存してください。',
        tone: 'warning',
      };
    case 'rate_limited':
      return {
        title: 'リクエスト上限に達しました',
        guidance: '少し待ってから再度お試しください。',
        tone: 'warning',
      };
    case 'forbidden':
      return {
        title: '権限が不足しています',
        guidance: 'mcphub v0.1.6 でもオーナー（admin）に /api/v1/* の明示的な権限付与が必要です。主体・権限画面で許可を付与してください。',
        tone: 'error',
      };
    case 'device_offline':
      return {
        title: 'PC エージェントがオフラインです',
        guidance: '対象 PC で mcphub-agent が起動し、heartbeat が届いているか確認してください。',
        tone: 'warning',
      };
    case 'device_stopped':
      return {
        title: 'PC 側で一時停止されています',
        guidance: '対象 PC の手元で停止状態を解除してから再操作してください。',
        tone: 'warning',
      };
    case 'path_mismatch':
      return {
        title: '実パスが指定パスと一致しません',
        guidance: 'シンボリックリンク・ジャンクション・8.3 短縮名を含まない実パスを指定してください。',
        tone: 'warning',
      };
    case 'network_error':
      return {
        title: 'Hub へ接続できませんでした',
        guidance: 'Hub URL・Cloudflare Tunnel・config/hub.toml の web_client_url（CORS設定）を確認してください。',
        tone: 'error',
      };
    default:
      return {
        title: err.message || 'リクエストに失敗しました',
        guidance: err.required_permission ? `必要な権限: ${err.required_permission}` : `HTTP ${err.status} (${err.code})`,
        tone: 'error',
      };
  }
}

export function clientPixelToWindowPixel(
  clickX: number,
  clickY: number,
  renderedWidth: number,
  renderedHeight: number,
  naturalWidth: number,
  naturalHeight: number,
): { x: number; y: number } {
  if (renderedWidth <= 0 || renderedHeight <= 0) return { x: 0, y: 0 };
  const x = Math.max(0, Math.min(naturalWidth, Math.round((clickX / renderedWidth) * naturalWidth)));
  const y = Math.max(0, Math.min(naturalHeight, Math.round((clickY / renderedHeight) * naturalHeight)));
  return { x, y };
}

/**
 * Validates and builds a POST /api/v1/calls request body matching DTT-JP/mcphub v0.1.5 internal/hub/calls.go.
 * Avoids 400 bad_args caused by unsupported kind/urgency values or oversized detail_ref.
 */
export function buildCreateCallPayload(input: {
  target_id: string;
  kind: string;
  urgency?: string;
  detail_ref?: string;
  not_before?: string;
  expires_at?: string;
}):
  | {
      ok: true;
      payload: {
        target_id: string;
        kind: CallKind;
        urgency: Urgency;
        detail_ref?: string;
        not_before?: string;
        expires_at?: string;
      };
    }
  | { ok: false; error: string } {
  const targetId = input.target_id.trim();
  if (!targetId) {
    return { ok: false, error: '宛先主体を選択してください。' };
  }
  const kind = input.kind.trim() as CallKind;
  if (!(CALL_KINDS as readonly string[]).includes(kind)) {
    return {
      ok: false,
      error: `種別は ${CALL_KINDS.join(' / ')} のいずれかを指定してください。`,
    };
  }
  const urgency = (input.urgency?.trim() || 'normal') as Urgency;
  if (!(URGENCY_OPTIONS as readonly string[]).includes(urgency)) {
    return {
      ok: false,
      error: `緊急度は ${URGENCY_OPTIONS.join(' / ')} のいずれかを指定してください。`,
    };
  }
  const detailRef = input.detail_ref?.trim() ?? '';
  if (detailRef.length > 1024) {
    return { ok: false, error: '参照IDは 1024 文字以内で入力してください。' };
  }
  const payload: {
    target_id: string;
    kind: CallKind;
    urgency: Urgency;
    detail_ref?: string;
    not_before?: string;
    expires_at?: string;
  } = { target_id: targetId, kind, urgency };
  if (detailRef) payload.detail_ref = detailRef;
  if (input.not_before?.trim()) payload.not_before = input.not_before.trim();
  if (input.expires_at?.trim()) payload.expires_at = input.expires_at.trim();
  return { ok: true, payload };
}

/**
 * Validates text input for mcphub-agent v0.1.5 window_input modes (`text`, `paste`, `type_keys`).
 * Mirrors cmd/mcphub-agent/input_types.go.
 */
export function validateWindowTextInput(
  mode: WindowInputMode,
  text: string,
  delayMs?: number,
): { ok: true; delayMs: number } | { ok: false; error: string } {
  if (!text) {
    return { ok: false, error: '送信する文字列を入力してください。' };
  }
  if (mode === 'paste') {
    if (text.includes('\0')) {
      return { ok: false, error: 'paste では NUL 文字を含められません。' };
    }
    const byteLen = new TextEncoder().encode(text).length;
    if (byteLen > 1 << 20) {
      return { ok: false, error: 'paste の文字列が長すぎます（最大 1 MiB）。' };
    }
  } else if (mode === 'type_keys') {
    if (text.length > 4096) {
      return { ok: false, error: 'type_keys の文字列が長すぎます（最大 4096 文字）。' };
    }
    for (const ch of text) {
      const code = ch.codePointAt(0) ?? 0;
      const isAsciiPrintable = code >= 0x20 && code <= 0x7e;
      if (!isAsciiPrintable && ch !== '\n' && ch !== '\t') {
        return {
          ok: false,
          error: `type_keys で送信できない文字が含まれています: "${ch}"（ASCII 印字可能文字・改行・タブのみ）`,
        };
      }
    }
  }
  const rawDelay = typeof delayMs === 'number' && Number.isFinite(delayMs) ? Math.round(delayMs) : 15;
  const clampedDelay = Math.max(0, Math.min(200, rawDelay));
  return { ok: true, delayMs: clampedDelay };
}

export function buildWindowTextInputPayload(input: {
  captureId: string;
  mode: WindowInputMode;
  text: string;
  delayMs?: number;
  restoreClipboard?: boolean;
}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    capture_id: input.captureId,
    action: input.mode,
    text: input.text,
  };
  if (input.mode === 'paste') {
    base.restore_clipboard = input.restoreClipboard ?? true;
  } else if (input.mode === 'type_keys') {
    const raw = typeof input.delayMs === 'number' && Number.isFinite(input.delayMs) ? Math.round(input.delayMs) : 15;
    base.delay_ms = Math.max(0, Math.min(200, raw));
  }
  return base;
}

/**
 * mcphub GET /api/admin/approvals queries WHERE state='pending' and omits `state` from JSON.
 * Treating undefined/empty as pending fixes badges, lists, and allow/deny buttons on live Hubs.
 */
export function isApprovalPending(item: { state?: string | null }): boolean {
  const s = (item.state ?? '').trim();
  return s === '' || s === 'pending';
}

export function filterAuditByPrefixes<T extends { action: string }>(
  entries: readonly T[],
  prefixes: readonly string[],
): T[] {
  return entries.filter((e) => prefixes.some((p) => e.action.startsWith(p)));
}

export interface LatestAuditResult<T extends { seq: number }> {
  items: T[];
  nextAfter: number;
  pagesLoaded: number;
  hitCap: boolean;
}

/**
 * mcphub GET /api/admin/audit?after=N returns ascending pages of ~200 rows.
 * Drain pages up to maxPages and return descending (newest-first) unique rows.
 */
export async function fetchAllLatestAudit<T extends { seq: number }>(
  fetchPage: (after: number) => Promise<{ items: T[]; next_after: number }>,
  opts?: { startAfter?: number; maxPages?: number },
): Promise<LatestAuditResult<T>> {
  const maxPages = opts?.maxPages ?? 50;
  let cursor = opts?.startAfter ?? 0;
  let pagesLoaded = 0;
  let hitCap = false;
  const bySeq = new Map<number, T>();

  while (pagesLoaded < maxPages) {
    const res = await fetchPage(cursor);
    pagesLoaded += 1;
    const rows = res.items ?? [];
    for (const row of rows) {
      bySeq.set(row.seq, row);
    }
    const maxRowSeq = rows.reduce((m, r) => (r.seq > m ? r.seq : m), cursor);
    const nextCursor = Math.max(res.next_after ?? cursor, maxRowSeq);
    if (rows.length === 0 || nextCursor <= cursor) {
      cursor = nextCursor;
      break;
    }
    cursor = nextCursor;
    if (pagesLoaded >= maxPages) {
      hitCap = true;
    }
  }

  const items = Array.from(bySeq.values()).sort((a, b) => b.seq - a.seq);
  return { items, nextAfter: cursor, pagesLoaded, hitCap };
}

export type FilePreviewKind = 'image' | 'pdf' | 'text' | 'binary';

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg']);
const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'log', 'yaml', 'yml', 'toml',
  'ini', 'conf', 'cfg', 'env', 'xml', 'html', 'htm', 'css', 'scss', 'js', 'jsx', 'ts',
  'tsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'sh', 'bash', 'ps1', 'bat', 'cmd', 'sql',
  'c', 'cc', 'cpp', 'h', 'hpp', 'java', 'kt', 'swift', 'rb', 'php', 'dockerfile', 'gitignore',
]);

export function detectFilePreviewKind(name: string, contentType?: string): FilePreviewKind {
  const ct = (contentType ?? '').split(';')[0].trim().toLowerCase();
  const cleanName = name.trim().toLowerCase();
  const baseName = cleanName.split(/[/\\]/).pop() ?? cleanName;
  const dot = baseName.lastIndexOf('.');
  const ext = dot >= 0 ? baseName.slice(dot + 1) : '';

  if (ct.startsWith('image/') || IMAGE_EXTS.has(ext)) return 'image';
  if (ct === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (
    ct.startsWith('text/') ||
    ct === 'application/json' ||
    ct === 'application/xml' ||
    ct === 'application/javascript' ||
    ct === 'application/x-yaml' ||
    ct === 'application/toml' ||
    TEXT_EXTS.has(ext) ||
    baseName === 'readme' ||
    baseName === 'dockerfile' ||
    baseName === 'makefile'
  ) {
    return 'text';
  }
  return 'binary';
}

export type LockReason = 'idle' | 'max_age' | 'manual';

export interface LockTimerDecision {
  shouldLock: boolean;
  reason?: LockReason;
  shouldWipe: boolean;
  idleLeftSec: number;
  maxAuthLeftSec: number;
  wipeLeftSec: number;
}

export function computeLockDecision(input: {
  nowMs: number;
  lastActivityMs: number;
  lastAuthMs: number;
  lockedAtMs: number | null;
  idleLockSec: number;
  maxSessionAuthSec: number;
  lockedWipeSec: number;
}): LockTimerDecision {
  const idleLeftSec = Math.max(0, Math.ceil((input.idleLockSec * 1000 - (input.nowMs - input.lastActivityMs)) / 1000));
  const maxAuthLeftSec = Math.max(
    0,
    Math.ceil((input.maxSessionAuthSec * 1000 - (input.nowMs - input.lastAuthMs)) / 1000),
  );

  if (input.lockedAtMs !== null) {
    const wipeLeftSec = Math.max(
      0,
      Math.ceil((input.lockedWipeSec * 1000 - (input.nowMs - input.lockedAtMs)) / 1000),
    );
    return {
      shouldLock: true,
      shouldWipe: input.nowMs - input.lockedAtMs >= input.lockedWipeSec * 1000,
      idleLeftSec: 0,
      maxAuthLeftSec,
      wipeLeftSec,
    };
  }

  if (input.nowMs - input.lastAuthMs >= input.maxSessionAuthSec * 1000) {
    return {
      shouldLock: true,
      reason: 'max_age',
      shouldWipe: false,
      idleLeftSec,
      maxAuthLeftSec: 0,
      wipeLeftSec: input.lockedWipeSec,
    };
  }
  if (input.nowMs - input.lastActivityMs >= input.idleLockSec * 1000) {
    return {
      shouldLock: true,
      reason: 'idle',
      shouldWipe: false,
      idleLeftSec: 0,
      maxAuthLeftSec,
      wipeLeftSec: input.lockedWipeSec,
    };
  }
  return {
    shouldLock: false,
    shouldWipe: false,
    idleLeftSec,
    maxAuthLeftSec,
    wipeLeftSec: input.lockedWipeSec,
  };
}

