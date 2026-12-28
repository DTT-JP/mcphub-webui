import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, OctagonAlert, RefreshCw, ShieldAlert } from 'lucide-react';
import { useHub } from '../context/HubContext';
import {
  formatDateTime,
  formatRelativeTime,
  getMissingGlobalPermissions,
  isApprovalPending,
  isAuditNoise,
  isUnsupportedApiError,
} from '../lib/rules';
import {
  ALL_PERMISSIONS,
  type AdminDashboard,
  type AdminOverview,
  type ApprovalItem,
  type AuditEntry,
  type CallItem,
  type DeviceInfo,
  type PendingPairingItem,
  type StopEntry,
} from '../types/mcphub';
import { EntityName } from '../components/EntityName';
import { RefLink } from '../components/RefLink';
import { Button, EmptyState, ErrorNotice, PageHeader, SkeletonRows, StatusText } from '../components/ui';

interface OverviewData {
  approvals: ApprovalItem[];
  stops: StopEntry[];
  devices: DeviceInfo[];
  callsActive: number;
  pendingPairings: PendingPairingItem[];
  recentAudit: AuditEntry[];
  overview: AdminOverview | null;
}

export function OverviewView() {
  const {
    client,
    navigate,
    refreshBadges,
    allPrincipals,
    ownerGrants,
    ownerGrantsLoaded,
    grantOwnerPermissions,
    badges,
    pushToast,
    handleError,
  } = useHub();
  const [data, setData] = useState<OverviewData | null>(null);
  const dataRef = useRef<OverviewData | null>(null);
  dataRef.current = data;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stoppingAll, setStoppingAll] = useState(false);
  const [grantingAll, setGrantingAll] = useState(false);

  // stale-while-revalidate: keep previous data rendered while refreshing.
  const load = async () => {
    if (!client) return;
    if (!dataRef.current) setLoading(true);
    else setRefreshing(true);
    setError(null);
    try {
      let dash: AdminDashboard | null = null;
      try {
        dash = await client.getDashboard();
      } catch (err) {
        // Only fall back to v0.2.0 individual calls on genuine 404/unsupported errors.
        if (!isUnsupportedApiError(err)) throw err;
      }

      if (dash) {
        setData({
          approvals: (dash.pending_approvals ?? []).filter((x) => isApprovalPending(x)),
          stops: dash.active_stops ?? [],
          devices: dash.devices ?? [],
          callsActive: Number(dash.counts.calls_active ?? 0),
          pendingPairings: dash.pending_pairings ?? [],
          recentAudit: (dash.recent_audit ?? []).filter((r) => !isAuditNoise(r)).slice(0, 6),
          overview: {
            principals: Number(dash.counts.principals ?? 0),
            calls_active: Number(dash.counts.calls_active ?? 0),
            approvals_pending: Number(dash.counts.approvals_pending ?? 0),
            jobs_active: Number(dash.counts.jobs_active ?? 0),
            ai_tasks_running: Number(dash.counts.ai_tasks_running ?? 0),
            files_latest: Number(dash.counts.files_latest ?? 0),
            uploads_pending: Number(dash.counts.uploads_pending ?? 0),
            mail_total: Number(dash.counts.mail_total ?? 0),
            board_threads: Number(dash.counts.board_threads ?? 0),
          },
        });
      } else {
        // v0.2.0 fallback: 1-page recent audit only (no full history drain, no unused listMail call).
        const callsPromise = client.listAdminCalls({ order: 'desc', limit: 50 }).catch((err) => {
          if (isUnsupportedApiError(err)) return client.listCalls({ order: 'desc', limit: 50 });
          throw err;
        });
        const [ap, st, dv, cl, au, ov, pp] = await Promise.all([
          client.listApprovals(),
          client.listStops(),
          client.listDevices().catch((err) => {
            if (isUnsupportedApiError(err)) return [] as DeviceInfo[];
            throw err;
          }),
          callsPromise,
          client
            .listAudit({ order: 'desc', limit: 20 })
            .catch((err) => {
              if (isUnsupportedApiError(err)) return { items: [] as AuditEntry[] };
              throw err;
            }),
          client.getAdminOverview().catch((err) => {
            if (isUnsupportedApiError(err)) return null;
            throw err;
          }),
          client.listPendingPairings().catch((err) => {
            if (isUnsupportedApiError(err)) return [] as PendingPairingItem[];
            throw err;
          }),
        ]);
        const activeCalls: CallItem[] = (cl.items ?? []).filter((x) => x.state === 'pending' || x.state === 'claimed');
        setData({
          approvals: ap.filter((x) => isApprovalPending(x)),
          stops: st,
          devices: dv,
          callsActive: ov ? ov.calls_active : activeCalls.length,
          pendingPairings: pp,
          recentAudit: (au.items ?? []).filter((r) => !isAuditNoise(r)).slice(0, 6),
          overview: ov,
        });
      }
      // Badges/directory are TTL-cached in HubContext; refreshBadges only fetches counts.
      void refreshBadges();
    } catch (err) {
      setError(err instanceof Error ? err.message : '概要データの読み込みに失敗しました。');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const missingOwnerPerms = useMemo(
    () => (ownerGrantsLoaded ? getMissingGlobalPermissions(ownerGrants, ALL_PERMISSIONS) : []),
    [ownerGrants, ownerGrantsLoaded],
  );

  const registeredDevicePrincipals = useMemo(
    () => allPrincipals.filter((p) => p.kind === 'device'),
    [allPrincipals],
  );

  const devices = data?.devices ?? [];
  const hiddenDeviceCount = Math.max(0, registeredDevicePrincipals.length - devices.length);
  const hasExplicitOnlineStatus = devices.some((d) => typeof d.online === 'boolean');
  const onlineCount = devices.filter((d) => d.online === true).length;
  const approvals = data?.approvals ?? [];
  const stops = data?.stops ?? [];
  const pendingPairings = data?.pendingPairings ?? [];
  const audit = data?.recentAudit ?? [];
  const adminOverview = data?.overview ?? null;
  const initialLoading = loading && !data;

  const handleGrantAllOwner = async () => {
    setGrantingAll(true);
    try {
      const ok = await grantOwnerPermissions(ALL_PERMISSIONS);
      if (ok) await load();
    } finally {
      setGrantingAll(false);
    }
  };

  const emergencyStopAll = async () => {
    if (!client) return;
    setStoppingAll(true);
    try {
      await client.addStop({ scope: 'all', reason: '概要画面からの緊急停止' });
      pushToast({ tone: 'warning', title: '全体の緊急停止を有効化しました' });
      await load();
      void refreshBadges();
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
        description="承認待ち・緊急停止・エージェントPC・呼び出し・監査ログの現在状態をひと目で確認できます。各カードから対象画面へ直接移動できます。"
        actions={
          <>
            <Button variant="secondary" onClick={() => void load()} disabled={loading || refreshing}>
              <RefreshCw className={`w-4 h-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
              更新
            </Button>
            <Button variant="danger" onClick={() => void emergencyStopAll()} disabled={stoppingAll}>
              <OctagonAlert className="w-4 h-4" />
              全体を緊急停止
            </Button>
          </>
        }
      />

      {missingOwnerPerms.length > 0 && (
        <div className="mb-6 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                オーナー（admin）に未付与の権限があります（{missingOwnerPerms.length}件）
              </p>
              <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                オーナーにも PC 表示や共有ファイル操作の許可が必要です。
                {hiddenDeviceCount > 0 ? ` 現在 ${hiddenDeviceCount} 台の登録済み PC が権限不足で非表示になっています。` : ''}
              </p>
              <p className="mt-1 text-[11px] font-mono text-amber-700 dark:text-amber-400 break-words">
                不足: {missingOwnerPerms.join(', ')}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="primary"
            className="shrink-0"
            disabled={grantingAll}
            onClick={() => void handleGrantAllOwner()}
          >
            {grantingAll ? '付与中...' : 'オーナーに全権限を付与'}
          </Button>
        </div>
      )}

      {error && (
        <div className="mb-6">
          <ErrorNotice title="概要の取得に失敗しました" detail={error} onRetry={() => void load()} />
        </div>
      )}

      {/* KPI strip — cards jump straight to the matching screen */}
      <section aria-label="主要指標" className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <button
          type="button"
          onClick={() => navigate('/approvals')}
          className="panel rounded-xl p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">承認待ち</p>
          <p className={`mt-2 text-3xl font-semibold font-mono tabular-nums ${approvals.length > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-slate-100'}`}>
            {initialLoading ? '—' : approvals.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">確認が必要な依頼</p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/stops')}
          className="panel rounded-xl p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">有効な緊急停止</p>
          <p className={`mt-2 text-3xl font-semibold font-mono tabular-nums ${stops.length > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-slate-100'}`}>
            {initialLoading ? '—' : stops.length}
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
            {initialLoading ? '—' : devices.length}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {hiddenDeviceCount > 0
              ? `登録 ${registeredDevicePrincipals.length} 台（${hiddenDeviceCount} 台権限不足）`
              : hasExplicitOnlineStatus
                ? `${onlineCount} 台オンライン`
                : `${devices.length} 台表示可能`}
          </p>
        </button>

        <button
          type="button"
          onClick={() => navigate('/comms?tab=calls')}
          className="panel rounded-xl p-5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
        >
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">未完了の呼び出し</p>
          <p className="mt-2 text-3xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {initialLoading ? '—' : (adminOverview?.calls_active ?? data?.callsActive ?? 0)}
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {adminOverview ? `全メール ${adminOverview.mail_total} 件 · 掲示板 ${adminOverview.board_threads} 件` : '対応待ちの呼び出し'}
          </p>
        </button>
      </section>

      {(pendingPairings.length > 0 || adminOverview) && (
        <section className="panel rounded-xl px-5 py-3.5 mb-8 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-slate-600 dark:text-slate-400">
            {adminOverview && (
              <>
                <button type="button" onClick={() => navigate('/principals')} className="hover:text-slate-900 dark:hover:text-slate-100">
                  主体 <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">{adminOverview.principals}</span>
                </button>
                <button type="button" onClick={() => navigate('/files')} className="hover:text-slate-900 dark:hover:text-slate-100">
                  共有ファイル <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">{adminOverview.files_latest}</span>
                  {adminOverview.uploads_pending > 0 && (
                    <span className="ml-1 text-amber-600 dark:text-amber-400">（途中 {adminOverview.uploads_pending}）</span>
                  )}
                </button>
                <button type="button" onClick={() => navigate('/devices')} className="hover:text-slate-900 dark:hover:text-slate-100">
                  実行中ジョブ <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">{adminOverview.jobs_active}</span>
                </button>
                <button type="button" onClick={() => navigate('/ai')} className="hover:text-slate-900 dark:hover:text-slate-100">
                  実行中 AI <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 tabular-nums">{adminOverview.ai_tasks_running}</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => navigate('/activity')}
              className={`hover:text-slate-900 dark:hover:text-slate-100 ${
                badges && badges.flagged_activity > 0 ? 'text-red-700 dark:text-red-400 font-medium' : ''
              }`}
            >
              見守り要注意 <span className="font-mono font-semibold tabular-nums">{badges?.flagged_activity ?? 0}</span>
            </button>
            <button type="button" onClick={() => navigate('/screen-logs')} className="hover:text-slate-900 dark:hover:text-slate-100">
              画面操作ログ
            </button>
            <button type="button" onClick={() => navigate('/briefing')} className="hover:text-slate-900 dark:hover:text-slate-100">
              ブリーフィング・ガイド
            </button>
          </div>
          {pendingPairings.length > 0 && (
            <button
              type="button"
              onClick={() => navigate('/clients')}
              className="font-semibold text-amber-700 dark:text-amber-300 hover:underline whitespace-nowrap"
            >
              承認待ちペアリング {pendingPairings.length} 件 → 承認へ
            </button>
          )}
        </section>
      )}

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
          {initialLoading ? (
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
                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 break-words">
                      {item.summary}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span>
                        依頼元: <EntityName id={item.requester_id} fallback={item.requester_name} />
                      </span>
                      {item.device_id && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            PC: <EntityName id={item.device_id} fallback={item.device_name} />
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{item.permissions.join(', ')}</span>
                      <span aria-hidden="true">·</span>
                      <span>期限 {formatRelativeTime(item.expires_at)}</span>
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => navigate(`/approvals?approval=${encodeURIComponent(item.id)}`)}
                  >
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
          {initialLoading ? (
            <SkeletonRows rows={3} />
          ) : devices.length === 0 ? (
            hiddenDeviceCount > 0 ? (
              <EmptyState
                title={`PC ${hiddenDeviceCount} 台は権限不足で非表示です`}
                description="主体一覧には PC が登録されていますが、オーナーに device.view 権限が付与されていないため一覧に出ていません。"
                action={
                  <Button size="sm" variant="primary" disabled={grantingAll} onClick={() => void handleGrantAllOwner()}>
                    {grantingAll ? '付与中...' : 'オーナーに全権限を付与'}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title="登録された PC がありません"
                description="主体・権限画面から device 主体を作成し、Windows エージェントを接続してください。"
                action={
                  <Button size="sm" variant="secondary" onClick={() => navigate('/principals')}>
                    主体を作成
                  </Button>
                }
              />
            )
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {devices.map((d) => {
                const signState = d.sign?.state;
                const hasWarning = Boolean(d.warning);
                const signLabel = hasWarning
                  ? '禁止'
                  : signState === 'forbidden'
                    ? '禁止'
                    : signState === 'in_use'
                      ? '使用中'
                      : signState === 'free'
                        ? '空き'
                        : d.disabled
                          ? '無効'
                          : '確認可';
                const signTone =
                  hasWarning || signState === 'forbidden' || d.disabled
                    ? 'error'
                    : signState === 'in_use'
                      ? 'warn'
                      : 'ok';
                return (
                  <li key={d.id} className="px-5 py-3.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        <EntityName id={d.id} fallback={d.name} />
                        {typeof d.online === 'boolean' && (
                          <span className={`ml-2 text-[11px] font-normal ${d.online ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
                            {d.online ? 'オンライン' : 'オフライン'}
                          </span>
                        )}
                      </p>
                      {(d.warning || d.sign?.reason) && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {d.warning || d.sign?.reason}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <StatusText tone={signTone}>{signLabel}</StatusText>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => navigate(`/devices?device=${encodeURIComponent(d.id)}`)}
                      >
                        操作
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Recent audit log (read-only viewing noise filtered out) */}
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
          {initialLoading ? (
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
                  {audit.slice(0, 6).map((row) => (
                    <tr
                      key={row.seq}
                      onClick={() => navigate(`/audit?seq=${row.seq}`)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer"
                    >
                      <td className="px-5 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(row.at)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.action}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        <EntityName id={row.actor_id} fallback={row.actor_name} />
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 dark:text-slate-300 max-w-[260px]">
                        {row.target_label ? (
                          <RefLink
                            type={row.target_type}
                            id={row.target}
                            label={row.target_label}
                            showTypeBadge={false}
                            showCopy={false}
                            stopPropagation
                          />
                        ) : (
                          <EntityName id={row.target} />
                        )}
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
