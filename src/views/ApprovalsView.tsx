import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, ShieldBan } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { HubApiError } from '../lib/api';
import { parseDomainSsePayload } from '../lib/sse';
import {
  formatDateTime,
  formatRelativeTime,
  isApprovalPending,
  isUnsupportedApiError,
} from '../lib/rules';
import { getRouteParam } from '../lib/route';
import type { ApprovalItem, AuditEntry, Cursor } from '../types/mcphub';
import { ActionDetailBlock } from '../components/ActionDetailBlock';
import { WindowLabel } from '../components/WindowLabel';
import { ConfirmModal } from '../components/ConfirmModal';
import { EntityName } from '../components/EntityName';
import { RefLink } from '../components/RefLink';
import {
  Button,
  EmptyState,
  ErrorNotice,
  PageHeader,
  SegmentedTabs,
  SkeletonRows,
  StatusText,
} from '../components/ui';

const HISTORY_PAGE_LIMIT = 200;

export function ApprovalsView() {
  const { client, route, refreshBadges, pushToast, handleError } = useHub();
  const [items, setItems] = useState<ApprovalItem[] | null>(null);
  const itemsRef = useRef<ApprovalItem[] | null>(null);
  itemsRef.current = items;
  const [filter, setFilter] = useState<'pending' | 'all' | 'history'>('pending');
  const [ttlChoice, setTtlChoice] = useState<Record<string, string>>({});
  const [decisionReason, setDecisionReason] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopTarget, setStopTarget] = useState<ApprovalItem | null>(null);
  const [stopping, setStopping] = useState(false);
  const [highlightId, setHighlightId] = useState<string>('');

  // Lazy history tab state (only fetched when the tab is first opened, server-filtered to approval.*)
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<AuditEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyBefore, setHistoryBefore] = useState<Cursor | undefined>(undefined);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const mergeItem = (updated: ApprovalItem) => {
    setItems((prev) => {
      if (!prev) return [updated];
      const exists = prev.some((x) => x.id === updated.id);
      return exists ? prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)) : [updated, ...prev];
    });
  };

  // stale-while-revalidate: keep previous list rendered while refreshing.
  const load = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (!itemsRef.current) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      const list = await client.listApprovals({ status: 'all', limit: 200 }, opts);
      setItems(list);
      // Badges come from TTL-cached context call (cheap); directory is already cached too.
      void refreshBadges();
    } catch (err) {
      setError(err instanceof Error ? err.message : '承認待ち一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // #5 / #19: live updates from the shared SSE stream — react to `approval` (+ `badges`).
  useLiveEvents({
    events: ['approval', 'badges'],
    debounceMs: 400,
    reload: (reason, ev) => {
      if (!client) return;
      if (reason === 'event' && ev?.event === 'approval') {
        const payload = parseDomainSsePayload(ev.data);
        if (payload?.id) {
          // Partial refresh: fetch only the changed approval (skipCache) and merge it.
          void client
            .getAdminApproval(payload.id, { skipCache: true })
            .then((fresh) => {
              mergeItem(fresh);
              if (filter === 'history' && historyLoaded) void loadHistory(false, { skipCache: true });
            })
            .catch((err) => {
              if (isUnsupportedApiError(err) || (err instanceof HubApiError && err.payload.status === 404)) {
                void load({ skipCache: true });
              }
            });
          return;
        }
      }
      void load({ skipCache: true });
      if (filter === 'history' && historyLoaded) void loadHistory(false, { skipCache: true });
    },
  });

  // Deep link: /approvals?approval=<id>
  const approvalParam = getRouteParam(route.search, 'approval');
  useEffect(() => {
    if (!approvalParam || !client) return;
    setHighlightId(approvalParam);
    const existing = itemsRef.current?.find((x) => x.id === approvalParam);
    if (existing) {
      setFilter(isApprovalPending(existing) ? 'pending' : 'all');
    }
    // Fetch the single item (v0.2.1) for fresh state; on 404 fall back to the list/single fetch.
    void (async () => {
      try {
        const fresh = await client.getAdminApproval(approvalParam, { skipCache: true });
        mergeItem(fresh);
        setFilter(isApprovalPending(fresh) ? 'pending' : 'all');
      } catch (err) {
        if (!isUnsupportedApiError(err)) return;
        // v0.2.0 has no single-item GET: the list already includes it (or it is genuinely gone).
        const inList = itemsRef.current?.some((x) => x.id === approvalParam);
        if (!inList) {
          try {
            const list = await client.listApprovals({ status: 'all', limit: 200 });
            setItems(list);
            if (list.some((x) => x.id === approvalParam)) setFilter('all');
          } catch {
            // keep current view
          }
        }
      }
    })();
  }, [approvalParam, client]);

  useEffect(() => {
    if (!highlightId) return;
    const el = document.getElementById(`approval-${highlightId}`);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [highlightId, filter, items]);

  const loadHistory = async (append = false, opts?: { skipCache?: boolean }) => {
    if (!client || historyLoading || historyLoadingMore) return;
    if (append) setHistoryLoadingMore(true);
    else setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await client.listAudit(
        {
          order: 'desc',
          limit: HISTORY_PAGE_LIMIT,
          action: 'approval.',
          before: append ? historyBefore : undefined,
        },
        opts,
      );
      setHistoryEntries((prev) => {
        if (!append) return res.items;
        const seen = new Set(prev.map((x) => x.seq));
        return [...prev, ...res.items.filter((x) => !seen.has(x.seq))];
      });
      setHistoryBefore(res.next_before);
      setHistoryHasMore(Boolean(res.has_more) && res.next_before !== undefined && res.next_before !== null);
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : '承認履歴の取得に失敗しました。');
    } finally {
      setHistoryLoaded(true);
      setHistoryLoading(false);
      setHistoryLoadingMore(false);
    }
  };

  useEffect(() => {
    if (filter === 'history' && !historyLoaded) void loadHistory(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, historyLoaded, client]);

  const decide = async (id: string, decision: 'allow' | 'deny') => {
    if (!client) return;
    setBusyId(id);
    try {
      const rawSec = ttlChoice[id] || '0';
      const validSec = decision === 'allow' && Number(rawSec) > 0 ? Number(rawSec) : undefined;
      const reason = (decisionReason[id] || '').trim() || undefined;
      await client.decideApproval(id, decision, validSec, reason);
      const nowIso = new Date().toISOString();
      // Update only the decided item + badges instead of a full reload.
      setItems((prev) =>
        prev
          ? prev.map((x) =>
              x.id === id
                ? {
                    ...x,
                    state: decision === 'allow' ? 'allowed' : 'denied',
                    decided_at: nowIso,
                    decision_reason: reason,
                    valid_until:
                      decision === 'allow' && validSec
                        ? new Date(Date.now() + validSec * 1000).toISOString()
                        : undefined,
                  }
                : x,
            )
          : prev,
      );
      // Try to pull the server's canonical view of the single item (v0.2.1); ignore unsupported/404.
      void client
        .getAdminApproval(id, { skipCache: true })
        .then((fresh) => mergeItem(fresh))
        .catch(() => undefined);
      pushToast({
        tone: decision === 'allow' ? 'success' : 'info',
        title: decision === 'allow' ? '承認しました' : '拒否しました',
        detail: validSec ? `有効期限 ${validSec}秒` : '今回のみ',
      });
      setDecisionReason((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      void refreshBadges();
      if (filter === 'history') setHistoryLoaded(false);
    } catch (err) {
      handleError(err);
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmStopRequester = async () => {
    if (!client || !stopTarget) return;
    setStopping(true);
    try {
      await client.addStop({
        scope: 'principal',
        target: stopTarget.requester_id,
        reason: `承認待ち ${stopTarget.summary || stopTarget.id} からの緊急停止`,
      });
      pushToast({
        tone: 'info',
        title: '依頼元を緊急停止しました',
        detail: stopTarget.requester_name || stopTarget.requester_id,
      });
      setStopTarget(null);
      void refreshBadges();
    } catch (err) {
      handleError(err);
    } finally {
      setStopping(false);
    }
  };

  const pendingCount = useMemo(() => (items ?? []).filter((i) => isApprovalPending(i)).length, [items]);
  const visible = useMemo(() => {
    const list = items ?? [];
    return filter === 'pending' ? list.filter((i) => isApprovalPending(i)) : list;
  }, [filter, items]);
  const initialLoading = loading && !items;

  return (
    <div>
      <PageHeader
        title="承認待ち"
        description="AI やエージェントからの承認必須操作（管理者コマンド・ファイル削除・画面入力など）を、実行する PC とコマンド／入力内容まで確認して許可・拒否できます。"
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={loading || refreshing}>
            <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      <div className="mb-5">
        <SegmentedTabs
          ariaLabel="承認状態フィルタ"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'pending', label: '待機中', count: pendingCount },
            { value: 'all', label: 'すべての承認', count: items?.length ?? 0 },
            { value: 'history', label: '承認の履歴', count: historyLoaded ? historyEntries.length : undefined },
          ]}
        />
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load({ skipCache: true })} />
        </div>
      )}

      {filter === 'history' ? (
        <div className="panel rounded-xl overflow-hidden">
          {historyError && (
            <div className="p-4">
              <ErrorNotice title="承認履歴の取得に失敗しました" detail={historyError} onRetry={() => void loadHistory(false)} />
            </div>
          )}
          {historyLoading ? (
            <SkeletonRows rows={4} />
          ) : historyEntries.length === 0 ? (
            <EmptyState
              title="承認に関する監査履歴はありません"
              description="全主体の承認依頼・許可・拒否がここに表示されます。"
            />
          ) : (
            <div className="overflow-x-auto mobile-cards">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="px-5 py-3 font-medium">時刻</th>
                    <th className="px-4 py-3 font-medium">操作</th>
                    <th className="px-4 py-3 font-medium">実行者 / 依頼元</th>
                    <th className="px-4 py-3 font-medium">対象</th>
                    <th className="px-4 py-3 font-medium">詳細</th>
                    <th className="px-5 py-3 font-medium text-right">結果</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {historyEntries.map((row) => (
                    <tr key={row.seq} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(row.at)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.action}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <EntityName id={row.actor_id} fallback={row.actor_name} />
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        {row.target_label ? (
                          <RefLink type={row.target_type || 'approval'} id={row.target} label={row.target_label} showTypeBadge={false} showCopy={false} />
                        ) : (
                          <RefLink type="approval" id={row.target} showTypeBadge={false} showCopy={false} />
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400 break-all">
                        {row.detail || '—'}
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap">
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
          {historyHasMore && !historyLoading && (
            <div className="p-4 flex justify-center border-t border-slate-200 dark:border-slate-800">
              <Button variant="secondary" onClick={() => void loadHistory(true)} disabled={historyLoadingMore}>
                {historyLoadingMore ? '読み込み中...' : 'もっと読み込む'}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="panel rounded-xl overflow-hidden">
          {initialLoading ? (
            <SkeletonRows rows={4} />
          ) : visible.length === 0 ? (
            <EmptyState
              title="該当する承認リクエストはありません"
              description="全主体からの承認必須リクエストがここに表示されます。過去の許可・拒否は「承認の履歴」タブで確認できます。"
            />
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {visible.map((item) => {
                const isPending = isApprovalPending(item);
                const tone =
                  item.state === 'allowed'
                    ? 'ok'
                    : item.state === 'denied' || item.state === 'expired'
                      ? 'error'
                      : 'warn';
                const label =
                  item.state === 'allowed'
                    ? '許可済'
                    : item.state === 'denied'
                      ? '拒否済'
                      : item.state === 'expired'
                        ? '期限切れ'
                        : '承認待ち';
                const highlighted = item.id === highlightId;
                return (
                  <li
                    key={item.id}
                    id={`approval-${item.id}`}
                    className={`p-5 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between ${
                      highlighted ? 'bg-blue-50/60 dark:bg-blue-950/20 ring-2 ring-inset ring-blue-400/60' : ''
                    }`}
                  >
                    <div className="min-w-0 space-y-2 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <StatusText tone={tone}>{label}</StatusText>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{item.permissions.join(', ')}</span>
                        {item.risk && (
                          <StatusText
                            tone={item.risk === 'high' || item.risk === 'critical' ? 'error' : item.risk === 'medium' ? 'warn' : 'muted'}
                          >
                            risk:{item.risk}
                          </StatusText>
                        )}
                        {item.expires_at && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums" title={formatDateTime(item.expires_at)}>
                              期限 {formatRelativeTime(item.expires_at)}
                            </span>
                          </>
                        )}
                      </div>
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 break-words">
                        {item.summary}
                      </p>
                      {item.reason && (
                        <p className="text-xs text-slate-600 dark:text-slate-300 break-words">
                          依頼理由: {item.reason}
                        </p>
                      )}

                      {/* Command / key-mouse input details */}
                      <ActionDetailBlock
                        command={item.command}
                        payloadSummary={item.payload_summary}
                        actionDetail={item.action_detail}
                        windowTitle={item.window_title}
                        windowId={item.window_id}
                        app={item.app}
                        cwd={item.path && /^[A-Za-z]:[\\/]/.test(item.path) && item.permissions.some((p) => p.startsWith('cmd.')) ? item.path : undefined}
                      />

                      <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>
                          依頼元: <EntityName id={item.requester_id} fallback={item.requester_name} />
                        </span>
                        {item.device_id && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              実行 PC:{' '}
                              <RefLink type="device" id={item.device_id} label={item.device_name} showTypeBadge={false} showCopy={false} />
                            </span>
                          </>
                        )}
                        {(item.window_title || item.window_id) && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="min-w-0">
                              対象ウィンドウ:{' '}
                              <WindowLabel windowId={item.window_id} windowTitle={item.window_title} app={item.app} showCopy />
                            </span>
                          </>
                        )}
                        {item.job_id && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              ジョブ:{' '}
                              <RefLink
                                type="job"
                                id={item.job_id}
                                deviceId={item.device_id}
                                label={item.payload_summary || `ジョブ ${item.job_id.slice(0, 8)}…`}
                                showTypeBadge={false}
                                showCopy
                              />
                            </span>
                          </>
                        )}
                        {item.file_id && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              ファイル:{' '}
                              <RefLink type="file" id={item.file_id} label={item.file_name} showTypeBadge={false} showCopy />
                            </span>
                          </>
                        )}
                        {item.path && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono break-all">パス: {item.path}</span>
                          </>
                        )}
                      </div>
                      {!isPending && item.decided_by && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                          判定者: <EntityName id={item.decided_by} />
                          {item.decided_at ? ` · ${formatDateTime(item.decided_at)}` : ''}
                          {item.decision_reason ? ` · 理由: ${item.decision_reason}` : ''}
                        </p>
                      )}
                    </div>

                    {isPending && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <input
                          type="text"
                          aria-label={`${item.id} の判定理由（任意）`}
                          value={decisionReason[item.id] ?? ''}
                          onChange={(e) => setDecisionReason((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          placeholder="判定理由（任意・500文字）"
                          maxLength={500}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px] w-44 shrink-0"
                        />
                        <select
                          aria-label={`${item.id} の許可期間`}
                          value={ttlChoice[item.id] ?? '0'}
                          onChange={(e) => setTtlChoice((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px] min-w-[140px] shrink-0"
                        >
                          <option value="0">今回だけ許可</option>
                          <option value="300">5分間有効</option>
                          <option value="1800">30分間有効</option>
                          <option value="3600">1時間有効</option>
                          <option value="86400">24時間有効</option>
                        </select>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busyId === item.id}
                          onClick={() => setStopTarget(item)}
                        >
                          <ShieldBan className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                          依頼元を停止
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busyId === item.id}
                          onClick={() => void decide(item.id, 'deny')}
                        >
                          拒否
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busyId === item.id}
                          onClick={() => void decide(item.id, 'allow')}
                        >
                          許可
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <ConfirmModal
        open={Boolean(stopTarget)}
        title="この依頼元を緊急停止しますか？"
        description={`依頼元「${stopTarget?.requester_name || stopTarget?.requester_id || ''}」に対して主体スコープの緊急停止を作成します。解除するまでこの主体からの操作・呼び出し・承認許可はすべてブロックされます。`}
        confirmLabel="緊急停止する"
        danger
        busy={stopping}
        onConfirm={() => void handleConfirmStopRequester()}
        onCancel={() => setStopTarget(null)}
      />
    </div>
  );
}
