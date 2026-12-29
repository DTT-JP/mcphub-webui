import { useEffect, useRef, useState } from 'react';
import { Download, FileText, History, Save, X } from 'lucide-react';
import type { HubClientAdapter } from '../lib/api';
import { detectFilePreviewKind, formatBytes, formatDateTime, type FilePreviewKind } from '../lib/rules';
import type { FileVersionItem, SharedFileItem } from '../types/mcphub';
import { EntityName } from './EntityName';
import { Button, ErrorNotice, textareaClass } from './ui';

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_MEDIA_PREVIEW_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_CACHED_PREVIEWS = 24;

interface CachedPreview {
  kind: FilePreviewKind;
  contentType: string;
  objectUrl: string | null;
  textContent: string | null;
  truncated: boolean;
}

/**
 * In-memory Blob URL cache so reopening or parent re-renders never blink or refetch.
 * Entries are keyed by file.id + content fingerprint (sha256 / version / size) and
 * only revoked when evicted from the LRU, never on modal close or effect re-run.
 */
const previewCache = new Map<string, CachedPreview>();

function previewKeyOf(file: SharedFileItem | null): string {
  if (!file) return '';
  const fingerprint = file.sha256 || (file.version !== undefined ? `v${file.version}` : '') || String(file.size);
  return `${file.id}|${fingerprint}`;
}

function storePreview(key: string, value: CachedPreview): void {
  if (previewCache.has(key)) previewCache.delete(key);
  previewCache.set(key, value);
  while (previewCache.size > MAX_CACHED_PREVIEWS) {
    const oldestKey = previewCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const old = previewCache.get(oldestKey);
    if (old?.objectUrl) {
      try {
        URL.revokeObjectURL(old.objectUrl);
      } catch {
        // already revoked
      }
    }
    previewCache.delete(oldestKey);
  }
}

interface PreviewState {
  key: string;
  loading: boolean;
  error: string | null;
  kind: FilePreviewKind;
  contentType: string;
  objectUrl: string | null;
  textContent: string | null;
  truncated: boolean;
}

const EMPTY_STATE: PreviewState = {
  key: '',
  loading: false,
  error: null,
  kind: 'binary',
  contentType: '',
  objectUrl: null,
  textContent: null,
  truncated: false,
};

export function FilePreviewModal({
  file,
  client,
  useAdminEndpoint = true,
  onClose,
  onDownload,
  onSaved,
}: {
  file: SharedFileItem | null;
  client: HubClientAdapter | null;
  useAdminEndpoint?: boolean;
  onClose: () => void;
  onDownload: (file: SharedFileItem) => void;
  onSaved?: () => void;
}) {
  const fileKey = previewKeyOf(file);
  const [state, setState] = useState<PreviewState>(EMPTY_STATE);
  const [viewMode, setViewMode] = useState<'preview' | 'versions' | 'edit'>('preview');
  const [versions, setVersions] = useState<FileVersionItem[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Keep unstable parent callbacks out of effect dependencies (root cause of the flicker loop).
  const clientRef = useRef(client);
  clientRef.current = client;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const useAdminRef = useRef(useAdminEndpoint);
  useAdminRef.current = useAdminEndpoint;

  // Escape closes the modal (stable listener; re-bound only when the modal opens/closes).
  useEffect(() => {
    if (!file) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [Boolean(file)]);

  // Reset per-file UI state only when the identity (id + content fingerprint) changes.
  useEffect(() => {
    if (!fileKey) return;
    setViewMode('preview');
    setVersions([]);
    setSaveError(null);
  }, [fileKey]);

  // Load preview keyed ONLY by file.id + content fingerprint. Never re-runs on parent re-renders.
  useEffect(() => {
    if (!fileKey || !file) return;
    const cached = previewCache.get(fileKey);
    if (cached) {
      setState({ key: fileKey, loading: false, error: null, ...cached });
      if (cached.kind === 'text' && cached.textContent !== null) setEditDraft(cached.textContent);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    setState({
      key: fileKey,
      loading: true,
      error: null,
      kind: detectFilePreviewKind(file.name),
      contentType: '',
      objectUrl: null,
      textContent: null,
      truncated: false,
    });

    void (async () => {
      try {
        const c = clientRef.current;
        if (!c) return;
        const preKind = detectFilePreviewKind(file.name);
        const cap = preKind === 'text' ? MAX_TEXT_PREVIEW_BYTES : MAX_MEDIA_PREVIEW_BYTES;
        if (file.size > cap) {
          const skipped: CachedPreview = {
            kind: 'binary',
            contentType: '',
            objectUrl: null,
            textContent: null,
            truncated: true,
          };
          storePreview(fileKey, skipped);
          if (!cancelled) setState({ key: fileKey, loading: false, error: null, ...skipped });
          return;
        }

        const useAdmin = useAdminRef.current;
        const fetched = useAdmin
          ? await c.fetchAdminFileBlob(file.id, controller.signal).catch((err) => {
              if (controller.signal.aborted) throw err;
              return c.fetchSharedFileBlob(file.id, controller.signal);
            })
          : await c.fetchSharedFileBlob(file.id, controller.signal);
        if (cancelled || controller.signal.aborted) return;
        const { blob, contentType } = fetched;
        const kind = detectFilePreviewKind(file.name, contentType);

        if (kind === 'image' || kind === 'pdf') {
          if (blob.size > MAX_MEDIA_PREVIEW_BYTES) {
            const skipped: CachedPreview = {
              kind: 'binary',
              contentType,
              objectUrl: null,
              textContent: null,
              truncated: true,
            };
            storePreview(fileKey, skipped);
            if (!cancelled) setState({ key: fileKey, loading: false, error: null, ...skipped });
            return;
          }
          const objectUrl = URL.createObjectURL(blob);
          const entry: CachedPreview = { kind, contentType, objectUrl, textContent: null, truncated: false };
          storePreview(fileKey, entry);
          if (!cancelled) setState({ key: fileKey, loading: false, error: null, ...entry });
          return;
        }

        if (kind === 'text') {
          const isTruncated = blob.size > MAX_TEXT_PREVIEW_BYTES;
          const slice = isTruncated ? blob.slice(0, MAX_TEXT_PREVIEW_BYTES) : blob;
          const text = await slice.text();
          if (cancelled || controller.signal.aborted) return;
          const entry: CachedPreview = {
            kind: 'text',
            contentType,
            objectUrl: null,
            textContent: text,
            truncated: isTruncated,
          };
          storePreview(fileKey, entry);
          setEditDraft(text);
          setState({ key: fileKey, loading: false, error: null, ...entry });
          return;
        }

        const entry: CachedPreview = {
          kind: 'binary',
          contentType,
          objectUrl: null,
          textContent: null,
          truncated: false,
        };
        storePreview(fileKey, entry);
        if (!cancelled) setState({ key: fileKey, loading: false, error: null, ...entry });
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        setState((prev) => ({
          ...prev,
          key: fileKey,
          loading: false,
          error: err instanceof Error ? err.message : 'ファイルのプレビュー取得に失敗しました。',
        }));
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [fileKey, file?.id, file?.name, file?.size, file?.sha256, file?.version]);

  const handleOpenVersions = async () => {
    if (!file || !client) return;
    setViewMode('versions');
    setVersionsLoading(true);
    try {
      const res = await client.listFileVersions(file.id);
      setVersions(res.items);
    } catch {
      setVersions([]);
    } finally {
      setVersionsLoading(false);
    }
  };

  const handleSaveText = async () => {
    if (!file || !client) return;
    setSaving(true);
    setSaveError(null);
    try {
      await client.updateTextFile(file.id, {
        content: editDraft,
        mode: 'overwrite',
        if_match: file.sha256 || undefined,
      });
      // Update cache for the current key so the preview reflects the saved text immediately.
      const cached = previewCache.get(fileKey);
      if (cached) previewCache.set(fileKey, { ...cached, textContent: editDraft, truncated: false });
      setState((prev) => ({ ...prev, textContent: editDraft }));
      setViewMode('preview');
      onSaved?.();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : '新版テキストの保存に失敗しました。');
    } finally {
      setSaving(false);
    }
  };

  if (!file) return null;

  // While the key transitions (new file selected), treat as loading rather than showing stale content.
  const effectiveState: PreviewState = state.key === fileKey ? state : { ...EMPTY_STATE, key: fileKey, loading: true, kind: detectFilePreviewKind(file.name) };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-preview-title"
      className="fixed inset-0 h-[100dvh] max-h-[100dvh] z-50 flex items-center justify-center bg-slate-950/65 p-0 sm:p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="panel w-full h-full max-w-none rounded-none border-0 sm:h-auto sm:max-w-4xl sm:max-h-[88vh] sm:rounded-xl sm:border flex flex-col sm:shadow-2xl overflow-hidden pb-[env(safe-area-inset-bottom)] sm:pb-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="min-w-0">
            <h2
              id="file-preview-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
            >
              {file.name}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>
                登録者: <EntityName id={file.owner_id} />
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{formatBytes(file.size)}</span>
              {effectiveState.contentType && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{effectiveState.contentType.split(';')[0]}</span>
                </>
              )}
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            <Button
              size="sm"
              variant={viewMode === 'preview' ? 'primary' : 'secondary'}
              onClick={() => setViewMode('preview')}
            >
              プレビュー
            </Button>
            {effectiveState.kind === 'text' && !effectiveState.truncated && (
              <Button
                size="sm"
                variant={viewMode === 'edit' ? 'primary' : 'secondary'}
                onClick={() => setViewMode('edit')}
              >
                テキスト編集
              </Button>
            )}
            <Button
              size="sm"
              variant={viewMode === 'versions' ? 'primary' : 'secondary'}
              onClick={() => void handleOpenVersions()}
            >
              <History className="w-3.5 h-3.5" />
              版履歴
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onDownload(file)}>
              <Download className="w-3.5 h-3.5" />
              取得
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label="プレビューを閉じる"
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-[260px] overflow-auto bg-slate-50 dark:bg-slate-950 p-5">
          {viewMode === 'versions' ? (
            versionsLoading ? (
              <div className="h-48 flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
                バージョン履歴を読み込み中...
              </div>
            ) : versions.length === 0 ? (
              <div className="h-48 flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
                バージョン履歴を取得できませんでした（v0.1.6 以降・file.read 権限が必要です）。
              </div>
            ) : (
              <div className="panel rounded-xl overflow-hidden mobile-cards">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                      <th className="px-4 py-2.5 font-medium">版</th>
                      <th className="px-4 py-2.5 font-medium">サイズ</th>
                      <th className="px-4 py-2.5 font-medium">SHA-256</th>
                      <th className="px-4 py-2.5 font-medium">登録日時</th>
                      <th className="px-4 py-2.5 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {versions.map((v) => (
                      <tr key={v.id}>
                        <td className="px-4 py-2.5 font-mono">
                          v{v.version}
                          {v.is_latest && (
                            <span className="ml-2 text-blue-600 dark:text-blue-400 font-sans">最新</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums">{formatBytes(v.size)}</td>
                        <td className="px-4 py-2.5 font-mono text-slate-500" title={v.sha256}>
                          {v.sha256.slice(0, 12)}…
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500">
                          {formatDateTime(v.created_at)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Button size="sm" variant="secondary" onClick={() => onDownload(v)}>
                            <Download className="w-3 h-3" />
                            取得
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : viewMode === 'edit' ? (
            <div className="space-y-3">
              {saveError && <ErrorNotice title="保存失敗" detail={saveError} />}
              <textarea
                rows={16}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                className={`${textareaClass} font-mono text-xs leading-relaxed`}
              />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="secondary" onClick={() => setViewMode('preview')}>
                  キャンセル
                </Button>
                <Button size="sm" variant="primary" disabled={saving} onClick={() => void handleSaveText()}>
                  <Save className="w-3.5 h-3.5" />
                  {saving ? '保存中...' : '新版として保存'}
                </Button>
              </div>
            </div>
          ) : effectiveState.loading ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
              プレビューを読み込み中...
            </div>
          ) : effectiveState.error ? (
            <ErrorNotice title="プレビュー読み込み失敗" detail={effectiveState.error} />
          ) : effectiveState.kind === 'image' && effectiveState.objectUrl ? (
            <div className="flex items-center justify-center">
              <img
                src={effectiveState.objectUrl}
                alt={file.name}
                className="max-w-full max-h-[64vh] object-contain rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
              />
            </div>
          ) : effectiveState.kind === 'pdf' && effectiveState.objectUrl ? (
            <iframe
              src={effectiveState.objectUrl}
              title={file.name}
              className="w-full h-[66vh] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
            />
          ) : effectiveState.kind === 'text' && effectiveState.textContent !== null ? (
            <div className="space-y-2">
              {effectiveState.truncated && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  サイズが大きいため先頭 {formatBytes(MAX_TEXT_PREVIEW_BYTES)} のみ表示しています。
                </p>
              )}
              <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed overflow-x-auto max-w-full">
                {effectiveState.textContent}
              </pre>
            </div>
          ) : (
            <div className="h-64 flex flex-col items-center justify-center text-center gap-3 text-slate-600 dark:text-slate-400">
              <FileText className="w-8 h-8 text-slate-400" />
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {effectiveState.truncated
                    ? 'ファイルサイズが大きいためプレビューを省略しました'
                    : 'この形式はブラウザ内プレビューに対応していません'}
                </p>
                <p className="mt-1 text-xs">
                  右上の「取得」から保存してご確認ください。
                </p>
              </div>
              <Button size="sm" variant="primary" onClick={() => onDownload(file)}>
                <Download className="w-3.5 h-3.5" />
                ダウンロード
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
