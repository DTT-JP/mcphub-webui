import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image as ImageIcon, Radio, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { useIsMobile } from '../hooks/useIsMobile';
import type { HubClientAdapter } from '../lib/api';
import {
  LOG_KIND_GROUPS,
  buildLogsApiQuery,
  defaultLogFilters,
  encodeLogCursor,
  filterLogItems,
  filterLogsByPeriod,
  findLogByFocus,
  focusForItem,
  focusToQuery,
  logItemCursor,
  logKindLabel,
  logsKindsForGroup,
  mergeLogItems,
  mergeLogResponses,
  parseLogFocus,
  resolveLogKindGroup,
  unifiedLogFromAudit,
  unifiedLogFromJobEvent,
  unifiedLogFromScreenLog,
  upsertLiveLogItem,
  type LogFilters,
  type LogKindGroupValue,
} from '../lib/logs';
import { encodeCursorSeq, formatDateTime, formatRelativeTime, isUnsupportedApiError } from '../lib/rules';
import { getRouteParam, withRouteParams } from '../lib/route';
import type {
  AuditEntry,
  AuditListParams,
  Cursor,
  DeviceInfo,
  Principal,
  ScreenLogItem,
  ScreenLogListParams,
  UnifiedLogItem,
  UnifiedLogListResponse,
} from '../types/mcphub';
import { EntityName } from '../components/EntityName';
import { LogDetailDrawer, LogKindBadge, preloadLogImage } from '../components/LogDetailDrawer';
import { WindowLabel } from '../components/WindowLabel';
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

/** Legacy fallback page size (older Hubs without GET /api/admin/logs). */
const LEGACY_AUDIT_LIMIT = 200;
const LEGACY_SCREEN_LIMIT = 100;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function LogsView() {
  const { client, route, navigate, subscribeEvents, allPrincipals, sseStatus, handleError } = useHub();
  const search = route.search;
  const isMobile = useIsMobile();

  // ---- Filters (URL-synced, deep-linkable) ----
  const [kindGroup, setKindGroup] = useState<LogKindGroupValue>(() => resolveLogKindGroup(getRouteParam(search, 'kind')).value);
  const [resultFilter, setResultFilter] = useState<'all' | 'allowed' | 'denied'>(() =>
    getRouteParam(search, 'result') === 'allow' ? 'allowed' : getRouteParam(search, 'result') === 'deny' ? 'denied' : 'all',
  );
  const [actorFilter, setActorFilter] = useState(() => getRouteParam(search, 'actor'));
  const [deviceFilter, setDeviceFilter] = useState(() => getRouteParam(search, 'device'));
  const [fromDate, setFromDate] = useState(() => getRouteParam(search, 'from'));
  const [toDate, setToDate] = useState(() => getRouteParam(search, 'to'));
  const [query, setQuery] = useState(() => getRouteParam(search, 'q'));
  const [debouncedQuery, setDebouncedQuery] = useState(() => getRouteParam(search, 'q'));
  const [hideNoise, setHideNoise] = useState(() => getRouteParam(search, 'noise') !== '0');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // ---- Data ----
  const [items, setItems] = useState<UnifiedLogItem[] | null>(null);
  const itemsRef = useRef<UnifiedLogItem[] | null>(null);
  itemsRef.current = items;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<Cursor | undefined>(undefined);
  const [fallback, setFallback] = useState(false);
  const fallbackRef = useRef(false);
  fallbackRef.current = fallback;
  const legacyCursorsRef = useRef<{ audit?: Cursor; screen?: Cursor }>({});
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const focus = useMemo(() => parseLogFocus(search), [search]);

  // Debounce the free-text search (300ms)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Sync filters to URL (deep-linkable); focus params (?seq/?log/?job) are untouched.
  useEffect(() => {
    const next = withRouteParams('/audit', search, {
      kind: kindGroup === 'all' ? undefined : kindGroup,
      result: resultFilter === 'allowed' ? 'allow' : resultFilter === 'denied' ? 'deny' : undefined,
      actor: actorFilter.trim() || undefined,
      device: deviceFilter || undefined,
      from: fromDate || undefined,
      to: toDate || undefined,
      q: debouncedQuery.trim() || undefined,
      noise: hideNoise ? undefined : '0',
    });
    if (next !== `/audit${search}`) navigate(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kindGroup, resultFilter, actorFilter, deviceFilter, fromDate, toDate, debouncedQuery, hideNoise]);

  const filters: LogFilters = useMemo(
    () =>
      defaultLogFilters({
        kindGroup,
        result: resultFilter,
        actor: actorFilter.trim(),
        deviceId: deviceFilter,
        q: debouncedQuery.trim(),
        from: fromDate,
        to: toDate,
        hideNoise,
      }),
    [kindGroup, resultFilter, actorFilter, deviceFilter, debouncedQuery, fromDate, toDate, hideNoise],
  );
  const filtersRef = useRef(filters);
  filtersRef.current = filters;

  // Device options for the PC filter
  useEffect(() => {
    if (!client) return;
    void client
      .listDevices()
      .then((dv) => setDevices(dv))
      .catch(() => setDevices([]));
  }, [client]);

  /** Legacy fallback: merge /api/admin/audit + /api/admin/screen/logs into the unified shape. */
  const loadLegacyPage = useCallback(
    async (activeClient: HubClientAdapter, append: boolean, skipCache?: boolean) => {
      const f = filtersRef.current;
      const cur = append ? legacyCursorsRef.current : {};
      const auditParams: AuditListParams = {
        order: 'desc',
        limit: LEGACY_AUDIT_LIMIT,
        before: cur.audit,
        result: f.result === 'allowed' ? 'allow' : f.result === 'denied' ? 'deny' : undefined,
        actor: f.actor || undefined,
        q: f.q || undefined,
      };
      const screenParams: ScreenLogListParams = {
        order: 'desc',
        limit: LEGACY_SCREEN_LIMIT,
        before: cur.screen,
        device_id: f.deviceId || undefined,
        actor_id: f.actor || undefined,
      };
      const cacheOpts = skipCache ? { skipCache: true } : undefined;
      const [auditRes, screenRes] = await Promise.all([
        activeClient.listAudit(auditParams, cacheOpts),
        activeClient.listScreenLogs(screenParams, cacheOpts).catch(() => ({ items: [] as ScreenLogItem[], has_more: false, next_before: undefined })),
      ]);
      const auditItems = (auditRes.items ?? []).map(unifiedLogFromAudit);
      const screenItems = (screenRes.items ?? []).map(unifiedLogFromScreenLog);
      // The legacy endpoints already applied result/actor/q server-side; apply the rest locally.
      const localFilters: LogFilters = { ...f, actor: '', q: '' };
      const filtered = filterLogItems(mergeLogItems(auditItems, screenItems), localFilters);
      setItems((prev) => (append ? mergeLogItems(prev ?? [], filtered) : filtered));
      const lastAudit = (auditRes.items ?? [])[(auditRes.items ?? []).length - 1];
      const nextCur: { audit?: Cursor; screen?: Cursor } = {
        audit: auditRes.has_more
          ? (auditRes.next_before ?? (lastAudit ? encodeCursorSeq(lastAudit.seq) : undefined))
          : undefined,
        screen: screenRes.has_more ? screenRes.next_before : undefined,
      };
      legacyCursorsRef.current = nextCur;
      setHasMore(Boolean(nextCur.audit !== undefined || nextCur.screen !== undefined));
      setNextBefore(undefined);
    },
    [],
  );

  /** Loads the newest page (or the next older page when `append`). */
  const loadPage = async (opts?: { skipCache?: boolean; append?: boolean; before?: Cursor }) => {
    if (!client) return;
    const append = Boolean(opts?.append);
    if (append) setLoadingMore(true);
    else if (!itemsRef.current) setLoading(true);
    else setRefreshing(true);
    if (!append) setError(null);
    try {
      if (fallbackRef.current) {
        await loadLegacyPage(client, append, opts?.skipCache);
        return;
      }
      const kinds = logsKindsForGroup(kindGroup);
      const queries = kinds.map((k) =>
        buildLogsApiQuery(
          {
            kindGroup,
            result: resultFilter,
            actor: actorFilter,
            q: debouncedQuery,
            hideNoise,
            limit: PAGE_LIMIT,
            before: opts?.before,
          },
          k,
        ),
      );
      let responses: UnifiedLogListResponse[];
      try {
        responses = await Promise.all(queries.map((q) => client.listLogs(q, opts?.skipCache ? { skipCache: true } : undefined)));
      } catch (err) {
        if (isUnsupportedApiError(err)) {
          // Graceful fallback: older Hub without GET /api/admin/logs (#8)
          setFallback(true);
          fallbackRef.current = true;
          legacyCursorsRef.current = {};
          await loadLegacyPage(client, false, true);
          return;
        }
        throw err;
      }
      const page = mergeLogResponses(responses, PAGE_LIMIT);
      setItems((prev) => (append ? mergeLogItems(prev ?? [], page.items) : page.items));
      setHasMore(page.hasMore);
      setNextBefore(page.nextBefore);
    } catch (err) {
      const message = err instanceof Error ? err.message : '監査ログの取得に失敗しました。';
      if (append) handleError(err, '追加のログ取得に失敗しました');
      else setError(message);
    } finally {
      setLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
    }
  };

  // Reload the first page whenever a server-side filter changes
  useEffect(() => {
    if (!client) return;
    legacyCursorsRef.current = {};
    void loadPage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, kindGroup, resultFilter, actorFilter, deviceFilter, debouncedQuery, hideNoise]);

  // Reconnect / visibility catch-up (live rows themselves are prepended by the subscription below)
  useLiveEvents({
    events: [],
    debounceMs: 200,
    reload: (reason) => {
      if (reason === 'event') return;
      void loadPage({ skipCache: true });
    },
  });

  // Live prepend on `audit` / `screen_log` / `job` (#8: 重複は id 判定)
  useEffect(() => {
    return subscribeEvents((ev) => {
      let item: UnifiedLogItem | null = null;
      if (ev.event === 'audit') {
        const row = ev.data as AuditEntry | null;
        if (row && typeof row === 'object' && typeof row.seq === 'number') item = unifiedLogFromAudit(row);
      } else if (ev.event === 'screen_log') {
        const row = ev.data as ScreenLogItem | null;
        if (row && typeof row === 'object' && typeof (row as ScreenLogItem).id === 'string') item = unifiedLogFromScreenLog(row as ScreenLogItem);
      } else if (ev.event === 'job') {
        item = unifiedLogFromJobEvent(ev.data);
      }
      if (!item) return;
      const f = filtersRef.current;
      if (filterLogItems([item], f).length === 0) return;
      const incoming = item;
      setItems((prev) => (prev ? upsertLiveLogItem(prev, incoming) : prev));
    });
  }, [subscribeEvents]);

  const loadMore = async () => {
    if (!client || loadingMore || !hasMore) return;
    if (fallback) {
      await loadPage({ append: true });
      return;
    }
    if (!nextBefore) return;
    await loadPage({ append: true, before: nextBefore });
  };

  // ---- Visible rows (local period filter on top of server filters) ----
  const visible = useMemo(() => filterLogsByPeriod(items ?? [], fromDate, toDate), [items, fromDate, toDate]);
  const visibleRef = useRef<UnifiedLogItem[]>([]);
  visibleRef.current = visible;

  const selectedIndex = selectedId ? visible.findIndex((x) => x.id === selectedId) : -1;
  const selected = selectedIndex >= 0 ? visible[selectedIndex] : null;

  // ---- Deep links: ?seq= / ?log= / ?job= ----
  const openSelected = useCallback(
    (id: string) => {
      setSelectedId(id);
      const item = visibleRef.current.find((x) => x.id === id);
      if (item) {
        const next = withRouteParams('/audit', window.location.search, {
          seq: undefined,
          log: undefined,
          job: undefined,
          ...focusToQuery(focusForItem(item)),
        });
        navigate(next, { replace: true });
      }
    },
    [navigate],
  );

  const closeDrawer = useCallback(() => {
    setSelectedId(null);
    const next = withRouteParams('/audit', window.location.search, { seq: undefined, log: undefined, job: undefined });
    navigate(next, { replace: true });
  }, [navigate]);

  useEffect(() => {
    if (!client) return;
    const hasFocus = Boolean(focus.seq || focus.logId || focus.jobId);
    if (!hasFocus) return;
    if (!items) return;
    const hit = findLogByFocus(items, focus);
    if (hit) {
      if (selectedId !== hit.id) setSelectedId(hit.id);
      const el = document.getElementById(`unified-log-${CSS.escape ? CSS.escape(hit.id) : hit.id}`);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    // Deep-linked screen log not in the current page → try the single-item endpoint once.
    if (focus.logId && !fallback) {
      void client
        .getAdminScreenLog(focus.logId)
        .then((one) => {
          const item = unifiedLogFromScreenLog(one);
          setItems((prev) => (prev ? upsertLiveLogItem(prev, item) : [item]));
          setSelectedId(item.id);
        })
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus.seq, focus.logId, focus.jobId, items, client, fallback]);

  const focusMissing =
    Boolean(focus.seq || focus.logId || focus.jobId) &&
    items !== null &&
    !selected &&
    !findLogByFocus(items, focus);

  const step = useCallback(
    (delta: -1 | 1) => {
      const list = visibleRef.current;
      const idx = selectedId ? list.findIndex((x) => x.id === selectedId) : -1;
      if (idx < 0) return;
      const next = list[idx + delta];
      if (!next) return;
      openSelected(next.id);
    },
    [selectedId, openSelected],
  );

  // Keyboard: Esc closes / ← → step while the drawer is open
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (e.key === 'Escape') {
        closeDrawer();
      } else if (e.key === 'ArrowLeft' && selectedIndex > 0) {
        step(-1);
      } else if (e.key === 'ArrowRight' && selectedIndex < visible.length - 1) {
        step(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected, selectedIndex, visible.length, closeDrawer, step]);

  // Preload neighbour screenshots into the blob cache
  useEffect(() => {
    if (!selected || !client || !selected.has_image) return;
    preloadLogImage(client, visible[selectedIndex - 1]);
    preloadLogImage(client, visible[selectedIndex + 1]);
  }, [selected, selectedIndex, visible, client]);

  // ---- Options ----
  const actorOptions = useMemo(() => {
    const listed: Principal[] = allPrincipals.filter((p) => p.kind !== 'device');
    const seen = new Set(listed.map((p) => p.id));
    for (const row of items ?? []) {
      if (row.actor_id && !seen.has(row.actor_id)) {
        seen.add(row.actor_id);
        listed.push({ id: row.actor_id, name: row.actor_name || row.actor_id, kind: 'ai', disabled: false });
      }
    }
    return listed;
  }, [allPrincipals, items]);

  const initialLoading = loading && !items;
  const activeFilterCount =
    (kindGroup !== 'all' ? 1 : 0) +
    (resultFilter !== 'all' ? 1 : 0) +
    (actorFilter ? 1 : 0) +
    (deviceFilter ? 1 : 0) +
    (fromDate ? 1 : 0) +
    (toDate ? 1 : 0);

  return (
    <div className="min-w-0 max-w-full">
      <PageHeader
        title="監査ログ"
        description="画面操作・コマンド実行・メール・承認・権限変更など、すべての操作を1本の時系列で確認できます。行をタップすると詳細が開きます。"
        actions={
          <Button variant="secondary" onClick={() => void loadPage({ skipCache: true })} disabled={loading || refreshing}>
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">最新を再読込</span>
            <span className="sm:hidden">更新</span>
          </Button>
        }
      />

      {/* Filter bar */}
      <div className="mb-4 space-y-3 min-w-0">
        <div className="flex flex-col gap-2 min-w-0">
          {/* Kind: select on mobile, segmented tabs on desktop */}
          {isMobile ? (
            <label className="block">
              <span className="sr-only">種別</span>
              <select
                aria-label="種別フィルタ"
                value={kindGroup}
                onChange={(e) => setKindGroup(e.target.value as LogKindGroupValue)}
                className={inputClass}
              >
                {LOG_KIND_GROUPS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <div className="min-w-0 max-w-full">
              <SegmentedTabs
                ariaLabel="種別フィルタ"
                value={kindGroup}
                onChange={(v) => setKindGroup(v as LogKindGroupValue)}
                options={LOG_KIND_GROUPS.map((g) => ({ value: g.value, label: g.label }))}
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <SegmentedTabs
              ariaLabel="結果フィルタ"
              value={resultFilter}
              onChange={setResultFilter}
              options={[
                { value: 'all', label: 'すべて' },
                { value: 'allowed', label: '許可' },
                { value: 'denied', label: '拒否' },
              ]}
            />
            <div className="relative flex-1 min-w-[160px]">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <input
                type="search"
                aria-label="監査ログを検索"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="操作・主体・対象・詳細を検索"
                className={`${inputClass} pl-8`}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
              className="sm:hidden"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              絞り込み{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
            </Button>
          </div>

          {/* Advanced filters: period / actor / device / noise */}
          <div className={`${showAdvanced ? 'block' : 'hidden'} sm:block panel rounded-xl p-3 min-w-0`}>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
              <div className="lg:col-span-3 min-w-0">
                <label htmlFor="logs-actor" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                  主体
                </label>
                <select id="logs-actor" value={actorFilter} onChange={(e) => setActorFilter(e.target.value)} className={inputClass}>
                  <option value="">すべての主体</option>
                  {actorOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.kind})
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-3 min-w-0">
                <label htmlFor="logs-device" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                  PC
                </label>
                <select id="logs-device" value={deviceFilter} onChange={(e) => setDeviceFilter(e.target.value)} className={inputClass}>
                  <option value="">すべての PC</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="lg:col-span-2 min-w-0">
                <label htmlFor="logs-from" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                  期間（開始）
                </label>
                <input id="logs-from" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className={inputClass} />
              </div>
              <div className="lg:col-span-2 min-w-0">
                <label htmlFor="logs-to" className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                  期間（終了）
                </label>
                <input id="logs-to" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className={inputClass} />
              </div>
              <div className="lg:col-span-2 flex flex-col gap-2 min-w-0">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer min-h-[44px] sm:min-h-0">
                  <input type="checkbox" checked={hideNoise} onChange={(e) => setHideNoise(e.target.checked)} />
                  <span>閲覧ノイズを隠す</span>
                </label>
                {activeFilterCount > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setKindGroup('all');
                      setResultFilter('all');
                      setActorFilter('');
                      setDeviceFilter('');
                      setFromDate('');
                      setToDate('');
                    }}
                  >
                    <X className="w-3.5 h-3.5" />
                    絞り込みを解除
                  </Button>
                )}
              </div>
            </div>
            <p className="mt-2 text-[11px] text-slate-400 dark:text-slate-500">
              期間は画面に読み込んだ行に対する絞り込みです。それ以外はサーバー側で絞り込みます。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span
              className={`inline-flex items-center gap-1 font-mono ${
                sseStatus === 'connected'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : sseStatus === 'connecting' || sseStatus === 'reconnecting'
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              {sseStatus === 'connected'
                ? 'LIVE 接続中'
                : sseStatus === 'reconnecting'
                  ? '再接続中…'
                  : sseStatus === 'connecting'
                    ? '接続中…'
                    : 'オフライン'}
            </span>
            {items !== null && (
              <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                表示 {visible.length} 件{!hideNoise ? '（閲覧ノイズ含む）' : ''}
              </span>
            )}
          </div>
        </div>
      </div>

      {fallback && (
        <div className="mb-4 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          接続中の Hub は統合監査ログ API（GET /api/admin/logs）に未対応のため、従来の監査ログ API と画面操作ログ API を合わせて表示しています（mcphub v0.2.2 で統合対応）。
        </div>
      )}

      {error && (
        <div className="mb-4">
          <ErrorNotice title="監査ログの取得に失敗しました" detail={error} onRetry={() => void loadPage({ skipCache: true })} />
        </div>
      )}

      {focusMissing && (
        <p className="mb-3 text-xs text-amber-700 dark:text-amber-300">
          指定されたログは現在読み込んでいる範囲に見つかりませんでした。「さらに古いログを読み込む」か検索で絞り込んでください。
        </p>
      )}

      {/* List */}
      <div className="panel rounded-xl overflow-hidden min-w-0 max-w-full">
        {initialLoading ? (
          <SkeletonRows rows={6} />
        ) : visible.length === 0 ? (
          <EmptyState
            title="条件に一致するログはありません"
            description={
              hideNoise
                ? '閲覧ノイズ（閲覧系の管理 API アクセス）は既定で非表示です。絞り込みを解除するか、検索条件を変えてください。'
                : 'フィルタを解除するか、新着ログを取得してください。'
            }
          />
        ) : (
          <>
            {/* Mobile (<640px): card rows — tap → bottom sheet detail (#16) */}
            <ul className="sm:hidden divide-y divide-slate-200 dark:divide-slate-800">
              {visible.map((row) => {
                const focused = row.id === selectedId;
                return (
                  <li key={row.id} id={`unified-log-${row.id}`}>
                    <button
                      type="button"
                      onClick={() => openSelected(row.id)}
                      className={`w-full text-left px-3 min-h-[48px] py-2 transition-colors ${
                        focused ? 'bg-blue-50/70 dark:bg-blue-950/25' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 active:bg-slate-100 dark:active:bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <LogKindBadge kind={row.kind} />
                        <span className="text-xs text-slate-900 dark:text-slate-100 truncate flex-1 min-w-0">{row.summary}</span>
                        {row.has_image && <ImageIcon className="w-3 h-3 text-slate-400 shrink-0" aria-label="画像あり" />}
                        {row.allowed === false && <StatusText tone="error">拒否</StatusText>}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 min-w-0">
                        <span className="font-mono tabular-nums shrink-0">{formatRelativeTime(row.at)}</span>
                        {row.actor_id && (
                          <span className="truncate min-w-0">
                            <EntityName id={row.actor_id} fallback={row.actor_name || row.actor_id} staticOnly />
                          </span>
                        )}
                        {(row.device_id || row.window_label) && (
                          <span className="truncate min-w-0 hidden min-[400px]:inline">
                            · {row.device_name || row.device_id}
                            {row.window_label ? ` · ${row.window_label}` : ''}
                          </span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>

            {/* Desktop (>=640px): fixed-height 1-line rows (48px), image = 32x20 chip (#8) */}
            <div className="hidden sm:block overflow-x-auto">
              <table className="w-full text-sm table-fixed">
                <colgroup>
                  <col className="w-[128px]" />
                  <col className="w-[84px]" />
                  <col />
                  <col className="w-[120px]" />
                  <col className="w-[170px]" />
                  <col className="w-[44px]" />
                  <col className="w-[56px]" />
                </colgroup>
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="px-3 py-2 font-medium">時刻</th>
                    <th className="px-2 py-2 font-medium">種別</th>
                    <th className="px-2 py-2 font-medium">内容</th>
                    <th className="px-2 py-2 font-medium">主体</th>
                    <th className="px-2 py-2 font-medium">PC / ウィンドウ</th>
                    <th className="px-2 py-2 font-medium">画像</th>
                    <th className="px-3 py-2 font-medium text-right">結果</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {visible.map((row) => {
                    const focused = row.id === selectedId;
                    const sub = row.action && !row.summary.includes(row.action) ? row.action : row.window_label || '';
                    return (
                      <tr
                        key={row.id}
                        id={`unified-log-${row.id}`}
                        onClick={() => openSelected(row.id)}
                        className={`h-12 cursor-pointer transition-colors ${focused ? 'bg-blue-50/70 dark:bg-blue-950/25' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}`}
                      >
                        <td className="px-3 py-0 align-middle font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap" title={formatDateTime(row.at)}>
                          {formatDateTime(row.at)}
                        </td>
                        <td className="px-2 py-0 align-middle">
                          <LogKindBadge kind={row.kind} />
                        </td>
                        <td className="px-2 py-0 align-middle min-w-0">
                          <div className="text-xs text-slate-900 dark:text-slate-100 truncate" title={row.summary}>
                            {row.summary}
                          </div>
                          {sub && <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 truncate">{sub}</div>}
                        </td>
                        <td className="px-2 py-0 align-middle text-xs text-slate-700 dark:text-slate-300 truncate">
                          {row.actor_id ? <EntityName id={row.actor_id} fallback={row.actor_name || row.actor_id} staticOnly /> : '—'}
                        </td>
                        <td className="px-2 py-0 align-middle text-xs text-slate-600 dark:text-slate-400 min-w-0">
                          {row.device_id || row.window_label ? (
                            <>
                              <div className="truncate">{row.device_name || row.device_id || '—'}</div>
                              {row.window_label && (
                                <div className="text-[10px] text-slate-400 dark:text-slate-500 truncate">
                                  <WindowLabel windowId={row.window_id} windowTitle={row.window_title} app={row.app} />
                                </div>
                              )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-2 py-0 align-middle">
                          {row.has_image ? (
                            <span
                              title="スクリーンショットあり（詳細で拡大）"
                              className="inline-flex h-5 w-8 items-center justify-center rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-300"
                            >
                              <ImageIcon className="w-3 h-3" aria-hidden="true" />
                              <span className="sr-only">画像あり</span>
                            </span>
                          ) : (
                            <span className="text-[10px] text-slate-300 dark:text-slate-600">—</span>
                          )}
                        </td>
                        <td className="px-3 py-0 align-middle text-right">
                          <StatusText tone={row.allowed === false ? 'error' : 'ok'}>{row.allowed === false ? '拒否' : '許可'}</StatusText>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {hasMore && !initialLoading && (
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex justify-center">
            <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? '読み込み中...' : 'さらに古いログを読み込む'}
            </Button>
          </div>
        )}
      </div>

      <p className="mt-3 text-[11px] text-slate-400 dark:text-slate-500 sm:hidden">
        種別: {LOG_KIND_GROUPS.map((g) => g.label).join(' / ')}
      </p>

      {selected && (
        <LogDetailDrawer
          item={selected}
          client={client}
          onClose={closeDrawer}
          onPrev={() => step(-1)}
          onNext={() => step(1)}
          hasPrev={selectedIndex > 0}
          hasNext={selectedIndex < visible.length - 1}
          position={selectedIndex + 1}
          total={visible.length}
          onError={(err, title) => handleError(err, title)}
        />
      )}
    </div>
  );
}
