import {
  CALL_KINDS,
  DEVICE_DISPLAY_OPTIONS,
  DEVICE_OS_OPTIONS,
  URGENCY_OPTIONS,
  type ApiErrorPayload,
  type CallKind,
  type Cursor,
  type DeviceDisplay,
  type DeviceOS,
  type Grant,
  type GrantEffect,
  type ListQueryParams,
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

/**
 * Extracts the redirect target from POST /api/admin/oauth/requests/{id} responses.
 * mcphub v0.1.6+ returns {"redirect_uri": "...", "principal_id": "..."}; it never returns
 * `redirect_url`. Reading the wrong key made `isSafeRedirectUrl(undefined)` reject every
 * valid Google OAuth redirect with the unsafe-scheme message.
 */
export function getOAuthRedirectUri(
  res: { redirect_uri?: string | null; redirect_url?: string | null } | null | undefined,
): string | undefined {
  const uri = typeof res?.redirect_uri === 'string' ? res.redirect_uri.trim() : '';
  return uri || undefined;
}

export function isCimdClientId(clientId: string): boolean {
  return clientId.startsWith('https://');
}

/** Encodes a numeric sequence into mcphub's opaque `cur_<base64url(8-byte big-endian)>` cursor. */
export function encodeCursorSeq(seq: number): string {
  const n = BigInt(Math.max(0, Math.trunc(Number.isFinite(seq) ? seq : 0)));
  const bytes = new Uint8Array(8);
  let v = n;
  for (let i = 7; i >= 0; i--) {
    bytes[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `cur_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** Decodes either a v0.2.0 `cur_...` cursor or a legacy non-negative integer sequence. */
export function decodeCursorSeq(raw?: Cursor | null): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  if (!trimmed.startsWith('cur_')) return undefined;
  const enc = trimmed.slice(4);
  if (!/^[A-Za-z0-9_-]+$/.test(enc)) return undefined;
  try {
    const padded = enc + '='.repeat((4 - (enc.length % 4)) % 4);
    const binary = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
    if (binary.length !== 8) return undefined;
    let v = 0n;
    for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(binary.charCodeAt(i));
    if (v > 0x7fffffffffffffffn) return undefined;
    return Number(v);
  } catch {
    return undefined;
  }
}

/** Builds the shared mcphub v0.1.8+ list query string (order, limit, before, after, q, since, until). */
export function buildListQuery(input?: ListQueryParams | Cursor): string {
  const params = new URLSearchParams();
  if (typeof input === 'number' || typeof input === 'string') {
    if (input !== 0 && input !== '') params.set('after', String(input));
  } else if (input) {
    if (input.order) params.set('order', input.order);
    if (typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0) {
      params.set('limit', String(Math.trunc(input.limit)));
    }
    if (input.before !== undefined && input.before !== '' && input.before !== 0) {
      params.set('before', String(input.before));
    }
    if (input.after !== undefined && input.after !== '' && input.after !== 0) {
      params.set('after', String(input.after));
    }
    if (input.q?.trim()) params.set('q', input.q.trim());
    if (input.since?.trim()) params.set('since', input.since.trim());
    if (input.until?.trim()) params.set('until', input.until.trim());
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

export function isValidDeviceOs(value: string): value is DeviceOS {
  return (DEVICE_OS_OPTIONS as readonly string[]).includes(value);
}

export function isValidDeviceDisplay(value: string): value is DeviceDisplay {
  return (DEVICE_DISPLAY_OPTIONS as readonly string[]).includes(value);
}

/** Mirrors mcphub validCapabilityName: 1-64 chars of [a-z0-9_.-]. */
export function isValidCapabilityName(value: string): boolean {
  return /^[a-z0-9_.-]{1,64}$/.test(value);
}

export function parseCapabilitiesInput(
  raw: string,
): { ok: true; capabilities: string[] } | { ok: false; error: string } {
  const parts = raw
    .split(/[\s,]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const unique: string[] = [];
  for (const part of parts) {
    if (!isValidCapabilityName(part)) {
      return { ok: false, error: `ケイパビリティ名が不正です: "${part}"（英小文字・数字・_ . - の1〜64文字）` };
    }
    if (!unique.includes(part)) unique.push(part);
  }
  if (unique.length > 32) {
    return { ok: false, error: 'ケイパビリティは最大32件です。' };
  }
  return { ok: true, capabilities: unique };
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

/**
 * Mirrors DTT-JP/mcphub internal/hub/refs.go formatWindowLabel (#22).
 * Unified window label: `タイトル（アプリ名） #ID`, falling back to `ウィンドウID <id>`.
 * Screen targets use their human labels (`主モニタ全体` / `全モニタ` / `モニタ N`).
 */
export function formatWindowLabel(
  windowId?: string | null,
  windowTitle?: string | null,
  app?: string | null,
): string {
  const id = (windowId ?? '').trim();
  if (id === 'screen') return '主モニタ全体';
  if (id === 'screen:all') return '全モニタ';
  if (id.startsWith('monitor:') && id.length > 'monitor:'.length) return `モニタ ${id.slice('monitor:'.length)}`;
  const title = (windowTitle ?? '').trim();
  const appName = (app ?? '').trim();
  if (title) {
    if (appName) return `${title}（${appName}） #${id}`;
    return `${title} #${id}`;
  }
  if (!id) return '';
  return `ウィンドウID ${id}`;
}

/** Decodes mcphub JobStatus.output chunks (base64 data) into combined text for display (#9). */
export function decodeJobOutputChunks(
  chunks: readonly { stream?: string; data?: string }[] | null | undefined,
): string {
  if (!chunks || chunks.length === 0) return '';
  const decodeBase64 = (raw: string): Uint8Array => {
    try {
      const bin = atob(raw);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return bytes;
    } catch {
      return new Uint8Array();
    }
  };
  const decoder = new TextDecoder();
  return chunks
    .map((c) => {
      const bytes = decodeBase64(c.data ?? '');
      const text = decoder.decode(bytes, { stream: true });
      return text;
    })
    .join('');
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
 * 3) Owner (admin) defaults to every permission (mcphub D-2 forced initial grants + authz defaults)
 * 4) Default table fallback (human: device.view/call.create/mail.use; ai: mail.use; admin: all 11 permissions)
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
      decision: 'allow',
      reason: 'オーナー (Owner) は全権限が初期許可されています（明示的な拒否・停止が優先）。',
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
        guidance: 'オーナー (Owner) は初期許可ですが、明示的な拒否や緊急停止がないか主体・権限画面で確認してください。',
        tone: 'error',
      };
    case 'permission_stopped':
      return {
        title: 'この権限は緊急停止中です',
        guidance: '緊急停止画面で停止ルールを解除するか、別の手段を使ってください。',
        tone: 'warning',
      };
    case 'principal_stopped':
      return {
        title: 'この主体は停止・無効化されています',
        guidance: '主体・権限画面で状態を確認し、停止ルールまたは無効化を解除してください。',
        tone: 'warning',
      };
    case 'locked':
      return {
        title: 'このスレッドはロックされています',
        guidance: 'オーナー (Owner) は投稿できますが、AI などは投稿できません。掲示板でロックを解除できます。',
        tone: 'warning',
      };
    case 'PAIRING_INVALID_CODE':
      return {
        title: 'ペアリングキーが正しくありません',
        guidance: '端末に表示された8桁の英数字（ハイフンなし）を入力してください。',
        tone: 'warning',
      };
    case 'PAIRING_ALREADY_USED':
      return {
        title: 'このペアリングキーは使用済みです',
        guidance: '端末側で新しいキーを発行してください。',
        tone: 'warning',
      };
    case 'PAIRING_EXPIRED':
      return {
        title: 'ペアリングキーの有効期限切れです',
        guidance: '端末側で新しいキーを再発行してください。',
        tone: 'warning',
      };
    case 'too_many_clients':
      return {
        title: 'OAuth クライアントの上限に達しました',
        guidance: '不要な OAuth クライアントを削除するか、設定値 oauth_client_max を確認してください。',
        tone: 'warning',
      };
    case 'budget_exceeded':
      return {
        title: '外部 AI のトークン予算上限に達しました',
        guidance: '1日あたりの利用量が上限に達しました。設定値 ai_daily_token_budget を確認してください。',
        tone: 'warning',
      };
    case 'busy':
      return {
        title: '実行中の依頼が上限です',
        guidance: '少し待ってから再度お試しください。',
        tone: 'warning',
      };
    case 'incomplete':
      return {
        title: '分割アップロードが不足しています',
        guidance: '不足しているパートを再送してから確定してください。',
        tone: 'warning',
      };
    case 'hash_mismatch':
      return {
        title: 'SHA-256 が一致しません',
        guidance: 'ファイル内容を確認して再アップロードしてください。',
        tone: 'error',
      };
    case 'out_of_range':
      return {
        title: '設定値が範囲外または不明なキーです',
        guidance: '各キーの許容範囲を確認してください。',
        tone: 'warning',
      };
    case 'too_large':
      return {
        title: 'サイズ上限を超えています',
        guidance: '対象の上限設定を確認し、ファイルや本文を小さくしてください。',
        tone: 'warning',
      };
    case 'storage_full':
      return {
        title: '共有ファイルの容量上限を超えます',
        guidance: '不要なファイルを削除するか、設定値 shared_storage_max_bytes を確認してください。',
        tone: 'warning',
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
  nextAfter: Cursor;
  pagesLoaded: number;
  hitCap: boolean;
}

/**
 * Drains ascending pages (mcphub v0.2.0 uses opaque cur_... cursors and has_more)
 * up to maxPages and returns descending (newest-first) unique rows.
 * Also remains compatible with legacy numeric next_after values.
 */
export async function fetchAllLatestAudit<T extends { seq: number }>(
  fetchPage: (after: Cursor) => Promise<{ items: T[]; next_after?: Cursor; has_more?: boolean }>,
  opts?: { startAfter?: Cursor; maxPages?: number },
): Promise<LatestAuditResult<T>> {
  const maxPages = opts?.maxPages ?? 50;
  let cursor: Cursor = opts?.startAfter ?? 0;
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
    const curSeq = decodeCursorSeq(cursor) ?? 0;
    const maxRowSeq = rows.reduce((m, r) => (r.seq > m ? r.seq : m), curSeq);
    const serverNext: Cursor =
      res.next_after ?? (rows.length > 0 ? encodeCursorSeq(Math.max(curSeq, maxRowSeq)) : cursor);
    const nextSeq = decodeCursorSeq(serverNext);
    const moved =
      serverNext !== cursor && (nextSeq === undefined || nextSeq > curSeq);
    if (rows.length === 0) {
      cursor = serverNext;
      break;
    }
    if (!moved) {
      if (res.has_more !== true) {
        cursor = serverNext;
        break;
      }
      cursor = encodeCursorSeq(Math.max(curSeq, maxRowSeq));
    } else {
      cursor = serverNext;
    }
    if (res.has_more === false) {
      break;
    }
    if (pagesLoaded >= maxPages) {
      hitCap = true;
    }
  }

  const items = Array.from(bySeq.values()).sort((a, b) => b.seq - a.seq);
  return { items, nextAfter: cursor, pagesLoaded, hitCap };
}

/* ---- v0.2.1 helpers: unsupported detection, readable action summaries ---- */

/**
 * True ONLY for genuine "endpoint/feature not supported" errors (HTTP 404/405/501 or
 * explicit unsupported codes). 429 rate limits, 5xx and network errors return false so
 * feature-detection fallbacks never fire on transient failures.
 */
export function isUnsupportedApiError(err: unknown): boolean {
  const payload = (err as { payload?: Partial<ApiErrorPayload> } | null | undefined)?.payload;
  if (!payload) return false;
  const status = Number(payload.status ?? 0);
  if (status === 404 || status === 405 || status === 501) return true;
  const code = String(payload.code ?? '').toLowerCase();
  return [
    'not_found',
    'not_implemented',
    'unsupported',
    'unknown_endpoint',
    'unknown_route',
    'method_not_allowed',
    'http_404',
    'http_405',
    'http_501',
  ].includes(code);
}

/** True when an error is worth retrying (429 / transient network / 5xx). */
export function isRetryableApiError(err: unknown): boolean {
  const payload = (err as { payload?: Partial<ApiErrorPayload> } | null | undefined)?.payload;
  if (!payload) return false;
  const status = Number(payload.status ?? 0);
  const code = String(payload.code ?? '').toLowerCase();
  if (code === 'rate_limited' || status === 429) return true;
  if (status === 0 || code === 'network_error') return true;
  if (status >= 500 && status < 600) return true;
  return payload.retryable === true && status !== 403;
}

const CLICK_BUTTON_LABELS: Record<string, string> = {
  left: '左クリック',
  right: '右クリック',
  middle: '中クリック',
};

const INPUT_ACTION_LABELS: Record<string, string> = {
  screenshot: 'スクリーンショット撮影',
  window_state: 'ウィンドウ操作',
  focus: 'ウィンドウを前面化',
  minimize: 'ウィンドウを最小化',
  maximize: 'ウィンドウを最大化',
  restore: 'ウィンドウを元に戻す',
  close: 'ウィンドウを閉じる',
  move: 'マウス移動',
  click: '左クリック',
  double_click: 'ダブルクリック',
  right_click: '右クリック',
  mouse_move: 'マウス移動',
  mouse_move_rel: 'マウス相対移動',
  mouse_down: 'マウス押下',
  mouse_up: 'マウス解放',
  drag: 'ドラッグ',
  scroll: 'スクロール',
  keys: 'キー送信',
  key_down: 'キー押下',
  key_up: 'キー解放',
  key_press: 'キー入力',
  text: 'タイピング',
  type_text: 'タイピング',
  type_keys: 'タイピング（1文字ずつ）',
  paste: '貼り付け',
  tap: 'タップ',
  double_tap: 'ダブルタップ',
  long_press: '長押し',
  swipe: 'スワイプ',
  pinch: 'ピンチ',
  system_action: 'システム操作',
  wait: '待機',
};

export interface InputActionSummaryOptions {
  /** Max characters of text quoted in a summary (default 40). */
  maxText?: number;
  /** Max number of batch actions listed before collapsing (default 6). */
  maxActions?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function numOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Math.round(Number(value));
  }
  return undefined;
}

function pointOf(x: unknown, y: unknown, alt?: unknown): { x: number; y: number } | null {
  const rec = asRecord(alt) ?? asRecord(x);
  if (rec) {
    const rx = numOf(rec.x);
    const ry = numOf(rec.y);
    if (rx !== undefined && ry !== undefined) return { x: rx, y: ry };
  }
  const nx = numOf(x);
  const ny = numOf(y);
  if (nx !== undefined && ny !== undefined) return { x: nx, y: ny };
  return null;
}

function truncateForSummary(raw: string, max: number): string {
  const oneLine = raw.replace(/\r?\n/g, '⏎');
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

function keysLabel(value: unknown, rec?: Record<string, unknown> | null): string {
  if (Array.isArray(value)) {
    const parts = value.map((v) => String(v).trim()).filter(Boolean);
    if (parts.length > 0) return parts.join('+');
  }
  if (typeof value === 'string' && value.trim()) {
    return value
      .split('+')
      .map((s) => s.trim())
      .filter(Boolean)
      .join('+');
  }
  if (rec) {
    if (typeof rec.key === 'string' && rec.key.trim()) return rec.key.trim();
    if (Array.isArray(rec.keys)) return keysLabel(rec.keys);
  }
  return '';
}

function windowSuffix(rec: Record<string, unknown> | null): string {
  if (!rec) return '';
  const title = typeof rec.window_title === 'string' ? rec.window_title.trim() : '';
  const app = typeof rec.app === 'string' ? rec.app.trim() : '';
  const id = typeof rec.window_id === 'string' ? rec.window_id.trim() : '';
  if (!title && !id) return '';
  return ` · ${formatWindowLabel(id, title ? truncateForSummary(title, 28) : '', app)}`;
}

function formatSingleActionRecord(rec: Record<string, unknown>, opts: Required<InputActionSummaryOptions>): string {
  const name = String(rec.action ?? rec.type ?? rec.kind ?? '').trim();
  const maxText = opts.maxText;
  const buttonName = typeof rec.button === 'string' ? rec.button : typeof rec.mouse_button === 'string' ? rec.mouse_button : '';
  const at = pointOf(rec.at, undefined, rec.at) ?? pointOf(rec.x, rec.y);
  const pt = at ? ` (${at.x}, ${at.y})` : '';
  const keyName = keysLabel(rec.keys ?? rec.key, rec);
  const textVal = typeof rec.text === 'string' ? rec.text : '';

  switch (name) {
    case 'click': {
      const label = CLICK_BUTTON_LABELS[buttonName] ?? '左クリック';
      return `${label}${pt}`;
    }
    case 'double_click':
      return `ダブルクリック${pt}`;
    case 'right_click':
      return `右クリック${pt}`;
    case 'mouse_down':
      return `マウス押下（${CLICK_BUTTON_LABELS[buttonName] ?? '左'}）${pt}`;
    case 'mouse_up':
      return `マウス解放（${CLICK_BUTTON_LABELS[buttonName] ?? '左'}）${pt}`;
    case 'tap':
      return `タップ${pt}`;
    case 'double_tap':
      return `ダブルタップ${pt}`;
    case 'long_press': {
      const ms = numOf(rec.duration_ms);
      return `長押し${pt}${ms ? ` ${ms}ms` : ''}`;
    }
    case 'mouse_move':
    case 'move':
      return `マウス移動${pt}`;
    case 'mouse_move_rel': {
      const dx = numOf(rec.dx) ?? 0;
      const dy = numOf(rec.dy) ?? 0;
      return `マウス相対移動 dx=${dx}, dy=${dy}`;
    }
    case 'drag': {
      const from =
        pointOf(rec.from, undefined, rec.from) ??
        pointOf(rec.at, undefined, rec.at) ??
        pointOf(rec.x, rec.y) ??
        pointOf(rec.x1, rec.y1);
      const to =
        pointOf(rec.to, undefined, rec.to) ??
        pointOf(rec.x2, rec.y2);
      if (from && to) return `ドラッグ (${from.x}, ${from.y}) → (${to.x}, ${to.y})`;
      if (from) return `ドラッグ (${from.x}, ${from.y})`;
      return 'ドラッグ';
    }
    case 'scroll': {
      const dy = numOf(rec.delta_y) ?? numOf(rec.dy) ?? 0;
      const dx = numOf(rec.delta_x) ?? numOf(rec.dx) ?? 0;
      const parts: string[] = [];
      if (dx !== 0) parts.push(`dx=${dx}`);
      if (dy !== 0 || parts.length === 0) parts.push(`dy=${dy}`);
      return `スクロール ${parts.join(', ')}`;
    }
    case 'keys':
      return keyName ? `キー送信: ${keyName}` : 'キー送信';
    case 'key_down':
      return keyName ? `キー押下: ${keyName}` : 'キー押下';
    case 'key_up':
      return keyName ? `キー解放: ${keyName}` : 'キー解放';
    case 'key_press':
      return keyName ? `キー入力: ${keyName}` : 'キー入力';
    case 'text':
    case 'type_text':
    case 'type_keys':
      return textVal ? `タイピング: "${truncateForSummary(textVal, maxText)}"` : INPUT_ACTION_LABELS[name];
    case 'paste':
      return textVal ? `貼り付け: "${truncateForSummary(textVal, maxText)}"` : '貼り付け';
    case 'swipe': {
      const from =
        pointOf(rec.x1, rec.y1) ?? pointOf(rec.x, rec.y) ?? pointOf(rec.from, undefined, rec.from);
      const to =
        pointOf(rec.to, undefined, rec.to) ?? pointOf(rec.x2, rec.y2);
      if (from && to) return `スワイプ (${from.x}, ${from.y}) → (${to.x}, ${to.y})`;
      return 'スワイプ';
    }
    case 'pinch': {
      const scale = numOf(rec.scale);
      return scale !== undefined ? `ピンチ scale=${rec.scale}` : 'ピンチ';
    }
    case 'wait': {
      const ms = numOf(rec.ms);
      return `待機 ${ms ?? 0}ms`;
    }
    case 'system_action': {
      const sys = String(rec.name ?? rec.key ?? '').trim();
      return sys ? `システム操作: ${sys}` : 'システム操作';
    }
    case 'screenshot':
      return 'スクリーンショット撮影';
    case 'window_state': {
      const act = String(rec.state_action ?? rec.window_action ?? rec.op ?? '').trim();
      if (act) return INPUT_ACTION_LABELS[act] ?? `ウィンドウ操作: ${act}`;
      return 'ウィンドウ操作';
    }
    default: {
      if (name && INPUT_ACTION_LABELS[name]) return INPUT_ACTION_LABELS[name];
      if (name) return `操作: ${name}${pt}`;
      // No action field: maybe a window reference only.
      const ws = windowSuffix(rec);
      if (ws) return `ウィンドウ${ws.replace(/^ · /, ' ')}`;
      return '';
    }
  }
}

function looksLikeActionRecord(rec: Record<string, unknown>): boolean {
  return (
    typeof rec.action === 'string' ||
    typeof rec.type === 'string' ||
    Array.isArray(rec.actions) ||
    typeof rec.window_id === 'string' ||
    typeof rec.window_title === 'string' ||
    typeof rec.command === 'string'
  );
}

/**
 * Turns a single input action, a `window_input` request (`{actions:[...]}`) or a
 * recorded screen-log detail into a short Japanese, human-readable summary.
 *
 * Examples:
 *   {action:'click', button:'left', at:{x:540,y:320}}  -> 左クリック (540, 320)
 *   {action:'drag', from:{x:100,y:100}, to:{x:400,y:300}} -> ドラッグ (100, 100) → (400, 300)
 *   {action:'keys', keys:['Ctrl','C']}                -> キー送信: Ctrl+C
 *   {action:'paste', text:'hello'}                    -> 貼り付け: "hello"
 *   {actions:[...]}                                   -> 順に並べて表示
 */
export function formatInputActionSummary(
  input: unknown,
  options?: InputActionSummaryOptions,
): string {
  const opts: Required<InputActionSummaryOptions> = {
    maxText: options?.maxText ?? 40,
    maxActions: options?.maxActions ?? 6,
  };
  if (input === undefined || input === null) return '';

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return '';
    // Some Hubs record the payload as a JSON string.
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const nested = formatInputActionSummary(parsed, opts);
        if (nested) return nested;
      } catch {
        // not JSON — treat as a plain action name
      }
    }
    const upper = trimmed.toUpperCase();
    if (INPUT_ACTION_LABELS[trimmed]) return INPUT_ACTION_LABELS[trimmed];
    if (INPUT_ACTION_LABELS[upper.toLowerCase()]) return INPUT_ACTION_LABELS[upper.toLowerCase()];
    return `操作: ${trimmed}`;
  }

  if (Array.isArray(input)) {
    const parts = input
      .map((item) => (asRecord(item) ? formatSingleActionRecord(asRecord(item)!, opts) : typeof item === 'string' ? INPUT_ACTION_LABELS[item] ?? item : ''))
      .filter(Boolean);
    if (parts.length === 0) return '';
    const shown = parts.slice(0, opts.maxActions);
    const rest = parts.length - shown.length;
    return `${shown.join(' → ')}${rest > 0 ? ` … ほか${rest}件` : ''}`;
  }

  const rec = asRecord(input);
  if (!rec) return '';
  // Wrapper objects (`payload`, `body`, `detail`, `request`).
  for (const key of ['payload', 'body', 'detail', 'request', 'params', 'arguments'] as const) {
    const nested = asRecord(rec[key]);
    if (nested && looksLikeActionRecord(nested)) {
      const inner = formatInputActionSummary(nested, opts);
      if (inner) return inner;
    }
  }
  if (Array.isArray(rec.actions)) {
    const body = formatInputActionSummary(rec.actions, opts);
    if (body) return `${body}${windowSuffix(rec)}`;
  }
  if (typeof rec.paste === 'string' && rec.paste) {
    return `貼り付け: "${truncateForSummary(rec.paste, opts.maxText)}"`;
  }
  if (looksLikeActionRecord(rec)) {
    const single = formatSingleActionRecord(rec, opts);
    if (single) return single;
  }
  // Generic key/value object -> readable compact form
  const entries = Object.entries(rec).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (entries.length === 0) return '';
  return entries
    .slice(0, 6)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(' · ');
}

/** Plain Japanese label for an audit action code. */
export function describeAuditAction(action?: string | null): string {
  const a = (action ?? '').trim();
  if (!a) return '操作';
  const exact: Record<string, string> = {
    'auth.login': 'ログイン',
    'auth.logout': 'ログアウト',
    'auth.reauth': '本人確認の更新',
    'auth.bootstrap': '初回クライアント登録',
    'auth.recover': '復旧',
    'auth.signature': '署名の検証',
    'mail.send': 'メール送信',
    'call.create': '呼び出し作成',
    'call.claim': '呼び出しの引き受け',
    'call.done': '呼び出しを完了',
    'call.failed': '呼び出しを失敗に',
    'call.cancel': '呼び出しを取消',
    'call.expire': '呼び出しの期限切れ',
    'call.remind': '呼び出しの再通知',
    'approval.request': '承認を依頼',
    'approval.allow': '承認を許可',
    'approval.deny': '承認を拒否',
    'approval.expire': '承認の期限切れ',
    'board.thread.create': '掲示板スレッド作成',
    'board.post.create': '掲示板に投稿',
    'file.upload': 'ファイルアップロード',
    'file.upload.start': '分割アップロード開始',
    'file.delete': 'ファイル削除',
    'file.download': 'ファイル取得',
    'file.transfer.push': 'PC へファイル送信',
    'file.transfer.pull': 'PC からファイル取得',
    'file.text.create': 'テキストファイル作成',
    'file.text.update': 'テキストファイル更新',
    'job.cancel': 'ジョブ中止',
    'job.command': 'コマンド実行',
    'job.input': '画面入力',
    'job.screenshot': 'スクリーンショット撮影',
    'sign.set': '表札の設定',
    'stop.create': '緊急停止を発動',
    'stop.delete': '緊急停止を解除',
    'grants.replace': '権限を更新',
    'settings.update': '設定を変更',
    'principal.create': '主体を作成',
    'principal.delete': '主体を削除',
    'principal.disable': '主体を無効化',
    'principal.enable': '主体を有効化',
    'principal.rename': '主体名を変更',
    'principal.notify_email': '通知メールを変更',
    'principal.notify_enabled': '通知設定を変更',
    'principal.wake_policy': '起き方ポリシーを変更',
    'principal.wake_detail': '起き方メモを変更',
    'token.create': 'トークン発行',
    'token.revoke': 'トークン失効',
    'client.revoke': 'クライアント失効',
    'pairing.approve': 'ペアリング承認',
    'ai.invoke': 'AI 呼び出し',
    'ai.complete': 'AI 応答完了',
    'admin.access': '管理 API アクセス',
    'admin.badges': '件数バッジ取得',
    'admin.overview': '概要取得',
    'admin.dashboard': 'ダッシュボード取得',
    'admin.events.open': 'ライブ更新接続',
    'admin.audit.list': '監査ログ閲覧',
    'admin.settings.read': '設定閲覧',
    'admin.settings.update': '設定を変更',
    'admin.activity.list': '見守りログ閲覧',
    'admin.activity.review': '見守りログを確認済みに',
    'admin.approvals.list': '承認一覧閲覧',
    'admin.calls.list': '呼び出し一覧閲覧',
    'admin.calls.cancel': '呼び出しを強制取消',
    'admin.mail.list': 'メール一覧閲覧',
    'admin.mail.read': 'メール開封',
    'admin.files.list': 'ファイル一覧閲覧',
    'admin.files.delete': 'ファイルを管理削除',
    'admin.files.download': 'ファイルを管理取得',
    'admin.jobs.list': 'ジョブ一覧閲覧',
    'admin.signs.list': '表札一覧閲覧',
    'admin.signs.delete': '表札を解除',
    'admin.screen.logs': '画面操作ログ閲覧',
    'admin.screen.image': '画面ログ画像取得',
    'admin.board.update': '掲示板スレッド更新',
    'admin.board.delete': '掲示板スレッド削除',
    'admin.sessions.delete': 'セッション失効',
  };
  if (exact[a]) return exact[a];
  if (a.startsWith('admin.')) {
    if (a.endsWith('.list')) return '管理一覧を閲覧';
    if (a.endsWith('.delete')) return '管理削除';
    if (a.endsWith('.cancel')) return '管理取消';
    if (a.endsWith('.update')) return '管理更新';
    return '管理操作';
  }
  if (a.startsWith('approval.')) return '承認操作';
  if (a.startsWith('call.')) return '呼び出し操作';
  if (a.startsWith('mail.')) return 'メール操作';
  if (a.startsWith('board.')) return '掲示板操作';
  if (a.startsWith('file.')) return 'ファイル操作';
  if (a.startsWith('job.')) return 'ジョブ操作';
  if (a.startsWith('principal.')) return '主体操作';
  if (a.startsWith('token.')) return 'トークン操作';
  return a;
}

/**
 * Fallback read-only classification for Hubs before v0.2.1 (no `read` field).
 * Mirrors the read-only admin access log actions the Hub v0.2.1 marks with `read: true`.
 */
export function isReadOnlyAuditAction(action?: string | null): boolean {
  const a = (action ?? '').trim();
  if (!a) return false;
  if (
    a === 'admin.events.open' ||
    a === 'admin.badges' ||
    a === 'admin.overview' ||
    a === 'admin.dashboard' ||
    a === 'admin.settings.read' ||
    a === 'admin.audit.action-types' ||
    a === 'admin.mail.read' ||
    a === 'admin.oauth.request.read' ||
    a === 'admin.screen.image'
  ) {
    return true;
  }
  return /^admin\.(audit|activity|ai\.tasks|approvals|calls|clients|files|jobs|mail|oauth\.(clients|requests)|pairing\.pending|principals|screen|sessions|signs|tokens|transfers|uploads)\.list$/.test(
    a,
  );
}

/** True when an audit row is read-only viewing noise (uses server `read` when present). */
export function isAuditNoise(row: { action?: string; read?: boolean }): boolean {
  if (typeof row.read === 'boolean') return row.read;
  return isReadOnlyAuditAction(row.action);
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

