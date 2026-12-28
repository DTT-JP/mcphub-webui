import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveEvents } from '../hooks/useLiveEvents';
import {
  ArrowUp,
  Camera,
  ClipboardCopy,
  ClipboardPaste,
  FolderOpen,
  ListTree,
  Monitor,
  Play,
  RefreshCw,
  Save,
  Square,
} from 'lucide-react';
import { useHub } from '../context/HubContext';
import { HubApiError } from '../lib/api';
import { base64ToText } from '../lib/crypto';
import {
  buildWindowTextInputPayload,
  clientPixelToWindowPixel,
  decodeJobOutputChunks,
  formatBytes,
  formatDateTime,
  formatInputActionSummary,
  formatRelativeTime,
  formatWindowLabel,
  isScreenTarget,
  isUnsupportedApiError,
  isValidWindowsPath,
  normalizeSha256IfMatch,
  parentWindowsPath,
  parseCapabilitiesInput,
  validateWindowTextInput,
} from '../lib/rules';
import { getRouteParam, resolveDeepLinkedWindow, withRouteParams } from '../lib/route';
import {
  DEVICE_DISPLAY_OPTIONS,
  DEVICE_OS_OPTIONS,
  type AdminJobItem,
  type AdminSignItem,
  type DeviceCapabilities,
  type DeviceDisplay,
  type DeviceFileEntry,
  type DeviceInfo,
  type DeviceOS,
  type DeviceSign,
  type DeviceTransferItem,
  type JobStatus,
  type ScreenshotResult,
  type SharedFileItem,
  type SignState,
  type UIElement,
  type WindowInfo,
  type WindowInputMode,
} from '../types/mcphub';
import { ActionDetailBlock } from '../components/ActionDetailBlock';
import { EntityName } from '../components/EntityName';
import { WindowLabel } from '../components/WindowLabel';
import { RefLink } from '../components/RefLink';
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

function flattenUiElements(items: UIElement[], depth = 0): Array<UIElement & { depth: number }> {
  const out: Array<UIElement & { depth: number }> = [];
  for (const el of items) {
    out.push({ ...el, depth });
    if (el.children && el.children.length > 0) {
      out.push(...flattenUiElements(el.children, depth + 1));
    }
  }
  return out;
}

export function DevicesView() {
  const {
    client,
    route,
    navigate,
    allPrincipals,
    refreshDirectory,
    sseStatus,
    pushToast,
    handleError,
  } = useHub();
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [tab, setTab] = useState<DeviceTab>('screen');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  // v0.2.0 clipboard, UI elements, extended input batch & move/resize
  const [clipboardText, setClipboardText] = useState('');
  const [clipboardLoading, setClipboardLoading] = useState(false);
  const [clipboardSaving, setClipboardSaving] = useState(false);
  const [elements, setElements] = useState<UIElement[]>([]);
  const [elementsLoading, setElementsLoading] = useState(false);
  const [coordMode, setCoordMode] = useState<'pixel' | 'normalized'>('pixel');
  const [draftAction, setDraftAction] = useState<string>('click');
  const [draftButton, setDraftButton] = useState<'left' | 'right' | 'middle'>('left');
  const [draftX, setDraftX] = useState('');
  const [draftY, setDraftY] = useState('');
  const [draftDx, setDraftDx] = useState('');
  const [draftDy, setDraftDy] = useState('');
  const [draftKey, setDraftKey] = useState('');
  const [draftText, setDraftText] = useState('');
  const [draftMs, setDraftMs] = useState('200');
  const [draftScale, setDraftScale] = useState('1.2');
  const [draftSystemName, setDraftSystemName] = useState('home');
  const [batchActions, setBatchActions] = useState<Array<Record<string, unknown>>>([]);
  const [sendingBatch, setSendingBatch] = useState(false);
  const [moveX, setMoveX] = useState('');
  const [moveY, setMoveY] = useState('');
  const [resizeW, setResizeW] = useState('');
  const [resizeH, setResizeH] = useState('');

  // v0.2.0 device capabilities (os/display/capabilities)
  const [capabilitiesByDevice, setCapabilitiesByDevice] = useState<Record<string, DeviceCapabilities>>({});
  const [capOs, setCapOs] = useState<DeviceOS>('');
  const [capDisplay, setCapDisplay] = useState<DeviceDisplay>('');
  const [capInput, setCapInput] = useState('');
  const [savingCaps, setSavingCaps] = useState(false);

  // Command runner
  const [command, setCommand] = useState('');
  const [cwd, setCwd] = useState('');
  const [commandSummary, setCommandSummary] = useState('');
  const [elevated, setElevated] = useState(false);
  const [activeJob, setActiveJob] = useState<JobStatus | null>(null);
  const [jobOutputText, setJobOutputText] = useState('');
  const [runningJob, setRunningJob] = useState(false);
  const [lastJobCommand, setLastJobCommand] = useState<{ command: string; cwd?: string; elevated: boolean; summary?: string } | null>(null);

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

  // ---- Live screen monitoring (OFF by default) ----
  type LiveIntervalMs = 0 | 1000 | 500 | 250;
  const [liveIntervalMs, setLiveIntervalMs] = useState<LiveIntervalMs>(0);
  const [livePaused, setLivePaused] = useState(false);
  const [liveFrame, setLiveFrame] = useState<{ url: string; capture: ScreenshotResult } | null>(null);
  const liveFrameRef = useRef<{ url: string; capture: ScreenshotResult } | null>(null);
  const liveSessionRef = useRef(0);
  const liveFrameTimesRef = useRef<number[]>([]);
  const [liveFps, setLiveFps] = useState(0);
  const [liveLatencyMs, setLiveLatencyMs] = useState(0);
  const [liveLastUpdated, setLiveLastUpdated] = useState<number | null>(null);
  const [liveErrorCount, setLiveErrorCount] = useState(0);
  const liveConsecutiveErrorsRef = useRef(0);

  // Clears the last live frame and releases its Blob URL (if any).
  const clearLiveFrame = useCallback(() => {
    const last = liveFrameRef.current?.url;
    if (last && last.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(last);
      } catch {
        // ignore
      }
    }
    liveFrameRef.current = null;
    setLiveFrame(null);
  }, []);

  // ---- Lazy loaded shared files (only when the file-pull picker opens) ----
  const [sharedFilesLoaded, setSharedFilesLoaded] = useState(false);
  const [sharedFilesLoading, setSharedFilesLoading] = useState(false);

  // ---- Deep-linked admin job (?job=<id>) ----
  const [linkedJob, setLinkedJob] = useState<AdminJobItem | null>(null);
  const [linkedJobLoading, setLinkedJobLoading] = useState(false);
  const [linkedJobError, setLinkedJobError] = useState<string | null>(null);
  // Job detail output / state (#9)
  const [jobOutput, setJobOutput] = useState('');
  const [jobOutputMeta, setJobOutputMeta] = useState<{ state?: string; exit_code?: number; truncated?: boolean } | null>(null);
  const [jobOutputLoading, setJobOutputLoading] = useState(false);
  const [jobOutputError, setJobOutputError] = useState<string | null>(null);
  const [jobReloadTick, setJobReloadTick] = useState(0);

  const loadAdminOverview = async (devId = selectedId, opts?: { skipCache?: boolean }) => {
    if (!client) return;
    setLoadingAdminTab(true);
    try {
      const [jobs, signs, tr] = await Promise.all([
        client.listAdminJobs(undefined, opts).catch(() => [] as AdminJobItem[]),
        client.listAdminSigns(opts).catch(() => [] as AdminSignItem[]),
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
      await loadAdminOverview(selectedId, { skipCache: true });
    } catch (err) {
      handleError(err);
    }
  };

  const handleAdminDeleteSign = async (deviceId: string) => {
    if (!client) return;
    try {
      await client.adminDeleteSign(deviceId);
      pushToast({ tone: 'info', title: '表札を解除しました' });
      await loadAdminOverview(selectedId, { skipCache: true });
      await loadDevices({ skipCache: true });
    } catch (err) {
      handleError(err);
    }
  };

  const loadDevices = async (opts?: { silent?: boolean; skipCache?: boolean }) => {
    if (!client) return;
    // stale-while-revalidate: keep the current PC list rendered while refreshing.
    if (devices.length === 0) setLoading(true);
    setError(null);
    const cacheOpts = opts?.skipCache ? { skipCache: true } : undefined;
    try {
      const list = await client.listDevices(cacheOpts);
      setDevices(list);
      // v0.2.1 /api/v1/devices already carries os/display/capabilities/sign;
      // only fall back to GET /api/v1/briefing on older Hubs that lack them.
      const hasInlineCaps = list.some((d) => Array.isArray(d.capabilities) || typeof d.os === 'string');
      if (hasInlineCaps) {
        const nextCaps: Record<string, DeviceCapabilities> = {};
        for (const d of list) {
          if (Array.isArray(d.capabilities) || typeof d.os === 'string') {
            nextCaps[d.id] = { os: d.os ?? '', display: d.display ?? '', capabilities: d.capabilities ?? [] };
          }
        }
        setCapabilitiesByDevice((prev) => ({ ...prev, ...nextCaps }));
      } else {
        const briefing = await client.getBriefing(cacheOpts).catch(() => null);
        if (briefing) {
          const nextCaps: Record<string, DeviceCapabilities> = {};
          for (const bd of briefing.devices) {
            nextCaps[bd.id] = { os: bd.os, display: bd.display, capabilities: bd.capabilities };
          }
          setCapabilitiesByDevice(nextCaps);
        }
      }
      void refreshDirectory();
      if (list.length > 0) {
        const requestedDevice = getRouteParam(route.search, 'device');
        const requestedWindow = getRouteParam(route.search, 'window');
        setSelectedId((prev) => {
          if (requestedDevice && list.some((d) => d.id === requestedDevice)) return requestedDevice;
          return list.some((d) => d.id === prev) ? prev : list[0].id;
        });
        if (requestedWindow) setSelectedWindowId(requestedWindow);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client]);

  // Deep link: ?device=<id>&window=<wid>
  useEffect(() => {
    const requestedDevice = getRouteParam(route.search, 'device');
    const requestedWindow = getRouteParam(route.search, 'window');
    if (requestedDevice && devices.some((d) => d.id === requestedDevice)) {
      setSelectedId(requestedDevice);
    }
    if (requestedWindow) setSelectedWindowId(requestedWindow);
  }, [route.search, devices]);

  // Keep device / window selection in the URL (deep-linkable)
  useEffect(() => {
    if (!selectedId) return;
    const currentWindow = getRouteParam(route.search, 'window');
    if (selectedWindowId && currentWindow !== selectedWindowId) {
      navigate(withRouteParams('/devices', route.search, { device: selectedId, window: selectedWindowId }), { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selectedWindowId]);

  useEffect(() => {
    if (!selectedId) return;
    if (getRouteParam(route.search, 'device') !== selectedId) {
      navigate(withRouteParams('/devices', route.search, { device: selectedId }), { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Deep link: ?job=<id> -> load job metadata (admin GET) + output (GET /api/v1/jobs/{id}) for the detail panel (#9/#10)
  const jobParam = getRouteParam(route.search, 'job');
  useEffect(() => {
    if (!jobParam || !client) {
      setLinkedJob(null);
      setLinkedJobError(null);
      setJobOutput('');
      setJobOutputMeta(null);
      setJobOutputError(null);
      return;
    }
    let cancelled = false;
    setLinkedJobLoading(true);
    setLinkedJobError(null);
    setJobOutputLoading(true);
    setJobOutputError(null);
    void (async () => {
      try {
        let job: AdminJobItem | null = null;
        try {
          job = await client.getAdminJob(jobParam, { skipCache: true });
        } catch (err) {
          if (cancelled) return;
          if (isUnsupportedApiError(err)) {
            const jobs = await client.listAdminJobs({ limit: 200 }, { skipCache: true });
            if (cancelled) return;
            job = jobs.find((j) => j.id === jobParam) ?? null;
            if (!job) setLinkedJobError('指定されたジョブが見つかりませんでした。');
          } else {
            setLinkedJobError(err instanceof Error ? err.message : 'ジョブの取得に失敗しました。');
          }
        }
        if (!cancelled && job) setLinkedJob(job);
      } catch (e2) {
        if (!cancelled) setLinkedJobError(e2 instanceof Error ? e2.message : 'ジョブの取得に失敗しました。');
      } finally {
        if (!cancelled) setLinkedJobLoading(false);
      }

      try {
        const out = await client.getJob(jobParam, 0, { skipCache: true });
        if (cancelled) return;
        setJobOutput(decodeJobOutputChunks(out.output));
        setJobOutputMeta({ state: out.state, exit_code: out.exit_code, truncated: out.truncated });
      } catch (err) {
        if (cancelled) return;
        setJobOutput('');
        setJobOutputMeta(null);
        if (isUnsupportedApiError(err)) {
          setJobOutputError('この Hub ではジョブ出力を取得できません。');
        } else if (err instanceof HubApiError && err.payload.status === 404) {
          setJobOutputError('出力はまだありません（Hub にジョブ出力が残っていない可能性があります）。');
        } else {
          setJobOutputError(err instanceof Error ? err.message : 'ジョブ出力の取得に失敗しました。');
        }
      } finally {
        if (!cancelled) setJobOutputLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [jobParam, client, jobReloadTick]);

  const jobDetailState = jobOutputMeta?.state ?? linkedJob?.state;
  const jobDetailExitCode = jobOutputMeta?.exit_code ?? linkedJob?.exit_code;

  // While the job detail is still running, refresh its state/output automatically.
  // #19: stopped while the shared SSE stream is connected (a `job` event drives the refresh).
  useEffect(() => {
    if (!jobParam || !jobDetailState) return;
    if (sseStatus === 'connected') return;
    if (!['awaiting_approval', 'queued', 'running'].includes(jobDetailState)) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') setJobReloadTick((v) => v + 1);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [jobParam, jobDetailState, sseStatus]);

  const selectedDevice = devices.find((d) => d.id === selectedId);
  const isScreenCaptureTarget = isScreenTarget(selectedWindowId);

  useEffect(() => {
    const caps = capabilitiesByDevice[selectedId];
    if (caps) {
      setCapOs(caps.os as DeviceOS);
      setCapDisplay(caps.display as DeviceDisplay);
      setCapInput(caps.capabilities.join(', '));
    } else {
      setCapOs('');
      setCapDisplay('');
      setCapInput('');
    }
  }, [selectedId, capabilitiesByDevice]);

  const screenTargets = useMemo(() => {
    const monitorSet = new Set<number>([0, 1]);
    for (const w of windows) {
      if (typeof w.monitor === 'number' && Number.isInteger(w.monitor) && w.monitor >= 0) {
        monitorSet.add(w.monitor);
      }
    }
    const sortedMonitors = Array.from(monitorSet).sort((a, b) => a - b);
    return [
      { id: 'screen', label: formatWindowLabel('screen'), meta: 'screen · 閲覧専用' },
      { id: 'screen:all', label: formatWindowLabel('screen:all'), meta: 'screen:all · 閲覧専用' },
      ...sortedMonitors.map((idx) => ({
        id: `monitor:${idx}`,
        label: formatWindowLabel(`monitor:${idx}`),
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
    // Keep `?window=<wid>` from a deep link when it targets the selected device.
    // Otherwise this reset would replace it with "screen" right after the device
    // list loads (and the URL-sync effects would then overwrite the deep link).
    setSelectedWindowId(resolveDeepLinkedWindow(route.search, selectedId));
    setLastClickCoord(null);
    setElements([]);
    setBatchActions([]);
    setClipboardText('');
    const inlineSign = selectedDevice?.sign;
    if (inlineSign) {
      // v0.2.1 /api/v1/devices already includes sign — avoid the extra getSign round-trip.
      setCurrentSign(inlineSign);
      setSignState(inlineSign.state);
      setSignReason(inlineSign.reason ?? '');
      return () => {
        cancelled = true;
      };
    }
    void client
      .getSign(selectedId, { skipCache: true })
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, selectedId, selectedDevice?.sign?.state, selectedDevice?.sign?.reason]);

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

  // ---- Lazy shared files (file-pull picker) ----
  const ensureSharedFiles = async () => {
    if (!client || sharedFilesLoaded || sharedFilesLoading) return;
    setSharedFilesLoading(true);
    try {
      const sf = await client.listSharedFiles(0).catch(() => ({ items: [] as SharedFileItem[], next_after: 0 }));
      setSharedFiles(sf.items);
      setSharedFilesLoaded(true);
    } finally {
      setSharedFilesLoading(false);
    }
  };

  // ---- Auto-poll running jobs (1.5s -> 3s, paused when tab hidden, stops when complete) ----
  // #19: stopped while the shared SSE stream is connected (a `job` event drives the refresh).
  const activeJobRef = useRef<JobStatus | null>(null);
  activeJobRef.current = activeJob;
  useEffect(() => {
    if (!client || !activeJob) return;
    if (sseStatus === 'connected') return;
    if (!['awaiting_approval', 'queued', 'running'].includes(activeJob.state)) return;
    let cancelled = false;
    let timer: number | null = null;
    let delay = 1500;
    const schedule = (ms: number) => {
      if (!cancelled) timer = window.setTimeout(tick, ms);
    };
    const tick = async () => {
      if (cancelled) return;
      timer = null;
      if (document.visibilityState === 'hidden') return; // paused while hidden; resume on visibilitychange
      const cur = activeJobRef.current;
      if (!cur) return;
      try {
        const res = await client.getJob(cur.job_id, cur.next_after, { skipCache: true });
        if (cancelled) return;
        const appended = (res.output ?? []).map((o) => base64ToText(o.data)).join('');
        if (appended) setJobOutputText((prev) => prev + appended);
        setActiveJob(res);
        activeJobRef.current = res;
        if (['awaiting_approval', 'queued', 'running'].includes(res.state)) {
          delay = Math.min(3000, delay + 250);
          schedule(delay);
        }
      } catch {
        schedule(Math.min(4000, delay + 500));
      }
    };
    schedule(1500);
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
  }, [client, activeJob?.job_id, activeJob?.state, sseStatus]);

  // #19: partial refresh per domain event (job / sign / transfer / approval / pairing / principal).
  useLiveEvents({
    events: ['job', 'sign', 'transfer', 'approval', 'pairing', 'principal'],
    debounceMs: 300,
    reload: (reason, ev) => {
      if (!client) return;
      if (reason === 'event' && ev) {
        if (ev.event === 'job') {
          const cur = activeJobRef.current;
          const data = ev.data as { job_id?: string; id?: string } | null;
          const id = data?.job_id || data?.id;
          if (cur && (!id || id === cur.job_id) && ['awaiting_approval', 'queued', 'running'].includes(cur.state)) {
            void client
              .getJob(cur.job_id, cur.next_after, { skipCache: true })
              .then((res) => {
                const appended = (res.output ?? []).map((o) => base64ToText(o.data)).join('');
                if (appended) setJobOutputText((prev) => prev + appended);
                setActiveJob(res);
              })
              .catch(() => undefined);
          }
          if (jobParam && (!id || id === jobParam)) setJobReloadTick((v) => v + 1);
          if (tab === 'admin') void loadAdminOverview(selectedId, { skipCache: true });
          return;
        }
        if (ev.event === 'sign') {
          void loadDevices({ silent: true, skipCache: true });
          if (selectedId) {
            void client
              .getSign(selectedId, { skipCache: true })
              .then((sign) => {
                setCurrentSign(sign);
                setSignState(sign.state);
                setSignReason(sign.reason ?? '');
              })
              .catch(() => undefined);
          }
          if (tab === 'admin') void loadAdminOverview(selectedId, { skipCache: true });
          return;
        }
        if (ev.event === 'transfer' || ev.event === 'approval') {
          if (tab === 'admin') void loadAdminOverview(selectedId, { skipCache: true });
          if (jobParam) setJobReloadTick((v) => v + 1);
          return;
        }
        if (ev.event === 'pairing' || ev.event === 'principal') {
          void loadDevices({ silent: true, skipCache: true });
          return;
        }
      }
      // reconnect / visibility catch-up: refetch the latest devices page and open panels.
      void loadDevices({ silent: true, skipCache: true });
      if (tab === 'admin') void loadAdminOverview(selectedId, { skipCache: true });
      if (jobParam) setJobReloadTick((v) => v + 1);
    },
  });

  // Clear the displayed capture / live frame whenever the capture target changes so the
  // previous device/window's screenshot never stays visible (e.g. while the new target is
  // offline or its live frames keep failing).
  useEffect(() => {
    clearLiveFrame();
    setCapture(null);
    setLastClickCoord(null);
    setLiveFps(0);
    setLiveLatencyMs(0);
    setLiveLastUpdated(null);
  }, [selectedId, selectedWindowId, clearLiveFrame]);

  // ---- Live screen monitoring (double-buffered, single-flight, auto-pause when hidden) ----
  useEffect(() => {
    if (!client || !selectedId || !selectedWindowId || liveIntervalMs === 0) return;
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;
    let backoffMs = 0;
    const token = ++liveSessionRef.current;
    const schedule = (ms: number) => {
      if (!cancelled) timer = window.setTimeout(() => void tick(), ms);
    };

    const commitFrame = async (res: ScreenshotResult, elapsedMs: number) => {
      // Build a Blob URL from the frame so the swap is a pure src change.
      let blobUrl: string | null = null;
      try {
        if (res.image_base64) {
          const binary = atob(res.image_base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          blobUrl = URL.createObjectURL(new Blob([bytes], { type: res.mime_type || 'image/png' }));
        } else if (res.image_url.startsWith('data:')) {
          const blob = await (await fetch(res.image_url)).blob();
          blobUrl = URL.createObjectURL(blob);
        }
      } catch {
        blobUrl = null;
      }
      const url = blobUrl ?? res.image_url;
      if (!url) return;
      // Decode offscreen BEFORE swapping so there is zero blank flash / flicker.
      await new Promise<void>((resolve) => {
        const off = new Image();
        off.onload = () => resolve();
        off.onerror = () => resolve();
        off.src = url;
        if (typeof off.decode === 'function') {
          off.decode().then(() => resolve()).catch(() => resolve());
        }
      });
      if (cancelled || liveSessionRef.current !== token) {
        if (blobUrl) {
          try {
            URL.revokeObjectURL(blobUrl);
          } catch {
            // ignore
          }
        }
        return;
      }
      const prevUrl = liveFrameRef.current?.url;
      const next = { url, capture: res };
      liveFrameRef.current = next;
      setLiveFrame(next);
      setCapture(res);
      // Revoke the previous Blob URL only after the new frame has been committed.
      if (prevUrl && prevUrl.startsWith('blob:') && prevUrl !== url) {
        window.setTimeout(() => {
          try {
            URL.revokeObjectURL(prevUrl);
          } catch {
            // ignore
          }
        }, 1500);
      }
      // Telemetry (measured FPS over the last 2 seconds)
      const now = performance.now();
      liveFrameTimesRef.current = [...liveFrameTimesRef.current.filter((t) => now - t <= 2000), now];
      const times = liveFrameTimesRef.current;
      setLiveFps(times.length >= 2 ? Math.round(((times.length - 1) / ((times[times.length - 1] - times[0]) / 1000)) * 10) / 10 : 0);
      setLiveLatencyMs(Math.round(elapsedMs));
      setLiveLastUpdated(Date.now());
    };

    const tick = async () => {
      if (cancelled || token !== liveSessionRef.current) return;
      if (document.visibilityState === 'hidden') {
        // Auto-pause while the tab is hidden; keep the loop alive and resume when visible.
        setLivePaused(true);
        schedule(500);
        return;
      }
      setLivePaused(false);
      if (inFlight) {
        schedule(30);
        return;
      }
      const cur = selectedWindowId;
      if (!cur) return;
      inFlight = true;
      const started = performance.now();
      try {
        // Single-flight: wait for the current frame before scheduling the next tick.
        const res = await client.takeScreenshot(selectedId, cur, { live: true });
        if (cancelled || token !== liveSessionRef.current) return;
        const fetchElapsed = performance.now() - started;
        await commitFrame(res, fetchElapsed);
        if (cancelled || token !== liveSessionRef.current) return;
        liveConsecutiveErrorsRef.current = 0;
        backoffMs = 0;
        // Wait until the current frame (fetch + decode + swap) is done before scheduling the next tick.
        const remaining = Math.max(0, liveIntervalMs - (performance.now() - started));
        schedule(remaining);
      } catch (err) {
        if (cancelled || token !== liveSessionRef.current) return;
        liveConsecutiveErrorsRef.current += 1;
        setLiveErrorCount((c) => c + 1);
        // Back off gracefully on 429 / transient errors without killing the live session.
        const payload = (err as { payload?: { status?: number; code?: string } } | null)?.payload;
        const rateLimited = payload?.status === 429 || payload?.code === 'rate_limited';
        if (rateLimited) {
          backoffMs = Math.min(5000, Math.max(backoffMs * 2, liveIntervalMs * 2 || 500));
        } else {
          backoffMs = Math.min(3000, Math.max(300, liveIntervalMs));
        }
        schedule(backoffMs);
      } finally {
        inFlight = false;
      }
    };

    setLivePaused(document.visibilityState === 'hidden');
    setLiveErrorCount(0);
    liveConsecutiveErrorsRef.current = 0;
    liveFrameTimesRef.current = [];
    schedule(0);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [client, selectedId, selectedWindowId, liveIntervalMs]);

  // Stop / leave live mode -> release the last Blob URL and reset telemetry.
  useEffect(() => {
    if (liveIntervalMs !== 0) return;
    liveSessionRef.current += 1;
    clearLiveFrame();
    setLivePaused(false);
    setLiveFps(0);
    setLiveLatencyMs(0);
    setLiveLastUpdated(null);
  }, [liveIntervalMs, clearLiveFrame]);

  useEffect(() => {
    return () => {
      liveSessionRef.current += 1;
      const last = liveFrameRef.current?.url;
      if (last && last.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(last);
        } catch {
          // ignore
        }
      }
    };
  }, []);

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

  const handleMoveWindow = async () => {
    if (!client || !selectedId || !selectedWindowId || isScreenCaptureTarget) return;
    const x = Number(moveX);
    const y = Number(moveY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      pushToast({ tone: 'warning', title: '移動先の x / y を数値で入力してください' });
      return;
    }
    try {
      await client.setWindowState(selectedId, selectedWindowId, { action: 'move', x: Math.round(x), y: Math.round(y) });
      pushToast({ tone: 'success', title: `ウィンドウ移動 (${Math.round(x)}, ${Math.round(y)}) を送信しました` });
    } catch (err) {
      handleError(err);
    }
  };

  const handleResizeWindow = async () => {
    if (!client || !selectedId || !selectedWindowId || isScreenCaptureTarget) return;
    const width = Number(resizeW);
    const height = Number(resizeH);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      pushToast({ tone: 'warning', title: 'サイズ width / height を正の数値で入力してください' });
      return;
    }
    try {
      await client.setWindowState(selectedId, selectedWindowId, {
        action: 'resize',
        width: Math.round(width),
        height: Math.round(height),
      });
      pushToast({ tone: 'success', title: `ウィンドウサイズ (${Math.round(width)}×${Math.round(height)}) を送信しました` });
    } catch (err) {
      handleError(err);
    }
  };

  const handleGetClipboard = async () => {
    if (!client || !selectedId) return;
    setClipboardLoading(true);
    try {
      const res = await client.getClipboard(selectedId);
      if (typeof res.text === 'string') {
        setClipboardText(res.text);
        pushToast({ tone: 'success', title: 'クリップボードを取得しました', detail: `${res.text.length} 文字` });
      } else if (res.job_id) {
        pushToast({
          tone: 'info',
          title: 'クリップボード取得を投入しました（処理中）',
          detail: `job_id: ${res.job_id} / state: ${res.state ?? 'queued'}`,
        });
      }
    } catch (err) {
      handleError(err, 'クリップボードの取得に失敗しました');
    } finally {
      setClipboardLoading(false);
    }
  };

  const handleSetClipboard = async () => {
    if (!client || !selectedId) return;
    setClipboardSaving(true);
    try {
      const res = await client.setClipboard(selectedId, clipboardText);
      if (res.job_id) {
        pushToast({
          tone: 'info',
          title: 'クリップボード設定を投入しました',
          detail: `job_id: ${res.job_id} / state: ${res.state ?? 'queued'}`,
        });
      } else {
        pushToast({ tone: 'success', title: 'PC のクリップボードに設定しました', detail: `${clipboardText.length} 文字` });
      }
    } catch (err) {
      handleError(err, 'クリップボードの設定に失敗しました');
    } finally {
      setClipboardSaving(false);
    }
  };

  const handleLoadElements = async () => {
    if (!client || !selectedId || !selectedWindowId || isScreenCaptureTarget) return;
    setElementsLoading(true);
    try {
      const res = await client.getWindowElements(selectedId, selectedWindowId);
      if (Array.isArray(res)) {
        const flat = flattenUiElements(res);
        setElements(flat);
        pushToast({ tone: 'info', title: `${flat.length} 件の UI 要素を取得しました` });
      } else if (res.job_id) {
        setElements([]);
        pushToast({
          tone: 'info',
          title: 'UI 要素ツリー取得を投入しました（処理中）',
          detail: `job_id: ${res.job_id}`,
        });
      }
    } catch (err) {
      handleError(err, 'UI 要素ツリーの取得に失敗しました');
    } finally {
      setElementsLoading(false);
    }
  };

  const handleClickElement = async (el: UIElement) => {
    if (!client || !selectedId || !selectedWindowId || isScreenCaptureTarget) return;
    if (!el.enabled) {
      pushToast({ tone: 'warning', title: 'この UI 要素は無効化されています' });
      return;
    }
    if (!capture?.capture_id || capture.window_id !== selectedWindowId) {
      pushToast({
        tone: 'warning',
        title: '先に対象ウィンドウを原寸撮影してください',
        detail: 'Hub v0.2.0 の click には capture_id が必要です（要素中心座標へクリックします）。',
      });
      return;
    }
    const bx = capture.rect?.x ?? 0;
    const by = capture.rect?.y ?? 0;
    const cx = el.center?.x;
    const cy = el.center?.y;
    if (typeof cx !== 'number' || typeof cy !== 'number') {
      pushToast({ tone: 'warning', title: 'この要素には center 座標がありません' });
      return;
    }
    try {
      await client.sendWindowInput(selectedId, selectedWindowId, {
        capture_id: capture.capture_id,
        action: 'click',
        button: 'left',
        at: { x: Math.max(0, Math.round(cx - bx)), y: Math.max(0, Math.round(cy - by)) },
      });
      pushToast({
        tone: 'success',
        title: `要素「${el.name || el.id}」をクリックしました`,
        detail: `(${Math.round(cx - bx)}, ${Math.round(cy - by)}) · role=${el.role}`,
      });
    } catch (err) {
      handleError(err);
    }
  };

  const appendBatchAction = () => {
    const act: Record<string, unknown> = { action: draftAction };
    if (draftAction === 'click' || draftAction === 'double_click' || draftAction === 'right_click' || draftAction === 'tap' || draftAction === 'double_tap' || draftAction === 'long_press' || draftAction === 'mouse_move') {
      const x = Number(draftX);
      const y = Number(draftY);
      if (!draftX.trim() || !draftY.trim() || !Number.isFinite(x) || !Number.isFinite(y)) {
        pushToast({ tone: 'warning', title: 'x / y 座標を数値で入力してください' });
        return;
      }
      act.x = Math.round(x);
      act.y = Math.round(y);
      if (draftAction === 'click' || draftAction === 'double_click' || draftAction === 'right_click') act.button = draftButton;
      if (draftAction === 'long_press') act.duration_ms = Math.max(50, Math.min(30000, Number(draftMs) || 600));
    } else if (draftAction === 'mouse_move_rel') {
      const dx = Number(draftDx);
      const dy = Number(draftDy);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
        pushToast({ tone: 'warning', title: 'dx / dy を数値で入力してください' });
        return;
      }
      act.dx = Math.round(dx);
      act.dy = Math.round(dy);
    } else if (draftAction === 'scroll') {
      const dy = Math.round(Number(draftDy) || 0);
      const dx = Math.round(Number(draftDx) || 0);
      if (dx === 0 && dy === 0) {
        pushToast({ tone: 'warning', title: 'スクロール量 dx / dy のどちらかを指定してください（-100〜100）' });
        return;
      }
      act.delta_x = Math.max(-100, Math.min(100, dx));
      act.delta_y = Math.max(-100, Math.min(100, dy));
    } else if (draftAction === 'key_down' || draftAction === 'key_up' || draftAction === 'key_press') {
      if (!draftKey.trim()) {
        pushToast({ tone: 'warning', title: 'キーを入力してください（例: w, Ctrl+C）' });
        return;
      }
      const keys = draftKey.split('+').map((k) => k.trim()).filter(Boolean);
      if (keys.length === 1) act.key = keys[0];
      else act.keys = keys;
    } else if (draftAction === 'type_text' || draftAction === 'paste') {
      if (!draftText) {
        pushToast({ tone: 'warning', title: 'テキストを入力してください' });
        return;
      }
      act.text = draftText;
    } else if (draftAction === 'system_action') {
      act.name = draftSystemName;
    } else if (draftAction === 'wait') {
      const ms = Number(draftMs);
      if (!Number.isFinite(ms) || ms < 0 || ms > 10000) {
        pushToast({ tone: 'warning', title: '待機 ms は 0〜10000 で指定してください' });
        return;
      }
      act.ms = Math.round(ms);
    } else if (draftAction === 'swipe') {
      const x = Number(draftX);
      const y = Number(draftY);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        pushToast({ tone: 'warning', title: '始点 x / y を数値で入力してください' });
        return;
      }
      act.x1 = Math.round(x);
      act.y1 = Math.round(y);
      const x2 = Number(draftX) + Number(draftDx);
      const y2 = Number(draftY) + Number(draftDy);
      act.x2 = Math.round(Number.isFinite(x2) ? x2 : 0);
      act.y2 = Math.round(Number.isFinite(y2) ? y2 : 0);
      act.to = { x: act.x2, y: act.y2 };
      act.duration_ms = Math.max(0, Math.min(30000, Number(draftMs) || 200));
    } else if (draftAction === 'pinch') {
      const scale = Number(draftScale);
      if (!Number.isFinite(scale) || scale <= 0) {
        pushToast({ tone: 'warning', title: 'scale は正の数値で入力してください（例: 1.2 拡大 / 0.8 縮小）' });
        return;
      }
      act.scale = scale;
    }
    setBatchActions((prev) => (prev.length >= 100 ? prev : [...prev, act]));
  };

  const sendBatchActions = async () => {
    if (!client || !selectedId || !selectedWindowId) return;
    if (batchActions.length === 0) {
      pushToast({ tone: 'warning', title: '送信するアクションを追加してください' });
      return;
    }
    const needsCapture = batchActions.some(
      (a) => !['mouse_move_rel', 'key_down', 'key_up', 'key_press', 'type_text', 'paste', 'system_action', 'wait'].includes(String(a.action)),
    );
    if (needsCapture && (!capture?.capture_id || capture.window_id !== selectedWindowId)) {
      pushToast({
        tone: 'warning',
        title: '先に対象ウィンドウを原寸撮影してください',
        detail: '座標指定アクションを含む場合は capture_id が必要です。',
      });
      return;
    }
    setSendingBatch(true);
    try {
      const payload: Record<string, unknown> = {
        coord_mode: coordMode,
        actions: batchActions,
      };
      if (capture?.capture_id && capture.window_id === selectedWindowId) {
        payload.capture_id = capture.capture_id;
      }
      await client.sendWindowInput(selectedId, selectedWindowId, payload);
      pushToast({ tone: 'success', title: `${batchActions.length} 件のアクションをまとめて送信しました` });
      setBatchActions([]);
    } catch (err) {
      handleError(err);
    } finally {
      setSendingBatch(false);
    }
  };

  const handleSaveCapabilities = async () => {
    if (!client || !selectedId) return;
    const parsed = parseCapabilitiesInput(capInput);
    if (!parsed.ok) {
      pushToast({ tone: 'warning', title: '入力内容を確認してください', detail: parsed.error });
      return;
    }
    setSavingCaps(true);
    try {
      const saved = await client.setDeviceCapabilities(selectedId, {
        os: capOs,
        display: capDisplay,
        capabilities: parsed.capabilities,
      });
      setCapabilitiesByDevice((prev) => ({
        ...prev,
        [selectedId]: { os: saved.os, display: saved.display, capabilities: saved.capabilities },
      }));
      pushToast({ tone: 'success', title: 'PC ケイパビリティを保存しました' });
    } catch (err) {
      handleError(err, 'ケイパビリティの保存に失敗しました');
    } finally {
      setSavingCaps(false);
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
        summary: commandSummary.trim() || undefined,
      });
      setLastJobCommand({
        command: command.trim(),
        cwd: cwd.trim() || undefined,
        elevated,
        summary: commandSummary.trim() || undefined,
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
      const res = await client.getJob(activeJob.job_id, activeJob.next_after, { skipCache: true });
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
      if (sf) {
        setSharedFiles(sf.items);
        setSharedFilesLoaded(true);
      }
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
  // Never render a frame that belongs to a different capture target than the current one.
  const shownLiveFrame = liveFrame && liveFrame.capture.window_id === selectedWindowId ? liveFrame : null;
  const shownCapture = capture && capture.window_id === selectedWindowId ? capture : null;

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
            <Button variant="secondary" onClick={() => void loadDevices({ skipCache: true })} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              更新
            </Button>
          </>
        }
      />

      {error && (
        <div className="mb-6">
          <ErrorNotice title="読み込み失敗" detail={error} onRetry={() => void loadDevices({ skipCache: true })} />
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

          {jobParam && (
            <section className="panel rounded-xl p-4 border-blue-200 dark:border-blue-900/60 space-y-3 min-w-0 max-w-full">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">ジョブ詳細</h2>
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => setJobReloadTick((v) => v + 1)} disabled={jobOutputLoading || linkedJobLoading}>
                    <RefreshCw className={`w-3.5 h-3.5 ${jobOutputLoading || linkedJobLoading ? 'animate-spin' : ''}`} />
                    出力を更新
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => navigate(withRouteParams('/devices', route.search, { job: undefined }), { replace: true })}
                  >
                    閉じる
                  </Button>
                </div>
              </div>
              {linkedJobLoading && !linkedJob ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">ジョブを読み込み中...</p>
              ) : linkedJobError && !linkedJob ? (
                <ErrorNotice title="ジョブを取得できませんでした" detail={linkedJobError} />
              ) : linkedJob ? (
                <div className="space-y-3 text-xs min-w-0">
                  <p className="text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                    <StatusText
                      tone={jobDetailState === 'succeeded' ? 'ok' : jobDetailState === 'failed' || jobDetailState === 'cancelled' ? 'error' : 'warn'}
                    >
                      {jobDetailState ?? linkedJob.state}
                    </StatusText>
                    {jobDetailExitCode !== undefined && (
                      <>
                        <span className="font-mono tabular-nums">exit {jobDetailExitCode}</span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <span>
                      PC: <RefLink type="device" id={linkedJob.device_id} label={linkedJob.device_name} showTypeBadge={false} showCopy={false} />
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      依頼元: <EntityName id={linkedJob.requester_id} fallback={linkedJob.requester_name} />
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{linkedJob.kind}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{formatDateTime(linkedJob.updated_at)}</span>
                    {(linkedJob.window_title || linkedJob.window_id) && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="min-w-0">
                          対象: <WindowLabel windowId={linkedJob.window_id} windowTitle={linkedJob.window_title} app={linkedJob.app} showCopy />
                        </span>
                      </>
                    )}
                  </p>
                  <ActionDetailBlock
                    command={linkedJob.command}
                    payloadSummary={linkedJob.payload_summary}
                    actionDetail={linkedJob.action_detail}
                    cwd={linkedJob.cwd}
                    shell={linkedJob.shell}
                    timeoutSec={linkedJob.timeout_sec}
                    elevated={linkedJob.elevated}
                    windowTitle={linkedJob.window_title}
                    windowId={linkedJob.window_id}
                    app={linkedJob.app}
                  />
                  <div className="space-y-1.5 min-w-0">
                    <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">出力</p>
                    {jobOutputLoading ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">出力を読み込み中...</p>
                    ) : jobOutputError ? (
                      <p className="text-xs text-amber-700 dark:text-amber-300 break-words">{jobOutputError}</p>
                    ) : (
                      <pre className="rounded-lg bg-slate-950 text-slate-100 p-3 text-xs font-mono whitespace-pre-wrap break-words [overflow-wrap:anywhere] overflow-x-auto max-w-full min-h-[88px] max-h-96">
                        {jobOutput || '（出力なし）'}
                      </pre>
                    )}
                    {jobOutputMeta?.truncated && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">出力が上限で切り詰められています。</p>
                    )}
                  </div>
                  {linkedJob.device_id && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => navigate(withRouteParams('/devices', route.search, { device: linkedJob.device_id, window: undefined }), { replace: true })}
                    >
                      この PC を操作対象にする
                    </Button>
                  )}
                </div>
              ) : null}
            </section>
          )}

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

                {/* Live screen monitoring (API polling, OFF by default) */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">ライブ画面監視</span>
                    <select
                      aria-label="ライブ画面監視の間隔"
                      value={liveIntervalMs}
                      onChange={(e) => {
                        const next = Number(e.target.value) as 0 | 1000 | 500 | 250;
                        setLiveIntervalMs(next);
                        if (next > 0) {
                          setLiveErrorCount(0);
                          setLiveLastUpdated(null);
                        }
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 min-h-[36px]"
                    >
                      <option value={0}>OFF</option>
                      <option value={1000}>1秒（1 fps）</option>
                      <option value={500}>0.5秒（2 fps）</option>
                      <option value={250}>0.25秒（4 fps）</option>
                    </select>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                        liveIntervalMs === 0
                          ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                          : livePaused
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                            : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          liveIntervalMs === 0 ? 'bg-slate-400' : livePaused ? 'bg-amber-500' : 'bg-emerald-500 animate-pulse'
                        }`}
                        aria-hidden="true"
                      />
                      {liveIntervalMs === 0 ? '停止' : livePaused ? '一時停止' : '監視中'}
                    </span>
                    {liveIntervalMs > 0 && (
                      <>
                        <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">実測 {liveFps.toFixed(1)} fps</span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">遅延 {liveLatencyMs} ms</span>
                        <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          最終更新 {liveLastUpdated ? formatRelativeTime(new Date(liveLastUpdated).toISOString()) : '—'}
                        </span>
                        <span className={`text-[11px] font-mono tabular-nums ${liveErrorCount > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-300'}`}>
                          エラー {liveErrorCount} 件
                        </span>
                        <Button size="sm" variant="danger" className="ml-auto" onClick={() => setLiveIntervalMs(0)}>
                          <Square className="w-3 h-3" />
                          停止
                        </Button>
                      </>
                    )}
                  </div>
                  {liveIntervalMs > 0 && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      次のフレームを裏で読み込み・デコードしてから差し替えるため、ちらつきません。タブを隠すと自動で一時停止し、429 や通信エラーはバックオフして自動再開します。
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <span className="font-medium">移動:</span>
                  <input
                    type="number"
                    aria-label="移動先 x"
                    value={moveX}
                    disabled={isScreenCaptureTarget}
                    onChange={(e) => setMoveX(e.target.value)}
                    placeholder="x"
                    className="w-20 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-50"
                  />
                  <input
                    type="number"
                    aria-label="移動先 y"
                    value={moveY}
                    disabled={isScreenCaptureTarget}
                    onChange={(e) => setMoveY(e.target.value)}
                    placeholder="y"
                    className="w-20 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-50"
                  />
                  <Button size="sm" variant="secondary" disabled={isScreenCaptureTarget || !moveX || !moveY} onClick={() => void handleMoveWindow()}>
                    移動
                  </Button>
                  <span className="font-medium ml-2">サイズ:</span>
                  <input
                    type="number"
                    aria-label="幅"
                    value={resizeW}
                    disabled={isScreenCaptureTarget}
                    onChange={(e) => setResizeW(e.target.value)}
                    placeholder="w"
                    className="w-20 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-50"
                  />
                  <input
                    type="number"
                    aria-label="高さ"
                    value={resizeH}
                    disabled={isScreenCaptureTarget}
                    onChange={(e) => setResizeH(e.target.value)}
                    placeholder="h"
                    className="w-20 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono text-xs text-slate-900 dark:text-slate-100 disabled:opacity-50"
                  />
                  <Button size="sm" variant="secondary" disabled={isScreenCaptureTarget || !resizeW || !resizeH} onClick={() => void handleResizeWindow()}>
                    リサイズ
                  </Button>
                </div>

                {isScreenCaptureTarget && (
                  <p className="text-xs text-slate-600 dark:text-slate-400 rounded-lg bg-slate-100 dark:bg-slate-800/70 px-3 py-2 break-words">
                    画面全体の撮影（{formatWindowLabel(selectedWindowId)}）は閲覧専用です。クリック・文字入力・ウィンドウ操作を行う場合は、左のウィンドウ一覧から対象ウィンドウを選択してください。
                  </p>
                )}

                {shownCapture || shownLiveFrame ? (
                  <div className="space-y-2">
                    <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950">
                      <img
                        src={shownLiveFrame?.url || shownCapture?.image_url || ''}
                        alt={`撮影対象 ${(shownLiveFrame?.capture ?? shownCapture)?.window_id ?? selectedWindowId} のスクリーンショット`}
                        onClick={(e) => void handleImageClick(e)}
                        className={`w-full h-auto block ${
                          isScreenTarget((shownLiveFrame?.capture ?? shownCapture)?.window_id ?? selectedWindowId) ? 'cursor-default' : 'cursor-crosshair'
                        }`}
                        referrerPolicy="no-referrer"
                      />
                    </div>
                    {shownCapture && (
                      <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 break-words max-w-full">
                        target: {formatWindowLabel(shownCapture.window_id, windows.find((w) => w.window_id === shownCapture.window_id)?.title, windows.find((w) => w.window_id === shownCapture.window_id)?.process)} · capture_id: {shownCapture.capture_id} · {shownCapture.width}×{shownCapture.height} px
                        {shownCapture.dpi ? ` · ${shownCapture.dpi} DPI` : ''}
                        {liveIntervalMs > 0 ? ` · ライブ ${liveFps.toFixed(1)} fps` : ''}
                        {lastClickCoord ? ` · 直前クリック (${lastClickCoord.x}, ${lastClickCoord.y})` : ''}
                      </p>
                    )}
                  </div>
                ) : liveIntervalMs > 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 py-16 text-center text-sm text-slate-500 dark:text-slate-400">
                    ライブ監視を開始しています…（最初のフレームを待機中）
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 py-16 text-center text-sm text-slate-500 dark:text-slate-400">
                    左の「画面全体」または「ウィンドウ一覧」から対象を選び、「原寸撮影」を実行してください。ライブ監視を選ぶと自動更新できます。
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

                {/* v0.2.0 クリップボード取得・設定 */}
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <ClipboardCopy className="w-4 h-4 text-slate-400" />
                      クリップボード（端末の共有テキスト）
                    </h3>
                    <div className="flex flex-wrap gap-1.5">
                      <Button size="sm" variant="secondary" disabled={!selectedId || clipboardLoading} onClick={() => void handleGetClipboard()}>
                        <ClipboardCopy className="w-3.5 h-3.5" />
                        {clipboardLoading ? '取得中...' : 'PC から取得 (clipboard_get)'}
                      </Button>
                      <Button size="sm" variant="primary" disabled={!selectedId || clipboardSaving} onClick={() => void handleSetClipboard()}>
                        <ClipboardPaste className="w-3.5 h-3.5" />
                        {clipboardSaving ? '設定中...' : 'PC へ設定 (clipboard_set)'}
                      </Button>
                    </div>
                  </div>
                  <textarea
                    rows={2}
                    aria-label="クリップボードの内容"
                    value={clipboardText}
                    onChange={(e) => setClipboardText(e.target.value)}
                    placeholder="PC のクリップボード内容（最大 256KB）。取得した内容を編集して設定し直すこともできます。"
                    className={`${textareaClass} font-mono text-xs`}
                  />
                </div>

                {/* v0.2.0 UI 要素ツリー */}
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <ListTree className="w-4 h-4 text-slate-400" />
                      UI 要素ツリー（window_elements）
                    </h3>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!selectedWindowId || isScreenCaptureTarget || elementsLoading}
                      onClick={() => void handleLoadElements()}
                    >
                      <ListTree className="w-3.5 h-3.5" />
                      {elementsLoading ? '取得中...' : '要素を取得'}
                    </Button>
                  </div>
                  {isScreenCaptureTarget ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      ウィンドウを選択すると要素ツリーを取得できます（画面全体はウィンドウ単位の要素を持ちません）。
                    </p>
                  ) : elements.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      未取得。「要素を取得」を押すと、選択中ウィンドウのボタン・入力欄などを構造化表示します（画像不要・低トークン）。
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
                      {elements.map((el) => (
                        <li
                          key={el.id}
                          className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                          style={{ paddingLeft: `${12 + ((el as UIElement & { depth?: number }).depth ?? 0) * 16}px` }}
                        >
                          <div className="min-w-0">
                            <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                              {el.name || '(名称なし)'}{' '}
                              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">[{el.role}]</span>
                            </p>
                            <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              id={el.id}
                              {el.center ? ` · center=(${el.center.x}, ${el.center.y})` : ''}
                              {el.bounds ? ` · ${el.bounds.width}×${el.bounds.height}` : ''}
                              {el.enabled ? '' : ' · 無効'}
                              {el.focused ? ' · フォーカス' : ''}
                            </p>
                          </div>
                          <Button size="sm" variant="secondary" disabled={!el.enabled || !capture} onClick={() => void handleClickElement(el)}>
                            クリック
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* v0.2.0 拡張入力（actions 配列・coord_mode） */}
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      拡張入力（actions 配列 / coord_mode: pixel・normalized）
                    </h3>
                    <select
                      aria-label="座標モード"
                      value={coordMode}
                      onChange={(e) => setCoordMode(e.target.value as 'pixel' | 'normalized')}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-mono text-slate-900 dark:text-slate-100 min-h-[36px]"
                    >
                      <option value="pixel">pixel（0..px）</option>
                      <option value="normalized">normalized（0..1000）</option>
                    </select>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    複数アクションを1回のリクエストで実行します（最大100件・合計待機60秒）。相対マウス移動・押下/解放分離・タッチ再現・システムアクション・待機に対応。座標指定を含む場合は原寸撮影済みの capture_id が必要です。
                  </p>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 items-end">
                    <div>
                      <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-action">アクション</label>
                      <select
                        id="batch-action"
                        value={draftAction}
                        onChange={(e) => setDraftAction(e.target.value)}
                        className={`${inputClass} font-mono text-xs min-h-[36px]`}
                      >
                        <option value="click">click</option>
                        <option value="double_click">double_click</option>
                        <option value="right_click">right_click</option>
                        <option value="scroll">scroll</option>
                        <option value="mouse_move">mouse_move</option>
                        <option value="mouse_move_rel">mouse_move_rel</option>
                        <option value="mouse_down">mouse_down</option>
                        <option value="mouse_up">mouse_up</option>
                        <option value="key_down">key_down</option>
                        <option value="key_up">key_up</option>
                        <option value="key_press">key_press</option>
                        <option value="type_text">type_text</option>
                        <option value="paste">paste</option>
                        <option value="tap">tap</option>
                        <option value="double_tap">double_tap</option>
                        <option value="long_press">long_press</option>
                        <option value="swipe">swipe</option>
                        <option value="pinch">pinch</option>
                        <option value="system_action">system_action</option>
                        <option value="wait">wait</option>
                      </select>
                    </div>
                    {(draftAction === 'click' || draftAction === 'double_click' || draftAction === 'right_click' || draftAction === 'tap' || draftAction === 'double_tap' || draftAction === 'long_press' || draftAction === 'mouse_move' || draftAction === 'swipe') && (
                      <>
                        <div>
                          <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-x">x</label>
                          <input id="batch-x" type="number" value={draftX} onChange={(e) => setDraftX(e.target.value)} className={`${inputClass} font-mono text-xs min-h-[36px]`} placeholder="0" />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-y">y</label>
                          <input id="batch-y" type="number" value={draftY} onChange={(e) => setDraftY(e.target.value)} className={`${inputClass} font-mono text-xs min-h-[36px]`} placeholder="0" />
                        </div>
                      </>
                    )}
                    {(draftAction === 'mouse_move_rel' || draftAction === 'scroll' || draftAction === 'swipe') && (
                      <>
                        <div>
                          <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-dx">dx</label>
                          <input id="batch-dx" type="number" value={draftDx} onChange={(e) => setDraftDx(e.target.value)} className={`${inputClass} font-mono text-xs min-h-[36px]`} placeholder="0" />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-dy">dy</label>
                          <input id="batch-dy" type="number" value={draftDy} onChange={(e) => setDraftDy(e.target.value)} className={`${inputClass} font-mono text-xs min-h-[36px]`} placeholder="0" />
                        </div>
                      </>
                    )}
                    {(draftAction === 'key_down' || draftAction === 'key_up' || draftAction === 'key_press') && (
                      <div className="col-span-2">
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-key">キー（例: w / Ctrl+C）</label>
                        <input id="batch-key" type="text" value={draftKey} onChange={(e) => setDraftKey(e.target.value)} className={`${inputClass} font-mono text-xs min-h-[36px]`} placeholder="w" />
                      </div>
                    )}
                    {(draftAction === 'type_text' || draftAction === 'paste') && (
                      <div className="col-span-2 md:col-span-3">
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-text">テキスト</label>
                        <input id="batch-text" type="text" value={draftText} onChange={(e) => setDraftText(e.target.value)} className={`${inputClass} text-xs min-h-[36px]`} placeholder="送信する文字列" />
                      </div>
                    )}
                    {draftAction === 'system_action' && (
                      <div className="col-span-2">
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-sys">システムアクション</label>
                        <select id="batch-sys" value={draftSystemName} onChange={(e) => setDraftSystemName(e.target.value)} className={`${inputClass} font-mono text-xs min-h-[36px]`}>
                          {['home', 'back', 'recents', 'overview', 'volume_up', 'volume_down', 'power'].map((n) => (
                            <option key={n} value={n}>{n}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    {draftAction === 'pinch' && (
                      <div>
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-scale">scale（1より大=拡大, 小=縮小）</label>
                        <input id="batch-scale" type="number" step="0.1" min="0.1" value={draftScale} onChange={(e) => setDraftScale(e.target.value)} className={`${inputClass} font-mono text-xs min-h-[36px]`} placeholder="1.2" />
                      </div>
                    )}
                    {(draftAction === 'wait' || draftAction === 'long_press' || draftAction === 'swipe') && (
                      <div>
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-ms">ms</label>
                        <input id="batch-ms" type="number" value={draftMs} onChange={(e) => setDraftMs(e.target.value)} className={`${inputClass} font-mono text-xs min-h-[36px]`} placeholder="200" />
                      </div>
                    )}
                    {(draftAction === 'click' || draftAction === 'double_click' || draftAction === 'right_click' || draftAction === 'mouse_down' || draftAction === 'mouse_up') && (
                      <div>
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1" htmlFor="batch-btn">ボタン</label>
                        <select id="batch-btn" value={draftButton} onChange={(e) => setDraftButton(e.target.value as 'left' | 'right' | 'middle')} className={`${inputClass} text-xs min-h-[36px]`}>
                          <option value="left">left</option>
                          <option value="right">right</option>
                          <option value="middle">middle</option>
                        </select>
                      </div>
                    )}
                    <Button size="sm" variant="secondary" onClick={() => appendBatchAction()} disabled={batchActions.length >= 100}>
                      + アクション追加
                    </Button>
                  </div>

                  {batchActions.length > 0 && (
                    <ul className="space-y-1.5">
                      {batchActions.map((act, idx) => (
                        <li key={idx} className="flex items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 px-2.5 py-1.5 text-[11px] font-mono">
                          <span className="truncate">{idx + 1}. {JSON.stringify(act)}</span>
                          <button
                            type="button"
                            aria-label={`アクション${idx + 1}を削除`}
                            onClick={() => setBatchActions((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-slate-400 hover:text-red-600 dark:hover:text-red-400 shrink-0"
                          >
                            削除
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setBatchActions([])} disabled={batchActions.length === 0 || sendingBatch}>
                      クリア
                    </Button>
                    <Button size="sm" variant="primary" onClick={() => void sendBatchActions()} disabled={batchActions.length === 0 || sendingBatch}>
                      {sendingBatch ? '送信中...' : `まとめて送信 (${batchActions.length})`}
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
                        placeholder="C:/workspace"
                        className={`${inputClass} font-mono`}
                      />
                    </Field>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                  <div className="md:col-span-6">
                    <Field label="要約・理由（任意・承認待ち/監査用）" htmlFor="cmd-summary">
                      <input
                        id="cmd-summary"
                        type="text"
                        value={commandSummary}
                        onChange={(e) => setCommandSummary(e.target.value)}
                        placeholder="例: ビルドの確認"
                        className={inputClass}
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
                  {lastJobCommand && (
                    <ActionDetailBlock
                      command={lastJobCommand.command}
                      cwd={lastJobCommand.cwd}
                      elevated={lastJobCommand.elevated}
                      payloadSummary={lastJobCommand.summary}
                    />
                  )}
                  <pre className="rounded-lg bg-slate-950 text-slate-100 p-4 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] max-w-full min-h-[140px]">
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
                    {!sharedFilesLoaded ? (
                      <Button variant="secondary" onClick={() => void ensureSharedFiles()} disabled={sharedFilesLoading}>
                        {sharedFilesLoading ? '共有ファイルを読み込み中...' : '共有ファイル一覧を読み込む'}
                      </Button>
                    ) : (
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
                    )}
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
                <Button size="sm" variant="secondary" disabled={loadingAdminTab} onClick={() => void loadAdminOverview(selectedId, { skipCache: true })}>
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingAdminTab ? 'animate-spin' : ''}`} />
                  最新状態を取得
                </Button>
              </div>

              <section className="panel rounded-xl p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      PC ケイパビリティ（{selectedDevice ? <EntityName id={selectedDevice.id} fallback={selectedDevice.name} staticOnly /> : 'PC未選択'}）
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      PUT /api/admin/principals/{'{id}'}/capabilities。AI の briefing が参照する os / display / capabilities を設定します。
                    </p>
                  </div>
                  <Button size="sm" variant="primary" disabled={!selectedId || savingCaps} onClick={() => void handleSaveCapabilities()}>
                    <Save className="w-3.5 h-3.5" />
                    {savingCaps ? '保存中...' : '保存'}
                  </Button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                  <div className="md:col-span-3">
                    <Field label="OS" htmlFor="cap-os">
                      <select
                        id="cap-os"
                        value={capOs}
                        onChange={(e) => setCapOs(e.target.value as DeviceOS)}
                        className={`${inputClass} font-mono text-xs`}
                        disabled={!selectedId || selectedDevice?.kind === 'ai'}
                      >
                        {DEVICE_OS_OPTIONS.map((o) => (
                          <option key={o} value={o}>{o || '（未設定）'}</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="md:col-span-3">
                    <Field label="画面環境 (display)" htmlFor="cap-display">
                      <select
                        id="cap-display"
                        value={capDisplay}
                        onChange={(e) => setCapDisplay(e.target.value as DeviceDisplay)}
                        className={`${inputClass} font-mono text-xs`}
                        disabled={!selectedId}
                      >
                        {DEVICE_DISPLAY_OPTIONS.map((d) => (
                          <option key={d} value={d}>{d || '（未設定）'}</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="md:col-span-6">
                    <Field
                      label="ケイパビリティ（カンマ/空白区切り・最大32件）"
                      htmlFor="cap-list"
                      hint="英小文字・数字・_ . - の1〜64文字。例: screenshot, input, command, files, clipboard"
                    >
                      <input
                        id="cap-list"
                        type="text"
                        value={capInput}
                        onChange={(e) => setCapInput(e.target.value)}
                        placeholder="screenshot, input, command, files, clipboard"
                        className={`${inputClass} font-mono text-xs`}
                        disabled={!selectedId}
                      />
                    </Field>
                  </div>
                </div>
              </section>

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
                          <th className="px-5 py-2.5 font-medium">ジョブ / 種別</th>
                          <th className="px-4 py-2.5 font-medium">PC</th>
                          <th className="px-4 py-2.5 font-medium">依頼元</th>
                          <th className="px-4 py-2.5 font-medium">内容・コマンド</th>
                          <th className="px-4 py-2.5 font-medium">状態</th>
                          <th className="px-4 py-2.5 font-medium">更新日時</th>
                          <th className="px-5 py-2.5 font-medium text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {adminJobs.map((j) => (
                          <tr key={j.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-5 py-2.5">
                              <RefLink
                                type="job"
                                id={j.id}
                                label={j.summary || j.payload_summary || j.command || `${j.kind} ジョブ`}
                                showTypeBadge={false}
                                showCopy
                              />
                              <div className="text-slate-500">{j.kind}</div>
                            </td>
                            <td className="px-4 py-2.5">
                              <RefLink type="device" id={j.device_id} label={j.device_name} showTypeBadge={false} showCopy={false} />
                            </td>
                            <td className="px-4 py-2.5"><EntityName id={j.requester_id} fallback={j.requester_name} /></td>
                            <td className="px-4 py-2.5 max-w-[280px]">
                              <ActionDetailBlock
                                command={j.command}
                                payloadSummary={j.payload_summary}
                                actionDetail={j.action_detail}
                                cwd={j.cwd}
                                shell={j.shell}
                                timeoutSec={j.timeout_sec}
                                elevated={j.elevated}
                                windowTitle={j.window_title}
                                windowId={j.window_id}
                                app={j.app}
                                className="p-2"
                              />
                            </td>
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
