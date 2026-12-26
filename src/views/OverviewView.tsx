import { useEffect, useState } from 'react';
import { ArrowRight, OctagonAlert, RefreshCw } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatDateTime, formatRelativeTime } from '../lib/rules';
import type { ApprovalItem, AuditEntry, CallItem, DeviceInfo, MailItem, StopEntry } from '../types/mcphub';
import { Button, EmptyState, ErrorNotice, PageHeader, SkeletonRows, StatusText } from '../components/ui';

export function OverviewView() {
  const { client, navigate, refreshBadges, pushToast, handleError } = useHub();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [stops, setStops] = useState<StopEntry[]>([]);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [calls, setCalls] = useState<CallItem[]>([]);
  const [mail, setMail] = useState<MailItem[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [stoppingAll, setStoppingAll] = useState(false);

  const load = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const [ap, st, dv, cl, ml, au] = await Promise.all([
        client.listApprovals(),
        client.listStops(),
        client.listDevices().catch(() => [] as DeviceInfo[]),
        client.listCalls(0).catch(() => ({ items: [] as CallItem[], next_after: 0 })),
        client.listMail(0).catch(() => ({ items: [] as MailItem[], next_after: 0 })),
        client.listAudit(0).catch(() => ({ items: [] as AuditEntry[], next_after: 0 })),
      ]);
      setApprovals(ap.filter((x) => x.state === 'pending'));
      setStops(st);
      setDevices(dv);
      setCalls(cl.items.filter((x) => x.state === 'pending' || x.state === 'claimed'));
      setMail(ml.items.slice(0, 5));
      setAudit([...au.items].reverse().slice(0, 6));
      await refreshBadges();
    } catch (err) {
      setError(err instanceof Error ? err.message : '概要データの読み込みに失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [client]);

  const emergencyStopAll = async () => {
    if (!client) return;
    setStoppingAll(true);
    try {
      await client.addStop({ scope: 'all', reason: '概要画面からの緊急停止' });
      pushToast({ tone: 'warning', title: '全体の緊急停止を有効化しました' });
      await load();
    } catch (err) {
      handleError(err);
    } finally {
      setStoppingAll(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="運用概要"
        description="承認待ち・緊急停止・エージェントPC・呼び出し・監査ログの現在状態をまとめて確認します。"
        actions={
          <>
            <Button variant="secondary" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              更新
            </Button>
            <Button variant="danger" onClick={() => void emergencyStopAll()} disabled={stoppingAll}>
              <OctagonAlert className="w-4 h-4" />
              全体を緊急停止
            </Button>
          </>
        }
      />

      {error && (
        <div className="mb-6">
          <ErrorNotice title="概要の取得に失敗しました" detail={error} onRetry={() => void load()} />
        </div>
      )}

      {/* Flat single-elevation KPI strip */}
      <section aria-label="主要指標" className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <button
          type="button"
          onClick={() => navigate('/approvals')}
          className="panel rounded-xl p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">承認待ち</p>
          <p className={`mt-2 text-3xl font-semibold font-mono tabular-nums ${approvals.length > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-slate-100'}`}>
            {loading ? '—' : approvals.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">要確認リクエスト</p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/stops')}
          className="panel rounded-xl p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">有効な緊急停止</p>
          <p className={`mt-2 text-3xl font-semibold font-mono tabular-nums ${stops.length > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-slate-100'}`}>
            {loading ? '—' : stops.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {stops.length > 0 ? '停止ルール適用中' : '通常稼働'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/devices')}
          className="panel rounded-xl p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">エージェント PC</p>
          <p className="mt-2 text-3xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {loading ? '—' : devices.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {devices.filter((d) => d.online !== false).length} 台接続可能
          </p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/comms')}
          className="panel rounded-xl p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">未完了の呼び出し</p>
          <p className="mt-2 text-3xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {loading ? '—' : calls.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">受信メール {mail.length} 件</p>
        </button>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Pending approvals summary */}
        <section className="lg:col-span-7 panel rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">直近の承認待ち</h2>
            <button
              type="button"
              onClick={() => navigate('/approvals')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              すべて見る
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {loading ? (
            <SkeletonRows rows={3} />
          ) : approvals.length === 0 ? (
            <EmptyState
              title="承認待ちはありません"
              description="AI やエージェントから承認必須の操作が依頼されると、ここに表示されます。"
            />
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {approvals.slice(0, 5).map((item) => (
                <li key={item.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {item.summary}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono">
                      {item.requester_id} · {item.permissions.join(', ')} · 期限 {formatRelativeTime(item.expires_at)}
                    </p>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => navigate('/approvals')}>
                    確認
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Devices overview */}
        <section className="lg:col-span-5 panel rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">PC と表札</h2>
            <button
              type="button"
              onClick={() => navigate('/devices')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              PC 操作へ
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {loading ? (
            <SkeletonRows rows={3} />
          ) : devices.length === 0 ? (
            <EmptyState
              title="登録された PC がありません"
              description="主体・権限画面から device 主体を作成し、Windows エージェントを接続してください。"
              action={
                <Button size="sm" variant="secondary" onClick={() => navigate('/principals')}>
                  主体を作成
                </Button>
              }
            />
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {devices.map((d) => {
                const signState = d.sign?.state ?? 'free';
                const signLabel =
                  signState === 'forbidden' ? '禁止' : signState === 'in_use' ? '使用中' : '空き';
                const signTone =
                  signState === 'forbidden' ? 'error' : signState === 'in_use' ? 'warn' : 'ok';
                return (
                  <li key={d.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {d.name}
                      </p>
                      <p className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                        {d.id}
                        {d.sign?.reason ? ` · ${d.sign.reason}` : ''}
                      </p>
                    </div>
                    <StatusText tone={signTone}>{signLabel}</StatusText>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Recent audit log */}
        <section className="lg:col-span-12 panel rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">最近の監査イベント</h2>
            <button
              type="button"
              onClick={() => navigate('/audit')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              監査ログ全体
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {loading ? (
            <SkeletonRows rows={4} />
          ) : audit.length === 0 ? (
            <EmptyState title="監査ログはまだありません" description="ログインや権限変更・操作履歴がここに記録されます。" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="px-5 py-2.5 font-medium">時刻</th>
                    <th className="px-4 py-2.5 font-medium">操作</th>
                    <th className="px-4 py-2.5 font-medium">主体</th>
                    <th className="px-4 py-2.5 font-medium">対象</th>
                    <th className="px-5 py-2.5 font-medium text-right">結果</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {audit.map((row) => (
                    <tr key={row.seq} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(row.at)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.action}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {row.actor_id || '—'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600 dark:text-slate-300 truncate max-w-[260px]">
                        {row.target || '—'}
                      </td>
                      <td className="px-5 py-2.5 text-right">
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
        </section>
      </div>
    </div>
  );
}
