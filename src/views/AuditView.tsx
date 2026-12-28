import { useEffect, useMemo, useRef, useState } from 'react';
import { Radio, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import {
  describeAuditAction,
  encodeCursorSeq,
  formatDateTime,
  isAuditNoise,
  isUnsupportedApiError,
} from '../lib/rules';
import { getRouteParam, withRouteParams } from '../lib/route';
import type { AuditEntry, AuditListParams, Cursor } from '../types/mcphub';
import { EntityName } from '../components/EntityName';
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

const PAGE_LIMIT = 200;

export function AuditView() {
  const { client, route, navigate, subscribeEvents, sseStatus, handleError } = useHub();
  const search = route.search;
  const focusSeq = Number(getRouteParam(search, 'seq') || '') || 0;

  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const entriesRef = useRef<AuditEntry[] | null>(null);
  entriesRef.current = entries;
  const [nextBefore, setNextBefore] = useState<Cursor | undefined>(undefined);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [resultFilter, setResultFilter] = useState<'all' | 'allowed' | 'denied'>(
    getRouteParam(search, 'result') === 'allow' ? 'allowed' : getRouteParam(search, 'result') === 'deny' ? 'denied' : 'all',
  );
  const [query, setQuery] = useState(getRouteParam(search, 'q'));
  const [debouncedQuery, setDebouncedQuery] = useState(getRouteParam(search, 'q'));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [actorFilter, setActorFilter] = useState(getRouteParam(search, 'actor'));
  const [actionFilter, setActionFilter] = useState(getRouteParam(search, 'action'));
  const [targetFilter, setTargetFilter] = useState(getRouteParam(search, 'target'));
  const [hideNoise, setHideNoise] = useState(getRouteParam(search, 'noise') !== '0');
  const [actionTypes, setActionTypes] = useState<string[]>([]);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);

  // Debounce the free-text search (300ms)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Sync filters to URL (deep-linkable)
  useEffect(() => {
    const next = withRouteParams('/audit', search, {
      result: resultFilter === 'allowed' ? 'allow' : resultFilter === 'denied' ? 'deny' : undefined,
      q: debouncedQuery.trim() || undefined,
      actor: actorFilter.trim() || undefined,
      action: actionFilter.trim() || undefined,
      target: targetFilter.trim() || undefined,
      noise: hideNoise ? undefined : '0',
      seq: focusSeq || undefined,
    });
    if (next !== `/audit${search}`) navigate(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultFilter, debouncedQuery, actorFilter, actionFilter, targetFilter, hideNoise]);

  const buildFilters = (): AuditListParams => ({
    order: 'desc',
    limit: PAGE_LIMIT,
    result: resultFilter === 'allowed' ? 'allow' : resultFilter === 'denied' ? 'deny' : undefined,
    q: debouncedQuery.trim() || undefined,
    actor: actorFilter.trim() || undefined,
    action: actionFilter.trim() || undefined,
    target: targetFilter.trim() || undefined,
  });

  // Load a single descending page (200) with server-side filters; stale-while-revalidate.
  const loadPage = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (!entriesRef.current) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const res = await client.listAudit(buildFilters(), opts);
      setEntries(res.items);
      const last = res.items[res.items.length - 1];
      const more = res.has_more ?? (res.items.length >= PAGE_LIMIT);
      setHasMore(Boolean(more));
      setNextBefore(res.next_before ?? (more && last ? encodeCursorSeq(last.seq) : undefined));
    } catch (err) {
      setError(err instanceof Error ? err.message : '監査ログの取得に失敗しました。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Reload when server-side filters change
  useEffect(() => {
    void loadPage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, resultFilter, debouncedQuery, actorFilter, actionFilter, targetFilter]);

  // Action type suggestions (v0.2.1 endpoint; ignored on older Hubs)
  useEffect(() => {
    if (!client) return;
    void client
      .listAuditActionTypes()
      .then((types) => setActionTypes(types))
      .catch((err) => {
        if (!isUnsupportedApiError(err)) {
          // ignore transient errors; suggestions are optional
        }
      });
  }, [client]);

  // #19: on stream reconnect or returning from a hidden tab, refetch the latest audit page (skipCache).
  // Live `audit` rows themselves are prepended immediately by the subscription below.
  useLiveEvents({
    events: [],
    debounceMs: 200,
    reload: (reason) => {
      if (reason === 'event') return;
      void loadPage({ skipCache: true });
    },
  });

  // Auto-connected shared SSE (HubContext handles reconnect backoff) -> prepend live audit entries.
  useEffect(() => {
    return subscribeEvents((ev) => {
      if (ev.event !== 'audit') return;
      const row = ev.data as AuditEntry | null;
      if (!row || typeof row !== 'object' || typeof row.seq !== 'number') return;
      // light client-side match for the current filters
      if (resultFilter === 'allowed' && !row.allowed) return;
      if (resultFilter === 'denied' && row.allowed) return;
      const actorNeedle = actorFilter.trim();
      if (actorNeedle && row.actor_id !== actorNeedle) return;
      const actionNeedle = actionFilter.trim();
      if (actionNeedle && !row.action.startsWith(actionNeedle)) return;
      const targetNeedle = targetFilter.trim();
      if (targetNeedle && row.target !== targetNeedle) return;
      setEntries((prev) => {
        const base = prev ?? [];
        if (base.some((x) => x.seq === row.seq)) return base;
        return [row, ...base].sort((a, b) => b.seq - a.seq);
      });
    });
  }, [subscribeEvents, resultFilter, actorFilter, actionFilter, targetFilter]);

  const loadMore = async () => {
    if (!client || loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const res = await client.listAudit({ ...buildFilters(), before: nextBefore });
      setEntries((prev) => {
        const base = prev ?? [];
        const seen = new Set(base.map((x) => x.seq));
        return [...base, ...res.items.filter((x) => !seen.has(x.seq))].sort((a, b) => b.seq - a.seq);
      });
      const last = res.items[res.items.length - 1];
      const more = res.has_more ?? (res.items.length >= PAGE_LIMIT);
      setHasMore(Boolean(more));
      setNextBefore(res.next_before ?? (more && last ? encodeCursorSeq(last.seq) : undefined));
    } catch (err) {
      handleError(err);
    } finally {
      setLoadingMore(false);
    }
  };

  // Deep link: ?seq=<n>
  useEffect(() => {
    if (!focusSeq) return;
    setSelectedSeq(focusSeq);
    const el = document.getElementById(`audit-seq-${focusSeq}`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusSeq, entries]);

  const allEntries = entries ?? [];
  const visible = useMemo(
    () => (hideNoise ? allEntries.filter((e) => !isAuditNoise(e)) : allEntries),
    [allEntries, hideNoise],
  );
  const noiseHiddenCount = allEntries.length - visible.length;
  const selected = useMemo(
    () => allEntries.find((e) => e.seq === selectedSeq) ?? null,
    [allEntries, selectedSeq],
  );
  const initialLoading = loading && !entries;
  const focusedMissing = focusSeq > 0 && entries !== null && !allEntries.some((e) => e.seq === focusSeq);

  return (
    <div>
      <PageHeader
        title="監査ログ"
        description="誰が・いつ・何をしたかを記録した履歴です。新しい順に200件ずつ表示し、検索や絞り込みはサーバー側で行います。新着ログは自動で反映されます。"
        actions={
          <Button variant="secondary" onClick={() => void loadPage({ skipCache: true })} disabled={loading || refreshing}>
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
            最新を再読込
          </Button>
        }
      />

      <div className="mb-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 flex-wrap">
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
            placeholder="操作・主体・対象・詳細を検索"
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
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={hideNoise}
              onChange={(e) => setHideNoise(e.target.checked)}
            />
            <span>閲覧ログを隠す</span>
          </label>
          <span
            className={`inline-flex items-center gap-1 text-xs font-mono ${
              sseStatus === 'connected'
                ? 'text-emerald-700 dark:text-emerald-400'
                : sseStatus === 'connecting' || sseStatus === 'reconnecting'
                  ? 'text-amber-700 dark:text-amber-300'
                  : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            {sseStatus === 'connected' ? 'LIVE 接続中' : sseStatus === 'reconnecting' ? '再接続中…' : sseStatus === 'connecting' ? '接続中…' : 'オフライン'}
          </span>
          {!initialLoading && entries !== null && (
            <p className="text-xs text-slate-500 dark:text-slate-400 sm:ml-auto font-mono tabular-nums">
              表示 {visible.length} 件{noiseHiddenCount > 0 ? `（閲覧ログ ${noiseHiddenCount} 件を非表示）` : ''}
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
                placeholder="主体ID"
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
                list="audit-action-types"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                placeholder="例: approval."
                className={`${inputClass} font-mono text-xs`}
              />
              <datalist id="audit-action-types">
                {actionTypes.map((a) => (
                  <option key={a} value={a} />
                ))}
              </datalist>
            </div>
            <div className="md:col-span-3">
              <label htmlFor="audit-target" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                対象ID（完全一致）
              </label>
              <input
                id="audit-target"
                type="text"
                value={targetFilter}
                onChange={(e) => setTargetFilter(e.target.value)}
                placeholder="対象のID"
                className={`${inputClass} font-mono text-xs`}
              />
            </div>
            <div className="md:col-span-3 flex gap-2">
              <Button
                variant="secondary"
                className="flex-1"
                onClick={() => {
                  setActorFilter('');
                  setActionFilter('');
                  setTargetFilter('');
                  setQuery('');
                }}
              >
                クリア
              </Button>
              <Button variant="primary" className="flex-1" onClick={() => void loadPage()} disabled={loading || refreshing}>
                適用
              </Button>
            </div>
          </div>
        )}
        {focusedMissing && (
          <p className="text-xs text-amber-700 dark:text-amber-300">
            seq #{focusSeq} は現在読み込んでいる範囲に見つかりませんでした。「もっと読み込む」か検索で絞り込んでください。
          </p>
        )}
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="監査ログの取得に失敗しました" detail={error} onRetry={() => void loadPage()} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {initialLoading ? (
          <SkeletonRows rows={6} />
        ) : visible.length === 0 ? (
          <EmptyState
            title="条件に一致するログはありません"
            description={hideNoise && noiseHiddenCount > 0 ? '閲覧ログのみが該当しました。「閲覧ログを隠す」を外すと表示されます。' : 'フィルタを解除するか、新着ログを取得してください。'}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-4 py-3 font-medium">時刻</th>
                  <th className="px-4 py-3 font-medium">操作</th>
                  <th className="px-4 py-3 font-medium">主体</th>
                  <th className="px-4 py-3 font-medium">対象</th>
                  <th className="px-4 py-3 font-medium">詳細</th>
                  <th className="px-4 py-3 font-medium text-right">結果</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {visible.map((row) => {
                  const focused = row.seq === focusSeq || row.seq === selectedSeq;
                  return (
                    <tr
                      key={row.seq}
                      id={`audit-seq-${row.seq}`}
                      onClick={() => setSelectedSeq(row.seq)}
                      className={`cursor-pointer transition-colors ${
                        focused
                          ? 'bg-blue-50/70 dark:bg-blue-950/25'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        <div>{formatDateTime(row.at)}</div>
                        <div className="text-[10px] text-slate-400">#{row.seq}</div>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        <div>{describeAuditAction(row.action)}</div>
                        <div className="font-mono text-[10px] text-slate-400">{row.action}</div>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        <EntityName id={row.actor_id} fallback={row.actor_name} />
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 max-w-[220px]">
                        {row.target_label ? (
                          <RefLink
                            type={row.target_type}
                            id={row.target}
                            label={row.target_label}
                            showTypeBadge={false}
                            showCopy={false}
                          />
                        ) : row.target ? (
                          <EntityName id={row.target} />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-400 max-w-[260px] truncate" title={row.detail}>
                        {row.detail || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <StatusText tone={row.allowed ? 'ok' : 'error'}>
                          {row.allowed ? '許可' : '拒否'}
                        </StatusText>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {hasMore && !initialLoading && (
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex justify-center">
            <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? '読み込み中...' : 'もっと読み込む（さらに古い200件）'}
            </Button>
          </div>
        )}
      </div>

      {/* Readable detail drawer */}
      {selected && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div className="fixed inset-0 bg-slate-950/40" onClick={() => setSelectedSeq(null)} aria-hidden="true" />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={`監査ログ #${selected.seq} の詳細`}
            className="relative z-10 w-full max-w-lg h-full overflow-y-auto bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {describeAuditAction(selected.action)}
                </h2>
                <p className="mt-0.5 text-xs font-mono text-slate-500 dark:text-slate-400">
                  #{selected.seq} · {selected.action} · {formatDateTime(selected.at)}
                </p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => setSelectedSeq(null)} aria-label="詳細を閉じる">
                <X className="w-4 h-4" />
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <StatusText tone={selected.allowed ? 'ok' : 'error'}>
                {selected.allowed ? '許可' : '拒否'}
              </StatusText>
              {isAuditNoise(selected) && (
                <span className="inline-flex items-center rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
                  閲覧ログ
                </span>
              )}
            </div>

            <dl className="space-y-2 text-xs">
              <div>
                <dt className="text-slate-500 dark:text-slate-400">実行者</dt>
                <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                  <EntityName id={selected.actor_id} fallback={selected.actor_name} showKind />
                </dd>
              </div>
              <div>
                <dt className="text-slate-500 dark:text-slate-400">対象</dt>
                <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                  {selected.target_label ? (
                    <RefLink type={selected.target_type} id={selected.target} label={selected.target_label} />
                  ) : selected.target ? (
                    <RefLink id={selected.target} label={selected.target} type={selected.target_type} />
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
            </dl>

            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">詳細</p>
              <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-all [overflow-wrap:anywhere] overflow-x-auto max-w-full">
                {selected.detail || '（詳細なし）'}
              </pre>
            </div>

            <div className="flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  navigate(`/audit?seq=${selected.seq}`);
                }}
              >
                このログへのリンク
              </Button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
