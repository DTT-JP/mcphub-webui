import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCheck, Flag, RefreshCw, StickyNote } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatDateTime, formatRelativeTime, isUnsupportedApiError } from '../lib/rules';
import { getRouteParam, withRouteParams } from '../lib/route';
import {
  ACTIVITY_KINDS,
  ACTIVITY_KIND_LABELS,
  type ActivityItem,
  type ActivityKind,
  type Cursor,
} from '../types/mcphub';
import { ActionDetailBlock } from '../components/ActionDetailBlock';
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
  textareaClass,
} from '../components/ui';

const PAGE_LIMIT = 50;

export function ActivityView() {
  const { client, route, navigate, refreshBadges, subscribeEvents, pushToast, handleError } = useHub();
  const search = route.search;
  const initialKind = getRouteParam(search, 'kind');
  const initialFlagged = getRouteParam(search, 'flagged') === '1';
  const initialAi = getRouteParam(search, 'ai') === '1';
  const focusId = getRouteParam(search, 'activity');

  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const itemsRef = useRef<ActivityItem[] | null>(null);
  itemsRef.current = items;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<Cursor | undefined>(undefined);

  const [kind, setKind] = useState<ActivityKind | ''>(initialKind as ActivityKind | '');
  const [query, setQuery] = useState(getRouteParam(search, 'q'));
  const [debouncedQuery, setDebouncedQuery] = useState(getRouteParam(search, 'q'));
  const [flaggedOnly, setFlaggedOnly] = useState(initialFlagged);
  const [aiToAiOnly, setAiToAiOnly] = useState(initialAi);
  const [filterMode, setFilterMode] = useState<'all' | 'flagged' | 'ai_to_ai'>(initialFlagged ? 'flagged' : initialAi ? 'ai_to_ai' : 'all');

  const [reviewOpen, setReviewOpen] = useState<Record<string, boolean>>({});
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  // Debounce the search input (300ms)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Keep filters in the URL (shareable / survives reload)
  useEffect(() => {
    const next = withRouteParams('/activity', search, {
      kind: kind || undefined,
      q: debouncedQuery.trim() || undefined,
      flagged: flaggedOnly ? '1' : undefined,
      ai: aiToAiOnly ? '1' : undefined,
      activity: focusId || undefined,
    });
    const current = `/activity${search}`;
    if (next !== current) navigate(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, debouncedQuery, flaggedOnly, aiToAiOnly]);

  const buildParams = (extra?: { before?: Cursor }) => ({
    order: 'desc' as const,
    limit: PAGE_LIMIT,
    kind: kind || undefined,
    q: debouncedQuery.trim() || undefined,
    flagged: flaggedOnly ? true : undefined,
    only_ai_to_ai: aiToAiOnly ? true : undefined,
    before: extra?.before,
  });

  // stale-while-revalidate: keep previous rows on filter change / refresh.
  const load = async (mode: 'initial' | 'silent' = 'silent') => {
    if (!client) return;
    if (!itemsRef.current || mode === 'initial') {
      if (!itemsRef.current) setLoading(true);
    } else {
      setRefreshing(true);
    }
    setError(null);
    try {
      const res = await client.listActivity(buildParams());
      setItems(res.items);
      setHasMore(Boolean(res.has_more));
      setNextBefore(res.next_before);
    } catch (err) {
      setError(err instanceof Error ? err.message : '見守りタイムラインの取得に失敗しました。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Reload when debounced filters change
  useEffect(() => {
    void load(itemsRef.current ? 'silent' : 'initial');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, kind, debouncedQuery, flaggedOnly, aiToAiOnly]);

  // Deep link: /activity?activity=<id>
  useEffect(() => {
    if (!focusId || !client) return;
    if (itemsRef.current?.some((x) => x.id === focusId)) return;
    void (async () => {
      try {
        const one = await client.getAdminActivity(focusId);
        setItems((prev) => (prev ? [one, ...prev.filter((x) => x.id !== one.id)] : [one]));
      } catch (err) {
        if (isUnsupportedApiError(err)) {
          // v0.2.0: no single-item GET. If the list has it after the initial load, just highlight.
          const hit = itemsRef.current?.some((x) => x.id === focusId);
          if (!hit) {
            try {
              const res = await client.listActivity({ order: 'desc', limit: PAGE_LIMIT });
              setItems(res.items);
            } catch {
              // ignore
            }
          }
        }
      }
    })();
  }, [focusId, client]);

  useEffect(() => {
    if (!focusId) return;
    const el = document.getElementById(`activity-${focusId}`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [focusId, items]);

  // Live updates: refresh on new activity SSE events (debounced)
  useEffect(() => {
    let timer: number | null = null;
    const unsubscribe = subscribeEvents((ev) => {
      if (ev.event !== 'activity' && ev.event !== 'audit') return;
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void load('silent');
        void refreshBadges();
      }, 1500);
    });
    return () => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subscribeEvents, kind, debouncedQuery, flaggedOnly, aiToAiOnly]);

  const loadMore = async () => {
    if (!client || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await client.listActivity(buildParams(nextBefore ? { before: nextBefore } : undefined));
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

  const submitReview = async (item: ActivityItem, mode: 'ok' | 'note') => {
    if (!client) return;
    const note = (reviewNote[item.id] ?? '').trim();
    if (note.length > 500) {
      pushToast({ tone: 'warning', title: 'メモは500文字以内で入力してください' });
      return;
    }
    setBusyId(item.id);
    try {
      const res = await client.reviewActivity(item.id, { status: mode, note: mode === 'note' ? note : note || undefined });
      setItems((prev) =>
        (prev ?? []).map((x) =>
          x.id === item.id
            ? {
                ...x,
                reviewed: res.reviewed,
                review_status: res.review_status,
                review_note: res.review_note,
                reviewed_by: res.reviewed_by,
                reviewed_by_name: res.reviewed_by_name ?? x.reviewed_by_name,
                reviewed_at: res.reviewed_at,
              }
            : x,
        ),
      );
      setReviewOpen((prev) => ({ ...prev, [item.id]: false }));
      pushToast({
        tone: 'success',
        title: mode === 'ok' ? '確認済みにしました' : 'メモ付きで記録しました',
        detail: item.summary.slice(0, 60),
      });
      void refreshBadges();
    } catch (err) {
      handleError(err);
    } finally {
      setBusyId(null);
    }
  };

  const list = items ?? [];
  const flaggedCount = list.filter((i) => i.flagged).length;
  const unreviewedCount = list.filter((i) => i.flagged && !i.reviewed).length;
  const initialLoading = loading && !items;

  const kindLabelOf = (k?: string) => (k && ACTIVITY_KIND_LABELS[k as ActivityKind]) || k || 'その他';

  return (
    <div>
      <PageHeader
        title="見守りタイムライン"
        description="メール・呼び出し・掲示板・ファイル・コマンド・画面入力・承認・緊急停止を時系列にまとめた見守りログです。要注意の操作や AI 同士のやり取りを確認済みにできます。"
        actions={
          <Button variant="secondary" onClick={() => void load('silent')} disabled={loading || refreshing}>
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      <div className="panel rounded-xl p-4 mb-5 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <label htmlFor="activity-kind" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              種別
            </label>
            <select
              id="activity-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as ActivityKind | '')}
              className={inputClass}
            >
              <option value="">すべての種別</option>
              {ACTIVITY_KINDS.map((k) => (
                <option key={k} value={k}>
                  {ACTIVITY_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-5">
            <label htmlFor="activity-query" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              検索（要約・理由・参照先）
            </label>
            <input
              id="activity-query"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="例: 承認 / メール / Muse"
              className={inputClass}
            />
          </div>
          <div className="md:col-span-4 pb-1">
            <SegmentedTabs
              ariaLabel="見守りフィルタ"
              value={filterMode}
              onChange={(v) => {
                setFilterMode(v);
                setFlaggedOnly(v === 'flagged');
                setAiToAiOnly(v === 'ai_to_ai');
              }}
              options={[
                { value: 'all', label: 'すべて' },
                { value: 'flagged', label: '要注意のみ' },
                { value: 'ai_to_ai', label: 'AI同士のみ' },
              ]}
            />
          </div>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          表示 {list.length} 件 · 要注意 {flaggedCount} 件 · 未確認 {unreviewedCount} 件
          {refreshing ? ' · 更新中…' : ''}
        </p>
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load('silent')} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {initialLoading ? (
          <SkeletonRows rows={5} />
        ) : list.length === 0 ? (
          <EmptyState
            title="該当するアクティビティはありません"
            description="条件を変えるか、しばらくしてから更新してください。"
          />
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {list.map((item) => {
              const focused = item.id === focusId;
              const memoOpen = Boolean(reviewOpen[item.id]);
              return (
                <li
                  key={item.id}
                  id={`activity-${item.id}`}
                  className={`p-5 space-y-3 ${focused ? 'bg-blue-50/60 dark:bg-blue-950/20 ring-2 ring-inset ring-blue-400/60' : ''}`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="inline-flex items-center rounded-md bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                        {kindLabelOf(item.kind)}
                      </span>
                      {item.ai_to_ai && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-purple-700 dark:text-purple-300">
                          AI→AI
                        </span>
                      )}
                      {item.flagged && (
                        <StatusText tone="error">
                          <span className="inline-flex items-center gap-1">
                            <Flag className="w-3 h-3" />
                            要注意{item.flag_reason ? ` (${item.flag_reason})` : ''}
                          </span>
                        </StatusText>
                      )}
                      {item.reviewed ? (
                        <StatusText tone="ok">
                          <span className="inline-flex items-center gap-1">
                            <CheckCheck className="w-3 h-3" />
                            確認済{item.review_status === 'note' ? '（メモ）' : ''}
                          </span>
                        </StatusText>
                      ) : (
                        <StatusText tone="muted">未確認</StatusText>
                      )}
                    </div>
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 break-words">
                      {item.summary || '（要約なし）'}
                    </p>
                    <ActionDetailBlock
                      command={item.command}
                      payloadSummary={item.payload_summary}
                      actionDetail={item.action_detail}
                    />
                    <p className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>
                        実行者:{' '}
                        <EntityName id={item.actor_id} fallback={item.actor_name || item.actor_id} />
                      </span>
                      {item.target_id && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            対象:{' '}
                            <EntityName id={item.target_id} fallback={item.target_name || item.target_id} />
                          </span>
                        </>
                      )}
                      {item.ref_id && (
                        <>
                          <span aria-hidden="true">·</span>
                          <RefLink
                            type={item.ref_type}
                            id={item.ref_id}
                            label={item.ref_label}
                            sub={item.ref_sub}
                            showTypeBadge
                            showCopy
                          />
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums" title={formatDateTime(item.at)}>
                        {formatRelativeTime(item.at)}（{formatDateTime(item.at)}）
                      </span>
                    </p>
                  </div>

                  {item.reviewed ? (
                    <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 space-y-0.5">
                      <p>
                        確認: <EntityName id={item.reviewed_by} fallback={item.reviewed_by_name} /> ·{' '}
                        {item.reviewed_at ? formatDateTime(item.reviewed_at) : '—'}
                      </p>
                      {item.review_note && <p className="whitespace-pre-wrap">メモ: {item.review_note}</p>}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {/* One-click 確認済み */}
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busyId === item.id}
                          onClick={() => void submitReview(item, 'ok')}
                        >
                          <CheckCheck className="w-3.5 h-3.5" />
                          {busyId === item.id ? '記録中...' : '確認済み'}
                        </Button>
                        <Button
                          size="sm"
                          variant={memoOpen ? 'secondary' : 'secondary'}
                          aria-expanded={memoOpen}
                          onClick={() => setReviewOpen((prev) => ({ ...prev, [item.id]: !memoOpen }))}
                        >
                          <StickyNote className="w-3.5 h-3.5" />
                          メモ
                        </Button>
                      </div>
                      {memoOpen && (
                        <div className="space-y-2">
                          <textarea
                            rows={2}
                            aria-label={`${item.id} の確認メモ`}
                            value={reviewNote[item.id] ?? ''}
                            onChange={(e) => setReviewNote((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            placeholder="確認メモ（最大500文字）"
                            className={`${textareaClass} text-xs`}
                          />
                          <div className="flex justify-end">
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={busyId === item.id}
                              onClick={() => void submitReview(item, 'note')}
                            >
                              {busyId === item.id ? '記録中...' : 'メモ付きで記録'}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {hasMore && !initialLoading && (
        <div className="mt-5 flex justify-center">
          <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? '読み込み中...' : 'さらに古いアクティビティを読み込む'}
          </Button>
        </div>
      )}
    </div>
  );
}
