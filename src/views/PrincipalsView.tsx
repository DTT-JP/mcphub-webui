import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { HubApiError } from '../lib/api';
import { mergeGlobalAllowGrants, nextNumericEtag, normalizeGrantsEtag, simulatePermission } from '../lib/rules';
import {
  ALL_PERMISSIONS,
  GRANT_PRESETS,
  type Grant,
  type GrantEffect,
  type PermissionName,
  type Principal,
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
  SkeletonRows,
  StatusText,
} from '../components/ui';

export function PrincipalsView() {
  const { client, refreshDirectory, pushToast, handleError } = useHub();
  const [principals, setPrincipals] = useState<Principal[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Add principal
  const [newName, setNewName] = useState('');
  const [newKind, setNewKind] = useState<'ai' | 'device'>('ai');

  // Delete principal (v0.1.4+ 端末の抹消)
  const [deleteTarget, setDeleteTarget] = useState<Principal | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Token issuance
  const [tokenLabel, setTokenLabel] = useState('');
  const [tokenTtl, setTokenTtl] = useState('');
  const [issuedSecret, setIssuedSecret] = useState<{ id: string; token: string } | null>(null);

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

  const loadPrincipals = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const list = await client.listPrincipals();
      setPrincipals(list);
      void refreshDirectory();
      if (list.length > 0) {
        setSelectedId((prev) =>
          list.some((p) => p.id === prev) ? prev : (list.find((p) => p.kind === 'ai')?.id ?? list[0].id),
        );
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

  useEffect(() => {
    void loadPrincipals();
  }, [client]);

  useEffect(() => {
    setIssuedSecret(null);
    setGrantsConflict(null);
    if (selectedId) void loadGrants(selectedId);
  }, [selectedId]);

  const selected = principals.find((p) => p.id === selectedId);
  const devices = principals.filter((p) => p.kind === 'device');

  const handleAddPrincipal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !newName.trim()) return;
    try {
      const created = await client.addPrincipal({ name: newName.trim(), kind: newKind });
      setNewName('');
      pushToast({ tone: 'success', title: '主体を作成しました', detail: created.id });
      await loadPrincipals();
      setSelectedId(created.id);
    } catch (err) {
      handleError(err);
    }
  };

  const handleToggleDisabled = async (p: Principal) => {
    if (!client) return;
    try {
      await client.setPrincipalDisabled(p.id, !p.disabled);
      pushToast({ tone: 'info', title: !p.disabled ? '主体を無効化しました' : '主体を有効化しました' });
      await loadPrincipals();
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
      await loadPrincipals();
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
    } catch (err) {
      handleError(err);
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
        description="AI・PC 主体の管理・抹消、トークン発行、If-Match 排他制御付きの権限エディタと判定シミュレーター。"
        actions={
          <Button variant="secondary" onClick={() => void loadPrincipals()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void loadPrincipals()} />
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
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">主体一覧 ({principals.length})</h2>
            </div>
            {loading ? (
              <SkeletonRows rows={4} />
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {principals.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className={`w-full text-left px-4 py-3 transition-colors ${
                        p.id === selectedId
                          ? 'bg-slate-100 dark:bg-slate-800'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-medium truncate text-slate-900 dark:text-slate-100">
                          {p.name}
                        </span>
                        <StatusText tone={p.disabled ? 'error' : 'ok'}>
                          {p.disabled ? '無効' : p.kind}
                        </StatusText>
                      </div>
                      <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">{p.id}</p>
                    </button>
                  </li>
                ))}
              </ul>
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
                <div>
                  <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                    <EntityName id={selected.id} fallback={selected.name} />
                  </h2>
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {selected.kind} · {selected.disabled ? '無効化中' : '有効'} · IDは表示名をクリックで確認
                  </p>
                </div>
                {selected.kind !== 'admin' && (
                  <div className="flex flex-wrap gap-2">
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

              {(selected.kind === 'ai' || selected.kind === 'device') && (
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
                </div>
              )}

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
                      パスが深い指定が優先され、同じ深さでは「拒否 &gt; 承認必須 &gt; 許可」。mcphub v0.1.5 ではオーナー（admin）にも /api/v1/* の初期権限がないため、明示的な許可付与が必要です。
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
                      {preset.id === 'all' ? '全権限を追加（オーナー向け）' : preset.label}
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
                      ? '個別の権限ルールがありません。mcphub v0.1.5 では /api/v1/*（PC一覧・共有ファイル等）がすべて拒否されます。「全権限を追加（オーナー向け）」から保存してください。'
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
                      結果:{' '}
                      <StatusText tone={simResult.decision === 'allow' ? 'ok' : simResult.decision === 'approve' ? 'warn' : 'error'}>
                        {simResult.decision === 'allow' ? '許可' : simResult.decision === 'approve' ? '承認必須' : '拒否'}
                      </StatusText>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      {simResult.reason}
                    </p>
                  )}
                </div>
              </div>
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
    </div>
  );
}
