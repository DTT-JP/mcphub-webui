import { useEffect, useMemo, useRef, useState } from 'react';
import { Radio, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useHub } from '../context/HubContext';
import {
  decodeCursorSeq,
  encodeCursorSeq,
  fetchAllLatestAudit,
  formatDateTime,
} from '../lib/rules';
import type { AuditEntry, AuditListParams, Cursor } from '../types/mcphub';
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

export function AuditView() {
  const { client, resolveEntity, handleError } = useHub();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [nextAfter, setNextAfter] = useState<Cursor>(0);
  const [hitCap, setHitCap] = useState(false);
  const [pagesLoaded, setPagesLoaded] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [resultFilter, setResultFilter] = useState<'all' | 'allowed' | 'denied'>('all');
  const [query, setQuery] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [actorFilter, setActorFilter] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [targetFilter, setTargetFilter] = useState('');

  // v0.2.0 SSE (/api/admin/events)
  const [live, setLive] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const entriesRef = useRef<AuditEntry[]>([]);
  entriesRef.current = entries;

  const buildFilters = (): AuditListParams => ({
    order: 'asc',
    limit: 200,
    result:
      resultFilter === 'allowed' ? 'allow' : resultFilter === 'denied' ? 'deny' : undefined,
    q: query.trim() || undefined,
    actor: actorFilter.trim() || undefined,
    action: actionFilter.trim() || undefined,
    target: targetFilter.trim() || undefined,
  });

  const mergeEntries = (incoming: AuditEntry[]) => {
    setEntries((prev) => {
      const bySeq = new Map<number, AuditEntry>();
      for (const item of prev) bySeq.set(item.seq, item);
      for (const item of incoming) bySeq.set(item.seq, item);
      return Array.from(bySeq.values()).sort((a, b) => b.seq - a.seq);
    });
  };

  const loadInitial = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const filters = buildFilters();
      const res = await fetchAllLatestAudit((after) => client.listAudit({ ...filters, after }));
      setEntries(res.items);
      setNextAfter(res.nextAfter);
      setHitCap(res.hitCap);
      setPagesLoaded(res.pagesLoaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : '監査ログの取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  const loadMore = async () => {
    if (!client || !hitCap) return;
    setLoadingMore(true);
    try {
      const filters = buildFilters();
      const res = await fetchAllLatestAudit(
        (after) => client.listAudit({ ...filters, after }),
        { startAfter: nextAfter },
      );
      if (res.items.length > 0) {
        mergeEntries(res.items);
      }
      setNextAfter(res.nextAfter);
      setHitCap(res.hitCap);
      setPagesLoaded((p) => p + res.pagesLoaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : '追加ログの取得に失敗しました。');
    } finally {
      setLoadingMore(false);
    }
  };

  const stopLive = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLive(false);
    setConnecting(false);
    setConnected(false);
  };

  const startLive = () => {
    if (!client || live) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setLive(true);
    setConnecting(true);
    setConnected(false);
    setLiveError(null);
    const currentMax = entriesRef.current.reduce((m, e) => Math.max(m, e.seq), 0);
    void client
      .streamAdminEvents({
        signal: controller.signal,
        lastEventId: currentMax > 0 ? currentMax : undefined,
        onConnected: () => {
          if (controller.signal.aborted) return;
          setConnecting(false);
          setConnected(true);
        },
        onEvent: (ev) => {
          if (controller.signal.aborted) return;
          setEntries((prev) => {
            if (prev.some((x) => x.seq === ev.seq)) return prev;
            return [ev, ...prev].sort((a, b) => b.seq - a.seq);
          });
          setNextAfter((prev) => {
            const prevSeq = decodeCursorSeq(prev) ?? 0;
            return ev.seq > prevSeq ? encodeCursorSeq(ev.seq) : prev;
          });
        },
        onError: (err) => {
          if (controller.signal.aborted) return;
          setLiveError(err.message);
          setLive(false);
          setConnecting(false);
          setConnected(false);
          abortRef.current = null;
        },
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setLiveError(err instanceof Error ? err.message : 'ライブ更新の接続に失敗しました。');
        setLive(false);
        setConnecting(false);
        setConnected(false);
        abortRef.current = null;
        handleError(err, 'ライブ更新の接続に失敗しました');
      });
  };

  useEffect(() => {
    void loadInitial();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, resultFilter]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (resultFilter === 'allowed' && !e.allowed) return false;
      if (resultFilter === 'denied' && e.allowed) return false;
      if (actorFilter.trim() && e.actor_id !== actorFilter.trim()) return false;
      if (actionFilter.trim() && !e.action.startsWith(actionFilter.trim())) return false;
      if (targetFilter.trim() && e.target !== targetFilter.trim()) return false;
      if (!q) return true;
      const actorName = resolveEntity(e.actor_id).name.toLowerCase();
      const targetName = resolveEntity(e.target).name.toLowerCase();
      return (
        e.action.toLowerCase().includes(q) ||
        e.actor_id.toLowerCase().includes(q) ||
        actorName.includes(q) ||
        e.target.toLowerCase().includes(q) ||
        targetName.includes(q) ||
        e.detail.toLowerCase().includes(q)
      );
    });
  }, [entries, resultFilter, query, actorFilter, actionFilter, targetFilter, resolveEntity]);

  return (
    <div>
      <PageHeader
        title="監査ログ"
        description="v0.2.0 の一覧クエリ（order / limit / before / after / q / actor / action / target / result）で絞り込み、最新ページまで自動取得して新しい順で表示します。ライブ更新は署名付き SSE（/api/admin/events）を使用します。"
        actions={
          <>
            <Button
              variant={live ? 'danger' : 'secondary'}
              onClick={() => (live ? stopLive() : startLive())}
              disabled={loading || loadingMore}
              title="署名付き GET /api/admin/events で新しい監査イベントをリアルタイム受信します"
            >
              <Radio className={`w-4 h-4 ${connected ? 'text-emerald-500' : ''}`} />
              {live ? (connecting ? '接続中...' : 'ライブ更新を停止') : 'ライブ更新を開始'}
            </Button>
            {hitCap && (
              <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore || loading}>
                続きを取得
              </Button>
            )}
            <Button variant="secondary" onClick={() => void loadInitial()} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              最新まで再読込
            </Button>
          </>
        }
      />

      <div className="mb-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <SegmentedTabs
            ariaLabel="監査結果フィルタ"
            value={resultFilter}
            onChange={setResultFilter}
            options={[
              { value: 'all', label: 'すべて' },
              { value: 'allowed', label: '許可' },
              { value: 'denied', label: '拒否' },
            ]}
          />
          <input
            type="search"
            aria-label="監査ログを検索"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void loadInitial();
            }}
            placeholder="操作・主体・対象・詳細を検索（Enterで再読込）"
            className={`${inputClass} sm:max-w-xs`}
          />
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            詳細フィルタ
          </Button>
          {live && (
            <span className="text-xs font-mono text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
              <Radio className="w-3.5 h-3.5" />
              {connected ? 'LIVE 接続中' : connecting ? '接続中...' : '再接続待ち'}
            </span>
          )}
          {!loading && entries.length > 0 && (
            <p className="text-xs text-slate-500 dark:text-slate-400 sm:ml-auto font-mono tabular-nums">
              最新 seq #{entries[0]?.seq ?? 0}（{pagesLoaded} ページ取得{hitCap ? '・上限到達' : ''}）
            </p>
          )}
        </div>

        {showAdvanced && (
          <div className="panel rounded-xl p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-3">
              <label htmlFor="audit-actor" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                実行者ID（完全一致）
              </label>
              <input
                id="audit-actor"
                type="text"
                value={actorFilter}
                onChange={(e) => setActorFilter(e.target.value)}
                placeholder="owner_..."
                className={`${inputClass} font-mono text-xs`}
              />
            </div>
            <div className="md:col-span-3">
              <label htmlFor="audit-action" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                操作（前方一致）
              </label>
              <input
                id="audit-action"
                type="text"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                placeholder="approval."
                className={`${inputClass} font-mono text-xs`}
              />
            </div>
            <div className="md:col-span-3">
              <label htmlFor="audit-target" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                対象（完全一致）
              </label>
              <input
                id="audit-target"
                type="text"
                value={targetFilter}
                onChange={(e) => setTargetFilter(e.target.value)}
                placeholder="apr_..."
                className={`${inputClass} font-mono text-xs`}
              />
            </div>
            <div className="md:col-span-3">
              <Button variant="primary" className="w-full" onClick={() => void loadInitial()} disabled={loading}>
                適用して再読込
              </Button>
            </div>
          </div>
        )}

        {liveError && (
          <p className="text-xs text-amber-700 dark:text-amber-300">ライブ更新: {liveError}</p>
        )}
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="監査ログの取得に失敗しました" detail={error} onRetry={() => void loadInitial()} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {loading ? (
          <SkeletonRows rows={6} />
        ) : filtered.length === 0 ? (
          <EmptyState title="条件に一致するログはありません" description="フィルタを解除するか、新着ログを取得してください。" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-3 font-medium">seq</th>
                  <th className="px-4 py-3 font-medium">時刻</th>
                  <th className="px-4 py-3 font-medium">操作</th>
                  <th className="px-4 py-3 font-medium">主体</th>
                  <th className="px-4 py-3 font-medium">対象</th>
                  <th className="px-4 py-3 font-medium">詳細</th>
                  <th className="px-4 py-3 font-medium text-right">結果</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filtered.map((row) => (
                  <tr key={row.seq} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                      {row.seq}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(row.at)}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {row.action}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      <EntityName id={row.actor_id} />
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 max-w-[200px]">
                      <EntityName id={row.target} />
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-400 max-w-[260px] truncate" title={row.detail}>
                      {row.detail || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <StatusText tone={row.allowed ? 'ok' : 'error'}>
                        {row.allowed ? '許可' : '拒否'}
                      </StatusText>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
