import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { parseDomainSsePayload } from '../lib/sse';
import { AlertTriangle, Monitor, Plus, RefreshCw, RotateCw, Save, Trash2 } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { HubApiError } from '../lib/api';
import { formatDateTime, formatRelativeTime, mergeGlobalAllowGrants, nextNumericEtag, normalizeGrantsEtag, simulatePermission } from '../lib/rules';
import { getRouteParam } from '../lib/route';
import {
  ALL_PERMISSIONS,
  GRANT_PRESETS,
  type AccessCheckResult,
  type BoardRotateResult,
  type Grant,
  type GrantEffect,
  type PermissionName,
  type Principal,
  type TokenInfo,
  type Urgency,
} from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { EntityName } from '../components/EntityName';
import {
  Button,
  CopyButton,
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

type KindFilter = 'all' | 'admin' | 'ai' | 'device';

const KIND_LABELS: Record<'admin' | 'ai' | 'device', string> = {
  admin: 'オーナー (Owner)',
  ai: 'AI',
  device: 'PC (Device)',
};

export function PrincipalsView() {
  const { client, route, navigate, refreshDirectory, pushToast, handleError } = useHub();
  const focusPrincipalId = getRouteParam(route.search, 'principal');
  const [detailTab, setDetailTab] = useState<'overview' | 'tokens' | 'grants'>('overview');
  const [principals, setPrincipals] = useState<Principal[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add principal
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<'ai' | 'device'>('ai');

  // Delete principal (v0.1.4+ 端末の抹消)
  const [deleteTarget, setDeleteTarget] = useState<Principal | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Token issuance & list (v0.1.6)
  const [tokenLabel, setTokenLabel] = useState('');
  const [tokenTtl, setTokenTtl] = useState('');
  const [issuedSecret, setIssuedSecret] = useState<{ id: string; token: string } | null>(null);
  const [principalTokens, setPrincipalTokens] = useState<TokenInfo[]>([]);
  const [revokeTokenTarget, setRevokeTokenTarget] = useState<TokenInfo | null>(null);

  // Notify & wake settings (v0.1.6)
  const [notifyEmail, setNotifyEmail] = useState('');
  const [notifyEnabled, setNotifyEnabled] = useState(false);
  const [wakePolicy, setWakePolicy] = useState('');
  const [wakeDetail, setWakeDetail] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  // v0.2.0 rename, individual board_id rotation & Hub-side access pre-check
  const [renameName, setRenameName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [rotateMail, setRotateMail] = useState(false);
  const [rotateCall, setRotateCall] = useState(false);
  const [rotateSubject, setRotateSubject] = useState('');
  const [rotateBody, setRotateBody] = useState('');
  const [rotateMessage, setRotateMessage] = useState('');
  const [rotateUrgency, setRotateUrgency] = useState<Urgency>('normal');
  const [rotating, setRotating] = useState(false);
  const [rotateResult, setRotateResult] = useState<BoardRotateResult | null>(null);
  const [serverCheck, setServerCheck] = useState<AccessCheckResult | null>(null);
  const [checkingServer, setCheckingServer] = useState(false);

  // Grants matrix & ETag state
  const [grants, setGrants] = useState<Grant[]>([]);
  const [grantsEtag, setGrantsEtag] = useState('"1"');
  const [etagFromHeader, setEtagFromHeader] = useState<boolean>(true);
  const [savingGrants, setSavingGrants] = useState(false);
  const [grantsConflict, setGrantsConflict] = useState<{
    message: string;
    latestGrants?: Grant[];
    latestEtag?: string;
    headerMissing?: boolean;
  } | null>(null);
  const grantsReqRef = useRef(0);

  // Spec §3 simulator
  const [simPerm, setSimPerm] = useState<PermissionName>('file.read');
  const [simDevice, setSimDevice] = useState('');
  const [simPath, setSimPath] = useState('C:/workspace/report.txt');

  const loadPrincipals = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (principals.length === 0) setLoading(true);
    setError(null);
    try {
      const list = await client.listPrincipals(opts);
      setPrincipals(list);
      if (!opts?.skipCache) void refreshDirectory();
      const requested = getRouteParam(route.search, 'principal');
      if (list.length > 0) {
        setSelectedId((prev) => {
          if (requested && list.some((p) => p.id === requested)) return requested;
          return list.some((p) => p.id === prev) ? prev : (list.find((p) => p.kind === 'ai')?.id ?? list[0].id);
        });
      } else {
        setSelectedId('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '主体一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  const loadGrants = async (principalId: string) => {
    if (!client || !principalId) return;
    const reqId = ++grantsReqRef.current;
    try {
      const res = await client.getGrants(principalId);
      if (reqId !== grantsReqRef.current) return;
      setGrants(res.grants);
      setGrantsEtag(normalizeGrantsEtag(res.etag) ?? '"1"');
      setEtagFromHeader(res.etagFromHeader !== false);
      setGrantsConflict(null);
    } catch (err) {
      if (reqId !== grantsReqRef.current) return;
      handleError(err);
    }
  };

  const loadPrincipalTokens = async (principalId: string, opts?: { skipCache?: boolean }) => {
    if (!client || !principalId) return;
    try {
      const list = await client.listPrincipalTokens(principalId, opts);
      setPrincipalTokens(list);
    } catch {
      setPrincipalTokens([]);
    }
  };

  useEffect(() => {
    void loadPrincipals();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // #19: partial refresh on `principal` events (single-item fetch / targeted reloads).
  useLiveEvents({
    events: ['principal', 'session'],
    debounceMs: 400,
    reload: (reason, ev) => {
      if (!client) return;
      if (reason === 'event' && ev) {
        if (ev.event === 'session') {
          if (detailTab === 'tokens' && selectedId) void loadPrincipalTokens(selectedId, { skipCache: true });
          return;
        }
        const payload = parseDomainSsePayload(ev.data);
        if (payload?.id) {
          const id = payload.id;
          if (payload.state === 'created' || payload.state === 'deleted' || !principals.some((p) => p.id === id)) {
            void loadPrincipals({ skipCache: true });
            return;
          }
          if (payload.state === 'disabled' || payload.state === 'enabled') {
            void client
              .getAdminPrincipal(id, { skipCache: true })
              .then((updated) => setPrincipals((prev) => prev.map((p) => (p.id === id ? { ...p, ...updated } : p))))
              .catch(() => void loadPrincipals({ skipCache: true }));
            return;
          }
          if (id === selectedId) {
            if (payload.state === 'grants_updated') void loadGrants(id);
            if (detailTab === 'tokens' && (payload.state === 'token_created' || payload.state === 'token_revoked')) {
              void loadPrincipalTokens(id, { skipCache: true });
            }
            if (payload.state === 'updated' || payload.state === 'capabilities_updated' || payload.state === 'board_rotated') {
              void loadPrincipals({ skipCache: true });
            }
          }
          return;
        }
      }
      // reconnect / visibility catch-up: latest principals list + selected grants/tokens.
      void loadPrincipals({ skipCache: true });
      if (selectedId) {
        void loadGrants(selectedId);
        if (detailTab === 'tokens') void loadPrincipalTokens(selectedId, { skipCache: true });
      }
    },
  });

  useEffect(() => {
    const target = principals.find((p) => p.id === selectedId);
    setRenameName(target?.name ?? '');
    setRotateResult(null);
    setServerCheck(null);
  }, [selectedId]);

  useEffect(() => {
    setIssuedSecret(null);
    setGrantsConflict(null);
    setPrincipalTokens([]);
    setDetailTab('overview');
    const target = principals.find((p) => p.id === selectedId);
    // Prefer the enriched fields from GET /api/admin/principals (v0.2.1); keep empty on v0.2.0.
    setNotifyEmail(target?.notify_email ?? '');
    setNotifyEnabled(Boolean(target?.notify_enabled));
    setWakePolicy(target?.wake_policy ?? '');
    setWakeDetail(target?.wake_detail ?? '');
    if (selectedId) {
      void loadGrants(selectedId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, client]);

  // Tokens are only fetched when the トークン tab is opened (lazy).
  useEffect(() => {
    if (detailTab === 'tokens' && selectedId) {
      void loadPrincipalTokens(selectedId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailTab, selectedId, client]);

  // Deep link: ?principal=<id>
  useEffect(() => {
    if (!focusPrincipalId) return;
    if (principals.some((p) => p.id === focusPrincipalId)) {
      setSelectedId(focusPrincipalId);
      const el = document.getElementById(`principal-${focusPrincipalId}`);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [focusPrincipalId, principals]);

  const selected = principals.find((p) => p.id === selectedId);
  const admins = useMemo(() => principals.filter((p) => p.kind === 'admin'), [principals]);
  const aiPrincipals = useMemo(() => principals.filter((p) => p.kind === 'ai'), [principals]);
  const devices = useMemo(() => principals.filter((p) => p.kind === 'device'), [principals]);

  const groupedSections = useMemo(() => {
    const sections: Array<{ key: 'admin' | 'ai' | 'device'; label: string; items: Principal[] }> = [
      { key: 'admin', label: KIND_LABELS.admin, items: admins },
      { key: 'ai', label: KIND_LABELS.ai, items: aiPrincipals },
      { key: 'device', label: KIND_LABELS.device, items: devices },
    ];
    return kindFilter === 'all' ? sections.filter((s) => s.items.length > 0) : sections.filter((s) => s.key === kindFilter);
  }, [admins, aiPrincipals, devices, kindFilter]);

  const handleAddPrincipal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !newName.trim()) return;
    try {
      const created = await client.addPrincipal({ name: newName.trim(), kind: newKind });
      setNewName('');
      pushToast({ tone: 'success', title: '主体を作成しました', detail: created.id });
      // #4: resource-scoped update — append the created principal instead of a full reload.
      setPrincipals((prev) => (prev.some((p) => p.id === created.id) ? prev : [...prev, created]));
      setSelectedId(created.id);
      void refreshDirectory();
    } catch (err) {
      handleError(err);
    }
  };

  const handleToggleDisabled = async (p: Principal) => {
    if (!client) return;
    try {
      await client.setPrincipalDisabled(p.id, !p.disabled);
      pushToast({ tone: 'info', title: !p.disabled ? '主体を無効化しました' : '主体を有効化しました' });
      // #4: update only this principal (single-item GET), falling back to local state on older Hubs.
      try {
        const updated = await client.getAdminPrincipal(p.id, { skipCache: true });
        setPrincipals((prev) => prev.map((x) => (x.id === p.id ? { ...x, ...updated } : x)));
      } catch {
        setPrincipals((prev) => prev.map((x) => (x.id === p.id ? { ...x, disabled: !p.disabled } : x)));
      }
    } catch (err) {
      handleError(err);
    }
  };

  const handleConfirmDelete = async () => {
    if (!client || !deleteTarget) return;
    setDeleting(true);
    try {
      await client.deletePrincipal(deleteTarget.id);
      pushToast({
        tone: 'success',
        title: '主体を完全に削除しました',
        detail: `${deleteTarget.name}（トークン・権限・表札を抹消）`,
      });
      const removedId = deleteTarget.id;
      setDeleteTarget(null);
      if (selectedId === removedId) setSelectedId('');
      // #4: drop only the deleted principal locally (no full reload).
      setPrincipals((prev) => prev.filter((x) => x.id !== removedId));
      void refreshDirectory();
    } catch (err) {
      handleError(err, '主体の削除に失敗しました');
    } finally {
      setDeleting(false);
    }
  };

  const handleIssueToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !selected || (selected.kind !== 'ai' && selected.kind !== 'device')) return;
    try {
      const ttl = tokenTtl.trim() ? Number(tokenTtl.trim()) : undefined;
      const res = await client.issueToken(selected.id, {
        label: tokenLabel.trim() || 'console-token',
        expires_in_sec: ttl && ttl > 0 ? ttl : undefined,
      });
      setIssuedSecret(res);
      setTokenLabel('');
      pushToast({ tone: 'warning', title: 'トークンを発行しました（一度だけ表示されます）' });
      void loadPrincipalTokens(selected.id);
    } catch (err) {
      handleError(err);
    }
  };

  const handleConfirmRevokeToken = async () => {
    if (!client || !revokeTokenTarget || !selected) return;
    try {
      await client.revokeToken(revokeTokenTarget.id);
      setRevokeTokenTarget(null);
      pushToast({ tone: 'info', title: 'トークンを失効させました' });
      await loadPrincipalTokens(selected.id);
    } catch (err) {
      handleError(err);
    }
  };

  const handleSaveNotify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !selected) return;
    setSavingMeta(true);
    try {
      await client.setPrincipalNotify(selected.id, {
        notify_email: notifyEmail.trim(),
        notify_enabled: notifyEnabled,
      });
      pushToast({ tone: 'success', title: '通知メール設定を更新しました' });
    } catch (err) {
      handleError(err);
    } finally {
      setSavingMeta(false);
    }
  };

  const handleSaveWake = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !selected) return;
    setSavingMeta(true);
    try {
      await client.setPrincipalWake(selected.id, {
        wake_policy: wakePolicy.trim(),
        wake_detail: wakeDetail.trim(),
      });
      pushToast({ tone: 'success', title: '起動・起き方設定を更新しました' });
    } catch (err) {
      handleError(err);
    } finally {
      setSavingMeta(false);
    }
  };

  const handleRenamePrincipal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !selected || !renameName.trim()) return;
    setRenaming(true);
    try {
      await client.renamePrincipal(selected.id, renameName.trim());
      pushToast({ tone: 'success', title: '主体名を変更しました', detail: renameName.trim() });
      // #4: update only the renamed principal in place.
      setPrincipals((prev) => prev.map((x) => (x.id === selected.id ? { ...x, name: renameName.trim() } : x)));
    } catch (err) {
      handleError(err);
    } finally {
      setRenaming(false);
    }
  };

  const handleRotateBoard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !selected) return;
    setRotating(true);
    try {
      const res = await client.rotateBoardId(selected.id, {
        notify_mail: rotateMail,
        notify_call: rotateCall,
        subject: rotateSubject.trim() || undefined,
        body: rotateBody.trim() || undefined,
        message: rotateMessage.trim() || undefined,
        urgency: rotateUrgency,
      });
      setRotateResult(res);
      pushToast({
        tone: 'success',
        title: '個別ボードIDを再発行しました',
        detail: res.notified_mail || res.notified_call ? '通知も送信しました' : '新しい board_id は下に表示しています',
      });
    } catch (err) {
      handleError(err);
    } finally {
      setRotating(false);
    }
  };

  const handleServerAccessCheck = async () => {
    if (!client || !selected) return;
    setCheckingServer(true);
    setServerCheck(null);
    try {
      const res = await client.checkAccess({
        permission: simPerm,
        device_id: simDevice || undefined,
        path: simPath.trim() || undefined,
      });
      setServerCheck(res);
    } catch (err) {
      handleError(err);
    } finally {
      setCheckingServer(false);
    }
  };

  const saveGrantsWithEtag = async (ifMatchValue: string) => {
    if (!client || !selectedId) return;
    const reqId = ++grantsReqRef.current;
    const normalizedIfMatch = normalizeGrantsEtag(ifMatchValue) ?? '"1"';
    setSavingGrants(true);
    try {
      const cleaned = grants.map((g) => {
        const row: Grant = { permission: g.permission, effect: g.effect };
        if (g.device_id) row.device_id = g.device_id;
        if (g.path_prefix) row.path_prefix = g.path_prefix;
        if (g.expires_at) row.expires_at = g.expires_at;
        return row;
      });
      const res = await client.putGrants(selectedId, cleaned, normalizedIfMatch);
      if (reqId !== grantsReqRef.current) return;
      setGrants(res.grants);
      const nextEtag = normalizeGrantsEtag(res.etag) ?? nextNumericEtag(normalizedIfMatch) ?? normalizedIfMatch;
      setGrantsEtag(nextEtag);
      setEtagFromHeader(res.etagFromHeader !== false);
      setGrantsConflict(null);
      await refreshDirectory();
      pushToast({
        tone: 'success',
        title: '権限ルールを保存しました',
        detail: `ETag ${nextEtag}${res.etagFromHeader === false ? '（推定）' : ''}`,
      });
    } catch (err) {
      if (reqId !== grantsReqRef.current) return;
      if (
        err instanceof HubApiError &&
        (err.payload.status === 412 || err.payload.code === 'precondition_failed' || err.payload.status === 428)
      ) {
        // Re-fetch latest server ETag without wiping the user's draft edits.
        try {
          const latest = await client.getGrants(selectedId);
          if (reqId !== grantsReqRef.current) return;
          const headerOk = latest.etagFromHeader !== false;
          const latestTag = normalizeGrantsEtag(latest.etag) ?? normalizedIfMatch;
          setEtagFromHeader(headerOk);
          if (headerOk) {
            setGrantsEtag(latestTag);
            setGrantsConflict({
              message: `サーバー側の権限バージョンは ${latestTag} に更新されています。`,
              latestGrants: latest.grants,
              latestEtag: latestTag,
              headerMissing: false,
            });
          } else {
            const bumped = nextNumericEtag(normalizedIfMatch) ?? normalizedIfMatch;
            setGrantsEtag(bumped);
            setGrantsConflict({
              message:
                'プロキシまたは CORS の影響で応答ヘッダーの ETag を読み取れませんでした。バージョンを +1 進めました（ページ再読込直後などは下の If-Match 欄で数値を合わせられます）。',
              latestGrants: latest.grants,
              latestEtag: bumped,
              headerMissing: true,
            });
          }
        } catch {
          setGrantsConflict({
            message: '競合が発生し、最新 ETag の再取得にも失敗しました。「更新」を押してください。',
          });
        }
        handleError(err);
      } else {
        handleError(err);
      }
    } finally {
      if (reqId === grantsReqRef.current) setSavingGrants(false);
    }
  };

  const handleApplyPreset = (presetId: string) => {
    const preset = GRANT_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setGrants((prev) => mergeGlobalAllowGrants(prev, preset.permissions));
    pushToast({
      tone: 'info',
      title: `「${preset.label}」の権限を編集リストに追加しました`,
      detail: '「権限を保存」を押して反映してください。',
    });
  };

  const simResult = selected
    ? simulatePermission({
        principalKind: selected.kind,
        disabled: selected.disabled,
        stopped: false,
        signForbidden: false,
        permission: simPerm,
        deviceId: simDevice || undefined,
        path: simPath,
        grants,
      })
    : null;

  return (
    <div>
      <PageHeader
        title="主体・トークン・権限"
        description="Admin・AI・PC を種別ごとに整理して管理します。PC の画面操作・コマンド・ファイル操作は「PC・画面操作」へ統一しています。"
        actions={
          <Button variant="secondary" onClick={() => void loadPrincipals({ skipCache: true })} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void loadPrincipals({ skipCache: true })} />
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Principal list & creation */}
        <section className="lg:col-span-4 space-y-4">
          <form onSubmit={(e) => void handleAddPrincipal(e)} className="panel rounded-xl p-4 space-y-3">
            <h2 className="text-sm font-semibold">主体を追加</h2>
            <input
              type="text"
              aria-label="主体名"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="名前（例: assistant-1）"
              className={inputClass}
              required
            />
            <div className="flex gap-2">
              <select aria-label="主体種別" value={newKind} onChange={(e) => setNewKind(e.target.value as 'ai' | 'device')} className={inputClass}>
                <option value="ai">AI</option>
                <option value="device">PC (device)</option>
              </select>
              <Button type="submit" variant="primary">
                <Plus className="w-4 h-4" />
                作成
              </Button>
            </div>
          </form>

          <div className="panel rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
              <h2 className="text-sm font-semibold">主体一覧 ({principals.length})</h2>
              <SegmentedTabs
                ariaLabel="主体種別フィルタ"
                value={kindFilter}
                onChange={setKindFilter}
                options={[
                  { value: 'all', label: 'すべて', count: principals.length },
                  { value: 'admin', label: 'Admin', count: admins.length },
                  { value: 'ai', label: 'AI', count: aiPrincipals.length },
                  { value: 'device', label: 'PC', count: devices.length },
                ]}
              />
            </div>
            {loading ? (
              <SkeletonRows rows={4} />
            ) : groupedSections.every((s) => s.items.length === 0) ? (
              <p className="px-4 py-6 text-xs text-slate-500 dark:text-slate-400">
                該当する主体はありません。
              </p>
            ) : (
              <div>
                {groupedSections.map((section) => (
                  <div key={section.key}>
                    <div className="px-4 py-2 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <span className="text-[11px] font-semibold tracking-wide text-slate-600 dark:text-slate-400">
                        {section.label}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500">
                        {section.items.length}
                      </span>
                    </div>
                    <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                      {section.items.map((p) => (
                        <li key={p.id}>
                          <button
                            type="button"
                            id={`principal-${p.id}`}
                            onClick={() => setSelectedId(p.id)}
                            className={`w-full text-left px-4 py-3 transition-colors ${
                              p.id === selectedId
                                ? 'bg-slate-100 dark:bg-slate-800'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            } ${p.id === focusPrincipalId ? 'ring-2 ring-inset ring-blue-400/60' : ''}`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-medium truncate text-slate-900 dark:text-slate-100">
                                {p.name}
                              </span>
                              <StatusText tone={p.disabled ? 'error' : 'ok'}>
                                {p.disabled ? '無効' : '有効'}
                              </StatusText>
                            </div>
                            <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate">{p.id}</p>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right: Detail, tokens, grants & simulator */}
        <section className="lg:col-span-8 space-y-6">
          {!selected ? (
            <div className="panel rounded-xl">
              <EmptyState title="主体を選択してください" description="左の一覧から主体を選ぶと、トークン発行と権限設定が行えます。" />
            </div>
          ) : (
            <>
              <div className="panel rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0 space-y-2">
                  <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                    <EntityName id={selected.id} fallback={selected.name} />
                  </h2>
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>{selected.kind} · {selected.disabled ? '無効化中' : '有効'}</span>
                    {typeof selected.online === 'boolean' && (
                      <span className={selected.online ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                        {selected.online ? 'オンライン' : 'オフライン'}
                      </span>
                    )}
                    {selected.last_seen_at && <span>最終確認 {formatRelativeTime(selected.last_seen_at)}</span>}
                    {selected.os && <span>OS: {selected.os} / {selected.display || '—'}</span>}
                    {Array.isArray(selected.capabilities) && selected.capabilities.length > 0 && (
                      <span>機能: {selected.capabilities.join(', ')}</span>
                    )}
                  </p>
                  <form onSubmit={(e) => void handleRenamePrincipal(e)} className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      aria-label="主体名を変更"
                      value={renameName}
                      onChange={(e) => setRenameName(e.target.value)}
                      maxLength={100}
                      placeholder="新しい名前"
                      className={`${inputClass} max-w-[220px] min-h-[36px] py-1 text-xs`}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant="secondary"
                      disabled={renaming || !renameName.trim() || renameName.trim() === selected.name}
                    >
                      {renaming ? '変更中...' : '名前を変更'}
                    </Button>
                  </form>
                </div>
                {selected.kind !== 'admin' && (
                  <div className="flex flex-wrap gap-2">
                    {selected.kind === 'device' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => navigate(`/devices?device=${encodeURIComponent(selected.id)}`)}
                      >
                        <Monitor className="w-3.5 h-3.5" />
                        PC・画面操作へ
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant={selected.disabled ? 'primary' : 'secondary'}
                      onClick={() => void handleToggleDisabled(selected)}
                    >
                      {selected.disabled ? '有効化する' : '無効化する'}
                    </Button>
                    <Button size="sm" variant="danger" onClick={() => setDeleteTarget(selected)}>
                      <Trash2 className="w-3.5 h-3.5" />
                      完全削除
                    </Button>
                  </div>
                )}
              </div>

              <SegmentedTabs
                ariaLabel="主体詳細タブ"
                value={detailTab}
                onChange={setDetailTab}
                options={[
                  { value: 'overview', label: '概要・通知' },
                  { value: 'tokens', label: 'トークン' },
                  { value: 'grants', label: '権限・シミュレータ' },
                ]}
              />

              {detailTab === 'tokens' && (selected.kind === 'ai' || selected.kind === 'device') && (
                <div className="panel rounded-xl p-5 space-y-4">
                  <h3 className="text-sm font-semibold">トークン発行</h3>
                  <form onSubmit={(e) => void handleIssueToken(e)} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                    <div className="sm:col-span-5">
                      <Field label="ラベル" htmlFor="tok-label">
                        <input id="tok-label" type="text" value={tokenLabel} onChange={(e) => setTokenLabel(e.target.value)} placeholder="例: desktop-agent" className={inputClass} />
                      </Field>
                    </div>
                    <div className="sm:col-span-4">
                      <Field label="有効秒数（任意）" htmlFor="tok-ttl">
                        <input id="tok-ttl" type="text" inputMode="numeric" value={tokenTtl} onChange={(e) => setTokenTtl(e.target.value)} placeholder="例: 86400" className={`${inputClass} font-mono`} />
                      </Field>
                    </div>
                    <div className="sm:col-span-3">
                      <Button type="submit" variant="secondary" className="w-full">
                        発行
                      </Button>
                    </div>
                  </form>

                  {issuedSecret && (
                    <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                          平文トークン（この画面を離れると再表示できません）
                        </p>
                        <CopyButton value={issuedSecret.token} label="トークンをコピー" />
                      </div>
                      <p className="font-mono text-xs break-all text-slate-900 dark:text-slate-100 select-all">
                        {issuedSecret.token}
                      </p>
                      <p className="text-xs font-mono text-slate-500 dark:text-slate-400">token_id: {issuedSecret.id}</p>
                    </div>
                  )}

                  {principalTokens.length > 0 && (
                    <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
                      <p className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-2">
                        発行済みトークン（{principalTokens.length}件）
                      </p>
                      <div className="overflow-x-auto mobile-cards border border-slate-200 dark:border-slate-800 rounded-lg">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                              <th className="px-3 py-2 font-medium">ラベル / ID</th>
                              <th className="px-3 py-2 font-medium">種別</th>
                              <th className="px-3 py-2 font-medium">作成</th>
                              <th className="px-3 py-2 font-medium">状態</th>
                              <th className="px-3 py-2 font-medium text-right">操作</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                            {principalTokens.map((tok) => (
                              <tr key={tok.id}>
                                <td className="px-3 py-2">
                                  <div className="font-medium text-slate-800 dark:text-slate-200">{tok.label || '—'}</div>
                                  <div className="font-mono text-[11px] text-slate-500">{tok.id}</div>
                                </td>
                                <td className="px-3 py-2 font-mono text-slate-600 dark:text-slate-400">{tok.type}</td>
                                <td className="px-3 py-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                                  {formatDateTime(tok.created_at)}
                                </td>
                                <td className="px-3 py-2">
                                  <StatusText tone={tok.revoked ? 'error' : 'ok'}>
                                    {tok.revoked ? '失効済' : '有効'}
                                  </StatusText>
                                </td>
                                <td className="px-3 py-2 text-right">
                                  {!tok.revoked && (
                                    <Button size="sm" variant="ghost" onClick={() => setRevokeTokenTarget(tok)}>
                                      失効
                                    </Button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {detailTab === 'overview' && (
                <>
                  {/* v0.1.6 notify & wake settings */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <form onSubmit={(e) => void handleSaveNotify(e)} className="panel rounded-xl p-5 space-y-3">
                  <h3 className="text-sm font-semibold">メール通知設定</h3>
                  <Field label="通知先メールアドレス" htmlFor="notify-email">
                    <input
                      id="notify-email"
                      type="email"
                      value={notifyEmail}
                      onChange={(e) => setNotifyEmail(e.target.value)}
                      placeholder="owner@example.com"
                      className={inputClass}
                    />
                  </Field>
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={notifyEnabled}
                      onChange={(e) => setNotifyEnabled(e.target.checked)}
                    />
                    <span>呼び出し時のメール通知を有効にする</span>
                  </label>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" variant="secondary" disabled={savingMeta}>
                      通知設定を保存
                    </Button>
                  </div>
                </form>

                <form onSubmit={(e) => void handleSaveWake(e)} className="panel rounded-xl p-5 space-y-3">
                  <h3 className="text-sm font-semibold">起き方（wake）設定</h3>
                  <Field label="ポリシー" htmlFor="wake-policy">
                    <input
                      id="wake-policy"
                      type="text"
                      value={wakePolicy}
                      onChange={(e) => setWakePolicy(e.target.value)}
                      placeholder="poll / webhook / manual"
                      className={`${inputClass} font-mono`}
                    />
                  </Field>
                  <Field label="詳細メモ" htmlFor="wake-detail">
                    <input
                      id="wake-detail"
                      type="text"
                      value={wakeDetail}
                      onChange={(e) => setWakeDetail(e.target.value)}
                      placeholder="例: 15分間隔の定期バッチで起床"
                      className={inputClass}
                    />
                  </Field>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" variant="secondary" disabled={savingMeta}>
                      起き方設定を保存
                    </Button>
                  </div>
                </form>
              </div>

              {selected.kind !== 'device' && (
                <form onSubmit={(e) => void handleRotateBoard(e)} className="panel rounded-xl p-5 space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold flex items-center gap-2">
                      <RotateCw className="w-4 h-4 text-slate-400" />
                      個別ボードIDの再発行（/board/{'{board_id}'}）
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      古い公開ボードURLを無効にして新しい board_id を発行します。任意で通知メールと呼び出しを同時送信できます（新しい board_id は監査ログや activity には記録されません）。
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-4 text-xs text-slate-700 dark:text-slate-300">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={rotateMail} onChange={(e) => setRotateMail(e.target.checked)} />
                      <span>通知メールを送る (notify_mail)</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input type="checkbox" checked={rotateCall} onChange={(e) => setRotateCall(e.target.checked)} />
                      <span>呼び出しを作成 (notify_call)</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <span>緊急度</span>
                      <select
                        aria-label="再発行通知の緊急度"
                        value={rotateUrgency}
                        onChange={(e) => setRotateUrgency(e.target.value as Urgency)}
                        className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs"
                      >
                        {(['low', 'normal', 'high', 'urgent'] as const).map((u) => (
                          <option key={u} value={u}>{u}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {(rotateMail || rotateCall) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <Field label="件名（任意・既定あり）" htmlFor="rotate-subject">
                        <input id="rotate-subject" type="text" value={rotateSubject} onChange={(e) => setRotateSubject(e.target.value)} placeholder="個別ボードIDが再発行されました" className={inputClass} />
                      </Field>
                      <Field label="メッセージ（任意）" htmlFor="rotate-message">
                        <input id="rotate-message" type="text" value={rotateMessage} onChange={(e) => setRotateMessage(e.target.value)} placeholder="本文の末尾に追記されます" className={inputClass} />
                      </Field>
                      {rotateMail && (
                        <div className="md:col-span-2">
                          <Field label="本文（任意・空なら新 board_id 入り既定文）" htmlFor="rotate-body">
                            <textarea id="rotate-body" rows={2} value={rotateBody} onChange={(e) => setRotateBody(e.target.value)} className={textareaClass} />
                          </Field>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {rotateResult ? (
                      <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2 text-xs space-y-1 min-w-0 flex-1">
                        <p className="text-emerald-900 dark:text-emerald-200 font-medium">再発行しました</p>
                        <p className="font-mono break-all text-emerald-900 dark:text-emerald-200">
                          board_id: {rotateResult.board_id}
                        </p>
                        <p className="font-mono text-emerald-800 dark:text-emerald-300">
                          mail_id: {rotateResult.mail_id || '—'} · call_id: {rotateResult.call_id || '—'}
                        </p>
                        <CopyButton value={rotateResult.board_id} label="board_id をコピー" />
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        実行すると新しい board_id が表示されます。
                      </span>
                    )}
                    <Button type="submit" size="sm" variant="secondary" disabled={rotating}>
                      <RotateCw className="w-3.5 h-3.5" />
                      {rotating ? '再発行中...' : 'board_id を再発行'}
                    </Button>
                  </div>
                </form>
              )}

                  {/* rotate board panel ends just above; close the overview tab fragment here */}
                </>
              )}

              {detailTab === 'grants' && (
              <div className="panel rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold">権限ルール（If-Match: {grantsEtag}）</h3>
                      <button
                        type="button"
                        onClick={() => void loadGrants(selected.id)}
                        className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        権限を再読込
                      </button>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      パスが深い指定が優先され、同じ深さでは「拒否 &gt; 承認必須 &gt; 許可」。オーナー (Owner) は全権限が初期許可されますが、明示的な拒否・停止が優先されます。
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setGrants((prev) => [...prev, { permission: 'file.read', effect: 'allow' }])}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      ルール追加
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={savingGrants}
                      onClick={() => void saveGrantsWithEtag(grantsEtag)}
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingGrants ? '保存中...' : '権限を保存'}
                    </Button>
                  </div>
                </div>

                {/* v0.1.5 quick presets */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-slate-500 dark:text-slate-400 mr-1">プリセット追加:</span>
                  {GRANT_PRESETS.filter((p) => (selected.kind === 'admin' ? true : p.id !== 'all')).map((preset) => (
                    <Button
                      key={preset.id}
                      size="sm"
                      variant="secondary"
                      onClick={() => handleApplyPreset(preset.id)}
                      title={preset.description}
                    >
                      {preset.id === 'all' ? '全権限を追加（オーナー (Owner) 向け）' : preset.label}
                    </Button>
                  ))}
                  {selected.kind !== 'admin' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleApplyPreset('all')}
                      title="すべての権限（11種）"
                    >
                      全権限（11種）
                    </Button>
                  )}
                </div>

                {/* ETag missing or 412 conflict recovery banner */}
                {(!etagFromHeader || grantsConflict) && (
                  <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 space-y-2.5">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                          {grantsConflict ? '権限の保存で競合（412）を検出しました' : 'ETag 応答ヘッダーを読み取れませんでした'}
                        </p>
                        <p className="text-xs text-amber-800 dark:text-amber-300">
                          {grantsConflict?.message ??
                            'プロキシや CORS 設定により ETag がブラウザに公開されていません。初回保存後は推定値で +1 ずつ追跡しますが、競合時は下の欄で If-Match を調整できます。'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pl-6">
                      {(!etagFromHeader || grantsConflict?.headerMissing) && (
                        <label className="inline-flex items-center gap-1.5 text-xs text-amber-900 dark:text-amber-200">
                          <span>If-Match:</span>
                          <input
                            type="text"
                            aria-label="If-Match バージョン手動指定"
                            value={grantsEtag}
                            onChange={(e) => setGrantsEtag(e.target.value)}
                            className="w-20 rounded-md border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono text-xs text-slate-900 dark:text-slate-100"
                          />
                        </label>
                      )}
                      {grantsConflict?.latestGrants && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            setGrants(grantsConflict.latestGrants ?? []);
                            if (grantsConflict.latestEtag) setGrantsEtag(grantsConflict.latestEtag);
                            setGrantsConflict(null);
                          }}
                        >
                          サーバー内容で読み直す
                        </Button>
                      )}
                      {grantsConflict && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={savingGrants}
                          onClick={() => void saveGrantsWithEtag(grantsConflict.latestEtag ?? grantsEtag)}
                        >
                          編集内容で再保存
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                {grants.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
                    {selected.kind === 'admin'
                      ? '個別の権限ルールがありません。オーナー (Owner) は全権限が初期許可されます（明示的な拒否・停止が優先）。'
                      : '個別の権限ルールはありません（既定値ルールが適用されます）。'}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {grants.map((g, idx) => (
                      <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                        <select
                          aria-label={`ルール${idx + 1}の権限`}
                          value={g.permission}
                          onChange={(e) =>
                            setGrants((prev) => prev.map((x, i) => (i === idx ? { ...x, permission: e.target.value as PermissionName } : x)))
                          }
                          className={`${inputClass} sm:col-span-3 font-mono text-xs`}
                        >
                          {ALL_PERMISSIONS.map((perm) => (
                            <option key={perm} value={perm}>
                              {perm}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={`ルール${idx + 1}の効果`}
                          value={g.effect}
                          onChange={(e) =>
                            setGrants((prev) => prev.map((x, i) => (i === idx ? { ...x, effect: e.target.value as GrantEffect } : x)))
                          }
                          className={`${inputClass} sm:col-span-2 text-xs`}
                        >
                          <option value="allow">許可</option>
                          <option value="approve">承認必須</option>
                          <option value="deny">拒否</option>
                        </select>
                        <select
                          aria-label={`ルール${idx + 1}の対象PC`}
                          value={g.device_id ?? ''}
                          onChange={(e) =>
                            setGrants((prev) => prev.map((x, i) => (i === idx ? { ...x, device_id: e.target.value || undefined } : x)))
                          }
                          className={`${inputClass} sm:col-span-3 text-xs`}
                        >
                          <option value="">全 PC</option>
                          {devices.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          aria-label={`ルール${idx + 1}のパス接頭辞`}
                          value={g.path_prefix ?? ''}
                          onChange={(e) =>
                            setGrants((prev) => prev.map((x, i) => (i === idx ? { ...x, path_prefix: e.target.value || undefined } : x)))
                          }
                          placeholder="C:/workspace（全体は空）"
                          className={`${inputClass} sm:col-span-3 font-mono text-xs`}
                        />
                        <button
                          type="button"
                          aria-label={`ルール${idx + 1}を削除`}
                          onClick={() => setGrants((prev) => prev.filter((_, i) => i !== idx))}
                          className="sm:col-span-1 flex items-center justify-center p-2 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Live permission simulator */}
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">判定シミュレーター（仕様 §3）</p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select aria-label="検証する権限" value={simPerm} onChange={(e) => setSimPerm(e.target.value as PermissionName)} className={`${inputClass} font-mono text-xs`}>
                      {ALL_PERMISSIONS.map((perm) => (
                        <option key={perm} value={perm}>
                          {perm}
                        </option>
                      ))}
                    </select>
                    <select aria-label="検証するPC" value={simDevice} onChange={(e) => setSimDevice(e.target.value)} className={`${inputClass} text-xs`}>
                      <option value="">PC 指定なし</option>
                      {devices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                    <input type="text" aria-label="検証するパス" value={simPath} onChange={(e) => setSimPath(e.target.value)} className={`${inputClass} font-mono text-xs`} />
                  </div>
                  {simResult && (
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      ローカル推定: {' '}
                      <StatusText tone={simResult.decision === 'allow' ? 'ok' : simResult.decision === 'approve' ? 'warn' : 'error'}>
                        {simResult.decision === 'allow' ? '許可' : simResult.decision === 'approve' ? '承認必須' : '拒否'}
                      </StatusText>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      {simResult.reason}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="secondary" disabled={checkingServer} onClick={() => void handleServerAccessCheck()}>
                      {checkingServer ? '問い合わせ中...' : 'Hub に事前判定を問い合わせ (access/check)'}
                    </Button>
                    {serverCheck && (
                      <span className="text-xs text-slate-600 dark:text-slate-400">
                        Hub 判定: {' '}
                        <StatusText
                          tone={
                            serverCheck.decision === 'allow'
                              ? 'ok'
                              : serverCheck.decision === 'stopped'
                                ? 'error'
                                : 'warn'
                          }
                        >
                          {serverCheck.decision}
                        </StatusText>{' '}
                        · {serverCheck.reason}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              )}
            </>
          )}
        </section>
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="主体を完全に削除（抹消）しますか？"
        description={
          deleteTarget
            ? `「${deleteTarget.name}」(${deleteTarget.id}) をデータベースから完全に削除します。紐づくトークン・権限・表札・緊急停止・承認待ちも同時に抹消されます。監査ログなどの履歴は残ります。この操作は取り消せません。`
            : ''
        }
        confirmLabel="完全に削除する"
        danger
        busy={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />

      <ConfirmModal
        open={Boolean(revokeTokenTarget)}
        title="トークンを失効させますか？"
        description={`トークン (${revokeTokenTarget?.label || revokeTokenTarget?.id || ''}) を即時に無効化します。`}
        confirmLabel="失効する"
        danger
        onCancel={() => setRevokeTokenTarget(null)}
        onConfirm={() => void handleConfirmRevokeToken()}
      />
    </div>
  );
}
