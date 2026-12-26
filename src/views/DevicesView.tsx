import { useEffect, useState } from 'react';
import { Camera, FolderOpen, Monitor, Play, RefreshCw, Square } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { base64ToText } from '../lib/crypto';
import { clientPixelToWindowPixel, formatBytes } from '../lib/rules';
import type {
  DeviceFileEntry,
  DeviceInfo,
  JobStatus,
  ScreenshotResult,
  SharedFileItem,
  SignState,
  WindowInfo,
} from '../types/mcphub';
import {
  Button,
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

type DeviceTab = 'screen' | 'command' | 'files';

export function DevicesView() {
  const { client, pushToast, handleError } = useHub();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [tab, setTab] = useState<DeviceTab>('screen');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Sign form
  const [signState, setSignState] = useState<SignState>('free');
  const [signReason, setSignReason] = useState('');
  const [signTtl, setSignTtl] = useState('');
  const [savingSign, setSavingSign] = useState(false);

  // Windows & screen capture
  const [windows, setWindows] = useState<WindowInfo[]>([]);
  const [selectedWindowId, setSelectedWindowId] = useState('');
  const [capture, setCapture] = useState<ScreenshotResult | null>(null);
  const [inputText, setInputText] = useState('');
  const [inputKey, setInputKey] = useState('Return');
  const [clickButton, setClickButton] = useState<'left' | 'double' | 'right' | 'middle'>('left');
  const [lastClickCoord, setLastClickCoord] = useState<{ x: number; y: number } | null>(null);
  const [busyScreen, setBusyScreen] = useState(false);

  // Command runner
  const [command, setCommand] = useState('');
  const [cwd, setCwd] = useState('');
  const [elevated, setElevated] = useState(false);
  const [activeJob, setActiveJob] = useState<JobStatus | null>(null);
  const [jobOutputText, setJobOutputText] = useState('');
  const [runningJob, setRunningJob] = useState(false);

  // Device files & direct transfers
  const [dirPath, setDirPath] = useState('/workspace');
  const [deviceFiles, setDeviceFiles] = useState<DeviceFileEntry[]>([]);
  const [editingPath, setEditingPath] = useState('');
  const [editingContent, setEditingContent] = useState('');
  const [editingEtag, setEditingEtag] = useState<string | undefined>(undefined);
  const [pushPath, setPushPath] = useState('/workspace/README.md');
  const [pushName, setPushName] = useState('');
  const [pullFileId, setPullFileId] = useState('');
  const [pullPath, setPullPath] = useState('/workspace/downloaded.bin');
  const [sharedFiles, setSharedFiles] = useState<SharedFileItem[]>([]);

  const loadDevices = async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const [list, sf] = await Promise.all([
        client.listDevices(),
        client.listSharedFiles(0).catch(() => ({ items: [] as SharedFileItem[], next_after: 0 })),
      ]);
      setDevices(list);
      setSharedFiles(sf.items);
      if (list.length > 0) {
        const nextId = list.some((d) => d.id === selectedId) ? selectedId : list[0].id;
        setSelectedId(nextId);
        const cur = list.find((d) => d.id === nextId);
        if (cur?.sign) {
          setSignState(cur.sign.state);
          setSignReason(cur.sign.reason ?? '');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PC 一覧の取得に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDevices();
  }, [client]);

  const selectedDevice = devices.find((d) => d.id === selectedId);

  useEffect(() => {
    if (!selectedDevice) return;
    setSignState(selectedDevice.sign?.state ?? 'free');
    setSignReason(selectedDevice.sign?.reason ?? '');
    setCapture(null);
    setWindows([]);
    setSelectedWindowId('');
  }, [selectedId]);

  const handleSaveSign = async () => {
    if (!client || !selectedId) return;
    setSavingSign(true);
    try {
      const ttl = signTtl.trim() ? Number(signTtl.trim()) : undefined;
      await client.putSign(selectedId, {
        state: signState,
        reason: signReason.trim() || undefined,
        ttl_sec: ttl && Number.isFinite(ttl) && ttl > 0 ? ttl : undefined,
      });
      pushToast({ tone: 'success', title: '表札を更新しました' });
      await loadDevices();
    } catch (err) {
      handleError(err);
    } finally {
      setSavingSign(false);
    }
  };

  const handleLoadWindows = async () => {
    if (!client || !selectedId) return;
    setBusyScreen(true);
    try {
      const res = await client.listWindows(selectedId);
      setWindows(res.windows);
      if (res.windows.length > 0) {
        setSelectedWindowId((prev) =>
          res.windows.some((w) => w.window_id === prev) ? prev : res.windows[0].window_id,
        );
      }
      pushToast({ tone: 'info', title: `${res.windows.length} 件のウィンドウを取得しました` });
    } catch (err) {
      handleError(err);
    } finally {
      setBusyScreen(false);
    }
  };

  const handleCapture = async () => {
    if (!client || !selectedId || !selectedWindowId) return;
    setBusyScreen(true);
    try {
      const res = await client.takeScreenshot(selectedId, selectedWindowId);
      setCapture(res);
      setLastClickCoord(null);
      pushToast({ tone: 'success', title: 'スクリーンショットを撮影しました', detail: res.capture_id });
    } catch (err) {
      handleError(err);
    } finally {
      setBusyScreen(false);
    }
  };

  const handleImageClick = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!client || !selectedId || !selectedWindowId || !capture) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const mapped = clientPixelToWindowPixel(
      e.clientX - rect.left,
      e.clientY - rect.top,
      rect.width,
      rect.height,
      capture.width,
      capture.height,
    );
    setLastClickCoord(mapped);
    try {
      await client.sendWindowInput(selectedId, selectedWindowId, {
        capture_id: capture.capture_id,
        action: clickButton === 'double' ? 'double_click' : 'click',
        button: clickButton === 'double' ? 'left' : clickButton,
        x: mapped.x,
        y: mapped.y,
      });
      pushToast({
        tone: 'info',
        title: `クリック送信 (${mapped.x}, ${mapped.y})`,
        detail: `${clickButton} · capture_id=${capture.capture_id}`,
      });
    } catch (err) {
      handleError(err);
    }
  };

  const handleSendText = async () => {
    if (!client || !selectedId || !selectedWindowId || !inputText) return;
    try {
      await client.sendWindowInput(selectedId, selectedWindowId, {
        capture_id: capture?.capture_id,
        action: 'type',
        text: inputText,
      });
      setInputText('');
      pushToast({ tone: 'success', title: '文字入力を送信しました' });
    } catch (err) {
      handleError(err);
    }
  };

  const handleSendKey = async () => {
    if (!client || !selectedId || !selectedWindowId || !inputKey) return;
    try {
      await client.sendWindowInput(selectedId, selectedWindowId, {
        capture_id: capture?.capture_id,
        action: 'key',
        key: inputKey,
      });
      pushToast({ tone: 'success', title: `キー送信: ${inputKey}` });
    } catch (err) {
      handleError(err);
    }
  };

  const handleWindowAction = async (action: 'focus' | 'minimize' | 'maximize' | 'restore' | 'close') => {
    if (!client || !selectedId || !selectedWindowId) return;
    try {
      await client.setWindowState(selectedId, selectedWindowId, { action });
      pushToast({ tone: 'success', title: `ウィンドウ操作を送信: ${action}` });
    } catch (err) {
      handleError(err);
    }
  };

  const handleRunCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !selectedId || !command.trim()) return;
    setRunningJob(true);
    setJobOutputText('');
    try {
      const job = await client.createCommandJob(selectedId, {
        command: command.trim(),
        cwd: cwd.trim() || undefined,
        elevated,
      });
      setActiveJob(job);
      const text = (job.output ?? []).map((o) => base64ToText(o.data)).join('');
      setJobOutputText(text);
      if (job.state === 'awaiting_approval') {
        pushToast({
          tone: 'warning',
          title: 'コマンドは承認待ちに入りました',
          detail: job.approval_id ? `approval_id: ${job.approval_id}` : undefined,
        });
      } else {
        pushToast({ tone: 'info', title: `ジョブを投入しました (${job.state})`, detail: job.job_id });
      }
    } catch (err) {
      handleError(err);
    } finally {
      setRunningJob(false);
    }
  };

  const handleRefreshJob = async () => {
    if (!client || !activeJob) return;
    try {
      const res = await client.getJob(activeJob.job_id, activeJob.next_after);
      setActiveJob(res);
      const appended = (res.output ?? []).map((o) => base64ToText(o.data)).join('');
      if (appended) setJobOutputText((prev) => prev + appended);
    } catch (err) {
      handleError(err);
    }
  };

  const handleCancelJob = async () => {
    if (!client || !activeJob) return;
    try {
      await client.cancelJob(activeJob.job_id);
      setActiveJob((prev) => (prev ? { ...prev, state: 'cancelled' } : null));
      pushToast({ tone: 'info', title: 'ジョブの中止を要求しました' });
    } catch (err) {
      handleError(err);
    }
  };

  const handleListDeviceFiles = async () => {
    if (!client || !selectedId) return;
    try {
      setDeviceFiles(await client.listDeviceFiles(selectedId, dirPath));
    } catch (err) {
      handleError(err);
    }
  };

  const handleOpenDeviceFile = async (entry: DeviceFileEntry) => {
    if (!client || !selectedId) return;
    if (entry.is_dir) {
      setDirPath(entry.path);
      try {
        setDeviceFiles(await client.listDeviceFiles(selectedId, entry.path));
      } catch (err) {
        handleError(err);
      }
      return;
    }
    try {
      const res = await client.readDeviceFile(selectedId, entry.path);
      setEditingPath(entry.path);
      setEditingContent(res.content);
      setEditingEtag(res.etag);
    } catch (err) {
      handleError(err);
    }
  };

  const handleSaveDeviceFile = async () => {
    if (!client || !selectedId || !editingPath) return;
    try {
      await client.writeDeviceFile(selectedId, editingPath, editingContent, editingEtag);
      pushToast({ tone: 'success', title: 'PC 上のファイルを保存しました', detail: editingPath });
    } catch (err) {
      handleError(err);
    }
  };

  const handleFilePush = async () => {
    if (!client || !selectedId || !pushPath.trim()) return;
    try {
      const job = await client.filePush(selectedId, pushPath.trim(), pushName.trim() || undefined);
      pushToast({ tone: 'success', title: `file_push ジョブを作成しました (${job.state})`, detail: job.job_id });
      const sf = await client.listSharedFiles(0);
      setSharedFiles(sf.items);
    } catch (err) {
      handleError(err);
    }
  };

  const handleFilePull = async () => {
    if (!client || !selectedId || !pullFileId || !pullPath.trim()) return;
    try {
      const job = await client.filePull(selectedId, pullFileId, pullPath.trim());
      pushToast({ tone: 'success', title: `file_pull ジョブを作成しました (${job.state})`, detail: job.job_id });
    } catch (err) {
      handleError(err);
    }
  };

  return (
    <div>
      <PageHeader
        title="PC・画面操作"
        description="Windows エージェントの表札管理、ウィンドウ一覧・原寸撮影・物理ピクセル入力、コマンド実行、直接ファイル転送を行います。"
        actions={
          <Button variant="secondary" onClick={() => void loadDevices()} disabled={loading}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            更新
          </Button>
        }
      />

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void loadDevices()} />
        </div>
      )}

      {loading ? (
        <div className="panel rounded-xl">
          <SkeletonRows rows={4} />
        </div>
      ) : devices.length === 0 ? (
        <div className="panel rounded-xl">
          <EmptyState
            title="エージェント PC がありません"
            description="主体・権限画面で device 主体を作成し、端末トークンを発行して Windows エージェントを接続してください。"
          />
        </div>
      ) : (
        <div className="space-y-6">
          {/* Device selector & sign panel */}
          <div className="panel rounded-xl p-5 space-y-3">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
              <div className="lg:col-span-4">
                <Field label="操作対象の PC" htmlFor="device-select">
                  <select
                    id="device-select"
                    value={selectedId}
                    onChange={(e) => setSelectedId(e.target.value)}
                    className={inputClass}
                  >
                    {devices.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.id})
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="lg:col-span-2">
                <Field label="表札" htmlFor="sign-state">
                  <select
                    id="sign-state"
                    value={signState}
                    onChange={(e) => setSignState(e.target.value as SignState)}
                    className={inputClass}
                  >
                    <option value="free">空き (free)</option>
                    <option value="in_use">使用中 (in_use)</option>
                    <option value="forbidden">禁止 (forbidden)</option>
                  </select>
                </Field>
              </div>

              <div className="lg:col-span-3">
                <Field label="理由" htmlFor="sign-reason">
                  <input
                    id="sign-reason"
                    type="text"
                    value={signReason}
                    onChange={(e) => setSignReason(e.target.value)}
                    placeholder="例: 作業中"
                    className={inputClass}
                  />
                </Field>
              </div>

              <div className="lg:col-span-1">
                <Field label="TTL秒" htmlFor="sign-ttl">
                  <input
                    id="sign-ttl"
                    type="text"
                    inputMode="numeric"
                    value={signTtl}
                    onChange={(e) => setSignTtl(e.target.value)}
                    placeholder="任意"
                    className={`${inputClass} font-mono`}
                  />
                </Field>
              </div>

              <div className="lg:col-span-2">
                <Button variant="secondary" className="w-full" onClick={() => void handleSaveSign()} disabled={savingSign}>
                  {savingSign ? '保存中...' : '表札を更新'}
                </Button>
              </div>
            </div>
            {selectedDevice && (
              <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {selectedDevice.online !== false ? 'オンライン' : 'オフライン'}
                {typeof selectedDevice.cpu === 'number' ? ` · CPU ${selectedDevice.cpu}%` : ''}
                {selectedDevice.mem_used && selectedDevice.mem_total
                  ? ` · RAM ${formatBytes(selectedDevice.mem_used)} / ${formatBytes(selectedDevice.mem_total)}`
                  : ''}
                {selectedDevice.version ? ` · v${selectedDevice.version}` : ''}
              </p>
            )}
          </div>

          <SegmentedTabs
            ariaLabel="PC 操作モード"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'screen', label: '画面・ウィンドウ操作' },
              { value: 'command', label: 'コマンド実行' },
              { value: 'files', label: 'PCファイル・直接転送' },
            ]}
          />

          {tab === 'screen' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <section className="lg:col-span-4 panel rounded-xl overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold">ウィンドウ一覧</h2>
                  <Button size="sm" variant="secondary" onClick={() => void handleLoadWindows()} disabled={busyScreen}>
                    <Monitor className="w-3.5 h-3.5" />
                    取得
                  </Button>
                </div>
                {windows.length === 0 ? (
                  <EmptyState
                    title="未取得"
                    description="「取得」ボタンを押すと対象 PC のウィンドウ一覧を表示します。"
                  />
                ) : (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {windows.map((w) => {
                      const active = w.window_id === selectedWindowId;
                      return (
                        <li key={w.window_id}>
                          <button
                            type="button"
                            onClick={() => setSelectedWindowId(w.window_id)}
                            className={`w-full text-left px-4 py-3 transition-colors ${
                              active
                                ? 'bg-slate-100 dark:bg-slate-800'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              {w.title}
                            </p>
                            <p className="mt-0.5 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                              {w.process || w.window_id} · {w.width ?? 0}×{w.height ?? 0}
                              {w.minimized ? ' · 最小化' : ''}
                              {w.elevated ? ' · 管理者' : ''}
                            </p>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="lg:col-span-8 panel rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!selectedWindowId || busyScreen}
                      onClick={() => void handleCapture()}
                    >
                      <Camera className="w-3.5 h-3.5" />
                      原寸撮影
                    </Button>
                    <select
                      aria-label="クリック種別"
                      value={clickButton}
                      onChange={(e) => setClickButton(e.target.value as typeof clickButton)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px] shrink-0"
                    >
                      <option value="left">左クリック</option>
                      <option value="double">ダブルクリック</option>
                      <option value="right">右クリック</option>
                      <option value="middle">中クリック</option>
                    </select>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {(['focus', 'minimize', 'maximize', 'restore', 'close'] as const).map((act) => (
                      <Button
                        key={act}
                        size="sm"
                        variant="secondary"
                        disabled={!selectedWindowId}
                        onClick={() => void handleWindowAction(act)}
                      >
                        {act === 'focus'
                          ? '前面化'
                          : act === 'minimize'
                            ? '最小化'
                            : act === 'maximize'
                              ? '最大化'
                              : act === 'restore'
                                ? '元に戻す'
                                : '閉じる'}
                      </Button>
                    ))}
                  </div>
                </div>

                {capture ? (
                  <div className="space-y-2">
                    <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950">
                      <img
                        src={capture.image_url}
                        alt={`ウィンドウ ${capture.window_id} のスクリーンショット`}
                        onClick={(e) => void handleImageClick(e)}
                        className="w-full h-auto cursor-crosshair block"
                        referrerPolicy="no-referrer"
                      />
                    </div>
                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      capture_id: {capture.capture_id} · {capture.width}×{capture.height} px
                      {capture.dpi ? ` · ${capture.dpi} DPI` : ''}
                      {lastClickCoord ? ` · 直前クリック (${lastClickCoord.x}, ${lastClickCoord.y})` : ''}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 py-16 text-center text-sm text-slate-500 dark:text-slate-400">
                    左のウィンドウ一覧から対象を選び、「原寸撮影」を実行してください。
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="sm:col-span-6 flex gap-2">
                    <input
                      type="text"
                      aria-label="入力テキスト"
                      value={inputText}
                      onChange={(e) => setInputText(e.target.value)}
                      placeholder="ウィンドウへ送信する文字列"
                      className={inputClass}
                    />
                    <Button variant="secondary" disabled={!selectedWindowId || !inputText} onClick={() => void handleSendText()}>
                      文字送信
                    </Button>
                  </div>
                  <div className="sm:col-span-6 flex gap-2">
                    <input
                      type="text"
                      aria-label="送信キー"
                      value={inputKey}
                      onChange={(e) => setInputKey(e.target.value)}
                      placeholder="例: Ctrl+C, Return"
                      className={`${inputClass} font-mono`}
                    />
                    <Button variant="secondary" disabled={!selectedWindowId || !inputKey} onClick={() => void handleSendKey()}>
                      キー送信
                    </Button>
                  </div>
                </div>
              </section>
            </div>
          )}

          {tab === 'command' && (
            <div className="panel rounded-xl p-6 space-y-5">
              <form onSubmit={(e) => void handleRunCommand(e)} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                  <div className="md:col-span-8">
                    <Field label="実行コマンド" htmlFor="cmd-input">
                      <input
                        id="cmd-input"
                        type="text"
                        value={command}
                        onChange={(e) => setCommand(e.target.value)}
                        placeholder="例: git status"
                        className={`${inputClass} font-mono`}
                        required
                      />
                    </Field>
                  </div>
                  <div className="md:col-span-4">
                    <Field label="作業ディレクトリ（任意）" htmlFor="cmd-cwd">
                      <input
                        id="cmd-cwd"
                        type="text"
                        value={cwd}
                        onChange={(e) => setCwd(e.target.value)}
                        placeholder="C:\workspace"
                        className={`${inputClass} font-mono`}
                      />
                    </Field>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={elevated}
                      onChange={(e) => setElevated(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-600"
                    />
                    <span>管理者権限で実行（elevated / cmd.admin 承認必須）</span>
                  </label>
                  <Button type="submit" variant="primary" disabled={runningJob || !command.trim()}>
                    <Play className="w-4 h-4" />
                    {runningJob ? '送信中...' : 'コマンドを実行'}
                  </Button>
                </div>
              </form>

              {activeJob && (
                <div className="border-t border-slate-200 dark:border-slate-800 pt-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-mono">
                      <span>{activeJob.job_id}</span>
                      <span aria-hidden="true">·</span>
                      <StatusText
                        tone={
                          activeJob.state === 'succeeded'
                            ? 'ok'
                            : activeJob.state === 'failed' || activeJob.state === 'cancelled'
                              ? 'error'
                              : 'warn'
                        }
                      >
                        {activeJob.state}
                      </StatusText>
                      {activeJob.exit_code !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>exit {activeJob.exit_code}</span>
                        </>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="secondary" onClick={() => void handleRefreshJob()}>
                        <RefreshCw className="w-3.5 h-3.5" />
                        出力更新
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => void handleCancelJob()}>
                        <Square className="w-3.5 h-3.5" />
                        中止
                      </Button>
                    </div>
                  </div>
                  <pre className="rounded-lg bg-slate-950 text-slate-100 p-4 text-xs font-mono overflow-x-auto whitespace-pre-wrap min-h-[140px]">
                    {jobOutputText || '（出力待機中）'}
                  </pre>
                </div>
              )}
            </div>
          )}

          {tab === 'files' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <section className="lg:col-span-5 panel rounded-xl overflow-hidden">
                  <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex gap-2">
                    <input
                      type="text"
                      aria-label="PC ディレクトリパス"
                      value={dirPath}
                      onChange={(e) => setDirPath(e.target.value)}
                      className={`${inputClass} font-mono text-xs`}
                    />
                    <Button variant="secondary" onClick={() => void handleListDeviceFiles()}>
                      <FolderOpen className="w-4 h-4" />
                      表示
                    </Button>
                  </div>
                  {deviceFiles.length === 0 ? (
                    <EmptyState
                      title="一覧未取得"
                      description="パスを入力して「表示」をクリックしてください。"
                    />
                  ) : (
                    <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                      {deviceFiles.map((f) => (
                        <li key={f.path}>
                          <button
                            type="button"
                            onClick={() => void handleOpenDeviceFile(f)}
                            className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          >
                            <span className="text-sm font-mono truncate">
                              {f.is_dir ? `${f.name}/` : f.name}
                            </span>
                            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                              {f.is_dir ? 'DIR' : formatBytes(f.size)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="lg:col-span-7 panel rounded-xl p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold">ファイル編集（If-Match 排他制御）</h2>
                    <Button size="sm" variant="primary" disabled={!editingPath} onClick={() => void handleSaveDeviceFile()}>
                      上書き保存
                    </Button>
                  </div>
                  <input
                    type="text"
                    aria-label="編集対象パス"
                    value={editingPath}
                    onChange={(e) => setEditingPath(e.target.value)}
                    placeholder="/workspace/README.md"
                    className={`${inputClass} font-mono text-xs`}
                  />
                  <textarea
                    aria-label="ファイル内容"
                    rows={10}
                    value={editingContent}
                    onChange={(e) => setEditingContent(e.target.value)}
                    className={`${textareaClass} font-mono text-xs`}
                    placeholder="左の一覧からファイルを開くか、パスを指定してください。"
                  />
                </section>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <section className="panel rounded-xl p-5 space-y-3">
                  <h2 className="text-sm font-semibold">PC → 共有ファイル 直接転送（file_push）</h2>
                  <Field label="PC 上のファイルパス" htmlFor="push-path">
                    <input
                      id="push-path"
                      type="text"
                      value={pushPath}
                      onChange={(e) => setPushPath(e.target.value)}
                      className={`${inputClass} font-mono text-xs`}
                    />
                  </Field>
                  <Field label="共有ファイル名（任意）" htmlFor="push-name">
                    <input
                      id="push-name"
                      type="text"
                      value={pushName}
                      onChange={(e) => setPushName(e.target.value)}
                      placeholder="省略時は元のファイル名"
                      className={inputClass}
                    />
                  </Field>
                  <Button variant="secondary" onClick={() => void handleFilePush()}>
                    共有ファイルへ送信
                  </Button>
                </section>

                <section className="panel rounded-xl p-5 space-y-3">
                  <h2 className="text-sm font-semibold">共有ファイル → PC 直接保存（file_pull）</h2>
                  <Field label="共有ファイル" htmlFor="pull-file">
                    <select
                      id="pull-file"
                      value={pullFileId}
                      onChange={(e) => setPullFileId(e.target.value)}
                      className={inputClass}
                    >
                      <option value="">選択してください...</option>
                      {sharedFiles.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name} ({formatBytes(f.size)})
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="PC 上の保存先パス" htmlFor="pull-path">
                    <input
                      id="pull-path"
                      type="text"
                      value={pullPath}
                      onChange={(e) => setPullPath(e.target.value)}
                      className={`${inputClass} font-mono text-xs`}
                    />
                  </Field>
                  <Button variant="secondary" disabled={!pullFileId} onClick={() => void handleFilePull()}>
                    PC へ保存ジョブを作成
                  </Button>
                </section>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
