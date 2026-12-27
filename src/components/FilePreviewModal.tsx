import { useEffect, useState } from 'react';
import { Download, FileText, History, Save, X } from 'lucide-react';
import type { HubClientAdapter } from '../lib/api';
import { detectFilePreviewKind, formatBytes, formatDateTime, type FilePreviewKind } from '../lib/rules';
import type { FileVersionItem, SharedFileItem } from '../types/mcphub';
import { EntityName } from './EntityName';
import { Button, ErrorNotice, textareaClass } from './ui';

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_MEDIA_PREVIEW_BYTES = 15 * 1024 * 1024; // 15 MB

interface PreviewState {
  loading: boolean;
  error: string | null;
  kind: FilePreviewKind;
  contentType: string;
  objectUrl: string | null;
  textContent: string | null;
  truncated: boolean;
}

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
  const [state, setState] = useState<PreviewState>({
    loading: false,
    error: null,
    kind: 'binary',
    contentType: '',
    objectUrl: null,
    textContent: null,
    truncated: false,
  });
  const [viewMode, setViewMode] = useState<'preview' | 'versions' | 'edit'>('preview');
  const [versions, setVersions] = useState<FileVersionItem[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (!file || !client) return;
    let cancelled = false;
    let createdUrl: string | null = null;

    setViewMode('preview');
    setVersions([]);
    setSaveError(null);
    setState({
      loading: true,
      error: null,
      kind: detectFilePreviewKind(file.name),
      contentType: '',
      objectUrl: null,
      textContent: null,
      truncated: false,
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);

    void (async () => {
      try {
        const preKind = detectFilePreviewKind(file.name);
        const cap = preKind === 'text' ? MAX_TEXT_PREVIEW_BYTES : MAX_MEDIA_PREVIEW_BYTES;
        if (file.size > cap) {
          if (!cancelled) {
            setState({
              loading: false,
              error: null,
              kind: 'binary',
              contentType: '',
              objectUrl: null,
              textContent: null,
              truncated: true,
            });
          }
          return;
        }

        const { blob, contentType } = useAdminEndpoint
          ? await client.fetchAdminFileBlob(file.id).catch(() => client.fetchSharedFileBlob(file.id))
          : await client.fetchSharedFileBlob(file.id);
        if (cancelled) return;
        const kind = detectFilePreviewKind(file.name, contentType);

        if (kind === 'image' || kind === 'pdf') {
          if (blob.size > MAX_MEDIA_PREVIEW_BYTES) {
            setState({
              loading: false,
              error: null,
              kind: 'binary',
              contentType,
              objectUrl: null,
              textContent: null,
              truncated: true,
            });
            return;
          }
          createdUrl = URL.createObjectURL(blob);
          setState({
            loading: false,
            error: null,
            kind,
            contentType,
            objectUrl: createdUrl,
            textContent: null,
            truncated: false,
          });
          return;
        }

        if (kind === 'text') {
          const isTruncated = blob.size > MAX_TEXT_PREVIEW_BYTES;
          const slice = isTruncated ? blob.slice(0, MAX_TEXT_PREVIEW_BYTES) : blob;
          const text = await slice.text();
          if (cancelled) return;
          setEditDraft(text);
          setState({
            loading: false,
            error: null,
            kind: 'text',
            contentType,
            objectUrl: null,
            textContent: text,
            truncated: isTruncated,
          });
          return;
        }

        setState({
          loading: false,
          error: null,
          kind: 'binary',
          contentType,
          objectUrl: null,
          textContent: null,
          truncated: false,
        });
      } catch (err) {
        if (!cancelled) {
          setState((prev) => ({
            ...prev,
            loading: false,
            error: err instanceof Error ? err.message : 'ファイルのプレビュー取得に失敗しました。',
          }));
        }
      }
    })();

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKeyDown);
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [file, client, useAdminEndpoint, onClose]);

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

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-preview-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="panel rounded-xl w-full max-w-4xl max-h-[88vh] flex flex-col shadow-2xl overflow-hidden"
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
              {state.contentType && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{state.contentType.split(';')[0]}</span>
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
            {state.kind === 'text' && !state.truncated && (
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
              <div className="panel rounded-xl overflow-hidden">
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
          ) : state.loading ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
              プレビューを読み込み中...
            </div>
          ) : state.error ? (
            <ErrorNotice title="プレビュー読み込み失敗" detail={state.error} />
          ) : state.kind === 'image' && state.objectUrl ? (
            <div className="flex items-center justify-center">
              <img
                src={state.objectUrl}
                alt={file.name}
                className="max-w-full max-h-[64vh] object-contain rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"
              />
            </div>
          ) : state.kind === 'pdf' && state.objectUrl ? (
            <iframe
              src={state.objectUrl}
              title={file.name}
              className="w-full h-[66vh] rounded-lg border border-slate-200 dark:border-slate-800 bg-white"
            />
          ) : state.kind === 'text' && state.textContent !== null ? (
            <div className="space-y-2">
              {state.truncated && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  サイズが大きいため先頭 {formatBytes(MAX_TEXT_PREVIEW_BYTES)} のみ表示しています。
                </p>
              )}
              <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words leading-relaxed overflow-x-auto">
                {state.textContent}
              </pre>
            </div>
          ) : (
            <div className="h-64 flex flex-col items-center justify-center text-center gap-3 text-slate-600 dark:text-slate-400">
              <FileText className="w-8 h-8 text-slate-400" />
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {state.truncated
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
