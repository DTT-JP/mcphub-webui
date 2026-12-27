import { useEffect, useRef, useState } from 'react';
import { Download, Trash2, Upload } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { publicKeyFingerprint, serializeBackupBundle } from '../lib/crypto';
import { formatDateTime } from '../lib/rules';
import type { KeyProfile } from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { Button, CopyButton, Field, inputClass, PageHeader } from '../components/ui';

export function KeysView() {
  const {
    profiles,
    activeProfile,
    autoLockSec,
    setAutoLockSec,
    maxSessionAuthSec,
    setMaxSessionAuthSec,
    lockedWipeSec,
    setLockedWipeSec,
    changePassphrase,
    importBackupJson,
    removeProfile,
    pushToast,
  } = useHub();

  const [fingerprints, setFingerprints] = useState<Record<string, { client: string; user: string }>>({});
  const [targetId, setTargetId] = useState(activeProfile?.id ?? profiles[0]?.id ?? '');
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [newPass2, setNewPass2] = useState('');
  const [changing, setChanging] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<KeyProfile | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!targetId && (activeProfile?.id || profiles[0]?.id)) {
      setTargetId(activeProfile?.id ?? profiles[0]?.id ?? '');
    }
    let cancelled = false;
    void (async () => {
      const next: Record<string, { client: string; user: string }> = {};
      for (const p of profiles) {
        const [c, u] = await Promise.all([
          publicKeyFingerprint(p.clientPublicKey),
          publicKeyFingerprint(p.userPublicKey),
        ]);
        next[p.id] = { client: c, user: u };
      }
      if (!cancelled) setFingerprints(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [profiles, activeProfile]);

  const handleExport = (p: KeyProfile) => {
    const json = serializeBackupBundle(p);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mcphub-key-${p.clientId}.json`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ tone: 'success', title: '暗号化バックアップを書き出しました' });
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importBackupJson(await file.text());
    } catch (err) {
      pushToast({ tone: 'error', title: '読み込み失敗', detail: err instanceof Error ? err.message : '' });
    } finally {
      e.target.value = '';
    }
  };

  const handleChangePass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetId) return;
    if (newPass !== newPass2) {
      pushToast({ tone: 'warning', title: '新しいパスフレーズが一致しません' });
      return;
    }
    setChanging(true);
    try {
      await changePassphrase(targetId, curPass, newPass);
      setCurPass('');
      setNewPass('');
      setNewPass2('');
    } catch (err) {
      pushToast({ tone: 'error', title: '変更に失敗しました', detail: err instanceof Error ? err.message : '' });
    } finally {
      setChanging(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="鍵・接続設定"
        description="ブラウザの IndexedDB に AES-256-GCM 暗号化で保存された ECDSA P-256 鍵プロファイルと自動ロック時間を管理します。"
        actions={
          <>
            <input ref={fileRef} type="file" accept="application/json,.json" onChange={(e) => void handleImport(e)} className="hidden" />
            <Button variant="secondary" onClick={() => fileRef.current?.click()}>
              <Upload className="w-4 h-4" />
              バックアップ読込
            </Button>
          </>
        }
      />

      <div className="space-y-6">
        <section className="panel rounded-xl p-6 max-w-3xl space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">ロック・メモリ消去ポリシー</h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              ロック中は画面を完全に非表示にしてパスフレーズを要求します。猶予時間を過ぎるとメモリ上の鍵とセッショントークンを自動破棄し、ログアウトします。
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field
              label="無操作ロック"
              htmlFor="auto-lock-select"
              hint="操作がないと画面をロック"
            >
              <select
                id="auto-lock-select"
                value={String(autoLockSec)}
                onChange={(e) => setAutoLockSec(Number(e.target.value))}
                className={inputClass}
              >
                <option value="60">1分</option>
                <option value="120">2分（既定）</option>
                <option value="300">5分</option>
                <option value="600">10分</option>
                <option value="900">15分</option>
              </select>
            </Field>
            <Field
              label="有操作での最大連続利用"
              htmlFor="max-auth-select"
              hint="最後のPW入力からの上限"
            >
              <select
                id="max-auth-select"
                value={String(maxSessionAuthSec)}
                onChange={(e) => setMaxSessionAuthSec(Number(e.target.value))}
                className={inputClass}
              >
                <option value="900">15分</option>
                <option value="1800">30分（既定）</option>
                <option value="3600">60分</option>
              </select>
            </Field>
            <Field
              label="ロック後の完全消去まで"
              htmlFor="wipe-sec-select"
              hint="超過で鍵破棄・ログアウト"
            >
              <select
                id="wipe-sec-select"
                value={String(lockedWipeSec)}
                onChange={(e) => setLockedWipeSec(Number(e.target.value))}
                className={inputClass}
              >
                <option value="30">30秒</option>
                <option value="60">1分（既定）</option>
                <option value="120">2分</option>
                <option value="300">5分</option>
              </select>
            </Field>
          </div>
        </section>

        <section className="panel rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold">保存済みの鍵プロファイル ({profiles.length})</h2>
          </div>
          {profiles.length === 0 ? (
            <p className="px-5 py-8 text-sm text-slate-500 dark:text-slate-400">
              このブラウザに保存された鍵プロファイルはありません（ローカル体験モード中）。
            </p>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {profiles.map((p) => {
                const fp = fingerprints[p.id];
                return (
                  <li key={p.id} className="p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{p.name}</p>
                        <p className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                          {p.hubUrl} · {p.clientId} · {formatDateTime(p.createdAt)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button size="sm" variant="secondary" onClick={() => handleExport(p)}>
                          <Download className="w-3.5 h-3.5" />
                          書出
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(p)} aria-label={`${p.name} を削除`}>
                          <Trash2 className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                        </Button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono bg-slate-50 dark:bg-slate-950 rounded-lg p-3 border border-slate-200 dark:border-slate-800">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">client 鍵: {fp?.client || '…'}</span>
                        <CopyButton value={p.clientPublicKey} label="SPKI" />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">user 鍵: {fp?.user || '…'}</span>
                        <CopyButton value={p.userPublicKey} label="SPKI" />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {profiles.length > 0 && (
          <form onSubmit={(e) => void handleChangePass(e)} className="panel rounded-xl p-6 space-y-4 max-w-2xl">
            <h2 className="text-sm font-semibold">パスフレーズを変更（鍵を再暗号化）</h2>
            <Field label="対象プロファイル" htmlFor="cp-target">
              <select id="cp-target" value={targetId} onChange={(e) => setTargetId(e.target.value)} className={inputClass}>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.clientId})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="現在のパスフレーズ" htmlFor="cp-cur">
              <input id="cp-cur" type="password" value={curPass} onChange={(e) => setCurPass(e.target.value)} className={inputClass} required />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="新しいパスフレーズ（8文字以上）" htmlFor="cp-new">
                <input id="cp-new" type="password" value={newPass} onChange={(e) => setNewPass(e.target.value)} minLength={8} className={inputClass} required />
              </Field>
              <Field label="新しいパスフレーズ（確認）" htmlFor="cp-new2">
                <input id="cp-new2" type="password" value={newPass2} onChange={(e) => setNewPass2(e.target.value)} minLength={8} className={inputClass} required />
              </Field>
            </div>
            <Button type="submit" variant="primary" disabled={changing}>
              {changing ? '再暗号化中...' : 'パスフレーズを更新'}
            </Button>
          </form>
        )}
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="このブラウザから鍵を削除しますか？"
        description={`「${deleteTarget?.name ?? ''}」を IndexedDB から削除します。事前にバックアップ JSON を書き出していない場合、復元できません。`}
        confirmLabel="削除する"
        danger
        onConfirm={() => {
          if (deleteTarget) void removeProfile(deleteTarget.id);
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
