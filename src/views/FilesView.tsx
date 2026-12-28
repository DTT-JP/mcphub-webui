import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Eye, FilePlus2, RefreshCw, ShieldAlert, Trash2, Upload } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { HubApiError } from '../lib/api';
import { sha256Hex } from '../lib/crypto';
import { formatBytes, formatDateTime, getMissingGlobalPermissions, isUnsupportedApiError } from '../lib/rules';
import { getRouteParam, withRouteParams } from '../lib/route';
import type { AdminFileItem, PermissionName, SharedFileItem, UploadItem } from '../types/mcphub';
import { ConfirmModal } from '../components/ConfirmModal';
import { EntityName } from '../components/EntityName';
import { FilePreviewModal } from '../components/FilePreviewModal';
import {
  Button,
  EmptyState,
  ErrorNotice,
  Field,
  inputClass,
  PageHeader,
  SegmentedTabs,
  SkeletonRows,
  textareaClass,
} from '../components/ui';

const SHARED_FILE_WRITE_PERMS: readonly PermissionName[] = ['file.write'];

export function FilesView() {
  const {
    client,
    route,
    navigate,
    ownerPrincipal,
    ownerGrants,
    ownerGrantsLoaded,
    grantOwnerPermissions,
    refreshDirectory,
    pushToast,
    handleError,
  } = useHub();
  const [tab, setTab] = useState<'files' | 'uploads'>('files');
  const [items, setItems] = useState<AdminFileItem[]>([]);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [v016Fallback, setV016Fallback] = useState(false);
  const [granting, setGranting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SharedFileItem | null>(null);
  const [deleteUploadTarget, setDeleteUploadTarget] = useState<UploadItem | null>(null);
  const [previewTarget, setPreviewTarget] = useState<SharedFileItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [ownerFilter, setOwnerFilter] = useState<'all' | 'non_owner'>('all');
  const [fileQuery, setFileQuery] = useState('');

  // New text file form
  const [showTextCreate, setShowTextCreate] = useState(false);
  const [newTextName, setNewTextName] = useState('');
  const [newTextContent, setNewTextContent] = useState('');
  const [creatingText, setCreatingText] = useState(false);

  const [uploadState, setUploadState] = useState<{
    name: string;
    done: number;
    total: number;
    phase: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const missingWritePerms = useMemo(
    () => (ownerGrantsLoaded ? getMissingGlobalPermissions(ownerGrants, SHARED_FILE_WRITE_PERMS) : []),
    [ownerGrants, ownerGrantsLoaded],
  );

  const nonOwnerCount = useMemo(
    () => (ownerPrincipal ? items.filter((item) => item.owner_id !== ownerPrincipal.id).length : 0),
    [items, ownerPrincipal],
  );

  const filteredItems = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (ownerFilter === 'non_owner' && ownerPrincipal && item.owner_id === ownerPrincipal.id) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.owner_id.toLowerCase().includes(q) ||
        (item.logical_id || '').toLowerCase().includes(q)
      );
    });
  }, [items, ownerFilter, ownerPrincipal, fileQuery]);

  const loadedOnceRef = useRef(false);

  const loadFiles = async () => {
    if (!client) return;
    setError(null);
    setForbidden(false);
    try {
      let usedFallback = false;
      const fileList = await client.listAdminFiles(0).catch(async (err) => {
        // Fall back to /api/v1/files ONLY on genuine unsupported (404/405/501) errors.
        if (!isUnsupportedApiError(err)) throw err;
        usedFallback = true;
        const legacy = await client.listSharedFiles(0);
        return legacy.items as AdminFileItem[];
      });
      setV016Fallback(usedFallback);
      setItems(fileList);
      void refreshDirectory();
    } catch (err) {
      if (err instanceof HubApiError && (err.payload.status === 403 || err.payload.code === 'forbidden')) {
        setForbidden(true);
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : '共有ファイル一覧の取得に失敗しました。');
      }
    }
  };

  const loadUploads = async () => {
    if (!client) return;
    const uploadList = await client.listAdminUploads().catch((err) => {
      if (isUnsupportedApiError(err)) return [] as UploadItem[];
      throw err;
    });
    setUploads(uploadList);
  };

  // stale-while-revalidate: keep previous lists rendered while refreshing.
  const load = async () => {
    if (!client) return;
    if (!loadedOnceRef.current) setLoading(true);
    try {
      await Promise.all([loadFiles(), loadUploads().catch(() => undefined)]);
      loadedOnceRef.current = true;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // Deep link: /files?file=<id> auto-opens the preview modal.
  const fileParam = getRouteParam(route.search, 'file');
  useEffect(() => {
    if (!fileParam || !client) return;
    if (previewTarget?.id === fileParam) return;
    if (!itemsLoadedRef.current) return;
    const existing = items.find((i) => i.id === fileParam);
    if (existing) {
      setPreviewTarget(existing);
      return;
    }
    // Not in the list page: try the single-item GET (v0.2.1), otherwise show preview by ID.
    void client
      .getAdminFile(fileParam)
      .then((file) => setPreviewTarget(file))
      .catch((err) => {
        if (isUnsupportedApiError(err)) {
          setPreviewTarget({ id: fileParam, owner_id: '', name: `ファイル ${fileParam.slice(0, 8)}…`, size: 0, sha256: '' });
        }
      });
  }, [fileParam, client, items]);

  const itemsLoadedRef = useRef(false);
  itemsLoadedRef.current = loadedOnceRef.current;

  const openPreview = (item: SharedFileItem) => {
    setPreviewTarget(item);
    if (getRouteParam(route.search, 'file') !== item.id) {
      navigate(withRouteParams('/files', route.search, { file: item.id }), { replace: true });
    }
  };

  const closePreview = () => {
    setPreviewTarget(null);
    if (getRouteParam(route.search, 'file')) {
      navigate(withRouteParams('/files', route.search, { file: undefined }), { replace: true });
    }
  };

  const handleGrantFilePerms = async () => {
    setGranting(true);
    try {
      const ok = await grantOwnerPermissions(['file.read', 'file.write', 'file.delete']);
      if (ok) await load();
    } finally {
      setGranting(false);
    }
  };

  const handleCreateTextFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !newTextName.trim()) return;
    setCreatingText(true);
    try {
      await client.writeTextFile({
        name: newTextName.trim(),
        content: newTextContent,
        mode: 'create',
      });
      setNewTextName('');
      setNewTextContent('');
      setShowTextCreate(false);
      pushToast({ tone: 'success', title: '共有テキストファイルを作成しました' });
      await loadFiles();
    } catch (err) {
      handleError(err);
    } finally {
      setCreatingText(false);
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

      const status = await client
        .getUploadStatus(upload_id)
        .catch(() => ({ part_size: effectivePartSize, parts: [] as number[] }));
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
      await Promise.all([loadFiles(), loadUploads().catch(() => undefined)]);
    } catch (err) {
      handleError(err, 'アップロードに失敗しました');
    } finally {
      setUploadState(null);
    }
  };

  const handleDownload = async (item: SharedFileItem) => {
    if (!client) return;
    try {
      if (!v016Fallback) {
        await client.downloadAdminFile(item.id, item.name);
      } else {
        await client.downloadSharedFile(item.id, item.name);
      }
      pushToast({ tone: 'info', title: 'ダウンロードを開始しました', detail: item.name });
    } catch (err) {
      handleError(err);
    }
  };

  const handleConfirmDelete = async () => {
    if (!client || !deleteTarget) return;
    setDeleting(true);
    try {
      if (!v016Fallback) {
        await client.adminDeleteFile(deleteTarget.id);
        pushToast({ tone: 'info', title: '共有ファイルを管理者権限で削除しました' });
      } else {
        const res = await client.deleteSharedFile(deleteTarget.id);
        if (res.approval_id) {
          pushToast({
            tone: 'warning',
            title: '削除は承認待ちに入りました',
            detail: `approval_id: ${res.approval_id}`,
          });
        } else {
          pushToast({ tone: 'info', title: '共有ファイルを削除しました' });
        }
      }
      setDeleteTarget(null);
      await loadFiles();
    } catch (err) {
      handleError(err);
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmDeleteUpload = async () => {
    if (!client || !deleteUploadTarget) return;
    setDeleting(true);
    try {
      await client.deleteAdminUpload(deleteUploadTarget.id);
      setDeleteUploadTarget(null);
      pushToast({ tone: 'info', title: '途中のアップロードを削除しました' });
      await loadUploads();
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
        description="全主体の共有ファイルをプレビュー・取得・削除できます。テキストの新規作成・版履歴・途中アップロードの掃除にも対応しています。"
        actions={
          <>
            <input
              ref={fileInputRef}
              type="file"
              onChange={(e) => void handleUploadFile(e)}
              className="hidden"
            />
            <Button variant="secondary" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              更新
            </Button>
            <Button variant="secondary" onClick={() => setShowTextCreate((v) => !v)}>
              <FilePlus2 className="w-4 h-4" />
              テキスト作成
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

      {(forbidden || (v016Fallback && missingWritePerms.length > 0)) && (
        <div className="mb-6 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                共有ファイルの追加・編集には全体権限（file.*）が必要です
              </p>
              <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                mcphub v0.1.6 では閲覧・ダウンロード・削除は管理 API で直接可能ですが、アップロード・テキスト編集には明示的な file.write 付与が必要です。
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
            {granting ? '付与中...' : 'file.* 権限を付与'}
          </Button>
        </div>
      )}

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          ariaLabel="表示切替"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'files', label: '共有ファイル', count: items.length },
            { value: 'uploads', label: 'アップロード途中', count: uploads.length },
          ]}
        />
        {tab === 'files' && items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="共有ファイルを検索"
              value={fileQuery}
              onChange={(e) => setFileQuery(e.target.value)}
              placeholder="ファイル名・ID・登録者で検索"
              className={`${inputClass} w-52 min-h-[36px] py-1 text-xs`}
            />
            {ownerPrincipal && (
              <SegmentedTabs
                ariaLabel="登録者フィルタ"
                value={ownerFilter}
                onChange={setOwnerFilter}
                options={[
                  { value: 'all', label: 'すべて', count: items.length },
                  { value: 'non_owner', label: 'オーナー以外', count: nonOwnerCount },
                ]}
              />
            )}
          </div>
        )}
      </div>

      {showTextCreate && (
        <form onSubmit={(e) => void handleCreateTextFile(e)} className="panel rounded-xl p-5 mb-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              共有テキストファイルを新規作成
            </h2>
            <Button size="sm" variant="ghost" type="button" onClick={() => setShowTextCreate(false)}>
              閉じる
            </Button>
          </div>
          <Field label="ファイル名" htmlFor="new-text-name" hint="例: memo.md, notes.txt, config.json">
            <input
              id="new-text-name"
              type="text"
              value={newTextName}
              onChange={(e) => setNewTextName(e.target.value)}
              placeholder="memo.md"
              className={`${inputClass} font-mono`}
              required
            />
          </Field>
          <Field label="内容" htmlFor="new-text-content">
            <textarea
              id="new-text-content"
              rows={6}
              value={newTextContent}
              onChange={(e) => setNewTextContent(e.target.value)}
              className={`${textareaClass} font-mono text-xs`}
              placeholder="テキストを入力..."
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="submit" variant="primary" disabled={creatingText || !newTextName.trim()}>
              {creatingText ? '作成中...' : '作成する'}
            </Button>
          </div>
        </form>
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
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load()} />
        </div>
      )}

      {tab === 'files' && (
        <div className="panel rounded-xl overflow-hidden">
          {loading ? (
            <SkeletonRows rows={4} />
          ) : items.length === 0 ? (
            <EmptyState
              title="共有ファイルはまだありません"
              description="「ファイルを追加」または「テキスト作成」から登録できます。"
            />
          ) : filteredItems.length === 0 ? (
            <EmptyState
              title="該当する共有ファイルはありません"
              description="検索条件または登録者フィルタを変えてみてください。"
              action={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setOwnerFilter('all');
                    setFileQuery('');
                  }}
                >
                  すべて表示
                </Button>
              }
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
                  {filteredItems.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => openPreview(item)}
                            className="font-medium text-left text-slate-900 dark:text-slate-100 hover:text-blue-600 dark:hover:text-blue-400 hover:underline transition-colors"
                            title="クリックしてプレビュー・編集・版履歴"
                          >
                            {item.name}
                          </button>
                          {item.version && item.version > 1 && (
                            <span className="rounded bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
                              v{item.version}
                            </span>
                          )}
                          {item.is_latest === false && (
                            <span className="rounded bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 font-mono text-[10px] text-amber-800 dark:text-amber-300">
                              旧版
                            </span>
                          )}
                          {item.version !== undefined && item.version > 1 && (
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              v{item.version}
                            </span>
                          )}
                        </div>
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
                          <Button size="sm" variant="secondary" onClick={() => openPreview(item)}>
                            <Eye className="w-3.5 h-3.5" />
                            見る
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => void handleDownload(item)}>
                            <Download className="w-3.5 h-3.5" />
                            取得
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setDeleteTarget(item)}
                            aria-label={`${item.name} を削除`}
                          >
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
      )}

      {tab === 'uploads' && (
        <div className="panel rounded-xl overflow-hidden">
          {loading ? (
            <SkeletonRows rows={2} />
          ) : uploads.length === 0 ? (
            <EmptyState
              title="途中のアップロードはありません"
              description="未完了・放置された分割アップロードがここに表示され、容量解放のために削除できます。"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="px-5 py-3 font-medium">ファイル名</th>
                    <th className="px-4 py-3 font-medium">送信者</th>
                    <th className="px-4 py-3 font-medium text-right">想定サイズ</th>
                    <th className="px-4 py-3 font-medium">受信パート数</th>
                    <th className="px-4 py-3 font-medium">開始日時</th>
                    <th className="px-5 py-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {uploads.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-5 py-3 font-medium text-slate-900 dark:text-slate-100">{u.name}</td>
                      <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                        <EntityName id={u.owner_id} />
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-right text-slate-700 dark:text-slate-300">
                        {formatBytes(u.size)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {u.received_parts}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatDateTime(u.created_at)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Button size="sm" variant="secondary" onClick={() => setDeleteUploadTarget(u)}>
                          削除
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

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="共有ファイルを削除しますか？"
        description={`「${deleteTarget?.name ?? ''}」を${v016Fallback ? '削除します（承認待ちになる場合があります）。' : '管理者権限で即座に削除します。'}`}
        confirmLabel="削除する"
        danger
        busy={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />

      <ConfirmModal
        open={Boolean(deleteUploadTarget)}
        title="途中アップロードを削除しますか？"
        description={`「${deleteUploadTarget?.name ?? ''}」の一時データを破棄します。`}
        confirmLabel="削除する"
        danger
        busy={deleting}
        onConfirm={() => void handleConfirmDeleteUpload()}
        onCancel={() => setDeleteUploadTarget(null)}
      />

      <FilePreviewModal
        file={previewTarget}
        client={client}
        useAdminEndpoint={!v016Fallback}
        onClose={closePreview}
        onDownload={(item) => void handleDownload(item)}
        onSaved={() => {
          pushToast({ tone: 'success', title: '新版として保存しました' });
          void loadFiles();
        }}
      />
    </div>
  );
}
