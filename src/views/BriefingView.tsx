import { useEffect, useRef, useState } from 'react';
import { BookOpen, CheckCircle2, RefreshCw, ShieldQuestion } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { parseDomainSsePayload } from '../lib/sse';
import { formatDateTime } from '../lib/rules';
import {
  ALL_PERMISSIONS,
  type AccessCheckResult,
  type BriefingResponse,
  type DeviceInfo,
  type GuideDetail,
  type GuideSummary,
  type PermissionName,
} from '../types/mcphub';
import { EntityName } from '../components/EntityName';
import { Markdown } from '../components/Markdown';
import {
  Button,
  EmptyState,
  ErrorNotice,
  Field,
  inputClass,
  PageHeader,
  SkeletonRows,
  StatusText,
} from '../components/ui';

export function BriefingView() {
  const { client, pushToast, handleError } = useHub();
  const [briefing, setBriefing] = useState<BriefingResponse | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [guides, setGuides] = useState<GuideSummary[]>([]);
  const [selectedGuide, setSelectedGuide] = useState<GuideDetail | null>(null);
  const [guideLoading, setGuideLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const selectedGuideRef = useRef<GuideDetail | null>(null);
  selectedGuideRef.current = selectedGuide;

  const [checkPerm, setCheckPerm] = useState<PermissionName>('device.view');
  const [checkDevice, setCheckDevice] = useState('');
  const [checkPath, setCheckPath] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<AccessCheckResult | null>(null);

  const load = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (!opts?.skipCache) setLoading(true);
    setError(null);
    try {
      const [br, gl, dv] = await Promise.all([
        client.getBriefing(opts),
        client.listGuides(opts).catch(() => [] as GuideSummary[]),
        client.listDevices(opts).catch(() => [] as DeviceInfo[]),
      ]);
      setBriefing(br);
      setGuides(gl);
      setDevices(dv);
      if (gl.length > 0 && !selectedGuideRef.current) {
        void openGuide(gl[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ブリーフィングの取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  const openGuide = async (id: string, opts?: { skipCache?: boolean }) => {
    if (!client) return;
    setGuideLoading(true);
    try {
      const detail = await client.getGuide(id, opts);
      setSelectedGuide(detail);
    } catch (err) {
      handleError(err, 'ガイドの取得に失敗しました');
    } finally {
      setGuideLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // #19: live updates for guide proposals/decisions and briefing inputs (skipCache).
  useLiveEvents({
    events: ['guide', 'principal', 'stop', 'sign', 'pairing', 'call', 'mail'],
    debounceMs: 600,
    reload: (reason, ev) => {
      if (!client) return;
      if (reason === 'event' && ev?.event === 'guide') {
        const payload = parseDomainSsePayload(ev.data);
        if (payload?.id) {
          void client
            .listGuides({ skipCache: true })
            .then((gl) => {
              setGuides(gl);
              if (selectedGuideRef.current?.id === payload.id) void openGuide(payload.id, { skipCache: true });
            })
            .catch(() => undefined);
          return;
        }
      }
      void load({ skipCache: true });
    },
  });

  const handleCheckAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client) return;
    setChecking(true);
    setCheckResult(null);
    try {
      const res = await client.checkAccess({
        permission: checkPerm,
        device_id: checkDevice || undefined,
        path: checkPath.trim() || undefined,
      });
      setCheckResult(res);
      pushToast({
        tone: res.allowed_now ? 'success' : res.stopped || res.needs_approval ? 'warning' : 'error',
        title: `判定: ${res.decision}`,
      });
    } catch (err) {
      handleError(err, 'アクセス事前判定に失敗しました');
    } finally {
      setChecking(false);
    }
  };

  const summary = briefing?.permissions_summary;

  return (
    <div>
      <PageHeader
        title="ブリーフィング・ガイド"
        description="AI 向けの現状要約（/api/v1/briefing）・トークン節約型ガイド（/api/v1/guides）・権限の事前判定（/api/v1/access/check）をオーナー視点で確認できます。"
        actions={
          <Button variant="secondary" onClick={() => void load({ skipCache: true })} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load({ skipCache: true })} />
        </div>
      )}

      {loading ? (
        <div className="panel rounded-xl">
          <SkeletonRows rows={5} />
        </div>
      ) : (
        <div className="space-y-6">
          {briefing && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <section className="lg:col-span-5 panel rounded-xl p-5 space-y-3 min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">自分（オーナー）のブリーフィング</h2>
                <dl className="text-xs space-y-1.5">
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500 dark:text-slate-400">主体</dt>
                    <dd className="text-slate-900 dark:text-slate-100 text-right">
                      <EntityName id={briefing.me.id} fallback={briefing.me.name} /> ({briefing.me.kind})
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500 dark:text-slate-400">個別ボード ID</dt>
                    <dd className="font-mono break-all text-slate-900 dark:text-slate-100 text-right">
                      {briefing.me.board_id || '—'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-slate-500 dark:text-slate-400">未読メール / 未完了呼び出し</dt>
                    <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {briefing.unread_mail} / {briefing.unread_calls}
                    </dd>
                  </div>
                </dl>

                {summary && (
                  <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                    <p className="font-semibold text-slate-700 dark:text-slate-300">権限サマリー</p>
                    <div className="flex flex-wrap gap-1">
                      {summary.allow.map((p) => (
                        <span key={p} className="rounded bg-emerald-100 dark:bg-emerald-950/60 px-1.5 py-0.5 font-mono text-[11px] text-emerald-800 dark:text-emerald-300">
                          allow: {p}
                        </span>
                      ))}
                      {summary.approve.map((p) => (
                        <span key={p} className="rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 font-mono text-[11px] text-amber-800 dark:text-amber-300">
                          approve: {p}
                        </span>
                      ))}
                      {summary.deny.map((p) => (
                        <span key={p} className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                          deny: {p}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    有効な緊急停止 ({briefing.active_stops.length})
                  </p>
                  {briefing.active_stops.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">緊急停止はありません。</p>
                  ) : (
                    <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      {briefing.active_stops.map((st, i) => (
                        <li key={`${st.scope}-${st.target}-${i}`} className="font-mono">
                          {st.scope}
                          {st.target ? `:${st.target}` : ''} {st.reason ? `— ${st.reason}` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>

              <section className="lg:col-span-7 panel rounded-xl overflow-hidden min-w-0">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">AI が見るデバイス情報</h2>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{briefing.devices.length} 台</span>
                </div>
                {briefing.devices.length === 0 ? (
                  <EmptyState
                    title="表示できるデバイスがありません"
                    description="device.view の付与、または PC の登録・接続を確認してください。"
                  />
                ) : (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {briefing.devices.map((d) => (
                      <li key={d.id} className="px-5 py-3.5 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                            <EntityName id={d.id} fallback={d.name} />
                          </span>
                          <div className="flex items-center gap-2">
                            <StatusText tone={d.online ? 'ok' : 'muted'}>{d.online ? 'オンライン' : 'オフライン'}</StatusText>
                            {d.stopped && <StatusText tone="error">停止中</StatusText>}
                          </div>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                          OS: {d.os || '—'} · display: {d.display || '—'} · 表札: {d.sign || 'free'}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          ケイパビリティ:{' '}
                          {d.capabilities.length > 0 ? (
                            d.capabilities.map((c) => (
                              <span key={c} className="inline-block mr-1.5 font-mono text-[11px]">
                                {c}
                              </span>
                            ))
                          ) : (
                            '未設定'
                          )}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          )}

          <section className="panel rounded-xl p-5 space-y-4">
            <div className="flex items-start gap-2.5">
              <ShieldQuestion className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">アクセス事前判定（/api/v1/access/check）</h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  緊急停止・権限・承認要否を Hub 側の実際の判定ロジックで事前確認します。
                </p>
              </div>
            </div>
            <form onSubmit={(e) => void handleCheckAccess(e)} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
              <div className="md:col-span-3">
                <Field label="権限" htmlFor="check-perm">
                  <select
                    id="check-perm"
                    value={checkPerm}
                    onChange={(e) => setCheckPerm(e.target.value as PermissionName)}
                    className={`${inputClass} font-mono text-xs`}
                  >
                    {ALL_PERMISSIONS.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="md:col-span-4">
                <Field label="対象 PC（任意）" htmlFor="check-device">
                  <select
                    id="check-device"
                    value={checkDevice}
                    onChange={(e) => setCheckDevice(e.target.value)}
                    className={inputClass}
                  >
                    <option value="">PC 指定なし</option>
                    {devices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className="md:col-span-3">
                <Field label="パス（任意）" htmlFor="check-path">
                  <input
                    id="check-path"
                    type="text"
                    value={checkPath}
                    onChange={(e) => setCheckPath(e.target.value)}
                    placeholder="C:/workspace/file.txt"
                    className={`${inputClass} font-mono text-xs`}
                  />
                </Field>
              </div>
              <div className="md:col-span-2">
                <Button type="submit" variant="primary" className="w-full" disabled={checking}>
                  {checking ? '判定中...' : '判定する'}
                </Button>
              </div>
            </form>

            {checkResult && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-4 text-sm space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusText
                    tone={
                      checkResult.decision === 'allow'
                        ? 'ok'
                        : checkResult.decision === 'stopped'
                          ? 'error'
                          : 'warn'
                    }
                  >
                    {checkResult.decision === 'allow'
                      ? '許可 (allow)'
                      : checkResult.decision === 'require_approval'
                        ? '承認必須 (require_approval)'
                        : checkResult.decision === 'stopped'
                          ? '緊急停止 (stopped)'
                          : '拒否 (deny)'}
                  </StatusText>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    allowed_now={String(checkResult.allowed_now)} · needs_approval={String(checkResult.needs_approval)} ·
                    stopped={String(checkResult.stopped)}
                  </span>
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-300">{checkResult.reason}</p>
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-4 panel rounded-xl overflow-hidden min-w-0">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-slate-400" />
                  ガイド一覧
                </h2>
                <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{guides.length} 件</span>
              </div>
              {guides.length === 0 ? (
                <EmptyState title="ガイドはありません" description="Hub v0.2.0 の内蔵ガイドが一覧表示されます。" />
              ) : (
                <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                  {guides.map((g) => {
                    const active = selectedGuide?.id === g.id;
                    return (
                      <li key={g.id}>
                        <button
                          type="button"
                          onClick={() => void openGuide(g.id)}
                          className={`w-full text-left px-4 py-3 transition-colors ${
                            active
                              ? 'bg-slate-100 dark:bg-slate-800'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{g.title}</p>
                          <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">{g.id}</p>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{g.summary}</p>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="lg:col-span-8 panel rounded-xl p-5 space-y-3 min-w-0 max-w-full">
              {guideLoading ? (
                <SkeletonRows rows={3} />
              ) : selectedGuide ? (
                <>
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="break-words [overflow-wrap:anywhere] min-w-0">{selectedGuide.title}</span>
                    </h2>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 break-words [overflow-wrap:anywhere]">{selectedGuide.summary}</p>
                    <p className="mt-0.5 text-[11px] font-mono text-slate-400 break-all">id: {selectedGuide.id}</p>
                  </div>
                  <Markdown source={selectedGuide.body} className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4" />
                </>
              ) : (
                <EmptyState
                  title="ガイドを選択してください"
                  description="左の一覧からガイドを選ぶと本文を表示します。"
                />
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
