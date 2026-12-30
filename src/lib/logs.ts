/**
 * Pure helpers for the unified audit log (#8, GET /api/admin/logs from mcphub v0.2.2 #25).
 *
 * The Hub merges `audit` rows and `screen_logs` (PC 操作・コマンド実行) rows into one common shape:
 *   { id, seq, at, source: 'audit'|'op', kind, summary, actor_id/name/kind, device_id/name,
 *     window_id/window_title/window_label, ref, allowed, read, detail: {...}, image: {...}|null,
 *     action, target, has_image, job_id, app, cursor }
 * and filters server-side by kind/result/actor/q/include_read/limit/before.
 *
 * This module also supplies a graceful fallback for older Hubs that do not expose
 * `/api/admin/logs` yet: legacy `/api/admin/audit` + `/api/admin/screen/logs` rows are mapped
 * into the same unified shape and merged/sorted client-side.
 *
 * No React or DOM APIs so it runs under `tsx --test`.
 */

import type {
  AuditEntry,
  Cursor,
  ScreenLogItem,
  UnifiedLogDetail,
  UnifiedLogImage,
  UnifiedLogItem,
  UnifiedLogKind,
  UnifiedLogListResponse,
  UnifiedLogRef,
} from '../types/mcphub';
import { describeAuditAction, formatInputActionSummary, formatWindowLabel, isAuditNoise } from './rules';

/* ------------------------------------------------------------------ */
/* Kind vocabulary & filter groups                                     */
/* ------------------------------------------------------------------ */

export type LogKindGroupValue = 'all' | 'op' | 'command' | 'comm' | 'file' | 'approval_stop' | 'security' | 'admin';

export interface LogKindGroup {
  value: LogKindGroupValue;
  label: string;
  /** Hub `kind=` values requested for this group (merged client-side when > 1). */
  kinds: UnifiedLogKind[];
}

/** Filter options required by #8: 種別（すべて / PC操作 / コマンド / メール・掲示板 / ファイル / 承認・停止 / セキュリティ / 管理・設定）.
 * mcphub v0.2.3 #67 removed the `call` kind from the Hub's log kind vocabulary. */
export const LOG_KIND_GROUPS: readonly LogKindGroup[] = [
  { value: 'all', label: 'すべて', kinds: ['all'] },
  { value: 'op', label: 'PC操作', kinds: ['op'] },
  { value: 'command', label: 'コマンド', kinds: ['command'] },
  { value: 'comm', label: 'メール・掲示板', kinds: ['mail', 'board'] },
  { value: 'file', label: 'ファイル', kinds: ['file'] },
  { value: 'approval_stop', label: '承認・停止', kinds: ['approval', 'stop'] },
  { value: 'security', label: 'セキュリティ', kinds: ['security'] },
  { value: 'admin', label: '管理・設定', kinds: ['admin'] },
] as const;

const LEGACY_KIND_ALIASES: Record<string, LogKindGroupValue> = {
  all: 'all',
  op: 'op',
  command: 'command',
  mail: 'comm',
  call: 'comm', // legacy `?kind=call` URL from Hub <= v0.2.2
  board: 'comm',
  comm: 'comm',
  file: 'file',
  approval: 'approval_stop',
  stop: 'approval_stop',
  approval_stop: 'approval_stop',
  security: 'security',
  admin: 'admin',
};

/** Resolves a `?kind=` URL value (group value or raw Hub kind) to a filter group. */
export function resolveLogKindGroup(value?: string | null): LogKindGroup {
  const v = (value ?? '').trim().toLowerCase();
  const groupValue = LEGACY_KIND_ALIASES[v] ?? 'all';
  return LOG_KIND_GROUPS.find((g) => g.value === groupValue) ?? LOG_KIND_GROUPS[0];
}

/** Maps a row's Hub kind to the filter group it belongs to. */
export function logKindGroupForKind(kind?: string | null): LogKindGroupValue {
  const k = (kind ?? '').trim().toLowerCase();
  return LEGACY_KIND_ALIASES[k] ?? 'admin';
}

export function logKindMatchesGroup(kind: string | null | undefined, groupValue: LogKindGroupValue): boolean {
  if (groupValue === 'all') return true;
  return logKindGroupForKind(kind) === groupValue;
}

export const LOG_KIND_LABELS: Record<string, string> = {
  op: 'PC操作',
  command: 'コマンド',
  mail: 'メール',
  board: '掲示板',
  file: 'ファイル',
  approval: '承認',
  stop: '停止',
  security: 'セキュリティ',
  admin: '管理',
};

export function logKindLabel(kind?: string | null): string {
  const k = (kind ?? '').trim().toLowerCase();
  return LOG_KIND_LABELS[k] ?? (k || 'その他');
}

export type LogKindTone = 'slate' | 'blue' | 'violet' | 'emerald' | 'amber' | 'red' | 'cyan';

export function logKindTone(kind?: string | null): LogKindTone {
  switch ((kind ?? '').trim().toLowerCase()) {
    case 'op':
      return 'blue';
    case 'command':
      return 'violet';
    case 'file':
      return 'cyan';
    case 'approval':
    case 'stop':
      return 'amber';
    case 'security':
      return 'red';
    case 'mail':
    case 'board':
      return 'emerald';
    default:
      return 'slate';
  }
}

/** Mirrors Hub internal/hub/logs.go auditLogKind() for the audit action vocabulary. */
export function auditActionKind(action?: string | null): UnifiedLogKind {
  const a = (action ?? '').trim();
  if (a === 'job.command') return 'command';
  if (a.startsWith('mail.')) return 'mail';
  if (a.startsWith('board.')) return 'board';
  if (a.startsWith('file.')) return 'file';
  if (a.startsWith('approval.')) return 'approval';
  if (a.startsWith('stop.')) return 'stop';
  if (
    a.startsWith('auth.') ||
    a.startsWith('oauth.') ||
    a.startsWith('pairing.') ||
    a.startsWith('token.') ||
    a.startsWith('client.') ||
    a.startsWith('grants.') ||
    a.startsWith('principal.') ||
    a.startsWith('sign.') ||
    a.startsWith('mcp.')
  ) {
    return 'security';
  }
  if (a.startsWith('job.') || a.startsWith('screenshot.')) return 'op';
  // Sandbox uses legacy short action names (`cmd.run`, `cmd.admin`, `screen.capture`, `input.control`, `window.*`).
  if (a === 'cmd.run' || a === 'cmd.admin') return 'command';
  if (a === 'screen.capture' || a === 'input.control' || a.startsWith('window.') || a === 'clipboard.get' || a === 'clipboard.set') {
    return 'op';
  }
  return 'admin';
}

/** `kind=` values that must be requested for a screen-log action (mirrors Hub op 側). */
export function screenLogKind(action?: string | null): 'command' | 'op' {
  return (action ?? '').trim() === 'command' ? 'command' : 'op';
}

/* ------------------------------------------------------------------ */
/* Cursor helpers (Hub composite cursor: lcur_ + base64url(sec:source:seq)) */
/* ------------------------------------------------------------------ */

function base64UrlEncode(text: string): string {
  if (typeof btoa === 'function') {
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  // Node without btoa (older runtimes)
  const buf = (globalThis as unknown as { Buffer?: { from(s: string, e: string): { toString(e: string): string } } }).Buffer;
  if (buf) return buf.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return '';
}

export function encodeLogCursor(atSec: number, source: string, seq: number): string {
  return `lcur_${base64UrlEncode(`${atSec}:${source}:${seq}`)}`;
}

export interface DecodedLogCursor {
  atSec: number;
  source: 'audit' | 'op';
  seq: number;
}

/** Decodes a Hub composite cursor (`lcur_` + base64url(`sec:source:seq`)). */
export function decodeLogCursor(raw?: Cursor | null): DecodedLogCursor | null {
  const text = String(raw ?? '').trim();
  if (!text.startsWith('lcur_')) return null;
  const enc = text.slice('lcur_'.length);
  try {
    let b64 = enc.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    let decoded: string;
    if (typeof atob === 'function') {
      decoded = atob(b64);
    } else {
      const buf = (globalThis as unknown as { Buffer?: { from(s: string, e: string): { toString(e: string): string } } }).Buffer;
      decoded = buf ? buf.from(b64, 'base64').toString('utf8') : '';
    }
    const parts = decoded.split(':');
    if (parts.length !== 3 || (parts[1] !== 'audit' && parts[1] !== 'op')) return null;
    const atSec = Number(parts[0]);
    const seq = Number(parts[2]);
    if (!Number.isFinite(atSec) || !Number.isFinite(seq) || atSec < 0 || seq < 0) return null;
    return { atSec, source: parts[1], seq };
  } catch {
    return null;
  }
}

/** True when `item` sorts strictly older than the composite cursor (Hub: at DESC, audit before op, seq DESC). */
export function isLogItemBeforeCursor(item: UnifiedLogItem, cur: DecodedLogCursor): boolean {
  const atSec = Math.floor((Date.parse(item.at) || 0) / 1000);
  if (atSec !== cur.atSec) return atSec < cur.atSec;
  const itemRank = sourceRank(item.source);
  const curRank = sourceRank(cur.source);
  if (itemRank !== curRank) return itemRank < curRank;
  return (item.seq || 0) < cur.seq;
}

function compositeCursor(raw: unknown, at: string, source: string, seq: number): Cursor | undefined {
  if (typeof raw === 'string' && raw.startsWith('lcur_')) return raw;
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return undefined;
  return encodeLogCursor(Math.floor(ms / 1000), source === 'audit' ? 'audit' : 'op', seq || 0);
}

/** Returns the composite cursor of a row (uses the Hub `cursor` when present). */
export function logItemCursor(item: UnifiedLogItem): string | undefined {
  if (item.cursor !== undefined && item.cursor !== null && String(item.cursor) !== '') return String(item.cursor);
  const ms = Date.parse(item.at);
  if (!Number.isFinite(ms) || typeof item.seq !== 'number') return undefined;
  const source = item.source === 'audit' ? 'audit' : 'op';
  return encodeLogCursor(Math.floor(ms / 1000), source, item.seq);
}

/* ------------------------------------------------------------------ */
/* Normalization                                                       */
/* ------------------------------------------------------------------ */

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

export function normalizeUnifiedLogRef(raw: unknown): UnifiedLogRef | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = str(rec.id).trim();
  if (!id) return null;
  const ref: UnifiedLogRef = {
    type: str(rec.type),
    id,
  };
  if (typeof rec.exists === 'boolean') ref.exists = rec.exists;
  if (str(rec.label)) ref.label = str(rec.label);
  if (str(rec.sub)) ref.sub = str(rec.sub);
  if (str(rec.route)) ref.route = str(rec.route);
  return ref;
}

function normalizeImage(raw: unknown): UnifiedLogImage | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const url = str(rec.url);
  if (!url) return null;
  const img: UnifiedLogImage = { url };
  if (str(rec.mime)) img.mime = str(rec.mime);
  if (typeof rec.width === 'number') img.width = rec.width;
  if (typeof rec.height === 'number') img.height = rec.height;
  return img;
}

function normalizeDetail(raw: unknown): UnifiedLogDetail | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const out: UnifiedLogDetail = { ...(rec as UnifiedLogDetail) };
  for (const key of ['text', 'action', 'target', 'command', 'cwd', 'job_id', 'job_state', 'payload_summary', 'app', 'capture_id'] as const) {
    if (out[key] !== undefined && typeof out[key] !== 'string') out[key] = str(out[key]);
  }
  if (out.elevated !== undefined && typeof out.elevated !== 'boolean') {
    out.elevated = out.elevated === 'true' || out.elevated === 1;
  }
  if (out.exit_code !== undefined) {
    const n = Number(out.exit_code);
    if (Number.isFinite(n)) out.exit_code = n;
    else delete out.exit_code;
  }
  return out;
}

function windowLabelOf(item: Pick<UnifiedLogItem, 'window_id' | 'window_title' | 'app' | 'window_label'>): string {
  if (item.window_label) return item.window_label;
  return formatWindowLabel(item.window_id ?? '', item.window_title ?? '', item.app ?? '');
}

function summaryOf(item: UnifiedLogItem): string {
  if (item.summary) return item.summary;
  const d = item.detail ?? {};
  if (item.source === 'audit') {
    return describeAuditAction(item.action || d.action);
  }
  if (item.action === 'screenshot') {
    const label = windowLabelOf(item);
    return label ? `画面撮影 (${label})` : '画面撮影';
  }
  if (d.payload_summary) return d.payload_summary;
  const inputSummary = formatInputActionSummary(d.action_detail);
  if (inputSummary) return inputSummary;
  if (d.command) return d.command;
  return item.action || logKindLabel(item.kind);
}

/** Tolerantly normalizes one raw /api/admin/logs row into a complete UnifiedLogItem. */
export function normalizeUnifiedLogItem(raw: unknown): UnifiedLogItem {
  const rec = asRecord(raw) ?? {};
  const source = str(rec.source) === 'audit' ? 'audit' : 'op';
  const seq = typeof rec.seq === 'number' ? rec.seq : Number(rec.seq) || 0;
  const action = str(rec.action);
  const kindRaw = str(rec.kind).trim().toLowerCase();
  const detailObj = normalizeDetail(rec.detail);
  const item: UnifiedLogItem = {
    id: str(rec.id) || (source === 'audit' ? `audit:${seq}` : `${seq}`),
    seq,
    at: str(rec.at),
    source,
    kind: kindRaw || (source === 'audit' ? auditActionKind(action) : screenLogKind(action)),
    summary: str(rec.summary),
    actor_id: str(rec.actor_id),
    actor_name: str(rec.actor_name) || undefined,
    actor_kind: str(rec.actor_kind) || undefined,
    device_id: str(rec.device_id) || undefined,
    device_name: str(rec.device_name) || undefined,
    window_id: str(rec.window_id) || undefined,
    window_title: str(rec.window_title) || undefined,
    window_label: str(rec.window_label) || undefined,
    ref: normalizeUnifiedLogRef(rec.ref),
    allowed: typeof rec.allowed === 'boolean' ? rec.allowed : true,
    read: typeof rec.read === 'boolean' ? rec.read : undefined,
    detail: detailObj,
    image: normalizeImage(rec.image),
    action: action || undefined,
    target: str(rec.target) || undefined,
    job_id: str(rec.job_id) || detailObj?.job_id || undefined,
    app: str(rec.app) || undefined,
  };
  const hasImageRaw = rec.has_image;
  item.has_image = Boolean(item.image) || hasImageRaw === true || hasImageRaw === 'true';
  if (item.has_image && !item.image) {
    item.image = { url: `/api/admin/screen/logs/${encodeURIComponent(item.id)}/image` };
  }
  if (item.source === 'audit' && item.read === undefined) item.read = isAuditNoise({ action: item.action, read: undefined });
  item.summary = summaryOf(item);
  item.window_label = windowLabelOf(item) || undefined;
  item.cursor = compositeCursor(rec.cursor, item.at, item.source, item.seq);
  return item;
}

/** Builds a unified row from a legacy `/api/admin/audit` entry (fallback + live SSE `audit` event). */
export function unifiedLogFromAudit(row: AuditEntry): UnifiedLogItem {
  const kind = auditActionKind(row.action);
  const detailText = (row.detail ?? '').trim();
  const label = describeAuditAction(row.action);
  let summary = label;
  if (detailText && !detailText.startsWith('{') && !detailText.startsWith('[')) {
    const oneLine = detailText.replace(/\s+/g, ' ').trim();
    summary += ` — ${oneLine.length > 100 ? `${oneLine.slice(0, 100)}…` : oneLine}`;
  }
  if (!row.allowed) summary += '（拒否）';
  const detail: UnifiedLogDetail = { text: row.detail ?? '', action: row.action };
  if (row.target) detail.target = row.target;
  const ref: UnifiedLogRef | null = row.target
    ? {
        type: row.target_type ?? '',
        id: row.target,
        ...(row.target_label ? { label: row.target_label } : {}),
      }
    : null;
  return {
    id: `audit:${row.seq}`,
    seq: row.seq,
    at: row.at,
    source: 'audit',
    kind,
    summary,
    actor_id: row.actor_id,
    actor_name: row.actor_name,
    actor_kind: row.actor_kind,
    device_id: row.target_type === 'device' ? row.target : undefined,
    ref,
    allowed: row.allowed,
    read: typeof row.read === 'boolean' ? row.read : isAuditNoise(row),
    detail,
    image: null,
    has_image: false,
    action: row.action,
    target: row.target || undefined,
    cursor: encodeLogCursor(Math.floor((Date.parse(row.at) || 0) / 1000), 'audit', row.seq),
  };
}

/** Plain Japanese label for a screen log action (ported from ScreenLogsView). */
export function describeScreenAction(action?: string | null): string {
  switch (action) {
    case 'screenshot':
      return 'スクリーンショット撮影';
    case 'click':
      return 'クリック';
    case 'batch':
      return '複数入力（まとめて送信）';
    case 'input':
      return '画面入力';
    case 'keys':
      return 'キー送信';
    case 'paste':
      return '貼り付け';
    case 'type_keys':
    case 'type_text':
    case 'text':
      return '文字入力';
    case 'drag':
      return 'ドラッグ';
    case 'scroll':
      return 'スクロール';
    case 'key_press':
      return 'キー入力';
    case 'command':
      return 'コマンド実行';
    default:
      return (action || '').trim() || '画面操作';
  }
}

/** Builds a unified row from a legacy `/api/admin/screen/logs` item (fallback + live SSE `screen_log` event). */
export function unifiedLogFromScreenLog(row: ScreenLogItem): UnifiedLogItem {
  const kind = screenLogKind(row.action);
  const detail: UnifiedLogDetail = {};
  if (row.payload_summary) detail.payload_summary = row.payload_summary;
  if (row.action_detail !== undefined && row.action_detail !== null) detail.action_detail = row.action_detail;
  if (row.command) detail.command = row.command;
  if (row.app) detail.app = row.app;
  if (row.capture_id) detail.capture_id = row.capture_id;
  const jobId = (row as ScreenLogItem & { job_id?: string }).job_id;
  if (jobId) detail.job_id = jobId;
  // Legacy screen_logs command rows keep command/cwd/elevated inside action_detail;
  // lift them to the Hub's unified detail shape (detail.command / cwd / elevated).
  if (row.action === 'command') {
    const ad = asRecord(row.action_detail);
    if (ad) {
      if (!detail.command && str(ad.command)) detail.command = str(ad.command);
      if (!detail.cwd && str(ad.cwd)) detail.cwd = str(ad.cwd);
      if (detail.elevated === undefined && typeof ad.elevated === 'boolean') detail.elevated = ad.elevated;
      if (detail.exit_code === undefined && typeof ad.exit_code === 'number') detail.exit_code = ad.exit_code;
      if (detail.elevated === undefined) detail.elevated = false;
    }
  }
  const inputSummary = formatInputActionSummary(row.action_detail);
  const cmdText = (row.command ?? detail.command ?? '').trim();
  const summary =
    (row.payload_summary ?? '').trim() ||
    (row.action === 'command' ? cmdText || inputSummary : inputSummary || cmdText) ||
    (row.action === 'screenshot'
      ? `画面撮影${row.window_id ? ` (${formatWindowLabel(row.window_id, row.window_title, row.app)})` : ''}`
      : describeScreenAction(row.action));
  const hasImage = Boolean(row.has_image);
  const image: UnifiedLogImage | null = hasImage
    ? {
        url: row.image_url || `/api/admin/screen/logs/${encodeURIComponent(row.id)}/image`,
        mime: row.mime,
        width: row.width,
        height: row.height,
      }
    : null;
  const item: UnifiedLogItem = {
    id: row.id,
    seq: row.seq,
    at: row.at,
    source: 'op',
    kind,
    summary,
    actor_id: row.actor_id,
    actor_name: row.actor_name,
    actor_kind: row.actor_kind,
    device_id: row.device_id,
    device_name: row.device_name,
    window_id: row.window_id,
    window_title: row.window_title,
    app: row.app,
    ref: null,
    allowed: true,
    read: false,
    detail,
    image,
    action: row.action,
    target: undefined,
    has_image: hasImage,
  };
  item.window_label = windowLabelOf(item) || undefined;
  if (jobId) item.job_id = jobId;
  item.summary = summaryOf(item);
  item.cursor = compositeCursor(row.cursor, row.at, 'op', row.seq);
  return item;
}

/**
 * Maps a live SSE `job` event payload into a unified row (live prepend, #8).
 * Dedupe is by id (`job:<id>`), and callers also skip rows whose `job_id`/`target` already exists.
 */
export function unifiedLogFromJobEvent(raw: unknown): UnifiedLogItem | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const id = str(rec.id) || str(rec.job_id);
  if (!id) return null;
  const jobKind = str(rec.kind) || str(rec.type);
  const state = str(rec.state);
  const command = str(rec.command) || str((asRecord(rec.detail) ?? {}).command);
  const payloadSummary = str(rec.payload_summary);
  const actionDetail = rec.action_detail;
  const kind: UnifiedLogKind = jobKind === 'command' || command ? 'command' : 'op';
  const at = str(rec.at) || str(rec.updated_at) || str(rec.created_at) || new Date().toISOString();
  const detail: UnifiedLogDetail = {};
  if (command) detail.command = command;
  const cwd = str(rec.cwd);
  if (cwd) detail.cwd = cwd;
  if (typeof rec.elevated === 'boolean') detail.elevated = rec.elevated;
  if (typeof rec.exit_code === 'number') detail.exit_code = rec.exit_code;
  if (state) detail.job_state = state;
  detail.job_id = id;
  if (payloadSummary) detail.payload_summary = payloadSummary;
  if (actionDetail !== undefined && actionDetail !== null) detail.action_detail = actionDetail;
  const app = str(rec.app);
  if (app) detail.app = app;
  const windowId = str(rec.window_id);
  const windowTitle = str(rec.window_title);
  const summary =
    command || payloadSummary || formatInputActionSummary(actionDetail) || (state ? `ジョブ ${state}` : 'ジョブ');
  const item: UnifiedLogItem = {
    id: `job:${id}`,
    seq: typeof rec.seq === 'number' ? rec.seq : 0,
    at,
    source: 'op',
    kind,
    summary,
    actor_id: str(rec.requester_id) || str(rec.actor_id) || undefined,
    actor_name: str(rec.requester_name) || undefined,
    device_id: str(rec.device_id) || undefined,
    device_name: str(rec.device_name) || undefined,
    window_id: windowId || undefined,
    window_title: windowTitle || undefined,
    app: app || undefined,
    ref: { type: 'job', id, ...(command ? { label: command } : {}) },
    allowed: true,
    read: false,
    detail,
    image: null,
    action: 'job',
    target: id,
    has_image: false,
    job_id: id,
  };
  item.window_label = windowLabelOf(item) || undefined;
  return item;
}

/* ------------------------------------------------------------------ */
/* Ordering, merge & live upsert                                       */
/* ------------------------------------------------------------------ */

function sourceRank(source: string): number {
  return source === 'audit' ? 1 : 0;
}

/** Hub order: at DESC, then audit before op at equal time, then seq DESC. */
export function compareLogItems(a: UnifiedLogItem, b: UnifiedLogItem): number {
  const ta = Date.parse(a.at) || 0;
  const tb = Date.parse(b.at) || 0;
  if (ta !== tb) return tb - ta;
  const ra = sourceRank(a.source);
  const rb = sourceRank(b.source);
  if (ra !== rb) return rb - ra;
  return (b.seq || 0) - (a.seq || 0);
}

/** Merges several lists of rows into a single sorted list without duplicate ids. */
export function mergeLogItems(...lists: readonly (readonly UnifiedLogItem[])[]): UnifiedLogItem[] {
  const seen = new Set<string>();
  const out: UnifiedLogItem[] = [];
  for (const list of lists) {
    for (const item of list) {
      if (!item || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }
  return out.sort(compareLogItems);
}

/** Live prepend with id dedupe (#8: event audit / screen_log / job で先頭挿入（重複は id 判定）). */
export function upsertLiveLogItem(items: UnifiedLogItem[], incoming: UnifiedLogItem, limit = 500): UnifiedLogItem[] {
  if (items.some((x) => x.id === incoming.id)) return items;
  // A job event must not duplicate an audit/screen_log row that already references the same job.
  if (incoming.id.startsWith('job:') && incoming.job_id) {
    const jid = incoming.job_id;
    if (items.some((x) => x.job_id === jid || (x.ref?.type === 'job' && x.ref.id === jid) || x.target === jid)) {
      return items;
    }
  }
  return [incoming, ...items].sort(compareLogItems).slice(0, limit);
}

/* ------------------------------------------------------------------ */
/* Server query & response merge                                       */
/* ------------------------------------------------------------------ */

export interface LogsQueryInput {
  kindGroup: LogKindGroupValue;
  result: 'all' | 'allowed' | 'denied';
  actor: string;
  q: string;
  hideNoise: boolean;
  limit: number;
  before?: Cursor;
}

export interface LogsApiQuery {
  kind: UnifiedLogKind;
  result?: 'ok' | 'fail';
  actor?: string;
  q?: string;
  limit: number;
  before?: Cursor;
  include_read?: boolean;
}

/** Builds the GET /api/admin/logs query for one kind value of the selected group. */
export function buildLogsApiQuery(input: LogsQueryInput, kind: UnifiedLogKind): LogsApiQuery {
  const out: LogsApiQuery = {
    kind,
    limit: input.limit,
  };
  if (input.result === 'allowed') out.result = 'ok';
  else if (input.result === 'denied') out.result = 'fail';
  const actor = input.actor.trim();
  if (actor) out.actor = actor;
  const q = input.q.trim();
  if (q) out.q = q;
  if (input.before !== undefined && input.before !== null && input.before !== '') out.before = input.before;
  if (input.hideNoise) out.include_read = false;
  return out;
}

/** All `kind=` API calls needed for the selected group (multi-kind groups are merged client-side). */
export function logsKindsForGroup(groupValue: LogKindGroupValue): UnifiedLogKind[] {
  return [...(resolveLogKindGroup(groupValue).kinds)];
}

/** Merges one or more /api/admin/logs responses into a single page (paging cursor = last row). */
export function mergeLogResponses(responses: UnifiedLogListResponse[], limit: number): { items: UnifiedLogItem[]; hasMore: boolean; nextBefore?: Cursor } {
  const items: UnifiedLogItem[] = [];
  let hasMore = false;
  for (const res of responses) {
    for (const raw of res.items ?? []) items.push(normalizeUnifiedLogItem(raw));
    if (res.has_more) hasMore = true;
  }
  const merged = mergeLogItems(items);
  const page = merged.slice(0, Math.max(1, limit));
  if (merged.length > page.length) hasMore = true;
  const last = page[page.length - 1];
  const nextBefore = last ? (logItemCursor(last) ?? undefined) : undefined;
  return { items: page, hasMore, nextBefore };
}

/* ------------------------------------------------------------------ */
/* Client-side filters (period filter + SSE match + fallback filtering) */
/* ------------------------------------------------------------------ */

export interface LogFilters {
  kindGroup: LogKindGroupValue;
  result: 'all' | 'allowed' | 'denied';
  /** Principal id or name ('' = all). */
  actor: string;
  /** Device id ('' = all). */
  deviceId: string;
  q: string;
  /** Local date (YYYY-MM-DD) bound, inclusive. Empty = unbounded. */
  from: string;
  to: string;
  /** Hide read-only viewing noise (read=true). Default ON. */
  hideNoise: boolean;
}

export function defaultLogFilters(overrides?: Partial<LogFilters>): LogFilters {
  return {
    kindGroup: 'all',
    result: 'all',
    actor: '',
    deviceId: '',
    q: '',
    from: '',
    to: '',
    hideNoise: true,
    ...overrides,
  };
}

export function isLogNoise(item: UnifiedLogItem): boolean {
  if (typeof item.read === 'boolean') return item.read;
  return item.source === 'audit' && isAuditNoise({ action: item.action, read: undefined });
}

/** Concatenated lowercase text searched by the client-side `q` filter. */
export function logSearchText(item: UnifiedLogItem): string {
  const d = item.detail ?? {};
  return [
    item.summary,
    item.action,
    item.target,
    item.actor_id,
    item.actor_name,
    item.actor_kind,
    item.device_id,
    item.device_name,
    item.window_id,
    item.window_title,
    item.window_label,
    item.app,
    item.kind,
    item.ref?.id,
    item.ref?.label,
    item.ref?.type,
    d.text,
    d.command,
    d.cwd,
    d.payload_summary,
    d.job_id,
  ]
    .filter((v) => typeof v === 'string' && v)
    .join('\n')
    .toLowerCase();
}

function localDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Local period (date) filter applied client-side on server-filtered rows (from/to are YYYY-MM-DD, inclusive). */
export function filterLogsByPeriod(items: readonly UnifiedLogItem[], from: string, to: string): UnifiedLogItem[] {
  const f = from.trim();
  const t = to.trim();
  if (!f && !t) return [...items];
  return items.filter((item) => {
    const day = localDateKey(item.at);
    if (!day) return false;
    if (f && day < f) return false;
    if (t && day > t) return false;
    return true;
  });
}

/** Client-side filter used by the legacy fallback and for the local period (date) filter. */
export function filterLogItems(items: readonly UnifiedLogItem[], filters: LogFilters): UnifiedLogItem[] {
  const actor = filters.actor.trim().toLowerCase();
  const q = filters.q.trim().toLowerCase();
  const from = filters.from.trim();
  const to = filters.to.trim();
  return items.filter((item) => {
    if (!logKindMatchesGroup(item.kind, filters.kindGroup)) return false;
    if (filters.result === 'allowed' && item.allowed === false) return false;
    if (filters.result === 'denied' && item.allowed !== false) return false;
    if (actor) {
      const hay = `${item.actor_id ?? ''}\n${item.actor_name ?? ''}`.toLowerCase();
      if (!hay.split('\n').includes(actor) && !hay.includes(actor)) return false;
    }
    if (filters.deviceId && item.device_id !== filters.deviceId) return false;
    if (filters.hideNoise && isLogNoise(item)) return false;
    if (q && !logSearchText(item).includes(q)) return false;
    if (from || to) {
      const day = localDateKey(item.at);
      if (!day) return false;
      if (from && day < from) return false;
      if (to && day > to) return false;
    }
    return true;
  });
}

/* ------------------------------------------------------------------ */
/* Drawer model & detail formatting                                    */
/* ------------------------------------------------------------------ */

export interface LogDrawerModel {
  kindLabel: string;
  title: string;
  actorLabel: string;
  deviceLabel: string;
  windowLabel: string;
  command?: string;
  cwd?: string;
  elevated?: boolean;
  exitCode?: number;
  jobState?: string;
  jobId?: string;
  payloadSummary?: string;
  /** `actions[]` flattened into readable one-liners. */
  actionLines: string[];
  actionDetail?: unknown;
  auditText?: string;
  action?: string;
  target?: string;
  ref?: UnifiedLogRef | null;
  hasImage: boolean;
  imageMime?: string;
  imageWidth?: number;
  imageHeight?: number;
  denied: boolean;
  noise: boolean;
}

/** Flattens a structured window-input detail into one readable line per action (`actions[]` 整形). */
export function describeActionDetailLines(actionDetail: unknown): string[] {
  if (actionDetail === undefined || actionDetail === null) return [];
  if (Array.isArray(actionDetail)) {
    return actionDetail.flatMap((a) => describeActionDetailLines(a));
  }
  const rec = asRecord(actionDetail);
  if (!rec) return [String(actionDetail)];
  if (Array.isArray(rec.actions) && rec.actions.length > 0) {
    return rec.actions.map((a, i) => {
      const line = formatInputActionSummary(a) || formatInputActionSummary({ actions: [a] });
      return line ? `${i + 1}. ${line}` : `${i + 1}. ${JSON.stringify(a)}`;
    });
  }
  const single = formatInputActionSummary(rec);
  return single ? [single] : [];
}

export function buildLogDrawerModel(item: UnifiedLogItem): LogDrawerModel {
  const d = item.detail ?? {};
  const ref = item.ref ?? null;
  const jobId = item.job_id || d.job_id || (ref?.type === 'job' ? ref.id : undefined);
  const target = item.target || d.target || ref?.id || undefined;
  const actionLines = describeActionDetailLines(d.action_detail);
  // When the input is a single action, the summary line is already shown as payloadSummary; keep list for batch.
  const single = actionLines.length === 1 && !asRecord(d.action_detail)?.actions;
  const actorName = item.actor_name || item.actor_id || '';
  return {
    kindLabel: logKindLabel(item.kind),
    title: item.summary || describeAuditAction(item.action) || logKindLabel(item.kind),
    actorLabel: actorName,
    deviceLabel: item.device_name || item.device_id || '',
    windowLabel: windowLabelOf(item),
    command: (d.command ?? '').trim() || (item.action === 'command' && item.summary ? item.summary : undefined),
    cwd: d.cwd || undefined,
    elevated: typeof d.elevated === 'boolean' ? d.elevated : undefined,
    exitCode: typeof d.exit_code === 'number' ? d.exit_code : undefined,
    jobState: d.job_state || undefined,
    jobId: jobId || undefined,
    payloadSummary: d.payload_summary || undefined,
    actionLines: single ? [] : actionLines,
    actionDetail: single ? d.action_detail : undefined,
    auditText: item.source === 'audit' ? (d.text || undefined) : undefined,
    action: item.action || d.action || undefined,
    target: target || undefined,
    ref,
    hasImage: Boolean(item.has_image && item.image),
    imageMime: item.image?.mime,
    imageWidth: item.image?.width,
    imageHeight: item.image?.height,
    denied: item.allowed === false,
    noise: isLogNoise(item),
  };
}

/* ------------------------------------------------------------------ */
/* Deep links (?seq= / ?log= / ?job=)                                  */
/* ------------------------------------------------------------------ */

export interface LogFocus {
  seq?: number;
  logId?: string;
  jobId?: string;
}

export function parseLogFocus(search: string): LogFocus {
  const qs = new URLSearchParams((search || '').trim().replace(/^\?/, ''));
  const focus: LogFocus = {};
  const seq = Number(qs.get('seq') || '');
  if (Number.isFinite(seq) && seq > 0) focus.seq = seq;
  const log = (qs.get('log') || '').trim();
  if (log) focus.logId = log;
  const job = (qs.get('job') || '').trim();
  if (job) focus.jobId = job;
  return focus;
}

/** Finds the row a deep link points at (audit seq / screen-log id / job id). */
export function findLogByFocus(items: readonly UnifiedLogItem[], focus: LogFocus): UnifiedLogItem | undefined {
  if (focus.logId) {
    const hit = items.find((x) => x.id === focus.logId);
    if (hit) return hit;
  }
  if (focus.seq !== undefined) {
    const hit = items.find((x) => x.source === 'audit' && x.seq === focus.seq);
    if (hit) return hit;
  }
  if (focus.jobId) {
    const hit = items.find(
      (x) => x.job_id === focus.jobId || x.id === `job:${focus.jobId}` || (x.ref?.type === 'job' && x.ref.id === focus.jobId) || x.target === focus.jobId,
    );
    if (hit) return hit;
  }
  return undefined;
}

/** Query updates for the deep-link of a row (undefined values clear the other keys). */
export function focusToQuery(focus: LogFocus): { seq?: string; log?: string; job?: string } {
  const out: { seq?: string; log?: string; job?: string } = {};
  if (focus.seq) out.seq = String(focus.seq);
  if (focus.logId) out.log = focus.logId;
  if (focus.jobId) out.job = focus.jobId;
  return out;
}

/** Detail link for a row: screen log id, audit seq, or job id. */
export function focusForItem(item: UnifiedLogItem): LogFocus {
  if (item.source === 'audit' && typeof item.seq === 'number' && item.seq > 0) {
    return { seq: item.seq };
  }
  if (item.id && !item.id.startsWith('job:')) return { logId: item.id };
  if (item.job_id) return { jobId: item.job_id };
  return { logId: item.id };
}
