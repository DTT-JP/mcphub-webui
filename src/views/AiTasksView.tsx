import { useEffect, useMemo, useRef, useState } from 'react';
import { Paperclip, RefreshCw, Send, StopCircle } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { parseDomainSsePayload } from '../lib/sse';
import { formatBytes, formatDateTime, isUnsupportedApiError } from '../lib/rules';
import { getRouteParam } from '../lib/route';
import { THINKING_LEVELS, type AdminAiTaskItem, type AiModelsResponse, type AiTaskItem, type SharedFileItem, type ThinkingLevel } from '../types/mcphub';
import { EntityName } from '../components/EntityName';
import { Button, EmptyState, Field, inputClass, PageHeader, SkeletonRows, StatusText, textareaClass } from '../components/ui';

const ACTIVE_STATES = ['queued', 'running'];

export function AiTasksView() {
  const { client, route, sseStatus, pushToast, handleError } = useHub();
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [purpose, setPurpose] = useState('');
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | ''>('');
  const [thinkingBudget, setThinkingBudget] = useState('');
  const [modelsInfo, setModelsInfo] = useState<AiModelsResponse | null>(null);
  const [ownTasks, setOwnTasks] = useState<AiTaskItem[]>([]);
  const [fileIds, setFileIds] = useState<string[]>([]);
  const [sharedFiles, setSharedFiles] = useState<SharedFileItem[]>([]);
  const [showFilePicker, setShowFilePicker] = useState(false);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesLoaded, setFilesLoaded] = useState(false);
  const [tasks, setTasks] = useState<AiTaskItem[]>([]);
  const [adminTasks, setAdminTasks] = useState<AdminAiTaskItem[]>([]);
  const [loadingAdmin, setLoadingAdmin] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const focusTaskId = getRouteParam(route.search, 'task');
  const adminTasksRef = useRef<AdminAiTaskItem[]>([]);
  adminTasksRef.current = adminTasks;
  const tasksRef = useRef<AiTaskItem[]>([]);
  tasksRef.current = tasks;

  // Models + task lists only; shared files are lazy-loaded when the attachment picker opens.
  const loadMeta = async (opts?: { silent?: boolean; skipCache?: boolean }) => {
    if (!client) return;
    if (!opts?.silent) {
      if (adminTasksRef.current.length === 0) setLoadingAdmin(true);
      else setRefreshing(true);
    }
    const cacheOpts = opts?.skipCache ? { skipCache: true } : undefined;
    try {
      const [models, allTasks, mine] = await Promise.all([
        client.listAiModels().catch((err) => (isUnsupportedApiError(err) ? null : Promise.reject(err))),
        client.listAdminAiTasks({ limit: 100 }, cacheOpts).catch((err) => (isUnsupportedApiError(err) ? [] as AdminAiTaskItem[] : Promise.reject(err))),
        client.listAiTasks({ limit: 50, order: 'desc' }, cacheOpts).catch((err) => (isUnsupportedApiError(err) ? null : Promise.reject(err))),
      ]);
      setModelsInfo(models);
      setAdminTasks(allTasks);
      if (mine) setOwnTasks(mine.items);
    } catch (err) {
      if (!opts?.silent) handleError(err, 'AI タスク一覧の取得に失敗しました');
    } finally {
      setLoadingAdmin(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  const loadSharedFiles = async () => {
    if (!client || filesLoaded || filesLoading) return;
    setFilesLoading(true);
    try {
      const files = await client.listAdminFiles(0).catch(async (err) => {
        if (!isUnsupportedApiError(err)) throw err;
        const leg = await client.listSharedFiles(0).catch(() => ({ items: [] as SharedFileItem[], next_after: 0 }));
        return leg.items;
      });
      setSharedFiles(files);
      setFilesLoaded(true);
    } catch (err) {
      handleError(err, '共有ファイル一覧の取得に失敗しました');
    } finally {
      setFilesLoading(false);
    }
  };

  // Auto-poll fallback while any own/admin task is queued/running (2.5s, paused when tab hidden).
  // #19: stopped entirely while the shared SSE stream is connected (a `ai_task` event drives updates).
  const hasRunning = useMemo(
    () =>
      tasks.some((t) => ACTIVE_STATES.includes(t.state)) ||
      ownTasks.some((t) => ACTIVE_STATES.includes(t.state)) ||
      adminTasks.some((t) => t.state === 'running' || t.state === 'queued'),
    [tasks, ownTasks, adminTasks],
  );

  useEffect(() => {
    if (!client || !hasRunning || sseStatus === 'connected') return;
    let cancelled = false;
    let timer: number | null = null;
    const schedule = (ms: number) => {
      if (!cancelled) timer = window.setTimeout(() => void tick(), ms);
    };
    const tick = async () => {
      if (cancelled) return;
      timer = null;
      if (document.visibilityState === 'hidden') return; // paused while hidden; resume on visibilitychange
      const runningOwn = [...new Set([...tasksRef.current, ...ownTasksRef.current].filter((t) => ACTIVE_STATES.includes(t.state)).map((t) => t.task_id))];
      for (const taskId of runningOwn) {
        try {
          const updated = await client.getAiTask(taskId, { skipCache: true });
          if (cancelled) return;
          setTasks((prev) => prev.map((t) => (t.task_id === taskId ? { ...t, ...updated } : t)));
          setOwnTasks((prev) => prev.map((t) => (t.task_id === taskId ? { ...t, ...updated } : t)));
        } catch {
          // ignore transient poll errors
        }
      }
      // Refresh the admin list if it still has running items
      if (adminTasksRef.current.some((t) => t.state === 'running' || t.state === 'queued')) {
        try {
          const all = await client.listAdminAiTasks({ limit: 100 }, { skipCache: true });
          if (!cancelled) setAdminTasks(all);
        } catch {
          // ignore
        }
      }
      schedule(2500);
    };
    schedule(2500);
    const onVis = () => {
      if (document.visibilityState === 'visible' && !cancelled && timer === null) void tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      if (timer !== null) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, hasRunning, sseStatus]);

  const ownTasksRef = useRef<AiTaskItem[]>([]);
  ownTasksRef.current = ownTasks;

  // #19: live updates from the shared SSE stream (`ai_task` typed events).
  useLiveEvents({
    events: ['ai_task'],
    debounceMs: 400,
    reload: (reason, ev) => {
      if (!client) return;
      if (reason === 'event' && ev?.event === 'ai_task') {
        const payload = parseDomainSsePayload(ev.data);
        if (payload?.id) {
          const id = payload.id;
          if (tasksRef.current.some((t) => t.task_id === id) || ownTasksRef.current.some((t) => t.task_id === id)) {
            void client
              .getAiTask(id, { skipCache: true })
              .then((updated) => {
                setTasks((prev) => prev.map((t) => (t.task_id === id ? { ...t, ...updated } : t)));
                setOwnTasks((prev) => prev.map((t) => (t.task_id === id ? { ...t, ...updated } : t)));
              })
              .catch(() => undefined);
          }
          void client
            .listAdminAiTasks({ limit: 100 }, { skipCache: true })
            .then((all) => setAdminTasks(all))
            .catch(() => undefined);
          return;
        }
      }
      void loadMeta({ silent: true, skipCache: true });
    },
  });

  // Deep link: /ai?task=<id> -> highlight; fetch single task if it is not in the list yet.
  useEffect(() => {
    if (!focusTaskId || !client) return;
    const known = tasks.some((t) => t.task_id === focusTaskId) || adminTasks.some((t) => t.id === focusTaskId) || ownTasks.some((t) => t.task_id === focusTaskId);
    if (known) {
      const el = document.getElementById(`ai-task-${focusTaskId}`);
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    void client
      .getAiTask(focusTaskId, { skipCache: true })
      .then((one) => setTasks((prev) => (prev.some((t) => t.task_id === one.task_id) ? prev : [one, ...prev])))
      .catch((err) => {
        if (!isUnsupportedApiError(err)) return;
        void client
          .getAdminAiTask(focusTaskId, { skipCache: true })
          .then((one) => setAdminTasks((prev) => (prev.some((t) => t.id === one.id) ? prev : [one, ...prev])))
          .catch(() => undefined);
      });
  }, [focusTaskId, client, tasks, adminTasks, ownTasks]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !prompt.trim()) return;
    setSubmitting(true);
    try {
      const parsedBudget = thinkingBudget.trim() === '' ? undefined : Number(thinkingBudget);
      if (parsedBudget !== undefined && (!Number.isFinite(parsedBudget) || parsedBudget < 0 || parsedBudget > 65536)) {
        pushToast({ tone: 'warning', title: 'thinking_budget は 0〜65536 の整数で入力してください' });
        setSubmitting(false);
        return;
      }
      const { task_id, model: chosenModel } = await client.createAiTask({
        prompt: prompt.trim(),
        model: model.trim() || undefined,
        file_ids: fileIds.length > 0 ? fileIds : undefined,
        purpose: purpose.trim() || undefined,
        thinking_level: thinkingLevel || undefined,
        thinking_budget: parsedBudget !== undefined ? Math.round(parsedBudget) : undefined,
      });
      const initial = await client.getAiTask(task_id, { skipCache: true }).catch(() => ({
        task_id,
        state: 'queued',
        prompt: prompt.trim(),
        model: chosenModel,
      }));
      setTasks((prev) => [initial, ...prev]);
      setOwnTasks((prev) => [initial, ...prev.filter((x) => x.task_id !== initial.task_id)]);
      setPrompt('');
      setPurpose('');
      setThinkingLevel('');
      setThinkingBudget('');
      setFileIds([]);
      pushToast({ tone: 'success', title: 'AI タスクを投入しました', detail: task_id });
      void loadMeta({ silent: true });
    } catch (err) {
      handleError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const refreshTask = async (taskId: string) => {
    if (!client) return;
    try {
      const updated = await client.getAiTask(taskId, { skipCache: true });
      setTasks((prev) => prev.map((t) => (t.task_id === taskId ? { ...t, ...updated } : t)));
      setOwnTasks((prev) => prev.map((t) => (t.task_id === taskId ? { ...t, ...updated } : t)));
    } catch (err) {
      handleError(err);
    }
  };

  const handleCancelAdminTask = async (taskId: string) => {
    if (!client) return;
    try {
      await client.adminCancelAiTask(taskId);
      setAdminTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, state: 'cancelled' } : t)));
      pushToast({ tone: 'info', title: 'AI タスクを中止しました', detail: taskId });
    } catch (err) {
      handleError(err);
    }
  };

  const attachedFilesLabel = useMemo(() => {
    if (fileIds.length === 0) return '添付なし';
    return `${fileIds.length} 件を添付中`;
  }, [fileIds]);

  return (
    <div>
      <PageHeader
        title="AI タスク"
        description="Hub サーバー側の GEMINI_API_KEY を使って Gemini API タスクを実行し、全主体の実行中タスクの監視・中止とモデル一覧を確認できます。実行中のタスクは自動で状態が更新されます。"
        actions={
          <Button variant="secondary" onClick={() => void loadMeta({ skipCache: true })} disabled={loadingAdmin || refreshing}>
            <RefreshCw className={`w-4 h-4 ${loadingAdmin || refreshing ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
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
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-6">
            <Field label="目的・用途 (purpose・任意・最大200文字)" htmlFor="ai-purpose">
              <input
                id="ai-purpose"
                type="text"
                value={purpose}
                maxLength={200}
                onChange={(e) => setPurpose(e.target.value)}
                placeholder="例: 監査ログの異常検知サマリー"
                className={inputClass}
              />
            </Field>
          </div>
          <div className="md:col-span-3">
            <Field label="思考レベル (thinking_level)" htmlFor="ai-thinking-level">
              <select
                id="ai-thinking-level"
                value={thinkingLevel}
                onChange={(e) => setThinkingLevel(e.target.value as ThinkingLevel | '')}
                className={`${inputClass} font-mono text-xs`}
              >
                <option value="">モデル既定</option>
                {THINKING_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>{lvl}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="md:col-span-3">
            <Field label="思考予算 (thinking_budget・0〜65536)" htmlFor="ai-thinking-budget">
              <input
                id="ai-thinking-budget"
                type="number"
                min={0}
                max={65536}
                value={thinkingBudget}
                onChange={(e) => setThinkingBudget(e.target.value)}
                placeholder="空欄 = 指定なし"
                className={`${inputClass} font-mono text-xs`}
              />
            </Field>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Field
            label="モデル（任意）"
            htmlFor="ai-model"
            hint={modelsInfo?.default_model ? `Hub 既定: ${modelsInfo.default_model}` : '未指定時は Hub の gemini_model を使用'}
          >
            {modelsInfo && modelsInfo.items.length > 0 ? (
              <select
                id="ai-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className={`${inputClass} font-mono`}
              >
                <option value="">既定 ({modelsInfo.default_model || 'Hub設定'})</option>
                {modelsInfo.items.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}{m.thinking ? ' (thinking)' : ''}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="ai-model"
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="gemini-2.5-flash"
                className={`${inputClass} font-mono`}
              />
            )}
          </Field>
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-800 dark:text-slate-200">添付する共有ファイル</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                type="button"
                aria-expanded={showFilePicker}
                onClick={() => {
                  const next = !showFilePicker;
                  setShowFilePicker(next);
                  if (next) void loadSharedFiles();
                }}
              >
                <Paperclip className="w-3.5 h-3.5" />
                {showFilePicker ? '添付候補を閉じる' : '添付ファイルを選ぶ'}
              </Button>
              <span className="text-xs text-slate-500 dark:text-slate-400">{attachedFilesLabel}</span>
            </div>
            {showFilePicker && (
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 max-h-48 overflow-y-auto">
                {filesLoading ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">共有ファイルを読み込み中...</p>
                ) : sharedFiles.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">添付できる共有ファイルはありません。</p>
                ) : (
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
                )}
              </div>
            )}
          </div>
        </div>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={submitting || !prompt.trim()}>
            <Send className="w-4 h-4" />
            {submitting ? '送信中...' : 'タスクを実行'}
          </Button>
        </div>
      </form>

      {tasks.length === 0 && ownTasks.length > 0 && (
        <div className="space-y-4 mb-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            自分の AI タスク履歴
          </h2>
          {ownTasks.slice(0, 10).map((t) => (
            <article
              key={t.task_id}
              id={`ai-task-${t.task_id}`}
              className={`panel rounded-xl p-4 space-y-2 ${t.task_id === focusTaskId ? 'ring-2 ring-blue-400/60' : ''}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                <span>{t.task_id}</span>
                <div className="flex items-center gap-2">
                  <StatusText tone={t.state === 'succeeded' ? 'ok' : t.state === 'failed' ? 'error' : 'warn'}>
                    {t.state}
                  </StatusText>
                  {t.model && <span>{t.model}</span>}
                  <Button size="sm" variant="secondary" onClick={() => void refreshTask(t.task_id)}>
                    <RefreshCw className="w-3.5 h-3.5" />
                    結果更新
                  </Button>
                </div>
              </div>
              <pre className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 text-xs whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-slate-200 font-sans break-words [overflow-wrap:anywhere] overflow-x-auto max-w-full">
                {t.result || t.error || '処理中です。実行中は自動で更新されます。'}
              </pre>
            </article>
          ))}
        </div>
      )}

      {tasks.length > 0 && (
        <div className="space-y-4 mb-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">この画面で投入したタスク</h2>
          {tasks.map((t) => (
            <article
              key={t.task_id}
              id={`ai-task-${t.task_id}`}
              className={`panel rounded-xl p-5 space-y-3 ${t.task_id === focusTaskId ? 'ring-2 ring-blue-400/60' : ''}`}
            >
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
              <pre className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-4 text-sm whitespace-pre-wrap leading-relaxed text-slate-800 dark:text-slate-200 font-sans break-words [overflow-wrap:anywhere] overflow-x-auto max-w-full">
                {t.result || t.error || '処理中です。実行中は自動で更新されます。'}
              </pre>
            </article>
          ))}
        </div>
      )}

      <section className="panel rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">全主体の AI タスク履歴</h2>
          <span className="font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">{adminTasks.length} 件</span>
        </div>
        {loadingAdmin ? (
          <SkeletonRows rows={3} />
        ) : adminTasks.length === 0 ? (
          <EmptyState
            title="AI タスク履歴はありません"
            description="AI タスクが実行されるとここに一覧表示され、実行中のものを中止できます。"
          />
        ) : (
          <div className="overflow-x-auto mobile-cards">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="px-5 py-3 font-medium">タスクID</th>
                  <th className="px-4 py-3 font-medium">実行主体</th>
                  <th className="px-4 py-3 font-medium">状態</th>
                  <th className="px-4 py-3 font-medium">モデル</th>
                  <th className="px-4 py-3 font-medium">作成日時</th>
                  <th className="px-5 py-3 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {adminTasks.map((t) => (
                  <tr
                    key={t.id}
                    id={`ai-task-${t.id}`}
                    className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                      t.id === focusTaskId ? 'bg-blue-50/60 dark:bg-blue-950/20' : ''
                    }`}
                  >
                    <td className="px-5 py-3 font-mono text-xs text-slate-700 dark:text-slate-300">{t.id}</td>
                    <td className="px-4 py-3 text-xs"><EntityName id={t.requester_id} fallback={t.requester_name} /></td>
                    <td className="px-4 py-3 text-xs">
                      <StatusText tone={t.state === 'succeeded' ? 'ok' : t.state === 'running' ? 'warn' : 'error'}>
                        {t.state}
                      </StatusText>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">{t.model || '—'}</td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDateTime(t.created_at)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {t.state === 'running' && (
                        <Button size="sm" variant="secondary" onClick={() => void handleCancelAdminTask(t.id)}>
                          <StopCircle className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                          中止
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
