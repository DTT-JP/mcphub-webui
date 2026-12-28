import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, ShieldBan } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { fetchAllLatestAudit, filterAuditByPrefixes, formatDateTime, isApprovalPending } from '../lib/rules';
import type { ApprovalItem, AuditEntry } from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { EntityName } from '../components/EntityName';
import {
  Button,
  EmptyState,
  ErrorNotice,
  PageHeader,
  SegmentedTabs,
  SkeletonRows,
  StatusText,
} from '../components/ui';

export function ApprovalsView() {
  const { client, refreshBadges, refreshDirectory, pushToast, handleError } = useHub();
  const [items, setItems] = useState<ApprovalItem[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [filter, setFilter] = useState<'pending' | 'all' | 'history'>('pending');
  const [ttlChoice, setTtlChoice] = useState<Record<string, string>>({});
  const [decisionReason, setDecisionReason] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopTarget, setStopTarget] = useState<ApprovalItem | null>(null);
  const [stopping, setStopping] = useState(false);

  const load = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const [list, auditRes] = await Promise.all([
        client.listApprovals({ status: 'all', limit: 200 }),
        fetchAllLatestAudit((after) => client.listAudit({ order: 'asc', limit: 200, after })).catch(() => ({
          items: [] as AuditEntry[],
          nextAfter: 0,
          pagesLoaded: 0,
          hitCap: false,
        })),
      ]);
      setItems(list);
      setAuditEntries(filterAuditByPrefixes(auditRes.items, ['approval.']));
      await Promise.all([refreshBadges(), refreshDirectory()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '承認待ち一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [client]);

  const decide = async (id: string, decision: 'allow' | 'deny') => {
    if (!client) return;
    setBusyId(id);
    try {
      const rawSec = ttlChoice[id] || '0';
      const validSec = decision === 'allow' && Number(rawSec) > 0 ? Number(rawSec) : undefined;
      const reason = (decisionReason[id] || '').trim() || undefined;
      await client.decideApproval(id, decision, validSec, reason);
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
      await load();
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
        reason: `承認待ち ${stopTarget.id} からの緊急停止`,
      });
      pushToast({
        tone: 'info',
        title: '依頼元を緊急停止しました',
        detail: stopTarget.requester_id,
      });
      setStopTarget(null);
      await load();
    } catch (err) {
      handleError(err);
    } finally {
      setStopping(false);
    }
  };

  const pendingCount = useMemo(() => items.filter((i) => isApprovalPending(i)).length, [items]);
  const visible = useMemo(
    () => (filter === 'pending' ? items.filter((i) => isApprovalPending(i)) : items),
    [filter, items],
  );

  return (
    <div>
      <PageHeader
        title="承認待ち"
        description="全主体の承認必須リクエスト（cmd.admin・file.delete など）の許可・拒否・依頼元停止、および承認履歴を確認します。"
        actions={
          <Button variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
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
            { value: 'all', label: 'すべての承認（API）', count: items.length },
            { value: 'history', label: '履歴（全主体・監査）', count: auditEntries.length },
          ]}
        />
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load()} />
        </div>
      )}

      {filter === 'history' ? (
        <div className="panel rounded-xl overflow-hidden">
          {loading ? (
            <SkeletonRows rows={4} />
          ) : auditEntries.length === 0 ? (
            <EmptyState
              title="承認に関する監査履歴はありません"
              description="全主体の approval.request / approval.allow / approval.deny がここに表示されます。"
            />
          ) : (
            <div className="overflow-x-auto">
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
                  {auditEntries.map((row) => (
                    <tr key={row.seq} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(row.at)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.action}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <EntityName id={row.actor_id} />
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap">
                        <EntityName id={row.target} />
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
        </div>
      ) : (
        <div className="panel rounded-xl overflow-hidden">
          {loading ? (
            <SkeletonRows rows={4} />
          ) : visible.length === 0 ? (
            <EmptyState
              title="該当する承認リクエストはありません"
              description="全主体からの承認必須リクエストがここに表示されます。過去の許可・拒否は「履歴（全主体・監査）」タブで確認できます。"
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
                return (
                  <li key={item.id} className="p-5 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <StatusText tone={tone}>{label}</StatusText>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{item.id}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono">{item.permissions.join(', ')}</span>
                        {item.risk && (
                          <StatusText
                            tone={item.risk === 'high' || item.risk === 'critical' ? 'error' : item.risk === 'medium' ? 'warn' : 'muted'}
                          >
                            risk:{item.risk}
                          </StatusText>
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
                      {!isPending && item.decided_by && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                          判定者: <EntityName id={item.decided_by} />
                          {item.decided_at ? ` · ${formatDateTime(item.decided_at)}` : ''}
                          {item.decision_reason ? ` · 理由: ${item.decision_reason}` : ''}
                        </p>
                      )}
                      <p className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span>
                          依頼元: <EntityName id={item.requester_id} />
                        </span>
                        {item.device_id && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              PC: <EntityName id={item.device_id} />
                            </span>
                          </>
                        )}
                        {item.file_id && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              ファイル: <EntityName id={item.file_id} />
                            </span>
                          </>
                        )}
                        {item.path && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">パス: {item.path}</span>
                          </>
                        )}
                        {item.expires_at && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">期限: {formatDateTime(item.expires_at)}</span>
                          </>
                        )}
                      </p>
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
        description={`依頼元「${stopTarget?.requester_id ?? ''}」に対して主体スコープの緊急停止を作成します。解除するまでこの主体からの操作・呼び出し・承認許可はすべてブロックされます。`}
        confirmLabel="緊急停止する"
        danger
        busy={stopping}
        onConfirm={() => void handleConfirmStopRequester()}
        onCancel={() => setStopTarget(null)}
      />
    </div>
  );
}
