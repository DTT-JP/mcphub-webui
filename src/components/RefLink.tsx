import { useState } from 'react';
import { ArrowUpRight, Check, Copy } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { canonicalRefType, refRoute, refTypeLabel } from '../lib/route';

export interface RefLinkProps {
  type?: string | null;
  id?: string | null;
  /** Resolved human label (mail subject, call label, file name, device name, approval summary ...). */
  label?: string | null;
  sub?: string | null;
  /** Destination device for job deep links (`/devices?device=...&job=...`). */
  deviceId?: string;
  /** Destination thread for board post deep links. */
  threadId?: string;
  className?: string;
  showTypeBadge?: boolean;
  showCopy?: boolean;
  /** Stop click propagation (default true, useful inside clickable rows). */
  stopPropagation?: boolean;
  fallback?: string;
}

const DEFAULT_LABELS: Record<string, string> = {
  mail: '（件名なしのメール）',
  call: '呼び出し',
  board_thread: '掲示板スレッド',
  board_post: '掲示板の投稿',
  file: 'ファイル',
  approval: '承認リクエスト',
  job: 'ジョブ',
  device: 'PC',
  principal: '主体',
  screen_log: '画面操作ログ',
  stop: '緊急停止',
  ai_task: 'AIタスク',
  client: 'クライアント',
  audit: '監査ログ',
  other: '参照先',
};

/**
 * Displays a referenced object (mail / call / board thread / file / device / principal / approval ...)
 * with its human-readable label and a concise type badge. Clicking jumps straight to the target
 * deep link; the raw ID is only exposed through a subtle secondary copy button / tooltip.
 */
export function RefLink({
  type,
  id,
  label,
  sub,
  deviceId,
  threadId,
  className = '',
  showTypeBadge = true,
  showCopy = true,
  stopPropagation = true,
  fallback,
}: RefLinkProps) {
  const { navigate, resolveEntity } = useHub();
  const [copied, setCopied] = useState(false);

  const cleanId = (id ?? '').trim();
  if (!cleanId) {
    return <span className={className}>{fallback ?? label ?? '—'}</span>;
  }

  const canon = canonicalRefType(type);
  const typeLabel = refTypeLabel(type);
  const entity = canon === 'principal' || canon === 'device' || canon === 'file' || canon === 'client'
    ? resolveEntity(cleanId)
    : null;
  const displayLabel =
    (label ?? '').trim() ||
    (entity?.known ? entity.name : '') ||
    fallback ||
    DEFAULT_LABELS[canon] ||
    '参照先';
  const route = refRoute(type, cleanId, { deviceId, threadId });

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(cleanId);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <span className={`inline-flex items-baseline gap-1 flex-wrap ${className}`}>
      {showTypeBadge && (
        <span className="inline-flex items-center rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap align-middle">
          {typeLabel}
        </span>
      )}
      {route ? (
        <button
          type="button"
          title={`${displayLabel} — ID: ${cleanId}`}
          onClick={(e) => {
            if (stopPropagation) e.stopPropagation();
            navigate(route);
          }}
          className="tap-compact inline-flex items-center gap-0.5 text-left text-blue-700 dark:text-blue-300 hover:underline underline-offset-2 rounded-[2px] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <span className="break-words">{displayLabel}</span>
          <ArrowUpRight className="w-3 h-3 shrink-0 opacity-70" />
        </button>
      ) : (
        <span title={`ID: ${cleanId}`} className="text-slate-800 dark:text-slate-200 break-words">
          {displayLabel}
        </span>
      )}
      {sub && <span className="text-[11px] text-slate-500 dark:text-slate-400">{sub}</span>}
      {showCopy && (
        <button
          type="button"
          title={`IDをコピー: ${cleanId}`}
          aria-label="IDをコピー"
          onClick={(e) => void handleCopy(e)}
          className="tap-compact inline-flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
        </button>
      )}
    </span>
  );
}
