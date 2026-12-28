import type { AdminFileItem, FileStats } from '../types/mcphub';

/** Ordered page size used by GET /api/admin/files (LIMIT 200 on the Hub side, #38). */
export const ADMIN_FILES_PAGE_SIZE = 200;

export interface FileUsageSummary {
  usedPct: number;
  freePct: number;
  /** used_bytes + pending upload bytes (reserved storage). */
  reservedBytes: number;
  hasLimit: boolean;
}

export function summarizeFileUsage(stats: FileStats | null | undefined): FileUsageSummary {
  if (!stats) return { usedPct: 0, freePct: 100, reservedBytes: 0, hasLimit: false };
  const limit = Number(stats.limit_bytes ?? 0);
  const used = Number(stats.used_bytes ?? 0);
  const pending = Number(stats.upload_pending_bytes ?? 0);
  const reserved = used + pending;
  if (limit <= 0) return { usedPct: 0, freePct: 100, reservedBytes: reserved, hasLimit: false };
  const usedPct = Math.max(0, Math.min(100, (reserved / limit) * 100));
  return { usedPct, freePct: Math.max(0, 100 - usedPct), reservedBytes: reserved, hasLimit: true };
}

/** Merges a loaded page into the list (dedupe by id, keep existing order). */
export function mergeAdminFiles(prev: AdminFileItem[], incoming: AdminFileItem[]): AdminFileItem[] {
  const seen = new Set(prev.map((f) => f.id));
  const merged = [...prev];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

/** Last cursor for "もっと読み込む" (largest numeric seq in the page, if any). */
export function lastAdminFileSeq(items: AdminFileItem[]): number | null {
  let max = 0;
  for (const item of items) {
    if (typeof item.seq === 'number' && item.seq > max) max = item.seq;
  }
  return max > 0 ? max : null;
}

/** Whether the Hub's fixed 200-row page suggests there may be more rows. */
export function mayHaveMoreAdminFiles(pageLen: number): boolean {
  return pageLen >= ADMIN_FILES_PAGE_SIZE;
}
