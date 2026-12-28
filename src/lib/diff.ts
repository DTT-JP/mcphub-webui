/** Line-based diff for guide change proposals (#14). */

export type DiffLineType = 'same' | 'add' | 'del';

export interface DiffLine {
  type: DiffLineType;
  text: string;
  /** 1-based line number in the old text (deleted/same lines). */
  oldLine?: number;
  /** 1-based line number in the new text (added/same lines). */
  newLine?: number;
}

export interface DiffSummary {
  added: number;
  removed: number;
  unchanged: number;
}

export interface DiffResult {
  lines: DiffLine[];
  summary: DiffSummary;
}

function splitLines(text: string): string[] {
  const normalized = (text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized === '') return [];
  return normalized.split('\n');
}

/**
 * Computes a line diff using an LCS table. Bodies are capped (guide bodies are ≤256KiB, but
 * for very long texts only a prefix is diffed line-by-line to keep memory bounded).
 */
export function diffLines(oldText: string, newText: string, maxLines = 4000): DiffResult {
  const a = splitLines(oldText).slice(0, maxLines);
  const b = splitLines(newText).slice(0, maxLines);
  const n = a.length;
  const m = b.length;
  // dp[i][j] = LCS length of a[i:], b[j:]
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'same', text: a[i], oldLine: i + 1, newLine: j + 1 });
      unchanged += 1;
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'del', text: a[i], oldLine: i + 1 });
      removed += 1;
      i += 1;
    } else {
      lines.push({ type: 'add', text: b[j], newLine: j + 1 });
      added += 1;
      j += 1;
    }
  }
  while (i < n) {
    lines.push({ type: 'del', text: a[i], oldLine: i + 1 });
    removed += 1;
    i += 1;
  }
  while (j < m) {
    lines.push({ type: 'add', text: b[j], newLine: j + 1 });
    added += 1;
    j += 1;
  }
  return { lines, summary: { added, removed, unchanged } };
}

/** One-line human summary of a proposal ("+3 / -1 行" or "新規ガイド"). */
export function summarizeDiff(diff: DiffResult, isCreate = false): string {
  if (isCreate) {
    const total = diff.lines.filter((l) => l.type === 'add').length;
    return `新規ガイド（${total} 行）`;
  }
  const { added, removed } = diff.summary;
  if (added === 0 && removed === 0) return '変更なし';
  return `+${added} / -${removed} 行`;
}
