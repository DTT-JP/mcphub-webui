import { useEffect, useState } from 'react';
import { CheckCheck, Eye, Flag, RefreshCw, StickyNote } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatDateTime, formatRelativeTime } from '../lib/rules';
import {
  ACTIVITY_KINDS,
  ACTIVITY_KIND_LABELS,
  type ActivityItem,
  type ActivityKind,
  type Cursor,
} from '../types/mcphub';
import { EntityName } from '../components/EntityName';
import {
  Button,
  EmptyState,
  ErrorNotice,
  inputClass,
  PageHeader,
  SkeletonRows,
  StatusText,
  textareaClass,
} from '../components/ui';

const PAGE_LIMIT = 50;

export function ActivityView() {
  const { client, refreshBadges, pushToast, handleError } = useHub();
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<Cursor | undefined>(undefined);

  const [kind, setKind] = useState<ActivityKind | ''>('');
  const [query, setQuery] = useState('');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [aiToAiOnly, setAiToAiOnly] = useState(false);

  const [reviewMode, setReviewMode] = useState<Record<string, 'ok' | 'note'>>({});
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const buildParams = (extra?: { before?: Cursor; after?: Cursor }) => ({
    order: 'desc' as const,
    limit: PAGE_LIMIT,
    kind: kind || undefined,
    q: query.trim() || undefined,
    flagged: flaggedOnly ? true : undefined,
    only_ai_to_ai: aiToAiOnly ? true : undefined,
    before: extra?.before,
    after: extra?.after,
  });

  const load = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const res = await client.listActivity(buildParams());
      setItems(res.items);
      setHasMore(Boolean(res.has_more));
      setNextBefore(res.next_before);
      await refreshBadges();
    } catch (err) {
      setError(err instanceof Error ? err.message : '見守りタイムラインの取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, kind, flaggedOnly, aiToAiOnly]);

  const loadMore = async () => {
    if (!client || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await client.listActivity(buildParams(nextBefore ? { before: nextBefore } : undefined));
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

  const submitReview = async (item: ActivityItem) => {
    if (!client) return;
    const status = reviewMode[item.id] ?? 'ok';
    const note = (reviewNote[item.id] ?? '').trim();
    if (note.length > 500) {
      pushToast({ tone: 'warning', title: 'メモは500文字以内で入力してください' });
      return;
    }
    setBusyId(item.id);
    try {
      const res = await client.reviewActivity(item.id, { status, note: status === 'note' ? note : note || undefined });
      setItems((prev) =>
        prev.map((x) =>
          x.id === item.id
            ? {
                ...x,
                reviewed: res.reviewed,
                review_status: res.review_status,
                review_note: res.review_note,
                reviewed_by: res.reviewed_by,
                reviewed_at: res.reviewed_at,
              }
            : x,
        ),
      );
      pushToast({
        tone: 'success',
        title: status === 'ok' ? '確認済みにしました' : 'メモ付きで記録しました',
        detail: item.summary.slice(0, 60),
      });
      await refreshBadges();
    } catch (err) {
      handleError(err);
    } finally {
      setBusyId(null);
    }
  };

  const flaggedCount = items.filter((i) => i.flagged).length;
  const unreviewedCount = items.filter((i) => i.flagged && !i.reviewed).length;

  return (
    <div>
      <PageHeader
        title="見守りタイムライン"
        description="メール・呼び出し・掲示板・ファイル・コマンド・画面入力・承認・緊急停止を横断した見守りログ（/api/admin/activity）。AI同士のやり取りや高リスク操作は要注意フラグが立ち、確認済みマークを付けられます。"
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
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
                  {ACTIVITY_KIND_LABELS[k]} ({k})
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-5">
            <label htmlFor="activity-query" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              検索（要約・理由・参照ID）
            </label>
            <input
              id="activity-query"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void load();
              }}
              placeholder="例: approval / ai_to_ai / mail_001"
              className={inputClass}
            />
          </div>
          <div className="md:col-span-4 flex flex-wrap items-center gap-4 pb-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={flaggedOnly}
                onChange={(e) => setFlaggedOnly(e.target.checked)}
              />
              <span>要注意のみ</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={aiToAiOnly}
                onChange={(e) => setAiToAiOnly(e.target.checked)}
              />
              <span>AI同士のみ</span>
            </label>
            <Button size="sm" variant="primary" onClick={() => void load()} disabled={loading}>
              絞り込む
            </Button>
          </div>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          表示 {items.length} 件 · 要注意 {flaggedCount} 件 · 未確認 {unreviewedCount} 件
        </p>
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load()} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {loading ? (
          <SkeletonRows rows={5} />
        ) : items.length === 0 ? (
          <EmptyState
            title="該当するアクティビティはありません"
            description="条件を変えるか、しばらくしてから更新してください。"
          />
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">
            {items.map((item) => {
              const selectedMode = reviewMode[item.id] ?? 'ok';
              return (
                <li key={item.id} className="p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="inline-flex items-center rounded-md bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                          {item.kind}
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
                      <p className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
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
                            <span className="font-mono">
                              参照: {item.ref_type || 'ref'}:{item.ref_id}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums" title={formatDateTime(item.at)}>
                          {formatRelativeTime(item.at)}（{formatDateTime(item.at)}）
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{item.id}</span>
                      </p>
                    </div>
                  </div>

                  {item.reviewed ? (
                    <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200 space-y-0.5">
                      <p>
                        確認: <EntityName id={item.reviewed_by} fallback={item.reviewed_by} /> ·{' '}
                        {item.reviewed_at ? formatDateTime(item.reviewed_at) : '—'}
                      </p>
                      {item.review_note && <p className="whitespace-pre-wrap">メモ: {item.review_note}</p>}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant={selectedMode === 'ok' ? 'primary' : 'secondary'}
                          onClick={() => setReviewMode((prev) => ({ ...prev, [item.id]: 'ok' }))}
                        >
                          <Eye className="w-3.5 h-3.5" />
                          確認済み
                        </Button>
                        <Button
                          size="sm"
                          variant={selectedMode === 'note' ? 'primary' : 'secondary'}
                          onClick={() => setReviewMode((prev) => ({ ...prev, [item.id]: 'note' }))}
                        >
                          <StickyNote className="w-3.5 h-3.5" />
                          メモを残す
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          className="ml-auto"
                          disabled={busyId === item.id}
                          onClick={() => void submitReview(item)}
                        >
                          {busyId === item.id ? '記録中...' : 'この内容で記録'}
                        </Button>
                      </div>
                      <textarea
                        rows={2}
                        aria-label={`${item.id} の確認メモ`}
                        value={reviewNote[item.id] ?? ''}
                        onChange={(e) => setReviewNote((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        placeholder={
                          selectedMode === 'note'
                            ? '確認メモ（最大500文字）'
                            : '任意メモ（省略可・最大500文字）'
                        }
                        className={`${textareaClass} text-xs`}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {hasMore && !loading && (
        <div className="mt-5 flex justify-center">
          <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? '読み込み中...' : 'さらに古いアクティビティを読み込む'}
          </Button>
        </div>
      )}
    </div>
  );
}
