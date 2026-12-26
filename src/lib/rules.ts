import type {
  ApiErrorPayload,
  Grant,
  GrantEffect,
  PermissionName,
  PrincipalKind,
  SettingBound,
  SettingsMap,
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
  const withLead = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const cleaned = withLead.replace(/\/+/g, '/').replace(/\/+$/, '');
  return cleaned || '/';
}

function pathMatches(prefix: string, target: string): boolean {
  const p = normalizePathPrefix(prefix);
  const t = normalizePathPrefix(target);
  if (p === '/') return true;
  return t === p || t.startsWith(`${p}/`);
}

function pathDepth(prefix: string): number {
  const p = normalizePathPrefix(prefix);
  if (p === '/') return 0;
  return p.split('/').filter(Boolean).length;
}

const DEFAULT_HUMAN_PERMISSIONS = new Set<PermissionName>(['device.view', 'call.create', 'mail.use']);
const DEFAULT_AI_PERMISSIONS = new Set<PermissionName>(['mail.use']);

/**
 * Mirrors DTT-JP/mcphub SPEC.md §3 permission evaluation order:
 * 1) Emergency stop / disabled / forbidden sign -> deny
 * 2) Matching grants (device, path prefix, expiry): deepest path wins; ties: deny > approve > allow
 * 3) "/" or empty path applies globally
 * 4) Default table fallback (deny if absent)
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
  if (input.signForbidden) return { decision: 'deny', reason: 'PC の表札が「禁止」のため拒否されます。' };
  if (input.principalKind === 'admin') {
    return { decision: 'allow', reason: '持ち主（admin）は管理操作・全権限が許可されます。' };
  }

  const nowMs = input.nowMs ?? Date.now();
  const targetPath = input.path ? normalizePathPrefix(input.path) : '/';
  const matching = input.grants.filter((g) => {
    if (g.permission !== input.permission) return false;
    if (g.expires_at) {
      const exp = Date.parse(g.expires_at);
      if (Number.isNaN(exp) || exp <= nowMs) return false;
    }
    if (g.device_id && g.device_id !== input.deviceId) return false;
    return pathMatches(g.path_prefix ?? '/', targetPath);
  });

  if (matching.length > 0) {
    let bestDepth = -1;
    let candidates: Grant[] = [];
    for (const g of matching) {
      const d = pathDepth(g.path_prefix ?? '/');
      if (d > bestDepth) {
        bestDepth = d;
        candidates = [g];
      } else if (d === bestDepth) {
        candidates.push(g);
      }
    }
    const effects = new Set(candidates.map((c) => c.effect));
    let effect: GrantEffect = effects.has('deny')
      ? 'deny'
      : effects.has('approve')
        ? 'approve'
        : 'allow';
    if (input.permission === 'cmd.admin' && effect === 'allow') {
      effect = 'approve';
    }
    return {
      decision: effect,
      reason: `階層深さ ${bestDepth} の一致ルール（${candidates.length}件）を適用しました。`,
    };
  }

  if (input.principalKind === 'human' && DEFAULT_HUMAN_PERMISSIONS.has(input.permission)) {
    return { decision: 'allow', reason: '人間の初期値ルールにより許可されます。' };
  }
  if (input.principalKind === 'ai' && DEFAULT_AI_PERMISSIONS.has(input.permission)) {
    return { decision: 'allow', reason: 'AI の初期値ルールにより許可されます。' };
  }
  return { decision: 'deny', reason: '一致する付与がなく、初期値で拒否されます。' };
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
        title: '署名検証に失敗しました',
        guidance: '端末時刻のズレやチャレンジ失効、登録済み鍵の不一致を確認してください。',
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
        guidance: '最新データを再読み込みしてから変更をやり直してください。',
        tone: 'warning',
      };
    case 'rate_limited':
      return {
        title: 'リクエスト上限に達しました',
        guidance: '少し待ってから再度お試しください。',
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
