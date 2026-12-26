import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, RefreshCw, ShieldAlert, Trash2, Upload } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { HubApiError } from '../lib/api';
import { sha256Hex } from '../lib/crypto';
import { formatBytes, formatDateTime, getMissingGlobalPermissions } from '../lib/rules';
import type { PermissionName, SharedFileItem } from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { EntityName } from '../components/EntityName';
import { Button, EmptyState, ErrorNotice, PageHeader, SkeletonRows } from '../components/ui';

const SHARED_FILE_PERMS: readonly PermissionName[] = ['file.read', 'file.write', 'file.delete'];

export function FilesView() {
  const {
    client,
    ownerGrants,
    ownerGrantsLoaded,
    grantOwnerPermissions,
    refreshDirectory,
    pushToast,
    handleError,
  } = useHub();
  const [items, setItems] = useState<SharedFileItem[]>([]);
  const [nextAfter, setNextAfter] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [granting, setGranting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SharedFileItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [uploadState, setUploadState] = useState<{
    name: string;
    done: number;
    total: number;
    phase: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const missingFilePerms = useMemo(
    () => (ownerGrantsLoaded ? getMissingGlobalPermissions(ownerGrants, SHARED_FILE_PERMS) : []),
    [ownerGrants, ownerGrantsLoaded],
  );

  const load = async (reset = true) => {
    if (!client) return;
    if (reset) setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const res = await client.listSharedFiles(reset ? 0 : nextAfter);
      setItems((prev) => {
        if (reset) return res.items;
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...res.items.filter((x) => !seen.has(x.id))];
      });
      setNextAfter(res.next_after);
      void refreshDirectory();
    } catch (err) {
      if (err instanceof HubApiError && (err.payload.status === 403 || err.payload.code === 'forbidden')) {
        setForbidden(true);
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : '共有ファイル一覧の取得に失敗しました。');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(true);
  }, [client]);

  const handleGrantFilePerms = async () => {
    setGranting(true);
    try {
      const ok = await grantOwnerPermissions(SHARED_FILE_PERMS);
      if (ok) await load(true);
    } finally {
      setGranting(false);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !client) return;
    e.target.value = '';
    try {
      setUploadState({ name: file.name, done: 0, total: 1, phase: 'SHA-256 計算中...' });
      const rawBuf = await file.arrayBuffer();
      const sha256 = await sha256Hex(rawBuf);

      setUploadState({ name: file.name, done: 0, total: 1, phase: 'アップロード開始中...' });
      const { upload_id, part_size } = await client.startUpload({
        name: file.name,
        size: file.size,
        sha256,
      });

      const effectivePartSize = Math.max(1024 * 1024, part_size || 8 * 1024 * 1024);
      const totalParts = Math.max(1, Math.ceil(file.size / effectivePartSize));

      const status = await client.getUploadStatus(upload_id).catch(() => ({ part_size: effectivePartSize, parts: [] as number[] }));
      const uploadedSet = new Set(status.parts ?? []);

      for (let i = 0; i < totalParts; i++) {
        const partNum = i + 1;
        if (!uploadedSet.has(partNum)) {
          const start = i * effectivePartSize;
          const end = Math.min(file.size, start + effectivePartSize);
          const chunk = new Uint8Array(rawBuf.slice(start, end));
          setUploadState({
            name: file.name,
            done: i,
            total: totalParts,
            phase: `分割送信中 (${partNum}/${totalParts})...`,
          });
          await client.uploadPart(upload_id, partNum, chunk);
        }
      }

      setUploadState({ name: file.name, done: totalParts, total: totalParts, phase: 'SHA-256 照合・確定中...' });
      await client.completeUpload(upload_id, sha256);
      pushToast({ tone: 'success', title: 'アップロードが完了しました', detail: file.name });
      await load(true);
    } catch (err) {
      handleError(err, 'アップロードに失敗しました');
    } finally {
      setUploadState(null);
    }
  };

  const handleDownload = async (item: SharedFileItem) => {
    if (!client) return;
    try {
      await client.downloadSharedFile(item.id, item.name);
      pushToast({ tone: 'info', title: 'ダウンロードを開始しました', detail: item.name });
    } catch (err) {
      handleError(err);
    }
  };

  const handleConfirmDelete = async () => {
    if (!client || !deleteTarget) return;
    setDeleting(true);
    try {
      const res = await client.deleteSharedFile(deleteTarget.id);
      setDeleteTarget(null);
      if (res.approval_id) {
        pushToast({
          tone: 'warning',
          title: '削除は承認待ちに入りました',
          detail: `approval_id: ${res.approval_id}`,
        });
      } else {
        pushToast({ tone: 'info', title: '共有ファイルを削除しました' });
      }
      await load(true);
    } catch (err) {
      handleError(err);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="共有ファイル"
        description="分割アップロード（SHA-256 照合・再開対応）およびダウンロードを行います。"
        actions={
          <>
            <input
              ref={fileInputRef}
              type="file"
              onChange={(e) => void handleUploadFile(e)}
              className="hidden"
            />
            <Button variant="secondary" onClick={() => void load(true)} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              更新
            </Button>
            <Button
              variant="primary"
              onClick={() => fileInputRef.current?.click()}
              disabled={Boolean(uploadState)}
            >
              <Upload className="w-4 h-4" />
              ファイルを追加
            </Button>
          </>
        }
      />

      {(forbidden || missingFilePerms.length > 0) && (
        <div className="mb-6 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                {forbidden
                  ? '共有ファイルにアクセスする権限が付与されていません'
                  : `オーナーに未付与の共有ファイル権限があります（${missingFilePerms.join(', ')}）`}
              </p>
              <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                mcphub v0.1.3 ではオーナー（admin）にも file.read / file.write / file.delete の初期権限がありません。共有ファイルには PC やフォルダを指定しない全体権限が必要です。
              </p>
            </div>
          </div>
          <Button
            size="sm"
            variant="primary"
            className="shrink-0"
            disabled={granting}
            onClick={() => void handleGrantFilePerms()}
          >
            {granting ? '付与中...' : 'オーナーに file.* 権限を付与'}
          </Button>
        </div>
      )}

      {uploadState && (
        <div className="panel rounded-xl p-4 mb-6 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-900 dark:text-slate-100">{uploadState.name}</span>
            <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {uploadState.phase}
            </span>
          </div>
          <div className="h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-blue-600 dark:bg-blue-500 transition-all"
              style={{ width: `${Math.round((uploadState.done / uploadState.total) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load(true)} />
        </div>
      )}

      <div className="panel rounded-xl overflow-hidden">
        {loading ? (
          <SkeletonRows rows={4} />
        ) : forbidden ? (
          <EmptyState
            title="共有ファイルの閲覧権限（file.read）がありません"
            description="上のボタンからオーナー（admin）に全体権限（file.read / file.write / file.delete）を付与してください。"
            action={
              <Button size="sm" variant="primary" disabled={granting} onClick={() => void handleGrantFilePerms()}>
                {granting ? '付与中...' : '権限を付与して再読込'}
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <EmptyState
            title="共有ファイルはまだありません"
            description="「ファイルを追加」から SHA-256 照合付きで分割アップロードできます。"
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-5 py-3 font-medium">ファイル名</th>
                  <th className="px-4 py-3 font-medium">登録者</th>
                  <th className="px-4 py-3 font-medium text-right">サイズ</th>
                  <th className="px-4 py-3 font-medium">SHA-256</th>
                  <th className="px-4 py-3 font-medium">登録日時</th>
                  <th className="px-5 py-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-5 py-3">
                      <p className="font-medium text-slate-900 dark:text-slate-100">
                        <EntityName id={item.id} fallback={item.name} />
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      <EntityName id={item.owner_id} />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {formatBytes(item.size)}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400" title={item.sha256}>
                      {item.sha256.slice(0, 12)}…
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(item.created_at)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => void handleDownload(item)}>
                          <Download className="w-3.5 h-3.5" />
                          取得
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(item)} aria-label={`${item.name} を削除`}>
                          <Trash2 className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="共有ファイルを削除しますか？"
        description={`「${deleteTarget?.name ?? ''}」を削除します。AI 権限ルール等により承認待ちとなる場合があります。`}
        confirmLabel="削除する"
        danger
        busy={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
