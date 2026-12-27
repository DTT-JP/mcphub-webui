import { useEffect, useMemo, useState } from 'react';
import { ArrowUp, Camera, FolderOpen, Monitor, Play, RefreshCw, ShieldAlert, Square } from 'lucide-react';
import { useHub } from '../context/HubContext';
import { base64ToText } from '../lib/crypto';
import {
  buildWindowTextInputPayload,
  clientPixelToWindowPixel,
  formatBytes,
  formatDateTime,
  isScreenTarget,
  isValidWindowsPath,
  normalizeSha256IfMatch,
  parentWindowsPath,
  validateWindowTextInput,
} from '../lib/rules';
import {
  ALL_PERMISSIONS,
  type AdminJobItem,
  type AdminSignItem,
  type DeviceFileEntry,
  type DeviceInfo,
  type DeviceSign,
  type DeviceTransferItem,
  type JobStatus,
  type ScreenshotResult,
  type SharedFileItem,
  type SignState,
  type WindowInfo,
  type WindowInputMode,
} from '../types/mcphub';
import { EntityName } from '../components/EntityName';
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

type DeviceTab = 'screen' | 'command' | 'files' | 'admin';

function parseKeysInput(raw: string): string[] {
  return raw
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean);
}

export function DevicesView() {
  const {
    client,
    route,
    navigate,
    allPrincipals,
    refreshDirectory,
    grantOwnerPermissions,
    pushToast,
    handleError,
  } = useHub();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [tab, setTab] = useState<DeviceTab>('screen');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [granting, setGranting] = useState(false);

  // Sign form & fetched live sign
  const [currentSign, setCurrentSign] = useState<DeviceSign | null>(null);
  const [signState, setSignState] = useState<SignState>('free');
  const [signReason, setSignReason] = useState('');
  const [signTtl, setSignTtl] = useState('');
  const [savingSign, setSavingSign] = useState(false);

  // Windows & screen capture (v0.1.5 supports screen, screen:all, monitor:N and paste/type_keys input)
  const [windows, setWindows] = useState<WindowInfo[]>([]);
  const [selectedWindowId, setSelectedWindowId] = useState('screen');
  const [capture, setCapture] = useState<ScreenshotResult | null>(null);
  const [inputText, setInputText] = useState('');
  const [inputMode, setInputMode] = useState<WindowInputMode>('text');
  const [restoreClipboard, setRestoreClipboard] = useState(true);
  const [typeDelayMs, setTypeDelayMs] = useState('15');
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

  // Device files & direct transfers (Windows paths required by v0.1.5 devicePath)
  const [dirPath, setDirPath] = useState('C:/');
  const [deviceFiles, setDeviceFiles] = useState<DeviceFileEntry[]>([]);
  const [editingPath, setEditingPath] = useState('');
  const [editingContent, setEditingContent] = useState('');
  const [editingSha256, setEditingSha256] = useState<string | undefined>(undefined);
  const [pushPath, setPushPath] = useState('C:/workspace/README.md');
  const [pushName, setPushName] = useState('');
  const [pullFileId, setPullFileId] = useState('');
  const [pullPath, setPullPath] = useState('C:/workspace/downloaded.bin');
  const [sharedFiles, setSharedFiles] = useState<SharedFileItem[]>([]);

  // Admin jobs, signs & transfers (v0.1.6)
  const [adminJobs, setAdminJobs] = useState<AdminJobItem[]>([]);
  const [adminSigns, setAdminSigns] = useState<AdminSignItem[]>([]);
  const [transfers, setTransfers] = useState<DeviceTransferItem[]>([]);
  const [loadingAdminTab, setLoadingAdminTab] = useState(false);

  const loadAdminOverview = async (devId = selectedId) => {
    if (!client) return;
    setLoadingAdminTab(true);
    try {
      const [jobs, signs, tr] = await Promise.all([
        client.listAdminJobs().catch(() => [] as AdminJobItem[]),
        client.listAdminSigns().catch(() => [] as AdminSignItem[]),
        devId ? client.getDeviceTransfers(devId).catch(() => [] as DeviceTransferItem[]) : Promise.resolve([]),
      ]);
      setAdminJobs(jobs);
      setAdminSigns(signs);
      setTransfers(tr);
    } finally {
      setLoadingAdminTab(false);
    }
  };

  useEffect(() => {
    if (tab === 'admin') {
      void loadAdminOverview(selectedId);
    }
  }, [tab, selectedId, client]);

  const handleAdminCancelJob = async (jobId: string) => {
    if (!client) return;
    try {
      await client.adminCancelJob(jobId);
      pushToast({ tone: 'info', title: 'ジョブを強制停止しました', detail: jobId });
      await loadAdminOverview(selectedId);
    } catch (err) {
      handleError(err);
    }
  };

  const handleAdminDeleteSign = async (deviceId: string) => {
    if (!client) return;
    try {
      await client.adminDeleteSign(deviceId);
      pushToast({ tone: 'info', title: '表札を解除しました' });
      await loadAdminOverview(selectedId);
      await loadDevices();
    } catch (err) {
      handleError(err);
    }
  };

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
      await refreshDirectory();
      if (list.length > 0) {
        const requestedDevice = new URLSearchParams(route.search).get('device');
        setSelectedId((prev) => {
          if (requestedDevice && list.some((d) => d.id === requestedDevice)) return requestedDevice;
          return list.some((d) => d.id === prev) ? prev : list[0].id;
        });
      } else {
        setSelectedId('');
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

  useEffect(() => {
    const requestedDevice = new URLSearchParams(route.search).get('device');
    if (requestedDevice && devices.some((d) => d.id === requestedDevice)) {
      setSelectedId(requestedDevice);
    }
  }, [route.search, devices]);

  const selectedDevice = devices.find((d) => d.id === selectedId);
  const isScreenCaptureTarget = isScreenTarget(selectedWindowId);

  const hiddenDevices = useMemo(() => {
    const visibleIds = new Set(devices.map((d) => d.id));
    return allPrincipals.filter((p) => p.kind === 'device' && !visibleIds.has(p.id));
  }, [allPrincipals, devices]);

  const screenTargets = useMemo(() => {
    const monitorSet = new Set<number>([0, 1]);
    for (const w of windows) {
      if (typeof w.monitor === 'number' && Number.isInteger(w.monitor) && w.monitor >= 0) {
        monitorSet.add(w.monitor);
      }
    }
    const sortedMonitors = Array.from(monitorSet).sort((a, b) => a - b);
    return [
      { id: 'screen', label: '主モニタ全体', meta: 'screen · 閲覧専用' },
      { id: 'screen:all', label: '全モニタ（仮想デスクトップ）', meta: 'screen:all · 閲覧専用' },
      ...sortedMonitors.map((idx) => ({
        id: `monitor:${idx}`,
        label: `モニタ ${idx}`,
        meta: `monitor:${idx} · 閲覧専用`,
      })),
    ];
  }, [windows]);

  // Fetch real sign from GET /api/v1/devices/{id}/sign whenever selected device changes
  useEffect(() => {
    if (!client || !selectedId) {
      setCurrentSign(null);
      return;
    }
    let cancelled = false;
    setCapture(null);
    setWindows([]);
    setSelectedWindowId('screen');
    setLastClickCoord(null);
    void client
      .getSign(selectedId)
      .then((sign) => {
        if (cancelled) return;
        setCurrentSign(sign);
        setSignState(sign.state);
        setSignReason(sign.reason ?? '');
      })
      .catch(() => {
        if (cancelled) return;
        const fallback = selectedDevice?.sign ?? null;
        setCurrentSign(fallback);
        setSignState(fallback?.state ?? 'free');
        setSignReason(fallback?.reason ?? '');
      });
    return () => {
      cancelled = true;
    };
  }, [client, selectedId]);

  const handleGrantDevices = async (perms: readonly (typeof ALL_PERMISSIONS)[number][]) => {
    setGranting(true);
    try {
      const ok = await grantOwnerPermissions(perms);
      if (ok) await loadDevices();
    } finally {
      setGranting(false);
    }
  };

  const handleSaveSign = async () => {
    if (!client || !selectedId) return;
    setSavingSign(true);
    try {
      const ttl = signTtl.trim() ? Number(signTtl.trim()) : undefined;
      const updated = await client.putSign(selectedId, {
        state: signState,
        reason: signReason.trim() || undefined,
        ttl_sec: ttl && Number.isFinite(ttl) && ttl > 0 ? ttl : undefined,
      });
      setCurrentSign(updated);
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
      if (res.windows.length > 0 && !isScreenTarget(selectedWindowId)) {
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
      pushToast({
        tone: 'success',
        title: isScreenTarget(selectedWindowId)
          ? '画面全体を撮影しました（閲覧専用）'
          : 'スクリーンショットを撮影しました',
        detail: `${res.width}×${res.height} · ${res.capture_id}`,
      });
    } catch (err) {
      handleError(err);
    } finally {
      setBusyScreen(false);
    }
  };

  const handleImageClick = async (e: React.MouseEvent<HTMLImageElement>) => {
    if (!client || !selectedId || !selectedWindowId || !capture) return;
    if (isScreenTarget(capture.window_id) || isScreenTarget(selectedWindowId)) {
      pushToast({
        tone: 'info',
        title: '画面全体の撮影は閲覧専用です',
        detail: 'クリック操作する場合は左のウィンドウ一覧から対象ウィンドウを選んで撮影してください。',
      });
      return;
    }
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
        at: { x: mapped.x, y: mapped.y },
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
    if (!client || !selectedId || !selectedWindowId || !inputText || isScreenCaptureTarget) return;
    if (!capture?.capture_id || capture.window_id !== selectedWindowId) {
      pushToast({
        tone: 'warning',
        title: '先に対象ウィンドウを撮影してください',
        detail: 'mcphub v0.1.5 の入力操作には有効な capture_id が必要です。',
      });
      return;
    }
    const parsedDelay = typeDelayMs.trim() ? Number(typeDelayMs.trim()) : 15;
    const check = validateWindowTextInput(inputMode, inputText, parsedDelay);
    if (!check.ok) {
      pushToast({ tone: 'warning', title: '入力内容を確認してください', detail: check.error });
      return;
    }
    try {
      const payload = buildWindowTextInputPayload({
        captureId: capture.capture_id,
        mode: inputMode,
        text: inputText,
        delayMs: check.delayMs,
        restoreClipboard,
      });
      await client.sendWindowInput(selectedId, selectedWindowId, payload);
      setInputText('');
      pushToast({
        tone: 'success',
        title:
          inputMode === 'paste'
            ? '貼り付け入力 (paste) を送信しました'
            : inputMode === 'type_keys'
              ? `1文字ずつ入力 (type_keys, ${check.delayMs}ms) を送信しました`
              : '文字入力を送信しました',
      });
    } catch (err) {
      handleError(err);
    }
  };

  const handleSendKey = async () => {
    if (!client || !selectedId || !selectedWindowId || !inputKey || isScreenCaptureTarget) return;
    if (!capture?.capture_id || capture.window_id !== selectedWindowId) {
      pushToast({
        tone: 'warning',
        title: '先に対象ウィンドウを撮影してください',
        detail: 'mcphub v0.1.5 のキー送信には有効な capture_id が必要です。',
      });
      return;
    }
    const keys = parseKeysInput(inputKey);
    if (keys.length === 0) return;
    try {
      await client.sendWindowInput(selectedId, selectedWindowId, {
        capture_id: capture.capture_id,
        action: 'keys',
        keys,
      });
      pushToast({ tone: 'success', title: `キー送信: ${keys.join(' + ')}` });
    } catch (err) {
      handleError(err);
    }
  };

  const handleWindowAction = async (action: 'focus' | 'minimize' | 'maximize' | 'restore' | 'close') => {
    if (!client || !selectedId || !selectedWindowId || isScreenCaptureTarget) return;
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

  const handleListDeviceFiles = async (targetPath = dirPath) => {
    if (!client || !selectedId) return;
    if (!isValidWindowsPath(targetPath)) {
      pushToast({
        tone: 'warning',
        title: 'Windows 形式でパスを指定してください',
        detail: 'mcphub v0.1.5 では C:/ のようなドライブ文字付き絶対パスが必要です。',
      });
      return;
    }
    try {
      setDirPath(targetPath);
      setDeviceFiles(await client.listDeviceFiles(selectedId, targetPath));
    } catch (err) {
      handleError(err);
    }
  };

  const handleOpenDeviceFile = async (entry: DeviceFileEntry) => {
    if (!client || !selectedId) return;
    if (entry.is_dir) {
      await handleListDeviceFiles(entry.path);
      return;
    }
    try {
      const res = await client.readDeviceFile(selectedId, entry.path);
      setEditingPath(entry.path);
      setEditingContent(res.content);
      setEditingSha256(res.sha256 ?? res.etag);
    } catch (err) {
      handleError(err);
    }
  };

  const handleSaveDeviceFile = async () => {
    if (!client || !selectedId || !editingPath) return;
    if (!isValidWindowsPath(editingPath)) {
      pushToast({
        tone: 'warning',
        title: 'Windows 形式でパスを指定してください',
        detail: '例: C:/workspace/note.txt',
      });
      return;
    }
    try {
      const ifMatch = normalizeSha256IfMatch(editingSha256);
      await client.writeDeviceFile(selectedId, editingPath, editingContent, ifMatch);
      pushToast({
        tone: 'success',
        title: ifMatch ? 'ファイルを上書き保存しました' : 'ファイルを新規作成しました',
        detail: editingPath,
      });
      const reread = await client.readDeviceFile(selectedId, editingPath).catch(() => null);
      if (reread) setEditingSha256(reread.sha256 ?? reread.etag);
    } catch (err) {
      handleError(err);
    }
  };

  const handleFilePush = async () => {
    if (!client || !selectedId || !pushPath.trim()) return;
    try {
      const job = await client.filePush(selectedId, pushPath.trim(), pushName.trim() || undefined);
      pushToast({ tone: 'success', title: `file_push ジョブを作成しました (${job.state})`, detail: job.job_id });
      const sf = await client.listSharedFiles(0).catch(() => null);
      if (sf) setSharedFiles(sf.items);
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

  const signWarning = currentSign?.warning || selectedDevice?.warning;

  return (
    <div>
      <PageHeader
        title="PC・画面操作"
        description="PC の表札管理、画面全体・ウィンドウ撮影、入力（text / paste / type_keys）、コマンド実行、直接ファイル転送をここに集約しています。"
        actions={
          <>
            <Button variant="secondary" onClick={() => navigate('/principals')}>
              主体・権限で管理
            </Button>
            <Button variant="secondary" onClick={() => void loadDevices()} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              更新
            </Button>
          </>
        }
      />

      {hiddenDevices.length > 0 && (
        <div className="mb-6 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <ShieldAlert className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-amber-950 dark:text-amber-100">
                登録済みの PC が {hiddenDevices.length} 台ありますが、権限不足で非表示になっています
              </p>
              <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                mcphub v0.1.5 ではオーナー（admin）にも device.view の初期権限がありません。対象:{' '}
                {hiddenDevices.map((d, idx) => (
                  <span key={d.id}>
                    {idx > 0 ? '、' : ''}
                    <EntityName id={d.id} fallback={d.name} />
                  </span>
                ))}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Button
              size="sm"
              variant="secondary"
              disabled={granting}
              onClick={() => void handleGrantDevices(['device.view'])}
            >
              device.view のみ付与
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={granting}
              onClick={() => void handleGrantDevices(ALL_PERMISSIONS)}
            >
              {granting ? '付与中...' : '全権限を付与'}
            </Button>
          </div>
        </div>
      )}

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
            title={hiddenDevices.length > 0 ? '表示できる PC がありません（権限未付与）' : 'エージェント PC がありません'}
            description={
              hiddenDevices.length > 0
                ? '上の「device.view のみ付与」または「全権限を付与」を押すと、登録済みの PC が表示されます。'
                : '主体・権限画面で device 主体を作成し、端末トークンを発行して Windows エージェントを接続してください。'
            }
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
                        {d.name}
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
              <p className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  PC: <EntityName id={selectedDevice.id} fallback={selectedDevice.name} />
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {typeof selectedDevice.online === 'boolean'
                    ? selectedDevice.online
                      ? 'オンライン'
                      : 'オフライン'
                    : '接続状態は操作時に確認'}
                </span>
                {selectedDevice.disabled && (
                  <>
                    <span aria-hidden="true">·</span>
                    <StatusText tone="error">主体無効化中</StatusText>
                  </>
                )}
                {typeof selectedDevice.cpu === 'number' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">CPU {selectedDevice.cpu}%</span>
                  </>
                )}
                {selectedDevice.mem_used && selectedDevice.mem_total && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      RAM {formatBytes(selectedDevice.mem_used)} / {formatBytes(selectedDevice.mem_total)}
                    </span>
                  </>
                )}
                {selectedDevice.version && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">v{selectedDevice.version}</span>
                  </>
                )}
                {currentSign?.set_by && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      表札設定者: <EntityName id={currentSign.set_by} />
                    </span>
                  </>
                )}
              </p>
            )}

            {signWarning && (
              <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                {signWarning}
              </div>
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
              { value: 'admin', label: 'ジョブ・表札・転送' },
            ]}
          />

          {tab === 'screen' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <section className="lg:col-span-4 space-y-4">
                <div className="panel rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                    <h2 className="text-sm font-semibold">画面全体</h2>
                  </div>
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {screenTargets.map((target) => {
                      const active = target.id === selectedWindowId;
                      return (
                        <li key={target.id}>
                          <button
                            type="button"
                            onClick={() => setSelectedWindowId(target.id)}
                            className={`w-full text-left px-4 py-2.5 transition-colors ${
                              active
                                ? 'bg-slate-100 dark:bg-slate-800'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                            }`}
                          >
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                              {target.label}
                            </p>
                            <p className="mt-0.5 text-xs font-mono text-slate-500 dark:text-slate-400">
                              {target.meta}
                            </p>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <div className="panel rounded-xl overflow-hidden">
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
                        const width = w.rect?.width ?? w.width ?? 0;
                        const height = w.rect?.height ?? w.height ?? 0;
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
                                {w.process || w.window_id} · {width}×{height}
                                {w.monitor !== undefined ? ` · monitor:${w.monitor}` : ''}
                                {w.minimized ? ' · 最小化' : ''}
                                {w.elevated ? ' · 管理者' : ''}
                              </p>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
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
                      disabled={isScreenCaptureTarget}
                      onChange={(e) => setClickButton(e.target.value as typeof clickButton)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px] shrink-0 disabled:opacity-50"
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
                        disabled={!selectedWindowId || isScreenCaptureTarget}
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

                {isScreenCaptureTarget && (
                  <p className="text-xs text-slate-600 dark:text-slate-400 rounded-lg bg-slate-100 dark:bg-slate-800/70 px-3 py-2">
                    画面全体の撮影（{selectedWindowId}）は閲覧専用です。クリック・文字入力・ウィンドウ操作を行う場合は、左のウィンドウ一覧から対象ウィンドウを選択してください。
                  </p>
                )}

                {capture ? (
                  <div className="space-y-2">
                    <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950">
                      <img
                        src={capture.image_url}
                        alt={`撮影対象 ${capture.window_id} のスクリーンショット`}
                        onClick={(e) => void handleImageClick(e)}
                        className={`w-full h-auto block ${
                          isScreenTarget(capture.window_id) ? 'cursor-default' : 'cursor-crosshair'
                        }`}
                        referrerPolicy="no-referrer"
                      />
                    </div>
                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      target: {capture.window_id} · capture_id: {capture.capture_id} · {capture.width}×{capture.height} px
                      {capture.dpi ? ` · ${capture.dpi} DPI` : ''}
                      {lastClickCoord ? ` · 直前クリック (${lastClickCoord.x}, ${lastClickCoord.y})` : ''}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 py-16 text-center text-sm text-slate-500 dark:text-slate-400">
                    左の「画面全体」または「ウィンドウ一覧」から対象を選び、「原寸撮影」を実行してください。
                  </div>
                )}

                <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-3">
                    <select
                      aria-label="文字入力方式"
                      value={inputMode}
                      disabled={isScreenCaptureTarget}
                      onChange={(e) => setInputMode(e.target.value as WindowInputMode)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px] shrink-0 disabled:opacity-50"
                    >
                      <option value="text">通常文字 (text)</option>
                      <option value="paste">貼付 Ctrl+V (paste)</option>
                      <option value="type_keys">1文字ずつ (type_keys)</option>
                    </select>
                    {inputMode === 'paste' && (
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                        <input
                          type="checkbox"
                          checked={restoreClipboard}
                          disabled={isScreenCaptureTarget}
                          onChange={(e) => setRestoreClipboard(e.target.checked)}
                          className="rounded border-slate-300 dark:border-slate-600"
                        />
                        <span>貼付後にクリップボードを復元</span>
                      </label>
                    )}
                    {inputMode === 'type_keys' && (
                      <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                        <span>文字間隔</span>
                        <input
                          type="number"
                          aria-label="文字間隔(ms)"
                          min={0}
                          max={200}
                          value={typeDelayMs}
                          disabled={isScreenCaptureTarget}
                          onChange={(e) => setTypeDelayMs(e.target.value)}
                          className="w-16 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono tabular-nums text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                        />
                        <span>ms（ASCII のみ）</span>
                      </label>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                    <div className="sm:col-span-6 flex gap-2">
                      <input
                        type="text"
                        aria-label="入力テキスト"
                        value={inputText}
                        disabled={isScreenCaptureTarget}
                        onChange={(e) => setInputText(e.target.value)}
                        placeholder={
                          inputMode === 'paste'
                            ? '貼り付ける文字列（IME/Electron向け）'
                            : inputMode === 'type_keys'
                              ? 'ASCII 文字列（例: hello world）'
                              : 'ウィンドウへ送信する文字列'
                        }
                        className={inputClass}
                      />
                      <Button
                        variant="secondary"
                        disabled={!selectedWindowId || !inputText || isScreenCaptureTarget}
                        onClick={() => void handleSendText()}
                      >
                        {inputMode === 'paste' ? '貼付送信' : inputMode === 'type_keys' ? '打鍵送信' : '文字送信'}
                      </Button>
                    </div>
                    <div className="sm:col-span-6 flex gap-2">
                      <input
                        type="text"
                        aria-label="送信キー"
                        value={inputKey}
                        disabled={isScreenCaptureTarget}
                        onChange={(e) => setInputKey(e.target.value)}
                        placeholder="例: Ctrl+C, Return"
                        className={`${inputClass} font-mono`}
                      />
                      <Button
                        variant="secondary"
                        disabled={!selectedWindowId || !inputKey || isScreenCaptureTarget}
                        onClick={() => void handleSendKey()}
                      >
                        キー送信
                      </Button>
                    </div>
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
                        placeholder="C:/workspace"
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
                    <span>管理者権限で実行（elevated / AIは cmd.admin 承認必須）</span>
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
                    <Button
                      variant="secondary"
                      aria-label="親フォルダへ移動"
                      onClick={() => void handleListDeviceFiles(parentWindowsPath(dirPath))}
                    >
                      <ArrowUp className="w-4 h-4" />
                    </Button>
                    <input
                      type="text"
                      aria-label="PC ディレクトリパス"
                      value={dirPath}
                      onChange={(e) => setDirPath(e.target.value)}
                      placeholder="C:/"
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
                      description="Windows 絶対パス（例: C:/ や C:/Users）を入力して「表示」をクリックしてください。"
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
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold">ファイル編集（If-Match SHA-256 排他制御）</h2>
                      <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                        {editingSha256
                          ? `上書きモード · SHA-256: ${editingSha256.slice(0, 12)}…`
                          : '新規作成モード（If-Match 空）'}
                      </p>
                    </div>
                    <Button size="sm" variant="primary" disabled={!editingPath} onClick={() => void handleSaveDeviceFile()}>
                      {editingSha256 ? '上書き保存' : '新規作成'}
                    </Button>
                  </div>
                  <input
                    type="text"
                    aria-label="編集対象パス"
                    value={editingPath}
                    onChange={(e) => {
                      setEditingPath(e.target.value);
                      setEditingSha256(undefined);
                    }}
                    placeholder="C:/workspace/README.md"
                    className={`${inputClass} font-mono text-xs`}
                  />
                  <textarea
                    aria-label="ファイル内容"
                    rows={10}
                    value={editingContent}
                    onChange={(e) => setEditingContent(e.target.value)}
                    className={`${textareaClass} font-mono text-xs`}
                    placeholder="左の一覧からファイルを開くか、Windows パスを指定してください。"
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
                      placeholder="C:/workspace/report.pdf"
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
                      placeholder="C:/workspace/downloaded.bin"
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

          {tab === 'admin' && (
            <div className="space-y-6">
              <div className="flex justify-end">
                <Button size="sm" variant="secondary" disabled={loadingAdminTab} onClick={() => void loadAdminOverview(selectedId)}>
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAdminTab ? 'animate-spin' : ''}`} />
                  最新状態を取得
                </Button>
              </div>

              <section className="panel rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold">全 PC ジョブ一覧</h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500">{adminJobs.length} 件</span>
                </div>
                {loadingAdminTab ? (
                  <SkeletonRows rows={3} />
                ) : adminJobs.length === 0 ? (
                  <EmptyState title="ジョブ履歴はありません" description="mcphub v0.1.6 の全 PC 横断ジョブがここに表示されます。" />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                          <th className="px-5 py-2.5 font-medium">ジョブID / 種別</th>
                          <th className="px-4 py-2.5 font-medium">PC</th>
                          <th className="px-4 py-2.5 font-medium">依頼元</th>
                          <th className="px-4 py-2.5 font-medium">状態</th>
                          <th className="px-4 py-2.5 font-medium">更新日時</th>
                          <th className="px-5 py-2.5 font-medium text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {adminJobs.map((j) => (
                          <tr key={j.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-5 py-2.5">
                              <div className="font-mono text-slate-900 dark:text-slate-100">{j.id}</div>
                              <div className="text-slate-500">{j.kind}</div>
                            </td>
                            <td className="px-4 py-2.5"><EntityName id={j.device_id} /></td>
                            <td className="px-4 py-2.5"><EntityName id={j.requester_id} /></td>
                            <td className="px-4 py-2.5">
                              <StatusText tone={j.state === 'succeeded' ? 'ok' : j.state === 'failed' || j.state === 'cancelled' ? 'error' : 'warn'}>
                                {j.state}
                              </StatusText>
                            </td>
                            <td className="px-4 py-2.5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                              {formatDateTime(j.updated_at)}
                            </td>
                            <td className="px-5 py-2.5 text-right">
                              {['queued', 'running', 'awaiting_approval'].includes(j.state) && (
                                <Button size="sm" variant="secondary" onClick={() => void handleAdminCancelJob(j.id)}>
                                  強制停止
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

              <section className="panel rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold">全 PC 表札一覧</h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500">{adminSigns.length} 件</span>
                </div>
                {loadingAdminTab ? (
                  <SkeletonRows rows={2} />
                ) : adminSigns.length === 0 ? (
                  <EmptyState title="設定中の表札はありません" description="各 PC の使用中/禁止表札がここに一覧表示されます。" />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                          <th className="px-5 py-2.5 font-medium">PC</th>
                          <th className="px-4 py-2.5 font-medium">状態</th>
                          <th className="px-4 py-2.5 font-medium">理由</th>
                          <th className="px-4 py-2.5 font-medium">設定者</th>
                          <th className="px-5 py-2.5 font-medium text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {adminSigns.map((s) => (
                          <tr key={s.device_id}>
                            <td className="px-5 py-2.5"><EntityName id={s.device_id} /></td>
                            <td className="px-4 py-2.5">
                              <StatusText tone={s.state === 'forbidden' ? 'error' : s.state === 'in_use' ? 'warn' : 'ok'}>
                                {s.state}{s.expired ? ' (期限切れ)' : ''}
                              </StatusText>
                            </td>
                            <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400">{s.reason || '—'}</td>
                            <td className="px-4 py-2.5"><EntityName id={s.set_by} /></td>
                            <td className="px-5 py-2.5 text-right">
                              <Button size="sm" variant="secondary" onClick={() => void handleAdminDeleteSign(s.device_id)}>
                                解除
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="panel rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold">
                    転送履歴（{selectedDevice ? <EntityName id={selectedDevice.id} fallback={selectedDevice.name} staticOnly /> : 'PC未選択'}）
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500">{transfers.length} 件</span>
                </div>
                {loadingAdminTab ? (
                  <SkeletonRows rows={2} />
                ) : transfers.length === 0 ? (
                  <EmptyState title="転送履歴はありません" description="選択中の PC で実行された file_push / file_pull の進捗履歴が表示されます。" />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-slate-500 dark:text-slate-400">
                          <th className="px-5 py-2.5 font-medium">種別 / ファイル</th>
                          <th className="px-4 py-2.5 font-medium">依頼元</th>
                          <th className="px-4 py-2.5 font-medium">パス</th>
                          <th className="px-4 py-2.5 font-medium text-right">受信 / 合計</th>
                          <th className="px-5 py-2.5 font-medium">日時</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {transfers.map((tr) => (
                          <tr key={tr.job_id}>
                            <td className="px-5 py-2.5">
                              <div className="font-mono">{tr.kind}</div>
                              <div className="text-slate-500">{tr.name || tr.file_id || tr.job_id}</div>
                            </td>
                            <td className="px-4 py-2.5"><EntityName id={tr.requester_id} /></td>
                            <td className="px-4 py-2.5 font-mono text-slate-600 dark:text-slate-400 truncate max-w-[240px]">{tr.path}</td>
                            <td className="px-4 py-2.5 font-mono tabular-nums text-right">
                              {formatBytes(tr.received)} / {formatBytes(tr.size)}
                            </td>
                            <td className="px-5 py-2.5 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                              {formatDateTime(tr.created_at)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
