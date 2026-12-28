import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Image as ImageIcon, RefreshCw, X } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatBytes, formatDateTime, formatRelativeTime } from '../lib/rules';
import type { Cursor, DeviceInfo, Principal, ScreenLogItem } from '../types/mcphub';
import { EntityName } from '../components/EntityName';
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

export function ScreenLogsView() {
  const { client, pushToast, handleError } = useHub();
  const [items, setItems] = useState<ScreenLogItem[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [principals, setPrincipals] = useState<Principal[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<Cursor | undefined>(undefined);

  const [deviceId, setDeviceId] = useState('');
  const [actorId, setActorId] = useState('');
  const [imageFilter, setImageFilter] = useState<'all' | 'with_image' | 'without_image'>('all');

  const [previewLog, setPreviewLog] = useState<ScreenLogItem | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewSeqRef = useRef(0);

  const revokePreviewUrl = () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
  };

  useEffect(() => {
    // Revoke any live Blob URL when the view unmounts.
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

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
    setLoading(true);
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
    }
  };

  useEffect(() => {
    if (!client) return;
    void Promise.all([
      client.listDevices().catch(() => [] as DeviceInfo[]),
      client.listPrincipals().catch(() => [] as Principal[]),
    ]).then(([dv, pr]) => {
      setDevices(dv);
      setPrincipals(pr);
    });
  }, [client]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, deviceId, actorId, imageFilter]);

  const loadMore = async () => {
    if (!client || loadingMore || !nextBefore) return;
    setLoadingMore(true);
    try {
      const res = await client.listScreenLogs(buildParams(nextBefore));
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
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
    const seq = ++previewSeqRef.current;
    revokePreviewUrl();
    setPreviewLog(log);
    setPreviewError(null);
    setPreviewLoading(true);
    try {
      const { blob } = await client.fetchScreenLogImage(log.id);
      if (seq !== previewSeqRef.current) return; // closed or superseded while fetching
      const url = URL.createObjectURL(blob);
      previewUrlRef.current = url;
      setPreviewUrl(url);
    } catch (err) {
      if (seq !== previewSeqRef.current) return;
      const message = err instanceof Error ? err.message : '画像の取得に失敗しました。';
      setPreviewError(message);
      handleError(err, '画面ログ画像の取得に失敗しました');
    } finally {
      if (seq === previewSeqRef.current) setPreviewLoading(false);
    }
  };

  const closePreview = () => {
    previewSeqRef.current += 1;
    revokePreviewUrl();
    setPreviewLog(null);
    setPreviewError(null);
    setPreviewLoading(false);
  };

  const actorOptions = useMemo(() => {
    const listed = principals.filter((p) => p.kind !== 'device');
    const seen = new Set(listed.map((p) => p.id));
    for (const log of items) {
      if (log.actor_id && !seen.has(log.actor_id)) {
        seen.add(log.actor_id);
        listed.push({ id: log.actor_id, name: log.actor_id, kind: 'ai', disabled: false });
      }
    }
    return listed;
  }, [principals, items]);

  return (
    <div>
      <PageHeader
        title="画面操作ログ"
        description="v0.2.0 のスクリーンショット付き画面操作ログ（/api/admin/screen/logs）。撮影画像は本人鍵署名付きの管理API（/image）から都度取得し、Blob URL として表示後に破棄します。"
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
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
        {loading ? (
          <SkeletonRows rows={4} />
        ) : items.length === 0 ? (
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
                  <th className="px-4 py-3 font-medium">操作</th>
                  <th className="px-4 py-3 font-medium">実行者</th>
                  <th className="px-4 py-3 font-medium">PC / ウィンドウ</th>
                  <th className="px-4 py-3 font-medium">画像</th>
                  <th className="px-5 py-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {items.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap" title={formatDateTime(log.at)}>
                      <div>{formatDateTime(log.at)}</div>
                      <div className="text-[11px]">{formatRelativeTime(log.at)}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-mono text-xs text-slate-900 dark:text-slate-100">{log.action}</span>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">{log.actor_kind}</div>
                    </td>
                    <td className="px-4 py-3 text-xs whitespace-nowrap">
                      <EntityName id={log.actor_id} />
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div>
                        <EntityName id={log.device_id} />
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {log.window_id || '—'}
                        {log.capture_id ? ` · ${log.capture_id}` : ''}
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
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {hasMore && !loading && (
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
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <ImageIcon className="w-4 h-4 text-slate-400 shrink-0" />
                  画面操作ログ画像
                </h2>
                <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
                  {previewLog.id} · {previewLog.action} · {formatDateTime(previewLog.at)} · {previewLog.device_id} /{' '}
                  {previewLog.window_id}
                </p>
              </div>
              <Button size="sm" variant="ghost" onClick={closePreview} aria-label="画像プレビューを閉じる">
                <X className="w-4 h-4" />
              </Button>
            </div>

            {previewLoading ? (
              <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
                署名付きリクエストで画像を取得中...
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
          </div>
        </div>
      )}
    </div>
  );
}
