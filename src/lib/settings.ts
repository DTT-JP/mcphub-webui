import type { SettingBound } from '../types/mcphub';
import { LIVE_FPS_MAX } from './liveFps';

/** Japanese category labels for the Hub settings metadata (mcphub v0.2.2 #36). */
export const SETTING_CATEGORY_LABELS: Record<string, string> = {
  auth: '認証・セッション',
  oauth: 'OAuth・CIMD',
  ai: 'AI タスク',
  approval: '承認',
  board: '掲示板',
  device: 'PC・エージェント',
  files: '共有ファイル',
  list: '一覧・ページング',
  mail: 'メール',
  mcp: 'MCP 接続',
  rate_limit: 'レート制限',
  retention: '保持期間・掃除',
  screen: '画面・スクリーンショット',
  other: 'その他',
};

export const SETTING_CATEGORY_ORDER: readonly string[] = [
  'auth',
  'oauth',
  'mcp',
  'device',
  'screen',
  'files',
  'mail',
  'board',
  'approval',
  'ai',
  'rate_limit',
  'list',
  'retention',
  'other',
];

export function settingCategoryLabel(category?: string): string {
  if (!category) return SETTING_CATEGORY_LABELS.other;
  return SETTING_CATEGORY_LABELS[category] ?? category;
}

/** Category menu name from a setting key when the Hub did not send metadata (older Hubs / sandbox). */
export function inferSettingCategory(key: string): string {
  const k = key.toLowerCase();
  if (/(retention|cleanup|sweep|max_count)/.test(k)) return 'retention';
  if (/(oauth|cimd)/.test(k)) return 'oauth';
  if (/(rate_limit|per_min|per_sec|burst)/.test(k)) return 'rate_limit';
  if (/(challenge|session|reauth|token|pairing|bootstrap)/.test(k)) return 'auth';
  if (/(screen|screenshot|live_)/.test(k)) return 'screen';
  if (/(file|upload|transfer|shared)/.test(k)) return 'files';
  if (/(mail|recipient)/.test(k)) return 'mail';
  if (/(board|thread)/.test(k)) return 'board';
  if (/(approval)/.test(k)) return 'approval';
  if (/(ai_|gemini|model)/.test(k)) return 'ai';
  if (/(list_limit)/.test(k)) return 'list';
  if (/(agent|device|job|poll|heartbeat)/.test(k)) return 'device';
  if (/(mcp|listen)/.test(k)) return 'mcp';
  return 'other';
}

export function settingCategory(key: string, bound: SettingBound): string {
  return bound.category || inferSettingCategory(key);
}

export function settingTitle(key: string, bound: SettingBound): string {
  return bound.title || key;
}

export function isDeprecatedSetting(bound: SettingBound): boolean {
  return bound.deprecated === true;
}

/** Human readable rendering of a numeric setting (32212254720 bytes → 30 GiB, 86400 秒 → 24 時間). */
export function formatSettingHuman(value: number, unit?: string): string {
  if (!Number.isFinite(value)) return '';
  const u = (unit || '').trim();
  const abs = Math.abs(value);
  if (u === 'バイト' || /^bytes?$/i.test(u)) return `${formatIecBytes(value)} (${value.toLocaleString()} バイト)`;
  if (u === '秒') {
    if (abs >= 604800 && value % 86400 === 0) return `${(value / 86400).toLocaleString()} 日`;
    if (abs >= 3600 && value % 3600 === 0) return `${(value / 3600).toLocaleString()} 時間`;
    if (abs >= 3600) return `${trimNum(value / 3600)} 時間`;
    if (abs >= 60 && value % 60 === 0) return `${(value / 60).toLocaleString()} 分`;
    if (abs >= 60) return `${trimNum(value / 60)} 分`;
    return `${value.toLocaleString()} 秒`;
  }
  if (u === '時間') {
    if (abs >= 24 && value % 24 === 0) return `${(value / 24).toLocaleString()} 日`;
    return `${value.toLocaleString()} 時間`;
  }
  if (u === '日') {
    return `${value.toLocaleString()} 日`;
  }
  if (u) return `${value.toLocaleString()} ${u}`;
  return value.toLocaleString();
}

function trimNum(n: number): string {
  return Number.isInteger(n) ? n.toLocaleString() : n.toFixed(1).replace(/\.0$/, '');
}

export function formatIecBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return '';
  const sign = bytes < 0 ? '-' : '';
  let n = Math.abs(bytes);
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  if (i === 0) return `${sign}${Math.round(n)} B`;
  const rounded = Math.round(n * 100) / 100;
  return `${sign}${rounded.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${units[i]}`;
}

/**
 * Settings whose change can have a wide blast radius (retention, capacity limits,
 * quotas, max counts) get a stronger warning in the change-confirmation diff (#12).
 */
export function isDangerousSetting(key: string, bound?: SettingBound): boolean {
  const cat = bound?.category || inferSettingCategory(key);
  if (cat === 'retention') return true;
  return /(retention|max_bytes|max_count|max_total|max_chars|max_items|max_recipients|max_days|quota|budget|limit_max|timeout|expire)/.test(
    key.toLowerCase(),
  );
}

/** Search across Japanese title, description and the raw key (#12). */
export function matchesSettingQuery(key: string, bound: SettingBound, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [key, bound.title || '', bound.description || '', bound.unit || '', settingCategoryLabel(settingCategory(key, bound))]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every((part) => haystack.includes(part));
}

export interface VisibleSettingEntry {
  key: string;
  bound: SettingBound;
  category: string;
  title: string;
  description: string;
  unit: string;
}

/** Hides deprecated keys (bootstrap_code_sec 等) and applies the search filter. */
export function visibleSettings(settings: Record<string, SettingBound>, query: string): VisibleSettingEntry[] {
  const out: VisibleSettingEntry[] = [];
  for (const [key, bound] of Object.entries(settings)) {
    if (!bound || isDeprecatedSetting(bound)) continue;
    if (!matchesSettingQuery(key, bound, query)) continue;
    out.push({
      key,
      bound,
      category: settingCategory(key, bound),
      title: settingTitle(key, bound),
      description: bound.description || '',
      unit: bound.unit || '',
    });
  }
  return out;
}

/** Groups visible entries by category in the canonical category order. */
export function groupVisibleSettings(entries: VisibleSettingEntry[]): Array<{ category: string; label: string; entries: VisibleSettingEntry[] }> {
  const map = new Map<string, VisibleSettingEntry[]>();
  for (const e of entries) {
    const list = map.get(e.category) || [];
    list.push(e);
    map.set(e.category, list);
  }
  const order = [...SETTING_CATEGORY_ORDER];
  const extras = Array.from(map.keys()).filter((c) => !order.includes(c)).sort();
  return [...order, ...extras]
    .filter((c) => map.has(c))
    .map((category) => ({
      category,
      label: settingCategoryLabel(category),
      entries: (map.get(category) || []).slice().sort((a, b) => a.title.localeCompare(b.title, 'ja')),
    }));
}

/**
 * Extra note when the Hub's own upper bound is lower than what the WebUI supports.
 * mcphub v0.3.0-Suzume.6 以前の Hub は live_screenshot_fps が 1〜10 までで、設定画面の
 * 入力も 10 を超えると弾かれる（60 fps を選べるのは v0.3.0-Suzume.7 以降）。
 */
export function settingLimitHint(key: string, bound?: SettingBound): string | null {
  if (key === 'live_screenshot_fps' && bound && Number.isFinite(bound.max) && bound.max < LIVE_FPS_MAX) {
    return `この Hub の上限は ${bound.max} fps です（WebUI は 1〜${LIVE_FPS_MAX} fps に対応）。1〜${LIVE_FPS_MAX} fps を選ぶには Hub を v0.3.0-Suzume.7 以降に更新してください。`;
  }
  return null;
}

/** Human summary of one change: "旧 → 新（人間表記）". */
export function formatSettingChange(key: string, bound: SettingBound, from: number, to: number): string {
  const unit = bound.unit || '';
  const human = unit ? `（${formatSettingHuman(from, unit)} → ${formatSettingHuman(to, unit)}）` : '';
  return `${key}: ${from.toLocaleString()} → ${to.toLocaleString()}${human}`;
}
