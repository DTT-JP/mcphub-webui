import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  FileText,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  ShieldQuestion,
  Undo2,
  X,
} from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { useIsMobile } from '../hooks/useIsMobile';
import { parseDomainSsePayload } from '../lib/sse';
import { formatDateTime } from '../lib/rules';
import { diffLines, summarizeDiff } from '../lib/diff';
import { withRouteParams } from '../lib/route';
import {
  ALL_PERMISSIONS,
  type AccessCheckResult,
  type BriefingResponse,
  type DeviceInfo,
  type GuideDetail,
  type GuideProposalDetail,
  type GuideProposalItem,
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
  SegmentedTabs,
  SkeletonRows,
  StatusText,
  textareaClass,
} from '../components/ui';

const PROPOSAL_STATUS_LABELS: Record<string, string> = {
  pending: '承認待ち',
  approved: '承認済み',
  rejected: '拒否済み',
  withdrawn: '取り下げ',
};

const PROPOSAL_STATUS_TONE: Record<string, 'ok' | 'error' | 'warn' | 'muted'> = {
  pending: 'warn',
  approved: 'ok',
  rejected: 'error',
  withdrawn: 'muted',
};

interface ProposalEditorState {
  mode: 'update' | 'create';
  guideId: string;
  proposalId?: string;
  revisedFrom?: string;
  baseVersion: number;
  title: string;
  summary: string;
  whenToUse: string;
  body: string;
  note: string;
}

export function BriefingView() {
  const { client, navigate, pushToast, handleError } = useHub();
  const [briefing, setBriefing] = useState<BriefingResponse | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [guides, setGuides] = useState<GuideSummary[]>([]);
  const [selectedGuide, setSelectedGuide] = useState<GuideDetail | null>(null);
  /** #16 mobile: guide list → tap → detail → back. */
  const isMobile = useIsMobile();
  const [mobileDetail, setMobileDetail] = useState(false);
  const [guideLoading, setGuideLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const selectedGuideRef = useRef<GuideDetail | null>(null);
  selectedGuideRef.current = selectedGuide;

  // #14: change proposals
  const [docTab, setDocTab] = useState<'guides' | 'proposals'>('guides');
  const [proposals, setProposals] = useState<GuideProposalItem[]>([]);
  const [proposalsLoading, setProposalsLoading] = useState(false);
  const [proposalsError, setProposalsError] = useState<string | null>(null);
  const [proposalFilter, setProposalFilter] = useState<'pending' | 'approved' | 'rejected' | 'withdrawn' | 'all'>('pending');
  const [selectedProposal, setSelectedProposal] = useState<GuideProposalDetail | null>(null);
  const [proposalDetailLoading, setProposalDetailLoading] = useState(false);
  const [proposalDetailError, setProposalDetailError] = useState<string | null>(null);
  const [proposalViewMode, setProposalViewMode] = useState<'diff' | 'full'>('diff');
  const [rejectReason, setRejectReason] = useState('');
  const [deciding, setDeciding] = useState<'approve' | 'reject' | 'withdraw' | null>(null);
  const [editor, setEditor] = useState<ProposalEditorState | null>(null);
  const [submittingProposal, setSubmittingProposal] = useState(false);
  const [guideHistory, setGuideHistory] = useState<GuideProposalItem[]>([]);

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
      // Proposal history for this guide (approved/rejected/pending).
      void client
        .listGuideProposals({ guide_id: id, status: 'all' }, { skipCache: true })
        .then((list) => setGuideHistory(list))
        .catch(() => setGuideHistory([]));
    } catch (err) {
      handleError(err, 'ガイドの取得に失敗しました');
    } finally {
      setGuideLoading(false);
    }
  };

  const loadProposals = async (opts?: { skipCache?: boolean; silent?: boolean }) => {
    if (!client) return;
    if (!opts?.silent) setProposalsLoading(true);
    setProposalsError(null);
    try {
      const list = await client.listGuideProposals(undefined, { skipCache: opts?.skipCache ?? true });
      setProposals(list);
    } catch (err) {
      if (!isUnsupported(err)) {
        setProposalsError(err instanceof Error ? err.message : '変更提案の取得に失敗しました。');
      } else {
        setProposals([]);
      }
    } finally {
      setProposalsLoading(false);
    }
  };

  const openProposal = async (id: string, opts?: { skipCache?: boolean }) => {
    if (!client) return;
    setProposalDetailLoading(true);
    setProposalDetailError(null);
    setProposalViewMode('diff');
    setRejectReason('');
    try {
      const detail = await client.getGuideProposal(id, { skipCache: opts?.skipCache ?? true });
      setSelectedProposal(detail);
    } catch (err) {
      setSelectedProposal(null);
      setProposalDetailError(err instanceof Error ? err.message : '提案の詳細を取得できませんでした。');
    } finally {
      setProposalDetailLoading(false);
    }
  };

  useEffect(() => {
    void load();
    void loadProposals({ silent: true });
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
        void client
          .listGuides({ skipCache: true })
          .then((gl) => {
            setGuides(gl);
            if (payload?.id && selectedGuideRef.current?.id === payload.id) void openGuide(payload.id, { skipCache: true });
          })
          .catch(() => undefined);
        void loadProposals({ skipCache: true, silent: true });
        if (selectedProposal && payload?.id === selectedProposal.id) {
          void openProposal(selectedProposal.id, { skipCache: true });
        }
        return;
      }
      void load({ skipCache: true });
      void loadProposals({ skipCache: true, silent: true });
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

  const pendingProposalsCount = useMemo(() => proposals.filter((p) => p.status === 'pending').length, [proposals]);
  const filteredProposals = useMemo(
    () => proposals.filter((p) => proposalFilter === 'all' || p.status === proposalFilter),
    [proposals, proposalFilter],
  );

  const proposalDiff = useMemo(() => {
    if (!selectedProposal) return null;
    const before = selectedProposal.current_guide?.body ?? '';
    return diffLines(before, selectedProposal.body);
  }, [selectedProposal]);

  const guideHistoryDiff = (_p: GuideProposalItem) => {
    // History rows only need a label; the detail view shows the real diff.
    return '';
  };
  void guideHistoryDiff;

  const handleDecide = async (decision: 'approve' | 'reject') => {
    if (!client || !selectedProposal) return;
    setDeciding(decision);
    try {
      await client.decideGuideProposal(selectedProposal.id, decision, decision === 'reject' ? rejectReason.trim() : undefined);
      pushToast({
        tone: decision === 'approve' ? 'success' : 'info',
        title: decision === 'approve' ? '変更提案を承認し、ガイドを更新しました' : '変更提案を拒否しました（ガイド本体は変更していません）',
        detail: decision === 'reject' ? '拒否した提案はこの置き場に残り、編集して再提出できます。' : undefined,
      });
      await Promise.all([
        loadProposals({ skipCache: true, silent: true }),
        client.listGuides({ skipCache: true }).then((gl) => setGuides(gl)).catch(() => undefined),
      ]);
      if (selectedGuideRef.current?.id === selectedProposal.guide_id) {
        await openGuide(selectedProposal.guide_id, { skipCache: true });
      }
      await openProposal(selectedProposal.id, { skipCache: true });
    } catch (err) {
      handleError(err);
    } finally {
      setDeciding(null);
    }
  };

  const handleWithdraw = async () => {
    if (!client || !selectedProposal) return;
    setDeciding('withdraw');
    try {
      await client.withdrawGuideProposal(selectedProposal.id);
      pushToast({ tone: 'info', title: '提案を取り下げました' });
      await loadProposals({ skipCache: true, silent: true });
      await openProposal(selectedProposal.id, { skipCache: true });
    } catch (err) {
      handleError(err);
    } finally {
      setDeciding(null);
    }
  };

  const startEditProposal = (p: GuideProposalDetail) => {
    setEditor({
      mode: p.action === 'create' ? 'create' : 'update',
      guideId: p.guide_id,
      proposalId: p.id,
      revisedFrom: p.id,
      baseVersion: p.current_guide?.version ?? p.base_version ?? 0,
      title: p.title,
      summary: p.summary ?? '',
      whenToUse: p.when_to_use ?? '',
      body: p.body ?? '',
      note: p.note ?? '',
    });
  };

  const startNewCreateProposal = () => {
    setEditor({
      mode: 'create',
      guideId: '',
      baseVersion: 0,
      title: '',
      summary: '',
      whenToUse: '',
      body: '',
      note: '',
    });
  };

  const startEditGuideProposal = () => {
    if (!selectedGuide) return;
    setEditor({
      mode: 'update',
      guideId: selectedGuide.id,
      baseVersion: selectedGuide.version ?? 1,
      title: selectedGuide.title,
      summary: selectedGuide.summary ?? '',
      whenToUse: selectedGuide.when_to_use ?? '',
      body: selectedGuide.body ?? '',
      note: '',
    });
  };

  const handleSubmitProposal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !editor || !editor.title.trim() || !editor.body.trim()) return;
    setSubmittingProposal(true);
    try {
      const input = {
        guide_id: editor.mode === 'create' ? editor.guideId.trim() || undefined : undefined,
        title: editor.title.trim(),
        summary: editor.summary,
        when_to_use: editor.whenToUse,
        body: editor.body,
        base_version: editor.mode === 'update' ? editor.baseVersion : undefined,
        note: editor.note,
        revised_from: editor.revisedFrom,
      };
      const res =
        editor.mode === 'update'
          ? await client.submitGuideUpdateProposal(editor.guideId, input)
          : await client.createGuideProposal(input);
      pushToast({
        tone: 'success',
        title: editor.revisedFrom ? '修正した提案を再提出しました' : '変更提案を提出しました',
        detail: `提案ID: ${res.id ?? ''}（承認待ち）`,
      });
      setEditor(null);
      setDocTab('proposals');
      await loadProposals({ skipCache: true, silent: true });
      if (res.id) await openProposal(res.id, { skipCache: true });
    } catch (err) {
      handleError(err, '変更提案の提出に失敗しました');
    } finally {
      setSubmittingProposal(false);
    }
  };

  const shareProposalByMail = (p: GuideProposalItem | GuideProposalDetail) => {
    navigate(
      withRouteParams('/comms', '', {
        tab: 'mail',
        refType: 'other',
        refId: p.id,
        refLabel: `ガイド提案: ${p.title}`,
      }),
    );
  };

  const shareProposalByCall = (p: GuideProposalItem | GuideProposalDetail) => {
    navigate(withRouteParams('/comms', '', { tab: 'calls', callRef: p.id }));
  };

  const summary = briefing?.permissions_summary;

  return (
    <div>
      <PageHeader
        title="ブリーフィング・ガイド"
        description="AI 向けの現状要約（/api/v1/briefing）・段階取得ガイド（/api/v1/guides）・権限の事前判定・ガイド変更提案の承認/拒否をオーナー視点で確認できます。"
        actions={
          <Button variant="secondary" onClick={() => void load({ skipCache: true })} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />更新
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
                    <dt className="text-slate-500 dark:text-slate-400">未読メール / 未完了呼び出し / 未読掲示板</dt>
                    <dd className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {briefing.unread_mail} / {briefing.unread_calls} / {briefing.unread_threads ?? 0}
                    </dd>
                  </div>
                  {briefing.hub_version && (
                    <div className="flex justify-between gap-3">
                      <dt className="text-slate-500 dark:text-slate-400">Hub 版</dt>
                      <dd className="font-mono text-slate-900 dark:text-slate-100">v{briefing.hub_version}</dd>
                    </div>
                  )}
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
                {briefing.guides_hint && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">ガイド取得のヒント: {briefing.guides_hint}</p>
                )}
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

          {/* #14: Guides (progressive retrieval) + change proposals */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedTabs
              ariaLabel="ガイドと変更提案の切替"
              value={docTab}
              onChange={(v) => {
                setDocTab(v);
                if (v === 'proposals') void loadProposals({ skipCache: true, silent: true });
              }}
              options={[
                { value: 'guides', label: 'ガイド', count: guides.length },
                { value: 'proposals', label: '変更提案', count: pendingProposalsCount },
              ]}
            />
            {docTab === 'guides' ? (
              <Button size="sm" variant="secondary" onClick={startEditGuideProposal} disabled={!selectedGuide}>
                <Pencil className="w-3.5 h-3.5" />
                このガイドの変更を提案
              </Button>
            ) : (
              <Button size="sm" variant="secondary" onClick={startNewCreateProposal}>
                <Plus className="w-3.5 h-3.5" />
                新規ガイドを提案
              </Button>
            )}
          </div>

          {editor && (
            <form onSubmit={(e) => void handleSubmitProposal(e)} className="panel rounded-xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {editor.mode === 'update' ? `ガイド変更提案を編集（${editor.guideId}）` : '新規ガイドの提案を作成'}
                  {editor.revisedFrom && (
                    <span className="ml-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      revised_from: {editor.revisedFrom}
                    </span>
                  )}
                </h2>
                <Button size="sm" variant="ghost" type="button" onClick={() => setEditor(null)}>
                  閉じる
                </Button>
              </div>
              {editor.mode === 'create' && (
                <Field label="ガイド ID（任意・英数字/-/_ 最大64）" htmlFor="proposal-guide-id" hint="空にすると custom_… が自動採番されます">
                  <input
                    id="proposal-guide-id"
                    type="text"
                    value={editor.guideId}
                    onChange={(e) => setEditor({ ...editor, guideId: e.target.value })}
                    className={`${inputClass} font-mono`}
                  />
                </Field>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <Field label="タイトル" htmlFor="proposal-title">
                  <input
                    id="proposal-title"
                    type="text"
                    value={editor.title}
                    onChange={(e) => setEditor({ ...editor, title: e.target.value })}
                    className={inputClass}
                    required
                  />
                </Field>
                <Field label="いつ使うか (when_to_use)" htmlFor="proposal-when">
                  <input
                    id="proposal-when"
                    type="text"
                    value={editor.whenToUse}
                    onChange={(e) => setEditor({ ...editor, whenToUse: e.target.value })}
                    className={inputClass}
                  />
                </Field>
              </div>
              <Field label="要約 (summary)" htmlFor="proposal-summary">
                <input
                  id="proposal-summary"
                  type="text"
                  value={editor.summary}
                  onChange={(e) => setEditor({ ...editor, summary: e.target.value })}
                  className={inputClass}
                />
              </Field>
              <Field label="本文（Markdown）" htmlFor="proposal-body">
                <textarea
                  id="proposal-body"
                  rows={10}
                  value={editor.body}
                  onChange={(e) => setEditor({ ...editor, body: e.target.value })}
                  className={`${textareaClass} font-mono text-xs`}
                  required
                />
              </Field>
              <Field label="提案メモ (note)" htmlFor="proposal-note">
                <input
                  id="proposal-note"
                  type="text"
                  value={editor.note}
                  onChange={(e) => setEditor({ ...editor, note: e.target.value })}
                  className={inputClass}
                  placeholder="変更の意図・理由"
                />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setEditor(null)}>
                  キャンセル
                </Button>
                <Button type="submit" variant="primary" disabled={submittingProposal}>
                  <Send className="w-4 h-4" />
                  {submittingProposal ? '提出中...' : editor.revisedFrom ? '修正版として再提出' : '提案を提出'}
                </Button>
              </div>
            </form>
          )}

          {docTab === 'guides' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <section className={`${isMobile && mobileDetail ? 'hidden' : ''} lg:col-span-4 panel rounded-xl overflow-hidden min-w-0`}>
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <BookOpen className="w-4 h-4 text-slate-400" />
                    ガイド一覧
                  </h2>
                  <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{guides.length} 件</span>
                </div>
                {guides.length === 0 ? (
                  <EmptyState title="ガイドはありません" description="Hub v0.2.2 の DB ガイドが一覧表示されます。" />
                ) : (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {guides.map((g) => {
                      const active = selectedGuide?.id === g.id;
                      return (
                        <li key={g.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setMobileDetail(true);
                              void openGuide(g.id);
                            }}
                            className={`w-full text-left px-4 py-3 transition-colors ${
                              active
                                ? 'bg-slate-100 dark:bg-slate-800'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">{g.title}</p>
                            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">{g.id}</p>
                            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{g.summary}</p>
                            {g.when_to_use && (
                              <p className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">いつ: {g.when_to_use}</p>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className={`${isMobile && !mobileDetail ? 'hidden' : ''} lg:col-span-8 space-y-6 min-w-0`}>
                {isMobile && (
                  <button
                    type="button"
                    onClick={() => setMobileDetail(false)}
                    className="sm:hidden inline-flex items-center gap-1 min-h-[44px] px-1 -ml-1 text-sm font-medium text-blue-700 dark:text-blue-300"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    ガイド一覧へ戻る
                  </button>
                )}
                <div className="panel rounded-xl p-5 space-y-3 min-w-0 max-w-full">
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
                        <p className="mt-1 text-[11px] font-mono text-slate-400 break-all">
                          id: {selectedGuide.id}
                          {selectedGuide.version !== undefined ? ` · v${selectedGuide.version}` : ''}
                          {selectedGuide.updated_at ? ` · 更新 ${formatDateTime(selectedGuide.updated_at)}` : ''}
                          {selectedGuide.updated_by ? ` · 更新者 ${selectedGuide.updated_by}` : ''}
                          {selectedGuide.kind ? ` · ${selectedGuide.kind}` : ''}
                        </p>
                        {selectedGuide.when_to_use && (
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">いつ使うか: {selectedGuide.when_to_use}</p>
                        )}
                      </div>
                      <Markdown source={selectedGuide.body} className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4" />
                    </>
                  ) : (
                    <EmptyState title="ガイドを選択してください" description="左の一覧からガイドを選ぶと本文を表示します（段階取得）。" />
                  )}
                </div>

                {selectedGuide && (
                  <div className="panel rounded-xl overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                        <FileText className="w-4 h-4 text-slate-400" />
                        このガイドの変更提案・履歴
                      </h3>
                      <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{guideHistory.length} 件</span>
                    </div>
                    {guideHistory.length === 0 ? (
                      <p className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">このガイドへの提案履歴はまだありません。</p>
                    ) : (
                      <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                        {guideHistory.map((h) => (
                          <li key={h.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                setDocTab('proposals');
                                void openProposal(h.id, { skipCache: true });
                              }}
                              className="text-left hover:underline min-w-0"
                            >
                              <span className="font-mono text-[11px] text-slate-400 mr-1.5">{h.id}</span>
                              <span className="text-slate-700 dark:text-slate-300">{h.note || h.title}</span>
                            </button>
                            <span className="flex items-center gap-2 shrink-0">
                              <StatusText tone={PROPOSAL_STATUS_TONE[h.status] ?? 'muted'}>
                                {PROPOSAL_STATUS_LABELS[h.status] ?? h.status}
                              </StatusText>
                              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {h.applied_version ? `v${h.applied_version} · ` : ''}
                                {formatDateTime(h.decided_at || h.created_at)}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}

          {docTab === 'proposals' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                {(['pending', 'approved', 'rejected', 'withdrawn', 'all'] as const).map((st) => {
                  const count = st === 'all' ? proposals.length : proposals.filter((p) => p.status === st).length;
                  const active = proposalFilter === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setProposalFilter(st)}
                      className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                        active
                          ? 'border-blue-600 bg-blue-600 text-white'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      {st === 'all' ? 'すべて' : PROPOSAL_STATUS_LABELS[st]} <span className="font-mono tabular-nums">{count}</span>
                    </button>
                  );
                })}
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={() => void loadProposals({ skipCache: true })}
                  disabled={proposalsLoading}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${proposalsLoading ? 'animate-spin' : ''}`} />
                  提案を再読込
                </Button>
              </div>

              {proposalsError && <ErrorNotice title="変更提案の取得に失敗しました" detail={proposalsError} onRetry={() => void loadProposals({ skipCache: true })} />}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <section className="lg:col-span-4 panel rounded-xl overflow-hidden min-w-0">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">提案一覧（置き場）</h2>
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{filteredProposals.length} 件</span>
                  </div>
                  {proposalsLoading && proposals.length === 0 ? (
                    <SkeletonRows rows={3} />
                  ) : filteredProposals.length === 0 ? (
                    <EmptyState
                      title="この状態の提案はありません"
                      description="拒否した提案もここに残り、修正して再提出できます。"
                    />
                  ) : (
                    <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                      {filteredProposals.map((p) => {
                        const active = selectedProposal?.id === p.id;
                        return (
                          <li key={p.id}>
                            <button
                              type="button"
                              onClick={() => void openProposal(p.id)}
                              className={`w-full text-left px-4 py-3 transition-colors ${
                                active ? 'bg-slate-100 dark:bg-slate-800' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <StatusText tone={PROPOSAL_STATUS_TONE[p.status] ?? 'muted'}>
                                  {PROPOSAL_STATUS_LABELS[p.status] ?? p.status}
                                </StatusText>
                                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                                  {p.action === 'create' ? '新規' : '更新'} · {p.guide_id}
                                </span>
                              </div>
                              <p className="mt-1 text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                                {p.title || '(タイトルなし)'}
                              </p>
                              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 line-clamp-2 break-words">
                                {p.note || p.summary || '(要約なし)'}
                              </p>
                              <p className="mt-1 text-[11px] text-slate-400 dark:text-slate-500 flex flex-wrap items-center gap-x-2">
                                <EntityName id={p.author_id} fallback={p.author_name} staticOnly />
                                <span className="font-mono tabular-nums">{formatDateTime(p.created_at)}</span>
                              </p>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="lg:col-span-8 panel rounded-xl p-5 space-y-4 min-w-0 max-w-full">
                  {proposalDetailLoading ? (
                    <SkeletonRows rows={4} />
                  ) : proposalDetailError ? (
                    <ErrorNotice title="提案の詳細を取得できませんでした" detail={proposalDetailError} />
                  ) : selectedProposal ? (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <StatusText tone={PROPOSAL_STATUS_TONE[selectedProposal.status] ?? 'muted'}>
                              {PROPOSAL_STATUS_LABELS[selectedProposal.status] ?? selectedProposal.status}
                            </StatusText>
                            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              {selectedProposal.action === 'create' ? '新規ガイド提案' : `ガイド更新提案 · base v${selectedProposal.base_version}`} · {selectedProposal.guide_id}
                            </span>
                          </div>
                          <h2 className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-100 break-words">{selectedProposal.title}</h2>
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            提案者: <EntityName id={selectedProposal.author_id} fallback={selectedProposal.author_name} /> ·{' '}
                            <span className="font-mono tabular-nums">{formatDateTime(selectedProposal.created_at)}</span>
                            {selectedProposal.applied_version ? ` · 適用版 v${selectedProposal.applied_version}` : ''}
                          </p>
                          {selectedProposal.note && (
                            <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">提案メモ: {selectedProposal.note}</p>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5 shrink-0">
                          <Button size="sm" variant="secondary" onClick={() => shareProposalByMail(selectedProposal)}>
                            <Mail className="w-3.5 h-3.5" />
                            メールの参照に載せる
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => shareProposalByCall(selectedProposal)}>
                            <Send className="w-3.5 h-3.5" />
                            呼び出しに載せる
                          </Button>
                        </div>
                      </div>

                      {selectedProposal.action === 'update' && (selectedProposal.base_version_stale || (selectedProposal.current_guide?.version ?? 0) > selectedProposal.base_version) && (
                        <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>
                            元のガイドが更新されています（提案の base_version: v{selectedProposal.base_version} / 現在: v
                            {selectedProposal.current_guide?.version ?? '—'}）。承認すると現在の内容をこの提案の内容で上書きします。
                          </span>
                        </div>
                      )}

                      {selectedProposal.status === 'rejected' && (
                        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/60 dark:bg-red-950/20 px-3 py-2 text-xs text-red-900 dark:text-red-200">
                          拒否理由: {selectedProposal.decision_reason || '（理由なし）'}
                          {selectedProposal.decided_at ? ` · ${formatDateTime(selectedProposal.decided_at)}` : ''} · ガイド本体は変更されていません。下の「編集して再提出」で修正版を提案できます。
                        </div>
                      )}

                      {/* Header field changes */}
                      {selectedProposal.action === 'update' && selectedProposal.current_guide && (
                        <div className="space-y-1.5 text-xs">
                          {[
                            ['タイトル', selectedProposal.current_guide.title, selectedProposal.title],
                            ['要約 (summary)', selectedProposal.current_guide.summary, selectedProposal.summary],
                            ['いつ使うか (when_to_use)', selectedProposal.current_guide.when_to_use ?? '', selectedProposal.when_to_use],
                          ].map(([label, before, after]) =>
                            before === after ? null : (
                              <div key={label} className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                                <p className="font-medium text-slate-600 dark:text-slate-400 mb-1">{label}</p>
                                <p className="text-red-700 dark:text-red-300 line-through break-words">{before || '（空）'}</p>
                                <p className="text-emerald-700 dark:text-emerald-300 break-words">→ {after || '（空）'}</p>
                              </div>
                            ),
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <SegmentedTabs
                          ariaLabel="提案本文の表示切替"
                          value={proposalViewMode}
                          onChange={setProposalViewMode}
                          options={[
                            { value: 'diff', label: '差分', count: proposalDiff?.summary.added },
                            { value: 'full', label: '変更後の全体' },
                          ]}
                        />
                        {proposalDiff && (
                          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {summarizeDiff(proposalDiff, selectedProposal.action === 'create')} ·{' '}
                            <span className="text-emerald-600 dark:text-emerald-400">+{proposalDiff.summary.added}</span>{' '}
                            <span className="text-red-600 dark:text-red-400">-{proposalDiff.summary.removed}</span>
                          </span>
                        )}
                      </div>

                      {proposalViewMode === 'diff' ? (
                        <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-auto max-h-[420px] font-mono text-xs">
                          {(proposalDiff?.lines ?? []).map((line, idx) => (
                            <div
                              key={idx}
                              className={`flex gap-2 px-2 py-0.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${
                                line.type === 'add'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                                  : line.type === 'del'
                                    ? 'bg-red-50 dark:bg-red-950/40 text-red-900 dark:text-red-200'
                                    : 'text-slate-600 dark:text-slate-400'
                              }`}
                            >
                              <span className="w-4 shrink-0 select-none text-slate-400">
                                {line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}
                              </span>
                              <span className="w-8 shrink-0 text-right select-none text-slate-400 tabular-nums">
                                {line.newLine ?? line.oldLine ?? ''}
                              </span>
                              <span className="min-w-0">{line.text || ' '}</span>
                            </div>
                          ))}
                          {(proposalDiff?.lines.length ?? 0) === 0 && (
                            <p className="p-3 text-slate-500 dark:text-slate-400">差分はありません。</p>
                          )}
                        </div>
                      ) : (
                        <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4">
                          <Markdown source={selectedProposal.body} />
                        </div>
                      )}

                      {selectedProposal.status === 'pending' && (
                        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                          <Field label="拒否する場合の理由（任意）" htmlFor="proposal-reject-reason">
                            <textarea
                              id="proposal-reject-reason"
                              rows={2}
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder="例: 表現を直して再提出してください"
                              className={textareaClass}
                            />
                          </Field>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              variant="primary"
                              disabled={deciding !== null}
                              onClick={() => void handleDecide('approve')}
                            >
                              <Check className="w-4 h-4" />
                              {deciding === 'approve' ? '承認中...' : '承認してガイドを更新'}
                            </Button>
                            <Button
                              variant="danger"
                              disabled={deciding !== null}
                              onClick={() => void handleDecide('reject')}
                            >
                              <X className="w-4 h-4" />
                              {deciding === 'reject' ? '拒否中...' : '拒否（ガイドは変更しない）'}
                            </Button>
                            <Button
                              variant="ghost"
                              disabled={deciding !== null}
                              onClick={() => void handleWithdraw()}
                            >
                              <Undo2 className="w-4 h-4" />
                              {deciding === 'withdraw' ? '取り下げ中...' : '取り下げ'}
                            </Button>
                          </div>
                        </div>
                      )}

                      {(selectedProposal.status === 'rejected' || selectedProposal.status === 'withdrawn') && (
                        <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap gap-2">
                          <Button variant="primary" onClick={() => startEditProposal(selectedProposal)}>
                            <Pencil className="w-4 h-4" />
                            編集して再提出（revised_from）
                          </Button>
                          <Button variant="secondary" onClick={() => shareProposalByMail(selectedProposal)}>
                            <Mail className="w-4 h-4" />
                            別の AI にメールで回す
                          </Button>
                        </div>
                      )}
                    </>
                  ) : (
                    <EmptyState
                      title="提案を選択してください"
                      description="左の提案一覧から選ぶと、差分・承認/拒否・拒否後の編集再提出を操作できます。"
                    />
                  )}
                </section>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function isUnsupported(err: unknown): boolean {
  const payload = (err as { payload?: { status?: number; code?: string } } | null)?.payload;
  return Boolean(payload && (payload.status === 404 || payload.status === 405 || payload.status === 501));
}
