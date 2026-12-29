import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Image as ImageIcon, Link2, X } from 'lucide-react';
import { useHub } from '../context/HubContext';
import type { HubClientAdapter } from '../lib/api';
import {
  buildLogDrawerModel,
  focusForItem,
  logKindLabel,
  logKindTone,
  type LogDrawerModel,
  type LogKindTone,
} from '../lib/logs';
import { buildRouteUrl, withRouteParams } from '../lib/route';
import { formatBytes, formatDateTime, formatRelativeTime, isUnsupportedApiError } from '../lib/rules';
import type { UnifiedLogItem } from '../types/mcphub';
import { ActionDetailBlock } from './ActionDetailBlock';
import { EntityName } from './EntityName';
import { RefLink } from './RefLink';
import { WindowLabel } from './WindowLabel';
import { Button, ErrorNotice, StatusText } from './ui';

/* ------------------------------------------------------------------ */
/* Screenshot blob-URL cache (ported from ScreenLogsView, #8)          */
/* ------------------------------------------------------------------ */

const MAX_IMAGE_CACHE = 40;

interface CachedImage {
  url: string;
  contentType: string;
  at: number;
}
const imageCache = new Map<string, CachedImage>();

function evictImageCache(): void {
  while (imageCache.size > MAX_IMAGE_CACHE) {
    const oldestKey = imageCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const old = imageCache.get(oldestKey);
    if (old?.url) {
      try {
        URL.revokeObjectURL(old.url);
      } catch {
        // ignore
      }
    }
    imageCache.delete(oldestKey);
  }
}

function cacheImage(logId: string, url: string, contentType: string): void {
  const old = imageCache.get(logId);
  if (old) {
    if (old.url !== url) {
      try {
        URL.revokeObjectURL(old.url);
      } catch {
        // ignore
      }
    }
    imageCache.delete(logId);
  }
  imageCache.set(logId, { url, contentType, at: Date.now() });
  evictImageCache();
}

/** Revokes every cached blob URL (logout / tests). */
export function clearLogImageCache(): void {
  for (const entry of imageCache.values()) {
    try {
      URL.revokeObjectURL(entry.url);
    } catch {
      // ignore
    }
  }
  imageCache.clear();
}

export async function loadLogImage(client: HubClientAdapter, logId: string, signal?: AbortSignal): Promise<{ url: string; contentType: string; cached: boolean }> {
  const cached = imageCache.get(logId);
  if (cached) return { url: cached.url, contentType: cached.contentType, cached: true };
  const { blob, contentType } = await client.fetchScreenLogImage(logId, { signal, dedupe: !signal });
  const url = URL.createObjectURL(blob);
  cacheImage(logId, url, contentType);
  return { url, contentType, cached: false };
}

/** Background-preloads neighbouring screenshot rows into the cache (prev/next navigation). */
export function preloadLogImage(client: HubClientAdapter, item: UnifiedLogItem | undefined): void {
  if (!item || !item.has_image || !item.image || imageCache.has(item.id)) return;
  void client
    .fetchScreenLogImage(item.id, { dedupe: true })
    .then(({ blob, contentType }) => {
      if (imageCache.has(item.id)) return;
      cacheImage(item.id, URL.createObjectURL(blob), contentType);
    })
    .catch(() => undefined);
}

/** Triggers a browser download of the (signed) screenshot blob without leaking a bare URL. */
export async function downloadLogImage(client: HubClientAdapter, item: UnifiedLogItem): Promise<void> {
  const { blob, contentType } = await client.fetchScreenLogImage(item.id, { dedupe: false });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    const ext = contentType.includes('jpeg') ? 'jpg' : contentType.includes('webp') ? 'webp' : contentType.includes('svg') ? 'svg' : 'png';
    a.download = `screen-log-${item.id}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }, 1000);
  }
}

const TONE_BADGE: Record<LogKindTone, string> = {
  slate: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  blue: 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
  violet: 'bg-violet-100 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  emerald: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  amber: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  red: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300',
  cyan: 'bg-cyan-100 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300',
};

export function LogKindBadge({ kind, className = '' }: { kind?: string | null; className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${TONE_BADGE[logKindTone(kind)]} ${className}`}
    >
      {logKindLabel(kind)}
    </span>
  );
}

export interface LogDetailDrawerProps {
  item: UnifiedLogItem;
  client: HubClientAdapter | null;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  hasPrev: boolean;
  hasNext: boolean;
  /** 1-based position in the current list / total count. */
  position: number;
  total: number;
  onError?: (err: unknown, title?: string) => void;
}

/**
 * Unified audit log detail drawer (#8):
 * - desktop: right side panel 480px (420〜520px), mobile: bottom sheet (full-screen height) (#16)
 * - screenshot preview with prev/next, download, blob cleanup
 * - full command + cwd + elevated + exit code + output link
 * - actions[] formatted + ActionDetailBlock, audit detail full text, related RefLink deep links
 * - Escape closes / ← → steps through rows (key listener lives in LogsView)
 */
export function LogDetailDrawer({
  item,
  client,
  onClose,
  onPrev,
  onNext,
  hasPrev,
  hasNext,
  position,
  total,
  onError,
}: LogDetailDrawerProps) {
  const { navigate, route } = useHub();
  const model: LogDrawerModel = buildLogDrawerModel(item);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageContentType, setImageContentType] = useState<string>('');
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const reqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const hasImage = Boolean(item.has_image && item.image);

  const loadImage = (target: UnifiedLogItem, force?: boolean) => {
    if (!client || !hasImage || !target.image) return;
    const reqId = ++reqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setImageError(null);
    const cached = imageCache.get(target.id);
    if (cached && !force) {
      setImageUrl(cached.url);
      setImageContentType(cached.contentType);
      setImageLoading(false);
      return;
    }
    setImageUrl(null);
    setImageLoading(true);
    void loadLogImage(client, target.id, controller.signal)
      .then(({ url, contentType }) => {
        if (reqId !== reqRef.current || controller.signal.aborted) return;
        setImageUrl(url);
        setImageContentType(contentType);
      })
      .catch((err) => {
        if (reqId !== reqRef.current || controller.signal.aborted) return;
        if (isUnsupportedApiError(err)) {
          setImageError('この Hub では画像を取得できません。');
          return;
        }
        setImageError(err instanceof Error ? err.message : '画像の取得に失敗しました。');
        onError?.(err, '画面ログ画像の取得に失敗しました');
      })
      .finally(() => {
        if (reqId === reqRef.current) setImageLoading(false);
      });
  };

  useEffect(() => {
    setImageUrl(null);
    setImageContentType('');
    setImageError(null);
    if (hasImage) loadImage(item);
    else {
      reqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      setImageLoading(false);
    }
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.id, hasImage, client]);

  const handleDownload = async () => {
    if (!client || !hasImage || downloading) return;
    setDownloading(true);
    try {
      await downloadLogImage(client, item);
    } catch (err) {
      onError?.(err, '画像のダウンロードに失敗しました');
    } finally {
      setDownloading(false);
    }
  };

  const copyLink = async () => {
    const focus = focusForItem(item);
    const q = new URLSearchParams(route.search.startsWith('?') ? route.search.slice(1) : route.search);
    q.delete('seq');
    q.delete('log');
    q.delete('job');
    if (focus.seq) q.set('seq', String(focus.seq));
    if (focus.logId) q.set('log', focus.logId);
    if (focus.jobId) q.set('job', focus.jobId);
    const url = `${window.location.origin}${window.location.pathname}?${q.toString()}`;
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 1800);
    } catch {
      // clipboard blocked
    }
  };

  const outputDeviceId = item.device_id || '';
  const outputRoute = model.jobId ? buildRouteUrl('/devices', { device: outputDeviceId || undefined, job: model.jobId }) : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end h-[100dvh] max-h-[100dvh]">
      <div className="fixed inset-0 bg-slate-950/50" onClick={onClose} aria-hidden="true" />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`監査ログ ${item.id} の詳細`}
        className="relative z-10 w-full h-[calc(100dvh-2rem)] sm:w-[480px] sm:max-w-[520px] sm:h-full mt-8 sm:mt-0 rounded-t-2xl sm:rounded-none bg-white dark:bg-slate-900 border-t sm:border-t-0 sm:border-l border-slate-200 dark:border-slate-800 shadow-xl flex flex-col min-w-0 overflow-hidden"
      >
        {/* Sticky header */}
        <div className="shrink-0 px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <LogKindBadge kind={item.kind} />
              {item.allowed === false && <StatusText tone="error">拒否</StatusText>}
              {model.noise && (
                <span className="inline-flex items-center rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                  閲覧ログ
                </span>
              )}
              <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400" title={formatDateTime(item.at)}>
                {formatDateTime(item.at)} · {formatRelativeTime(item.at)}
              </span>
            </div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 break-words [overflow-wrap:anywhere]">
              {model.title}
            </h2>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <Button
              size="sm"
              variant="secondary"
              disabled={!hasPrev}
              onClick={onPrev}
              aria-label="前のログ (←)"
              title="前のログ (←)"
              className="!px-2"
            >
              <ChevronLeft className="w-4 h-4" />
            </Button>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap px-0.5">
              {total > 0 ? `${position} / ${total}` : ''}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={!hasNext}
              onClick={onNext}
              aria-label="次のログ (→)"
              title="次のログ (→)"
              className="!px-2"
            >
              <ChevronRight className="w-4 h-4" />
            </Button>
            <Button size="sm" variant="ghost" onClick={onClose} aria-label="詳細を閉じる" className="!px-2">
              <X className="w-4 h-4" />
            </Button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 space-y-4 min-w-0 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {/* Screenshot */}
          {hasImage && (
            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5" />
                  スクリーンショット
                  {model.imageWidth && model.imageHeight ? (
                    <span className="font-mono text-[11px] text-slate-400">
                      {model.imageWidth}×{model.imageHeight}
                    </span>
                  ) : null}
                </p>
                <Button size="sm" variant="secondary" onClick={() => void handleDownload()} disabled={downloading || imageLoading || !imageUrl}>
                  <Download className="w-3.5 h-3.5" />
                  {downloading ? '保存中...' : 'ダウンロード'}
                </Button>
              </div>
              {imageLoading ? (
                <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400 rounded-lg border border-slate-200 dark:border-slate-800">
                  画像を読み込み中...
                </div>
              ) : imageError ? (
                <ErrorNotice title="画像を取得できませんでした" detail={imageError} onRetry={() => loadImage(item, true)} />
              ) : imageUrl ? (
                <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950 max-h-[52vh]">
                  <img
                    src={imageUrl}
                    alt={`画面操作ログ ${item.id} のスクリーンショット`}
                    data-content-type={imageContentType || model.imageMime || ''}
                    className="w-full h-auto block"
                  />
                </div>
              ) : null}
            </section>
          )}

          {/* Command */}
          {model.command && (
            <section className="space-y-1.5">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">コマンド（全文）</p>
              <pre className="rounded-lg bg-slate-950 text-slate-100 p-3 text-xs font-mono whitespace-pre-wrap break-all [overflow-wrap:anywhere] overflow-x-auto max-w-full">
                {model.command}
              </pre>
              <dl className="grid grid-cols-1 gap-1 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                {model.cwd && (
                  <div className="flex gap-2 min-w-0">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">cwd:</dt>
                    <dd className="break-all [overflow-wrap:anywhere] min-w-0">{model.cwd}</dd>
                  </div>
                )}
                {model.elevated !== undefined && (
                  <div className="flex gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">管理者権限:</dt>
                    <dd>{model.elevated ? 'あり（elevated）' : 'なし'}</dd>
                  </div>
                )}
                {model.exitCode !== undefined && (
                  <div className="flex gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">終了コード:</dt>
                    <dd className={model.exitCode === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
                      {model.exitCode}
                    </dd>
                  </div>
                )}
                {model.jobState && (
                  <div className="flex gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">ジョブ状態:</dt>
                    <dd>{model.jobState}</dd>
                  </div>
                )}
              </dl>
              {outputRoute && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Button size="sm" variant="secondary" onClick={() => navigate(outputRoute)}>
                    出力・ジョブを開く
                  </Button>
                  {model.jobId && <RefLink type="job" id={model.jobId} label={model.jobId} deviceId={outputDeviceId || undefined} showTypeBadge={false} />}
                </div>
              )}
            </section>
          )}

          {/* Input action summary */}
          {(model.payloadSummary || model.actionLines.length > 0 || model.actionDetail !== undefined) && !model.command && (
            <section className="space-y-2">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">入力操作の内容</p>
              {model.payloadSummary && model.actionDetail === undefined && (
                <p className="text-xs font-mono text-slate-800 dark:text-slate-200 break-words [overflow-wrap:anywhere]">
                  {model.payloadSummary}
                </p>
              )}
              {model.actionLines.length > 0 && (
                <ol className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-2.5 text-xs font-mono text-slate-800 dark:text-slate-200 space-y-1">
                  {model.actionLines.map((line, i) => (
                    <li key={i} className="break-words [overflow-wrap:anywhere]">
                      {line}
                    </li>
                  ))}
                </ol>
              )}
              {model.actionDetail !== undefined && (
                <ActionDetailBlock
                  actionDetail={model.actionDetail}
                  windowTitle={item.window_title}
                  windowId={item.window_id}
                  app={item.app}
                  className="max-w-full"
                />
              )}
            </section>
          )}

          {/* Audit detail full text */}
          {item.source === 'audit' && (
            <section className="space-y-1.5">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">監査詳細</p>
              <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-all [overflow-wrap:anywhere] overflow-x-auto max-w-full">
                {model.auditText || '（詳細なし）'}
              </pre>
              {model.action && (
                <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all">
                  action: {model.action}
                  {item.source === 'audit' && typeof item.seq === 'number' ? ` · seq #${item.seq}` : ''}
                </p>
              )}
            </section>
          )}

          {/* Actor / device / window */}
          <section className="space-y-2">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-400">実行者・端末</p>
            <dl className="space-y-2 text-xs">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <dt className="text-slate-500 dark:text-slate-400">実行者</dt>
                <dd className="text-slate-900 dark:text-slate-100 min-w-0 break-words">
                  {item.actor_id ? <EntityName id={item.actor_id} fallback={item.actor_name || item.actor_id} showKind /> : (item.actor_name || '—')}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <dt className="text-slate-500 dark:text-slate-400">PC</dt>
                <dd className="text-slate-900 dark:text-slate-100 min-w-0 break-words">
                  {item.device_id ? <EntityName id={item.device_id} fallback={item.device_name || item.device_id} /> : (item.device_name || '—')}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <dt className="text-slate-500 dark:text-slate-400">ウィンドウ</dt>
                <dd className="text-slate-900 dark:text-slate-100 min-w-0 break-words">
                  <WindowLabel windowId={item.window_id} windowTitle={item.window_title} app={item.app} showCopy />
                </dd>
              </div>
              {model.action && item.source !== 'audit' && (
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <dt className="text-slate-500 dark:text-slate-400">操作コード</dt>
                  <dd className="font-mono text-slate-800 dark:text-slate-200 break-all [overflow-wrap:anywhere]">{model.action}</dd>
                </div>
              )}
            </dl>
          </section>

          {/* Related reference */}
          {(model.ref || model.target) && (
            <section className="space-y-1.5">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">関連先</p>
              <div className="text-xs">
                {model.ref?.id ? (
                  <RefLink
                    type={model.ref.type || 'other'}
                    id={model.ref.id}
                    label={model.ref.label}
                    sub={model.ref.sub}
                    deviceId={model.ref.type === 'job' ? outputDeviceId || undefined : undefined}
                  />
                ) : model.target ? (
                  <RefLink type={model.ref?.type || 'other'} id={model.target} label={model.ref?.label} deviceId={outputDeviceId || undefined} />
                ) : null}
              </div>
              {model.ref?.exists === false && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">参照先は既に存在しません（削除・期限切れ）。</p>
              )}
            </section>
         )}
        </div>

        <div className="shrink-0 px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <Button size="sm" variant="secondary" onClick={() => void copyLink()}>
            <Link2 className="w-3.5 h-3.5" />
            {linkCopied ? 'コピー済み' : 'このログへのリンク'}
          </Button>
          <p className="text-[11px] text-slate-400 dark:text-slate-500">Esc で閉じる · ← / → で前後</p>
        </div>
      </aside>
    </div>
  );
}

/** Appends/removes only log focus params on the current search (used by LogsView deep links). */
export function withLogFocus(search: string, path: string, focus: { seq?: string; log?: string; job?: string }): string {
  return withRouteParams(path, search, { seq: focus.seq, log: focus.log, job: focus.job });
}
