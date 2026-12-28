import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, Image as ImageIcon, RefreshCw, X } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatBytes, formatDateTime, formatInputActionSummary, formatRelativeTime, isUnsupportedApiError } from '../lib/rules';
import { getRouteParam, withRouteParams } from '../lib/route';
import type { Cursor, DeviceInfo, Principal, ScreenLogItem } from '../types/mcphub';
import { ActionDetailBlock } from '../components/ActionDetailBlock';
import { EntityName } from '../components/EntityName';
import { WindowLabel } from '../components/WindowLabel';
import { RefLink } from '../components/RefLink';
import {
  Button,
  EmptyState,
  ErrorNotice,
  inputClass,
  PageHeader,
  SegmentedTabs,
  SkeletonRows,
  StatusText,
} from '../components/ui';

const PAGE_LIMIT = 50;
const MAX_IMAGE_CACHE = 40;

interface CachedImage {
  url: string;
  contentType: string;
  at: number;
}
const imageCache = new Map<string, CachedImage>();

function cacheImage(logId: string, url: string, contentType: string): void {
  if (imageCache.has(logId)) {
    const old = imageCache.get(logId)!;
    if (old.url !== url) URL.revokeObjectURL(old.url);
    imageCache.delete(logId);
  }
  imageCache.set(logId, { url, contentType, at: Date.now() });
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

function describeScreenAction(action: string): string {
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
    default:
      return formatInputActionSummary(action) || action;
  }
}

export function ScreenLogsView() {
  const { client, route, navigate, subscribeEvents, allPrincipals, handleError } = useHub();
  const search = route.search;
  const initialDevice = getRouteParam(search, 'device');
  const initialActor = getRouteParam(search, 'actor');
  const initialImage = getRouteParam(search, 'image');
  const focusLogId = getRouteParam(search, 'log');

  const [items, setItems] = useState<ScreenLogItem[] | null>(null);
  const itemsRef = useRef<ScreenLogItem[] | null>(null);
  itemsRef.current = items;
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<Cursor | undefined>(undefined);

  const [deviceId, setDeviceId] = useState(initialDevice);
  const [actorId, setActorId] = useState(initialActor);
  const [imageFilter, setImageFilter] = useState<'all' | 'with_image' | 'without_image'>(
    initialImage === 'with' ? 'with_image' : initialImage === 'without' ? 'without_image' : 'all',
  );

  const [previewLog, setPreviewLog] = useState<ScreenLogItem | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewReqRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);

  // Sync filters to URL
  useEffect(() => {
    const next = withRouteParams('/screen-logs', search, {
      device: deviceId || undefined,
      actor: actorId || undefined,
      image: imageFilter === 'with_image' ? 'with' : imageFilter === 'without_image' ? 'without' : undefined,
    });
    if (next !== `/screen-logs${search}`) navigate(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId, actorId, imageFilter]);

  const buildParams = (before?: Cursor) => ({
    order: 'desc' as const,
    limit: PAGE_LIMIT,
    device_id: deviceId || undefined,
    actor_id: actorId || undefined,
    has_image: imageFilter === 'all' ? undefined : imageFilter === 'with_image',
    before,
  });

  const load = async () => {
    if (!client) return;
    if (!itemsRef.current) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const res = await client.listScreenLogs(buildParams());
      setItems(res.items);
      setHasMore(Boolean(res.has_more));
      setNextBefore(res.next_before);
    } catch (err) {
      setError(err instanceof Error ? err.message : '画面操作ログの取得に失敗しました。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    if (!client) return;
    void client
      .listDevices()
      .then((dv) => setDevices(dv))
      .catch(() => setDevices([]));
  }, [client]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, deviceId, actorId, imageFilter]);

  // Live: refresh on screen_log SSE events (debounced)
  useEffect(() => {
    let timer: number | null = null;
    return (() => {
      const unsub = subscribeEvents((ev) => {
        if (ev.event !== 'screen_log' && ev.event !== 'audit') return;
        if (timer !== null) return;
        timer = window.setTimeout(() => {
          timer = null;
          void load();
        }, 1500);
      });
      return () => {
        unsub();
        if (timer !== null) window.clearTimeout(timer);
      };
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subscribeEvents, deviceId, actorId, imageFilter]);

  const loadMore = async () => {
    if (!client || loadingMore || !nextBefore) return;
    setLoadingMore(true);
    try {
      const res = await client.listScreenLogs(buildParams(nextBefore));
      setItems((prev) => {
        const base = prev ?? [];
        const seen = new Set(base.map((x) => x.id));
        return [...base, ...res.items.filter((x) => !seen.has(x.id))];
      });
      setHasMore(Boolean(res.has_more));
      setNextBefore(res.next_before);
    } catch (err) {
      handleError(err);
    } finally {
      setLoadingMore(false);
    }
  };

  const openPreview = async (log: ScreenLogItem) => {
    if (!client || !log.has_image) return;
    const reqId = ++previewReqRef.current;
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewLog(log);
    setPreviewError(null);

    const cached = imageCache.get(log.id);
    if (cached) {
      setPreviewUrl(cached.url);
      setPreviewLoading(false);
      return;
    }

    setPreviewUrl(null);
    setPreviewLoading(true);
    try {
      const { blob, contentType } = await client.fetchScreenLogImage(log.id, { signal: controller.signal, dedupe: false });
      if (reqId !== previewReqRef.current || controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      cacheImage(log.id, url, contentType);
      setPreviewUrl(url);
    } catch (err) {
      if (reqId !== previewReqRef.current || controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : '画像の取得に失敗しました。';
      setPreviewError(message);
      handleError(err, '画面ログ画像の取得に失敗しました');
    } finally {
      if (reqId === previewReqRef.current) setPreviewLoading(false);
    }
  };

  const closePreview = () => {
    previewReqRef.current += 1;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setPreviewLog(null);
    setPreviewUrl(null);
    setPreviewError(null);
    setPreviewLoading(false);
    if (focusLogId) {
      const next = withRouteParams('/screen-logs', window.location.search, { log: undefined });
      navigate(next, { replace: true });
    }
  };

  // Preload neighbors (prev/next images) into the Blob URL cache in the background.
  const preloadNeighbor = (log: ScreenLogItem | undefined) => {
    if (!client || !log || !log.has_image || imageCache.has(log.id)) return;
    void client
      .fetchScreenLogImage(log.id, { dedupe: true })
      .then(({ blob, contentType }) => {
        if (imageCache.has(log.id)) return;
        const url = URL.createObjectURL(blob);
        cacheImage(log.id, url, contentType);
      })
      .catch(() => undefined);
  };

  const imageItems = useMemo(() => (items ?? []).filter((l) => l.has_image), [items]);
  const previewIndex = previewLog ? imageItems.findIndex((l) => l.id === previewLog.id) : -1;
  const hasPrev = previewIndex > 0;
  const hasNext = previewIndex >= 0 && previewIndex < imageItems.length - 1;

  const stepPreview = (delta: -1 | 1) => {
    if (previewIndex < 0) return;
    const next = imageItems[previewIndex + delta];
    if (!next) return;
    void openPreview(next);
    const url = withRouteParams('/screen-logs', window.location.search, { log: next.id });
    navigate(url, { replace: true });
  };

  // Keyboard Esc / ← / → while preview is open
  useEffect(() => {
    if (!previewLog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closePreview();
      } else if (e.key === 'ArrowLeft') {
        if (hasPrev) stepPreview(-1);
      } else if (e.key === 'ArrowRight') {
        if (hasNext) stepPreview(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewLog, previewIndex, hasPrev, hasNext, imageItems]);

  useEffect(() => {
    if (!previewLog) return;
    preloadNeighbor(imageItems[previewIndex - 1]);
    preloadNeighbor(imageItems[previewIndex + 1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewIndex, previewLog?.id]);

  // Prefetch images inside the modal for smoother browsing is handled above.

  // Deep link: /screen-logs?log=<id> auto-opens the image preview
  useEffect(() => {
    if (!focusLogId || !client) return;
    if (previewLog?.id === focusLogId) return;
    const existing = itemsRef.current?.find((l) => l.id === focusLogId);
    if (existing) {
      if (existing.has_image) void openPreview(existing);
      return;
    }
    void (async () => {
      try {
        const one = await client.getAdminScreenLog(focusLogId);
        setItems((prev) => (prev ? [one, ...prev.filter((x) => x.id !== one.id)] : [one]));
        if (one.has_image) void openPreview(one);
      } catch (err) {
        if (!isUnsupportedApiError(err)) return;
        try {
          const res = await client.listScreenLogs({ order: 'desc', limit: PAGE_LIMIT });
          setItems(res.items);
          const hit = res.items.find((l) => l.id === focusLogId);
          if (hit?.has_image) void openPreview(hit);
        } catch {
          // ignore
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLogId, client]);

  const actorOptions = useMemo(() => {
    const listed: Principal[] = allPrincipals.filter((p) => p.kind !== 'device');
    const seen = new Set(listed.map((p) => p.id));
    for (const log of items ?? []) {
      if (log.actor_id && !seen.has(log.actor_id)) {
        seen.add(log.actor_id);
        listed.push({ id: log.actor_id, name: log.actor_name || log.actor_id, kind: 'ai', disabled: false });
      }
    }
    return listed;
  }, [allPrincipals, items]);

  const initialLoading = loading && !items;
  const list = items ?? [];

  return (
    <div>
      <PageHeader
        title="画面操作ログ"
        description="PC で行ったスクリーンショット撮影やクリック・キー入力などの画面操作履歴です。画像付きのログはその場で拡大表示できます。"
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={loading || refreshing}>
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      <div className="panel rounded-xl p-4 mb-5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-4">
          <label htmlFor="slog-device" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
            対象 PC
          </label>
          <select
            id="slog-device"
            value={deviceId}
            onChange={(e) => setDeviceId(e.target.value)}
            className={inputClass}
          >
            <option value="">すべての PC</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
        <div className="md:col-span-4">
          <label htmlFor="slog-actor" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
            実行者
          </label>
          <select
            id="slog-actor"
            value={actorId}
            onChange={(e) => setActorId(e.target.value)}
            className={inputClass}
          >
            <option value="">すべての実行者</option>
            {actorOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.kind})
              </option>
            ))}
          </select>
        </div>
        <div className="md:col-span-4">
          <p className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">画像フィルタ</p>
          <SegmentedTabs
            ariaLabel="画像フィルタ"
            value={imageFilter}
            onChange={setImageFilter}
            options={[
              { value: 'all', label: 'すべて' },
              { value: 'with_image', label: '画像あり' },
              { value: 'without_image', label: '画像なし' },
            ]}
          />
        </div>
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load()} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {initialLoading ? (
          <SkeletonRows rows={4} />
        ) : list.length === 0 ? (
          <EmptyState
            title="画面操作ログはありません"
            description="PC でスクリーンショット撮影またはウィンドウ入力を行うと、ここに履歴が表示されます。"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-5 py-3 font-medium">日時</th>
                  <th className="px-4 py-3 font-medium">操作内容</th>
                  <th className="px-4 py-3 font-medium">実行者</th>
                  <th className="px-4 py-3 font-medium">PC / ウィンドウ</th>
                  <th className="px-4 py-3 font-medium">画像</th>
                  <th className="px-5 py-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {list.map((log) => {
                  const summary =
                    log.payload_summary ||
                    formatInputActionSummary(log.action_detail) ||
                    describeScreenAction(log.action);
                  const focused = log.id === focusLogId;
                  return (
                    <tr
                      key={log.id}
                      id={`screen-log-${log.id}`}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                        focused ? 'bg-blue-50/60 dark:bg-blue-950/20' : ''
                      }`}
                    >
                      <td className="px-5 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap" title={formatDateTime(log.at)}>
                        <div>{formatDateTime(log.at)}</div>
                        <div className="text-[11px]">{formatRelativeTime(log.at)}</div>
                      </td>
                      <td className="px-4 py-3 max-w-[260px]">
                        <div className="text-xs text-slate-900 dark:text-slate-100 break-words">{summary}</div>
                        {log.action_detail != null && (
                          <ActionDetailBlock
                            actionDetail={log.action_detail}
                            windowTitle={log.window_title}
                            windowId={log.window_id}
                            app={log.app}
                            className="mt-1.5 p-2"
                          />
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <EntityName id={log.actor_id} fallback={log.actor_name} showKind />
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div>
                          <EntityName id={log.device_id} fallback={log.device_name} />
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 break-words max-w-full min-w-0">
                          <WindowLabel windowId={log.window_id} windowTitle={log.window_title} app={log.app} />
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        {log.has_image ? (
                          <div className="space-y-0.5">
                            <StatusText tone="ok">あり</StatusText>
                            <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {log.width && log.height ? `${log.width}×${log.height}` : ''} {log.size ? `· ${formatBytes(log.size)}` : ''}
                            </div>
                          </div>
                        ) : (
                          <StatusText tone="muted">なし</StatusText>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right">
                        {log.has_image && (
                          <Button size="sm" variant="secondary" onClick={() => void openPreview(log)}>
                            <Eye className="w-3.5 h-3.5" />
                            画像を見る
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {hasMore && !initialLoading && (
        <div className="mt-5 flex justify-center">
          <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? '読み込み中...' : 'さらに古いログを読み込む'}
          </Button>
        </div>
      )}

      {previewLog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-slate-950/70" onClick={closePreview} aria-hidden="true" />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`画面操作ログ ${previewLog.id} の画像`}
            className="relative z-10 w-full max-w-5xl max-h-[90vh] overflow-auto rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl p-5 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-slate-400 shrink-0" />
                  {previewLog.payload_summary || formatInputActionSummary(previewLog.action_detail) || describeScreenAction(previewLog.action)}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>
                    実行者: <EntityName id={previewLog.actor_id} fallback={previewLog.actor_name} />
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    PC: <EntityName id={previewLog.device_id} fallback={previewLog.device_name} />
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="min-w-0 break-words">
                    <WindowLabel windowId={previewLog.window_id} windowTitle={previewLog.window_title} app={previewLog.app} showCopy />
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatDateTime(previewLog.at)}</span>
                </p>
                {previewLog.action_detail != null && (
                  <ActionDetailBlock
                    actionDetail={previewLog.action_detail}
                    windowTitle={previewLog.window_title}
                    windowId={previewLog.window_id}
                    app={previewLog.app}
                    className="mt-2"
                  />
                )}
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  ログ詳細:{' '}
                  <RefLink type="screen_log" id={previewLog.id} label="#画面操作ログ" showTypeBadge={false} showCopy />
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!hasPrev}
                  onClick={() => stepPreview(-1)}
                  aria-label="前の画像 (←)"
                  title="前の画像 (←)"
                >
                  <ChevronLeft className="w-4 h-4" />
                </Button>
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                  {previewIndex >= 0 ? `${previewIndex + 1} / ${imageItems.length}` : ''}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!hasNext}
                  onClick={() => stepPreview(1)}
                  aria-label="次の画像 (→)"
                  title="次の画像 (→)"
                >
                  <ChevronRight className="w-4 h-4" />
                </Button>
                <Button size="sm" variant="ghost" onClick={closePreview} aria-label="画像プレビューを閉じる">
                  <X className="w-4 h-4" />
                </Button>
              </div>
            </div>

            {previewLoading ? (
              <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
                画像を読み込み中...
              </div>
            ) : previewError ? (
              <ErrorNotice
                title="画像を取得できませんでした"
                detail={previewError}
                onRetry={() => void openPreview(previewLog)}
              />
            ) : previewUrl ? (
              <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950">
                <img
                  src={previewUrl}
                  alt={`画面操作ログ ${previewLog.id} のスクリーンショット`}
                  className="w-full h-auto block"
                />
              </div>
            ) : null}
            <p className="text-[11px] text-slate-400 dark:text-slate-500">Esc で閉じる · ← / → で前後の画像へ移動</p>
          </div>
        </div>
      )}
    </div>
  );
}
