import { useEffect, useRef, useState } from 'react';
import { ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { formatDateTime, formatRelativeTime, isUnsupportedApiError } from '../lib/rules';
import { getRouteParam } from '../lib/route';
import type {
  ClientInfo,
  OAuthClientInfo,
  OAuthRequestItem,
  PendingPairingItem,
  TokenInfo,
} from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { EntityName } from '../components/EntityName';
import { Button, CopyButton, EmptyState, ErrorNotice, Field, inputClass, PageHeader, SkeletonRows } from '../components/ui';

type ClientsTab = 'pairing' | 'clients' | 'sessions' | 'oauth';

export function ClientsView() {
  const { client, activeProfile, route, navigate, refreshDirectory, subscribeEvents, pushToast, handleError } = useHub();
  const focusClientId = getRouteParam(route.search, 'client');
  const loadedOnceRef = useRef(false);
  const [tab, setTab] = useState<ClientsTab>('pairing');
  const [clients, setClients] = useState<ClientInfo[]>([]);
  const [pendingPairings, setPendingPairings] = useState<PendingPairingItem[]>([]);
  const [sessions, setSessions] = useState<TokenInfo[]>([]);
  const [oauthRequests, setOauthRequests] = useState<OAuthRequestItem[]>([]);
  const [oauthClients, setOauthClients] = useState<OAuthClientInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [v016Unsupported, setV016Unsupported] = useState(false);

  const [pairCode, setPairCode] = useState('');
  const [rowCodes, setRowCodes] = useState<Record<string, string>>({});
  const [approvingCode, setApprovingCode] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ClientInfo | null>(null);
  const [revokeSessionTarget, setRevokeSessionTarget] = useState<TokenInfo | null>(null);
  const [deleteOAuthTarget, setDeleteOAuthTarget] = useState<OAuthClientInfo | null>(null);
  const [busy, setBusy] = useState(false);

  // Resource-scoped refreshers so mutations only refresh what changed.
  const loadClients = async (opts?: { skipCache?: boolean }) => setClients(await client!.listClients(opts));
  const loadPairings = async (opts?: { skipCache?: boolean }) => setPendingPairings(await client!.listPendingPairings(opts));
  const loadSessions = async (opts?: { skipCache?: boolean }) => setSessions(await client!.listSessions(opts));
  const loadOAuthRequests = async (opts?: { skipCache?: boolean }) => setOauthRequests(await client!.listOAuthRequests(opts));
  const loadOAuthClients = async (opts?: { skipCache?: boolean }) => setOauthClients(await client!.listOAuthClients(opts));

  // stale-while-revalidate: keep previous tables rendered while refreshing.
  const load = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (!loadedOnceRef.current) setLoading(true);
    setError(null);
    try {
      const [cliList, pairRes, sesRes, oarRes, oacRes] = await Promise.allSettled([
        client.listClients(opts),
        client.listPendingPairings(opts),
        client.listSessions(opts),
        client.listOAuthRequests(opts),
        client.listOAuthClients(opts),
      ]);

      if (cliList.status === 'fulfilled') {
        setClients(cliList.value);
      } else {
        throw cliList.reason;
      }

      let unsupported = false;
      if (pairRes.status === 'fulfilled') {
        setPendingPairings(pairRes.value);
      } else if (isUnsupportedApiError(pairRes.reason)) {
        unsupported = true;
      }
      if (sesRes.status === 'fulfilled') setSessions(sesRes.value);
      if (oarRes.status === 'fulfilled') setOauthRequests(oarRes.value);
      if (oacRes.status === 'fulfilled') setOauthClients(oacRes.value);
      setV016Unsupported(unsupported);
      loadedOnceRef.current = true;

      void refreshDirectory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'クライアント一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // #19: live refresh for pairing / session / principal events (partial, skipCache).
  // `badges` / `audit` remain as a fallback for older Hubs without typed events.
  useLiveEvents({
    events: ['pairing', 'principal', 'session', 'badges', 'audit'],
    debounceMs: 400,
    reload: (reason, ev) => {
      if (!client) return;
      if (reason === 'event' && ev) {
        if (ev.event === 'pairing') {
          void loadPairings({ skipCache: true }).catch(() => undefined);
          void loadClients({ skipCache: true }).catch(() => undefined);
          return;
        }
        if (ev.event === 'session') {
          void loadSessions({ skipCache: true }).catch(() => undefined);
          return;
        }
        if (ev.event === 'principal') {
          void loadClients({ skipCache: true }).catch(() => undefined);
          void loadPairings({ skipCache: true }).catch(() => undefined);
          return;
        }
        // badges / audit (legacy fallback)
        void loadPairings({ skipCache: true }).catch(() => undefined);
        void loadOAuthRequests({ skipCache: true }).catch(() => undefined);
        return;
      }
      // reconnect / visibility catch-up: refetch all clients resources (skipCache).
      void load({ skipCache: true });
    },
  });

  // Deep link: ?client=<id>
  useEffect(() => {
    if (!focusClientId) return;
    if (clients.some((c) => c.id === focusClientId)) {
      setTab('clients');
      const el = document.getElementById(`client-${focusClientId}`);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [focusClientId, clients]);

  const approveCode = async (rawCode: string) => {
    if (!client) return;
    const normalized = rawCode.trim().toUpperCase();
    if (!normalized) return;
    setApprovingCode(normalized);
    try {
      await client.approvePairing(normalized);
      if (rawCode === pairCode) setPairCode('');
      pushToast({ tone: 'success', title: `ペアリング (${normalized}) を承認しました` });
      await Promise.all([
        loadPairings({ skipCache: true }).catch(() => undefined),
        loadClients({ skipCache: true }).catch(() => undefined),
      ]);
      void refreshDirectory();
    } catch (err) {
      handleError(err);
    } finally {
      setApprovingCode(null);
    }
  };

  const handleConfirmRevokeClient = async () => {
    if (!client || !revokeTarget) return;
    setBusy(true);
    try {
      await client.revokeClient(revokeTarget.id);
      const removedId = revokeTarget.id;
      setRevokeTarget(null);
      setClients((prev) => prev.filter((c) => c.id !== removedId));
      pushToast({ tone: 'info', title: 'クライアントを失効させました' });
      await loadClients({ skipCache: true }).catch(() => undefined);
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRevokeSession = async () => {
    if (!client || !revokeSessionTarget) return;
    setBusy(true);
    try {
      await client.revokeSession(revokeSessionTarget.id);
      const removedId = revokeSessionTarget.id;
      setRevokeSessionTarget(null);
      setSessions((prev) => prev.filter((s) => s.id !== removedId));
      pushToast({ tone: 'info', title: 'セッションを強制終了しました' });
      await loadSessions({ skipCache: true }).catch(() => undefined);
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDeleteOAuth = async () => {
    if (!client || !deleteOAuthTarget) return;
    setBusy(true);
    try {
      const removedId = deleteOAuthTarget.id;
      await client.deleteOAuthClient(removedId);
      setDeleteOAuthTarget(null);
      setOauthClients((prev) => prev.filter((c) => c.id !== removedId));
      pushToast({ tone: 'info', title: 'OAuth クライアントを削除しました' });
      await loadOAuthClients({ skipCache: true }).catch(() => undefined);
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  };

  const tabs: Array<{ id: ClientsTab; label: string; count?: number }> = [
    { id: 'pairing', label: 'ペアリング承認', count: pendingPairings.length || undefined },
    { id: 'clients', label: '登録済みクライアント', count: clients.length || undefined },
    { id: 'sessions', label: 'セッション', count: sessions.length || undefined },
    { id: 'oauth', label: 'OAuth 連携', count: (oauthRequests.length + oauthClients.length) || undefined },
  ];

  return (
    <div>
      <PageHeader
        title="クライアント・承認管理"
        description="hubctl approve と同様に新しいブラウザ・端末のペアリングを Web から承認し、登録クライアント・セッション・OAuth 連携を一括管理します。"
        actions={
          <Button variant="secondary" onClick={() => void load({ skipCache: true })} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      {v016Unsupported && (
        <div className="mb-5 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          接続中の Hub が旧バージョンのため、承認待ち一覧・セッション一覧・OAuth クライアント管理には mcphub v0.1.6 以上が必要です。コード手入力によるペアリング承認は引き続き利用できます。
        </div>
      )}

      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800 mb-6">
        {tabs.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
                active
                  ? 'border-slate-900 dark:border-slate-100 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <span>{t.label}</span>
              {t.count !== undefined && (
                <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">{t.count}</span>
              )}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load({ skipCache: true })} />
        </div>
      )}

      {tab === 'pairing' && (
        <div className="space-y-6">
          <section className="panel rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  承認待ちのペアリング一覧
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  新しいブラウザや hubctl から届いた承認リクエストです。Hub の /api/admin/pairing/pending は申請ID（codes.id）のみを返し8文字の承認コードは返さないため、承認コードは端末（クライアントアプリ / hubctl）に表示されたものを入力してください。
                </p>
              </div>
              <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                {pendingPairings.length} 件
              </span>
            </div>

            {loading ? (
              <SkeletonRows rows={2} />
            ) : pendingPairings.length === 0 ? (
              <EmptyState
                title="承認待ちのペアリングはありません"
                description="新しい端末からペアリングを開始すると、ここに自動で表示されます。"
              />
            ) : (
              <div className="overflow-x-auto mobile-cards">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                      <th className="px-5 py-3 font-medium">端末名</th>
                      <th className="px-4 py-3 font-medium">申請ID</th>
                      <th className="px-4 py-3 font-medium">有効期限</th>
                      <th className="px-5 py-3 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {pendingPairings.map((p) => (
                      <tr key={p.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-5 py-3 font-medium text-slate-900 dark:text-slate-100">{p.name}</td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400 break-all">
                          {p.id}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap" title={formatDateTime(p.expires_at)}>
                          {formatRelativeTime(p.expires_at)}
                        </td>
                        <td className="px-5 py-3">
                          <div className="flex items-center justify-end gap-2">
                            <input
                              type="text"
                              aria-label={`${p.name} の8文字承認コード`}
                              value={rowCodes[p.id] ?? ''}
                              onChange={(e) => setRowCodes((prev) => ({ ...prev, [p.id]: e.target.value }))}
                              placeholder="8文字の承認コード"
                              maxLength={16}
                              className="w-36 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono uppercase tracking-wider text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px]"
                            />
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={
                                approvingCode !== null ||
                                (rowCodes[p.id] ?? '').replace(/[-\s]/g, '').length !== 8
                              }
                              onClick={() => void approveCode(rowCodes[p.id] ?? '')}
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              {approvingCode === (rowCodes[p.id] ?? '').trim().toUpperCase() ? '承認中...' : '承認'}
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void approveCode(pairCode);
            }}
            className="panel rounded-xl p-6 flex flex-col sm:flex-row sm:items-end gap-4"
          >
            <div className="flex-1">
              <Field
                label="承認コードを直接入力（hubctl approve 相当）"
                htmlFor="pairing-code-input"
                hint="クライアントアプリ / hubctl に表示された8文字の承認コードを入力してください（ハイフン・空白は除去、大文字自動変換）。"
              >
                <input
                  id="pairing-code-input"
                  type="text"
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value)}
                  placeholder="例: AB12-CD34"
                  className={`${inputClass} font-mono uppercase`}
                  required
                />
              </Field>
            </div>
            <Button type="submit" variant="secondary" disabled={approvingCode !== null || !pairCode.trim()}>
              {approvingCode === pairCode.trim().toUpperCase() && approvingCode !== '' ? '承認中...' : 'コードで承認'}
            </Button>
          </form>
        </div>
      )}

      {tab === 'clients' && (
        <div className="panel rounded-xl overflow-hidden">
          {loading ? (
            <SkeletonRows rows={3} />
          ) : clients.length === 0 ? (
            <EmptyState title="登録済みクライアントはありません" description="ペアリングされた端末がここに表示されます。" />
          ) : (
            <div className="overflow-x-auto mobile-cards">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="px-5 py-3 font-medium">クライアント名</th>
                    <th className="px-4 py-3 font-medium">ID（コピー）</th>
                    <th className="px-4 py-3 font-medium">登録日時</th>
                    <th className="px-5 py-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {clients.map((c) => {
                    const isCurrent = activeProfile?.clientId === c.id;
                    const isFocused = c.id === focusClientId;
                    return (
                      <tr
                        key={c.id}
                        id={`client-${c.id}`}
                        className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                          isFocused ? 'bg-blue-50/60 dark:bg-blue-950/20 ring-2 ring-inset ring-blue-400/60' : ''
                        }`}
                      >
                        <td className="px-5 py-3 font-medium text-slate-900 dark:text-slate-100">
                          <EntityName id={c.id} fallback={c.name} />
                          {isCurrent && (
                            <span className="ml-2 text-xs font-normal text-blue-600 dark:text-blue-400">
                              現在の端末
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <CopyButton value={c.id} label="IDをコピー" />
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatDateTime(c.created_at)}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <Button size="sm" variant="secondary" onClick={() => setRevokeTarget(c)}>
                            失効
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'sessions' && (
        <div className="panel rounded-xl overflow-hidden">
          {loading ? (
            <SkeletonRows rows={3} />
          ) : sessions.length === 0 ? (
            <EmptyState title="有効なログインセッションはありません" description="現在ログイン中のオーナー (Owner) セッションがここに表示されます。" />
          ) : (
            <div className="overflow-x-auto mobile-cards">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="px-5 py-3 font-medium">クライアント / ラベル</th>
                    <th className="px-4 py-3 font-medium">主体</th>
                    <th className="px-4 py-3 font-medium">開始日時</th>
                    <th className="px-4 py-3 font-medium">有効期限</th>
                    <th className="px-5 py-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {sessions.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          {s.client_id ? <EntityName id={s.client_id} fallback={s.label || s.client_id} /> : s.label || s.id}
                        </div>
                        <div className="font-mono text-xs text-slate-500 dark:text-slate-400">{s.id}</div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                        <EntityName id={s.principal_id} />
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(s.created_at)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(s.expires_at)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Button size="sm" variant="secondary" onClick={() => setRevokeSessionTarget(s)}>
                          強制終了
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'oauth' && (
        <div className="space-y-6">
          <section className="panel rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">承認待ちの OAuth リクエスト</h2>
            </div>
            {loading ? (
              <SkeletonRows rows={2} />
            ) : oauthRequests.length === 0 ? (
              <EmptyState title="承認待ちの OAuth リクエストはありません" description="外部 MCP クライアントからの認可要求がここに表示されます。" />
            ) : (
              <div className="overflow-x-auto mobile-cards">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                      <th className="px-5 py-3 font-medium">クライアント名</th>
                      <th className="px-4 py-3 font-medium">リダイレクト先</th>
                      <th className="px-4 py-3 font-medium">期限</th>
                      <th className="px-5 py-3 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {oauthRequests.map((req) => (
                      <tr key={req.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{req.client_name || '(無名)'}</div>
                          <div className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate max-w-[300px]">{req.client_id}</div>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400 truncate max-w-[260px]">
                          {req.redirect_uri}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatRelativeTime(req.expires_at)}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => navigate(`/oauth?request_id=${encodeURIComponent(req.id)}`)}
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            確認・許可
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">登録済み OAuth クライアント</h2>
            </div>
            {loading ? (
              <SkeletonRows rows={2} />
            ) : oauthClients.length === 0 ? (
              <EmptyState title="登録済み OAuth クライアントはありません" description="認可済みの外部 MCP クライアントがここに表示されます。" />
            ) : (
              <div className="overflow-x-auto mobile-cards">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                      <th className="px-5 py-3 font-medium">クライアント名</th>
                      <th className="px-4 py-3 font-medium">紐付け主体</th>
                      <th className="px-4 py-3 font-medium">登録日時</th>
                      <th className="px-5 py-3 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {oauthClients.map((oc) => (
                      <tr key={oc.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{oc.name || oc.id}</div>
                          <div className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate max-w-[300px]">{oc.id}</div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                          {oc.principal_id ? <EntityName id={oc.principal_id} /> : '—'}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {formatDateTime(oc.created_at)}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <Button size="sm" variant="secondary" onClick={() => setDeleteOAuthTarget(oc)}>
                            削除
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      <ConfirmModal
        open={Boolean(revokeTarget)}
        title="クライアントを失効させますか？"
        description={`「${revokeTarget?.name ?? ''}」(${revokeTarget?.id ?? ''}) の鍵は無効化され、再登録しない限りログインできなくなります。`}
        confirmLabel="失効する"
        danger
        busy={busy}
        onConfirm={() => void handleConfirmRevokeClient()}
        onCancel={() => setRevokeTarget(null)}
      />

      <ConfirmModal
        open={Boolean(revokeSessionTarget)}
        title="ログインセッションを強制終了しますか？"
        description={`セッション (${revokeSessionTarget?.id ?? ''}) を即時に無効化します。`}
        confirmLabel="強制終了する"
        danger
        busy={busy}
        onConfirm={() => void handleConfirmRevokeSession()}
        onCancel={() => setRevokeSessionTarget(null)}
      />

      <ConfirmModal
        open={Boolean(deleteOAuthTarget)}
        title="OAuth クライアントを削除しますか？"
        description={`「${deleteOAuthTarget?.name ?? ''}」を削除し、発行済みのアクセストークン・リフレッシュトークンもすべて失効させます。`}
        confirmLabel="削除する"
        danger
        busy={busy}
        onConfirm={() => void handleConfirmDeleteOAuth()}
        onCancel={() => setDeleteOAuthTarget(null)}
      />
    </div>
  );
}
