import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Eye, FilePlus2, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { HubApiError } from '../lib/api';
import { sha256Hex } from '../lib/crypto';
import { ADMIN_FILES_PAGE_SIZE, lastAdminFileSeq, mayHaveMoreAdminFiles, mergeAdminFiles, summarizeFileUsage } from '../lib/files';
import { formatBytes, formatDateTime, isUnsupportedApiError } from '../lib/rules';
import { getRouteParam, withRouteParams } from '../lib/route';
import type { AdminFileItem, FileStats, SharedFileItem, UploadItem } from '../types/mcphub';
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

export function FilesView() {
  const {
    client,
    route,
    navigate,
    ownerPrincipal,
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
  const [deleteTarget, setDeleteTarget] = useState<SharedFileItem | null>(null);
  const [deleteUploadTarget, setDeleteUploadTarget] = useState<UploadItem | null>(null);
  const [previewTarget, setPreviewTarget] = useState<SharedFileItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [ownerFilter, setOwnerFilter] = useState<'all' | 'non_owner'>('all');
  const [fileQuery, setFileQuery] = useState('');
  const [stats, setStats] = useState<FileStats | null>(null);
  const [filesHasMore, setFilesHasMore] = useState(false);
  const [filesExhausted, setFilesExhausted] = useState(false);
  const [filesNextBefore, setFilesNextBefore] = useState<number | string | undefined>(undefined);
  const [loadingMoreFiles, setLoadingMoreFiles] = useState(false);
  const itemsRef = useRef<AdminFileItem[]>([]);
  itemsRef.current = items;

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

  const loadFiles = async (opts?: { skipCache?: boolean; append?: boolean }) => {
    if (!client) return;
    if (opts?.append) setLoadingMoreFiles(true);
    else {
      setError(null);
      setForbidden(false);
    }
    try {
      if (opts?.append) {
        // /api/admin/files is a fixed LIMIT 200 page without a next cursor, so additional
        // pages use the equivalent /api/v1/files cursor API (before=<min seq> → older rows).
        const res = await client.listSharedFiles({ order: 'desc', limit: 50, before: filesNextBefore }, opts);
        const incoming = (res.items ?? []).map((f) => ({ ...f, owner_name: (f as AdminFileItem).owner_name })) as AdminFileItem[];
        const merged = mergeAdminFiles(itemsRef.current, incoming);
        const grew = merged.length > itemsRef.current.length;
        setItems(merged);
        setFilesHasMore(Boolean(res.has_more) && grew);
        setFilesNextBefore(res.next_before ?? undefined);
        setFilesExhausted(!res.has_more || !grew);
        return;
      }
      let usedFallback = false;
      const fileList = await client.listAdminFiles(0, opts).catch(async (err) => {
        // Fall back to /api/v1/files ONLY on genuine unsupported (404/405/501) errors.
        if (!isUnsupportedApiError(err)) throw err;
        usedFallback = true;
        const legacy = await client.listSharedFiles(0, opts);
        return legacy.items as AdminFileItem[];
      });
      setV016Fallback(usedFallback);
      setItems(fileList);
      const lastSeq = lastAdminFileSeq(fileList);
      setFilesNextBefore(lastSeq ?? undefined);
      setFilesHasMore(mayHaveMoreAdminFiles(fileList.length) && lastSeq !== null);
      setFilesExhausted(false);
      void refreshDirectory();
    } catch (err) {
      if (opts?.append) {
        handleError(err, '追加の共有ファイルを読み込めませんでした');
      } else if (err instanceof HubApiError && (err.payload.status === 403 || err.payload.code === 'forbidden')) {
        setForbidden(true);
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : '共有ファイル一覧の取得に失敗しました。');
      }
    } finally {
      if (opts?.append) setLoadingMoreFiles(false);
    }
  };

  const loadStats = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    try {
      const st = await client.getFileStats(opts);
      setStats(st);
    } catch (err) {
      // Older Hubs (< v0.2.2) lack /api/admin/files/stats; keep the list usable without the bar.
      if (!isUnsupportedApiError(err)) {
        // non-fatal: keep previous stats
      }
    }
  };

  const loadUploads = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    const uploadList = await client.listAdminUploads(opts).catch((err) => {
      if (isUnsupportedApiError(err)) return [] as UploadItem[];
      throw err;
    });
    setUploads(uploadList);
  };

  // stale-while-revalidate: keep previous lists rendered while refreshing.
  const load = async (opts?: { skipCache?: boolean }) => {
    if (!client) return;
    if (!loadedOnceRef.current) setLoading(true);
    try {
      await Promise.all([loadFiles(opts), loadUploads(opts).catch(() => undefined), loadStats(opts)]);
      loadedOnceRef.current = true;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // #19: partial refresh on `file` events (skipCache); uploads new on reconnect/visible.
  useLiveEvents({
    events: ['file', 'transfer'],
    debounceMs: 400,
    reload: (reason, ev) => {
      if (reason === 'event' && ev?.event === 'file') {
        void loadFiles({ skipCache: true });
        void loadStats({ skipCache: true });
        return;
      }
      void load({ skipCache: true });
    },
  });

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
      await Promise.all([loadFiles({ skipCache: true }), loadStats({ skipCache: true })]);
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
      await Promise.all([loadFiles({ skipCache: true }), loadUploads({ skipCache: true }).catch(() => undefined), loadStats({ skipCache: true })]);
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
      await Promise.all([loadFiles({ skipCache: true }), loadStats({ skipCache: true })]);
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
      await Promise.all([loadUploads({ skipCache: true }), loadStats({ skipCache: true })]);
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
            <Button variant="secondary" onClick={() => void load({ skipCache: true })} disabled={loading}>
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

      {stats && (() => {
        const usage = summarizeFileUsage(stats);
        return (
          <section className="panel rounded-xl p-4 mb-5 space-y-3" aria-label="共有ファイルの容量">
            <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">ストレージ</span>
                <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {formatBytes(usage.reservedBytes)} / {usage.hasLimit ? formatBytes(stats.limit_bytes) : '上限なし'}
                </span>
                {usage.hasLimit && (
                  <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    空き {formatBytes(stats.free_bytes)}（{Math.round(usage.freePct)}%）
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                <span>ファイル {stats.file_count} 件</span>
                <span>全版 {stats.version_count} 件（{formatBytes(stats.used_bytes)}）</span>
                {stats.upload_pending_count > 0 && (
                  <span className="text-amber-600 dark:text-amber-400">
                    未完了アップロード {stats.upload_pending_count} 件（{formatBytes(stats.upload_pending_bytes)}）も容量に反映
                  </span>
                )}
              </div>
            </div>
            <div className="h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex" title={`使用率 ${Math.round(usage.usedPct)}%`}>
              <div
                className={`h-full ${usage.usedPct >= 90 ? 'bg-red-500' : usage.usedPct >= 70 ? 'bg-amber-500' : 'bg-blue-600 dark:bg-blue-500'}`}
                style={{ width: `${usage.usedPct}%` }}
              />
            </div>
            {stats.by_owner && stats.by_owner.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="text-slate-500 dark:text-slate-400">所有者別:</span>
                {stats.by_owner.map((o) => (
                  <span
                    key={o.owner_id}
                    className="inline-flex items-center gap-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2 py-0.5 text-slate-700 dark:text-slate-300"
                  >
                    <span className="font-medium">{o.owner_name || <EntityName id={o.owner_id} staticOnly />}</span>
                    <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {o.file_count}件 · {formatBytes(o.used_bytes)}
                    </span>
                  </span>
                ))}
              </div>
            )}
          </section>
        );
      })()}

      {forbidden && (
        <div className="mb-6 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          共有ファイルの追加・編集権限（file.write）が拒否されています。オーナー (Owner) は初期許可ですが、明示的な拒否・緊急停止がないか主体・権限画面で確認してください。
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
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void load({ skipCache: true })} />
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
            <div className="overflow-x-auto mobile-cards">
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
                        {item.owner_name ? item.owner_name : <EntityName id={item.owner_id} />}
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
          {(filesHasMore || filesExhausted) && !loading && filteredItems.length > 0 && !fileQuery.trim() && ownerFilter === 'all' && (
            <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex justify-center">
              {filesHasMore ? (
                <Button variant="secondary" onClick={() => void loadFiles({ skipCache: true, append: true })} disabled={loadingMoreFiles}>
                  {loadingMoreFiles ? '読み込み中...' : `もっと読み込む（${items.length} 件表示中 / ${ADMIN_FILES_PAGE_SIZE} 件ずつ）`}
                </Button>
              ) : (
                <span className="text-xs text-slate-500 dark:text-slate-400">これ以上ありません</span>
              )}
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
            <div className="overflow-x-auto mobile-cards">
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
          void loadFiles({ skipCache: true });
        }}
      />
    </div>
  );
}
