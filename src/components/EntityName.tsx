import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { buildRouteUrl } from '../lib/route';

const KIND_LABELS: Record<string, string> = {
  admin: 'オーナー (Owner)',
  human: '人間',
  ai: 'AI',
  device: 'PC',
  client: 'クライアント',
  file: '共有ファイル',
};

/** Deep link for a known directory entity, or null when it has no dedicated page. */
export function entityRouteFor(id: string | undefined | null, kind: string | undefined | null): string | null {
  const clean = (id ?? '').trim();
  if (!clean) return null;
  switch (kind) {
    case 'admin':
    case 'human':
    case 'ai':
      return buildRouteUrl('/principals', { principal: clean });
    case 'device':
      return buildRouteUrl('/devices', { device: clean });
    case 'client':
      return buildRouteUrl('/clients', { client: clean });
    case 'file':
      return buildRouteUrl('/files', { file: clean });
    default:
      return null;
  }
}

export interface EntityNameProps {
  id?: string | null;
  fallback?: string;
  className?: string;
  showKind?: boolean;
  /** Render purely inline text + hover title without interactive navigation/copy (e.g. inside buttons). */
  staticOnly?: boolean;
}

/**
 * Displays a human-readable entity name (principal, device, client, shared file) instead of a raw ID.
 * Known entities navigate to their detail page on click (ID copy is a subtle secondary button).
 * Unknown IDs keep the compact ID popover with one-click copy.
 */
export function EntityName({
  id,
  fallback = '—',
  className = '',
  showKind = false,
  staticOnly = false,
}: EntityNameProps) {
  const { resolveEntity, navigate } = useHub();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const updatePosition = () => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const popWidth = Math.min(320, Math.max(240, vw - 24));
      let left = rect.left;
      if (left + popWidth > vw - 12) left = vw - popWidth - 12;
      if (left < 12) left = 12;
      const estimatedHeight = 108;
      let top = rect.bottom + 6;
      if (top + estimatedHeight > vh - 12 && rect.top - estimatedHeight - 6 > 12) {
        top = rect.top - estimatedHeight - 6;
      } else if (top + estimatedHeight > vh - 12) {
        top = Math.max(12, vh - estimatedHeight - 12);
      }
      setPos({ top, left, width: popWidth });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        (!popoverRef.current || !popoverRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!id) {
    return <span className={className}>{fallback}</span>;
  }

  const info = resolveEntity(id);
  const kindLabel = info.kind ? (KIND_LABELS[info.kind] ?? info.kind) : undefined;
  const titleText = info.known
    ? `${info.name}${kindLabel ? ` [${kindLabel}]` : ''} — ID: ${id}`
    : `ID: ${id}`;
  const route = info.known ? entityRouteFor(id, info.kind) : null;

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  if (staticOnly) {
    return (
      <span title={titleText} className={info.known ? className : `${className} font-mono`}>
        {info.name}
        {showKind && kindLabel ? ` (${kindLabel})` : ''}
      </span>
    );
  }

  // Known entity: primary click navigates; ID copy is a subtle secondary action.
  if (info.known && route) {
    return (
      <span className={`inline-flex items-baseline gap-1 ${className}`}>
        <button
          type="button"
          title={titleText}
          onClick={(e) => {
            e.stopPropagation();
            navigate(route);
          }}
          className="tap-compact text-left cursor-pointer border-b border-dotted border-slate-400/70 dark:border-slate-500/70 hover:border-blue-500 hover:text-blue-700 dark:hover:text-blue-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-[2px]"
        >
          {info.name}
          {showKind && kindLabel && (
            <span className="ml-1 text-[11px] text-slate-500 dark:text-slate-400 font-normal">({kindLabel})</span>
          )}
        </button>
        <button
          type="button"
          title={`IDをコピー: ${id}`}
          aria-label="IDをコピー"
          onClick={(e) => void handleCopy(e)}
          className="tap-compact inline-flex items-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors self-center"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
        </button>
      </span>
    );
  }

  return (
    <span className={`inline-flex items-baseline ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        title={titleText}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={`tap-compact text-left cursor-pointer border-b border-dotted border-slate-400/70 dark:border-slate-500/70 hover:border-blue-500 hover:text-blue-700 dark:hover:text-blue-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-[2px] ${
          info.known ? '' : 'font-mono'
        }`}
      >
        {info.name}
        {showKind && kindLabel && (
          <span className="ml-1 text-[11px] text-slate-500 dark:text-slate-400 font-normal">
            ({kindLabel})
          </span>
        )}
      </button>

      {open &&
        pos &&
        createPortal(
          <span
            ref={popoverRef}
            role="dialog"
            aria-label="内部IDの詳細"
            onClick={(e) => e.stopPropagation()}
            style={{ top: pos.top, left: pos.left, width: pos.width }}
            className="fixed z-50 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 shadow-lg text-left font-sans normal-case tracking-normal"
          >
            <span className="flex items-start justify-between gap-2">
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {info.name}
                </span>
                {kindLabel && (
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                    {kindLabel}
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={(e) => void handleCopy(e)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                {copied ? <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
                {copied ? 'コピー済' : 'コピー'}
              </button>
            </span>
            <span className="mt-2 block rounded bg-slate-100 dark:bg-slate-950 px-2 py-1.5 font-mono text-[11px] text-slate-800 dark:text-slate-200 break-all select-all">
              {id}
            </span>
          </span>,
          document.body,
        )}
    </span>
  );
}
