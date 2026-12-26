import { useEffect, useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { formatBytes } from '../lib/rules';
import type { AiTaskItem, SharedFileItem } from '../types/mcphub';
import { Button, Field, inputClass, PageHeader, StatusText, textareaClass } from '../components/ui';

export function AiTasksView() {
  const { client, pushToast, handleError } = useHub();
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [sharedFiles, setSharedFiles] = useState<SharedFileItem[]>([]);
  const [tasks, setTasks] = useState<AiTaskItem[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!client) return;
    void client
      .listSharedFiles(0)
      .then((res) => setSharedFiles(res.items))
      .catch(() => setSharedFiles([]));
  }, [client]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !prompt.trim()) return;
    setSubmitting(true);
    try {
      const { task_id } = await client.createAiTask({
        prompt: prompt.trim(),
        model: model.trim() || undefined,
        file_ids: fileIds.length > 0 ? fileIds : undefined,
      });
      const initial = await client.getAiTask(task_id).catch(() => ({
        task_id,
        state: 'queued',
        prompt: prompt.trim(),
      }));
      setTasks((prev) => [initial, ...prev]);
      setPrompt('');
      setFileIds([]);
      pushToast({ tone: 'success', title: 'AI タスクを投入しました', detail: task_id });
    } catch (err) {
      handleError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const refreshTask = async (taskId: string) => {
    if (!client) return;
    try {
      const updated = await client.getAiTask(taskId);
      setTasks((prev) => prev.map((t) => (t.task_id === taskId ? { ...t, ...updated } : t)));
    } catch (err) {
      handleError(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="AI タスク"
        description="Hub サーバー側の GEMINI_API_KEY を使って Gemini API タスクを実行します。共有ファイルを添付して解析できます。"
      />

      <form onSubmit={(e) => void handleSubmit(e)} className="panel rounded-xl p-6 mb-6 space-y-4">
        <Field label="プロンプト" htmlFor="ai-prompt">
          <textarea
            id="ai-prompt"
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="例: 添付ファイルの要点を3行で整理してください。"
            className={textareaClass}
            required
          />
        </Field>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Field label="モデル名（任意）" htmlFor="ai-model" hint="未指定時は Hub の hub.toml (gemini_model) を使用">
            <input
              id="ai-model"
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gemini-3.8-flash"
              className={`${inputClass} font-mono`}
            />
          </Field>
          {sharedFiles.length > 0 && (
            <div>
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200 mb-2">添付する共有ファイル</p>
              <div className="flex flex-wrap gap-3">
                {sharedFiles.map((f) => {
                  const checked = fileIds.includes(f.id);
                  return (
                    <label key={f.id} className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setFileIds((prev) =>
                            e.target.checked ? [...prev, f.id] : prev.filter((x) => x !== f.id),
                          )
                        }
                      />
                      <span>
                        {f.name} ({formatBytes(f.size)})
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={submitting || !prompt.trim()}>
            <Send className="w-4 h-4" />
            {submitting ? '送信中...' : 'タスクを実行'}
          </Button>
        </div>
      </form>

      <div className="space-y-4">
        {tasks.map((t) => (
          <article key={t.task_id} className="panel rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-mono">
                <span>{t.task_id}</span>
                <span aria-hidden="true">·</span>
                <StatusText tone={t.state === 'succeeded' ? 'ok' : t.state === 'failed' ? 'error' : 'warn'}>
                  {t.state}
                </StatusText>
                {t.model && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{t.model}</span>
                  </>
                )}
              </div>
              <Button size="sm" variant="secondary" onClick={() => void refreshTask(t.task_id)}>
                <RefreshCw className="w-3.5 h-3.5" />
                結果更新
              </Button>
            </div>
            {t.prompt && (
              <p className="text-xs text-slate-500 dark:text-slate-400">入力: {t.prompt}</p>
            )}
            <pre className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 text-sm whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-slate-200 font-sans">
              {t.result || t.error || '処理中です。「結果更新」で最新状態を取得できます。'}
            </pre>
          </article>
        ))}
      </div>
    </div>
  );
}
