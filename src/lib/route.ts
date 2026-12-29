/**
 * Pure URL / deep-link helpers shared by routing, <RefLink> and tests.
 * No React or DOM APIs so they can run under `tsx --test`.
 */

export type RouteParams = Record<string, string | number | boolean | null | undefined>;

export function parseRouteSearch(search: string): URLSearchParams {
  const raw = (search || '').trim();
  if (!raw) return new URLSearchParams();
  return new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
}

export function getRouteParam(search: string, key: string): string {
  return parseRouteSearch(search).get(key) ?? '';
}

/**
 * Resolves the capture target (window id / "screen") to select when a device
 * becomes the active selection. A deep link such as
 * `/devices?device=<id>&window=<wid>` keeps its requested window as long as the
 * URL still points at the same device; otherwise it falls back (default: "screen").
 */
export function resolveDeepLinkedWindow(search: string, deviceId: string, fallback = 'screen'): string {
  const qs = parseRouteSearch(search);
  const linkedDevice = qs.get('device') ?? '';
  const linkedWindow = qs.get('window') ?? '';
  if (deviceId && linkedWindow && linkedDevice === deviceId) return linkedWindow;
  return fallback;
}

/** Builds `path?a=1&b=2` omitting empty/undefined/null params. */
export function buildRouteUrl(path: string, params?: RouteParams): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  const q = qs.toString();
  return q ? `${path}?${q}` : path;
}

/**
 * Legacy `/screen-logs` entry redirected into the unified audit log (#8).
 * `/screen-logs` → `/audit?kind=op`; a `?log=` / `?device=` / `?actor=` deep link is preserved.
 */
export function screenLogsRedirectTarget(search: string): string {
  const qs = parseRouteSearch(search);
  const params: RouteParams = { kind: 'op' };
  const log = (qs.get('log') ?? '').trim();
  if (log) params.log = log;
  const device = (qs.get('device') ?? '').trim();
  if (device) params.device = device;
  const actor = (qs.get('actor') ?? '').trim();
  if (actor) params.actor = actor;
  const job = (qs.get('job') ?? '').trim();
  if (job) params.job = job;
  return buildRouteUrl('/audit', params);
}

/**
 * Updates some query params of a path, preserving the rest of the current query.
 * Passing `undefined`, `null` or `''` removes the key.
 */
export function withRouteParams(path: string, currentSearch: string, updates: RouteParams): string {
  const qs = parseRouteSearch(currentSearch);
  for (const [k, v] of Object.entries(updates)) {
    if (v === undefined || v === null || v === '') qs.delete(k);
    else qs.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  const q = qs.toString();
  return q ? `${path}?${q}` : path;
}

export type CanonicalRefType =
  | 'mail'
  | 'call'
  | 'board_thread'
  | 'board_post'
  | 'file'
  | 'approval'
  | 'job'
  | 'device'
  | 'principal'
  | 'screen_log'
  | 'stop'
  | 'ai_task'
  | 'client'
  | 'audit'
  | 'other';

const REF_TYPE_ALIASES: Record<string, CanonicalRefType> = {
  mail: 'mail',
  email: 'mail',
  call: 'call',
  calls: 'call',
  board: 'board_thread',
  board_thread: 'board_thread',
  thread: 'board_thread',
  board_post: 'board_post',
  post: 'board_post',
  file: 'file',
  files: 'file',
  shared_file: 'file',
  approval: 'approval',
  approvals: 'approval',
  job: 'job',
  jobs: 'job',
  command: 'job',
  device: 'device',
  devices: 'device',
  pc: 'device',
  principal: 'principal',
  principals: 'principal',
  actor: 'principal',
  user: 'principal',
  screen_log: 'screen_log',
  screenlog: 'screen_log',
  screenshot: 'screen_log',
  input: 'screen_log',
  stop: 'stop',
  stops: 'stop',
  ai_task: 'ai_task',
  aitask: 'ai_task',
  ai: 'ai_task',
  client: 'client',
  audit: 'audit',
};

export function canonicalRefType(type?: string | null): CanonicalRefType {
  const t = (type ?? '').trim().toLowerCase();
  if (!t) return 'other';
  return REF_TYPE_ALIASES[t] ?? 'other';
}

export const REF_TYPE_LABELS: Record<CanonicalRefType, string> = {
  mail: 'メール',
  call: '呼び出し',
  board_thread: '掲示板',
  board_post: '掲示板',
  file: 'ファイル',
  approval: '承認',
  job: 'ジョブ',
  device: 'PC',
  principal: '主体',
  screen_log: '画面操作',
  stop: '緊急停止',
  ai_task: 'AIタスク',
  client: 'クライアント',
  audit: '監査',
  other: '参照',
};

export function refTypeLabel(type?: string | null): string {
  return REF_TYPE_LABELS[canonicalRefType(type)];
}

/**
 * Deep link route for a referenced object. Returns null when the type/id cannot be linked.
 *   mail        -> /comms?tab=mail&mail=<id>
 *   call        -> /comms?tab=calls&call=<id>
 *   board_thread-> /comms?tab=board&thread=<id>
 *   board_post  -> /comms?tab=board&post=<id>[&thread=<threadId>]
 *   file        -> /files?file=<id>
 *   approval    -> /approvals?approval=<id>
 *   activity    -> /activity?activity=<id>
 *   screen_log  -> /screen-logs?log=<id>
 *   device      -> /devices?device=<id>[&window=<wid>][&job=<jid>]
 *   job         -> /devices?job=<id>[&device=<dev>]
 *   principal   -> /principals?principal=<id>
 *   audit       -> /audit?seq=<n>
 *   ai_task     -> /ai?task=<id>
 *   stop        -> /stops?stop=<id>
 *   client      -> /clients?client=<id>
 */
export function refRoute(
  type: string | null | undefined,
  id: string | null | undefined,
  extra?: { deviceId?: string; windowId?: string; threadId?: string },
): string | null {
  const cleanId = (id ?? '').trim();
  if (!cleanId) return null;
  switch (canonicalRefType(type)) {
    case 'mail':
      return buildRouteUrl('/comms', { tab: 'mail', mail: cleanId });
    case 'call':
      return buildRouteUrl('/comms', { tab: 'calls', call: cleanId });
    case 'board_thread':
      return buildRouteUrl('/comms', { tab: 'board', thread: cleanId });
    case 'board_post':
      return buildRouteUrl('/comms', { tab: 'board', thread: extra?.threadId, post: cleanId });
    case 'file':
      return buildRouteUrl('/files', { file: cleanId });
    case 'approval':
      return buildRouteUrl('/approvals', { approval: cleanId });
    case 'job':
      return buildRouteUrl('/devices', { device: extra?.deviceId, job: cleanId });
    case 'device':
      return buildRouteUrl('/devices', { device: cleanId, window: extra?.windowId });
    case 'principal':
      return buildRouteUrl('/principals', { principal: cleanId });
    case 'screen_log':
      return buildRouteUrl('/audit', { kind: 'op', log: cleanId });
    case 'stop':
      return buildRouteUrl('/stops', { stop: cleanId });
    case 'ai_task':
      return buildRouteUrl('/ai', { task: cleanId });
    case 'client':
      return buildRouteUrl('/clients', { client: cleanId });
    case 'audit':
      return /^\d+$/.test(cleanId) ? buildRouteUrl('/audit', { seq: cleanId }) : '/audit';
    case 'other':
    default:
      // activity ids are opaque `act_...` strings
      if (cleanId.startsWith('act_')) return buildRouteUrl('/activity', { activity: cleanId });
      return null;
  }
}

export function activityRoute(id?: string | null): string | null {
  const clean = (id ?? '').trim();
  return clean ? buildRouteUrl('/activity', { activity: clean }) : null;
}

/**
 * Parses legacy `type:id` detail references written by older Hubs / clients
 * (e.g. `mail:abc123`, `approval:x`, `file:y`, `board:z`).
 */
export function parseDetailRef(raw?: string | null): { type: CanonicalRefType; id: string } | null {
  const text = (raw ?? '').trim();
  if (!text) return null;
  const idx = text.indexOf(':');
  if (idx > 0) {
    const left = text.slice(0, idx);
    const right = text.slice(idx + 1).trim();
    const canon = canonicalRefType(left);
    if (right && canon !== 'other') {
      // `board:<threadId>` / `board:<threadId>#<postId>`
      if (canon === 'board_thread' && right.includes('#')) {
        const [threadId, postId] = right.split('#');
        return { type: 'board_post', id: postId || threadId };
      }
      if (right.startsWith('act_')) return { type: 'other', id: right };
      return { type: canon, id: right };
    }
  }
  if (text.startsWith('act_')) return { type: 'other', id: text };
  return null;
}
