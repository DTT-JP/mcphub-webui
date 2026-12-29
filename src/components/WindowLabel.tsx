import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { formatWindowLabel, isScreenTarget } from '../lib/rules';

export interface WindowLabelProps {
  windowId?: string | null;
  windowTitle?: string | null;
  app?: string | null;
  className?: string;
  fallback?: string;
  /** Show a small copy button for the raw window ID (secondary information, #22). */
  showCopy?: boolean;
}

/**
 * Unified window label (#22): `タイトル（アプリ名） #ID`, `ウィンドウID <id>`,
 * `主モニタ全体` / `全モニタ` / `モニタ N`. The raw ID stays available via tooltip and copy.
 */
export function WindowLabel({
  windowId,
  windowTitle,
  app,
  className = '',
  fallback = '—',
  showCopy = false,
}: WindowLabelProps) {
  const [copied, setCopied] = useState(false);
  const id = (windowId ?? '').trim();
  const label = formatWindowLabel(id, windowTitle, app);
  if (!label) return <span className={className}>{fallback}</span>;
  const canCopy = Boolean(id) && !isScreenTarget(id);

  const copy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <span
      className={`inline-flex items-baseline gap-1 min-w-0 max-w-full align-baseline ${className}`}
      title={id ? `${label}（ウィンドウID: ${id}）` : label}
    >
      <span className="break-words [overflow-wrap:anywhere]">{label}</span>
      {showCopy && canCopy && (
        <button
          type="button"
          title={`ウィンドウIDをコピー: ${id}`}
          aria-label="ウィンドウIDをコピー"
          onClick={(e) => void copy(e)}
          className="tap-compact inline-flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors self-center shrink-0"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
        </button>
      )}
    </span>
  );
}
