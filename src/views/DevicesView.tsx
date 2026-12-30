import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveEvents } from '../hooks/useLiveEvents';
import { useIsMobile } from '../hooks/useIsMobile';
import {
  ArrowUp,
  Camera,
  ChevronLeft,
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
import { resolveClick } from '../lib/clickCoords';
import {
  buildWindowTextInputPayload,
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
import { pickAgentVersion } from '../lib/version';
import {
  LIVE_FPS_MAX,
  LIVE_FPS_MIN,
  LIVE_FPS_OPTIONS,
  LIVE_FPS_STORAGE_KEY,
  LIVE_MAX_WIDTH_OPTIONS,
  LIVE_QUALITY_VALUE,
  autoTunedPreset,
  clampLiveFps,
  estimateLiveBandwidthMbps,
  intervalMsForFps,
  isLiveFpsPreset,
  parseStoredLiveFps,
  recommendedPresetForFps,
  type LiveFps,
  type LiveMaxWidth,
  type LiveQualityKey,
} from '../lib/liveFps';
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
import { LiveScreen } from '../components/LiveScreen';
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

function readLocal(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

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
  /** #16 mobile: target/window list → tap → operation pane → back. */
  const isMobile = useIsMobile();
  const [mobileDetail, setMobileDetail] = useState(false);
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
  // mcphub v0.3.0-Suzume.7: target fps 1..60 — presets 60 / 30 / 15 / 10 / 5 / 2 plus a
  // custom 1..60 number input (intervalMs = round(1000 / fps)). The choice is saved to
  // localStorage so a 60 fps selection survives reloads (width / quality were already saved).
  const [liveFps, setLiveFps] = useState<LiveFps>(() => parseStoredLiveFps(readLocal(LIVE_FPS_STORAGE_KEY)));
  const liveIntervalMs = intervalMsForFps(liveFps);
  const liveFpsIsCustom = liveFps > 0 && !isLiveFpsPreset(liveFps);
  // Default for the custom input: 20 fps (a value not in the preset list) so picking
  // 「任意の fps」 actually stays in custom mode.
  const [liveCustomFps, setLiveCustomFps] = useState<string>(() => {
    const saved = parseStoredLiveFps(readLocal(LIVE_FPS_STORAGE_KEY));
    return String(saved > 0 && !isLiveFpsPreset(saved) ? saved : 20);
  });
  const [livePaused, setLivePaused] = useState(false);
  const [liveMaxWidth, setLiveMaxWidth] = useState<LiveMaxWidth>(() => {
    const saved = Number(readLocal('mcphub.devices.liveMaxWidth'));
    return saved === 960 || saved === 1280 || saved === 1600 || saved === 1920 ? saved : 1600;
  });
  const [liveQuality, setLiveQuality] = useState<LiveQualityKey>(() => {
    const saved = readLocal('mcphub.devices.liveQuality');
    return saved === 'low' || saved === 'medium' || saved === 'high' ? saved : 'medium';
  });
  /** Note shown after selecting a high fps nudged quality / max width lighter (always changeable). */
  const [liveAutoNote, setLiveAutoNote] = useState<string | null>(null);
  const liveFrame = null as { url: string; capture: ScreenshotResult } | null;
  const liveFrameRef = useRef<{ url: string; capture: ScreenshotResult } | null>(null);
  const liveSessionRef = useRef(0);
  const liveFrameTimesRef = useRef<number[]>([]);
  const [liveLatencyMs, setLiveLatencyMs] = useState(0);
  const [liveLastUpdated, setLiveLastUpdated] = useState<number | null>(null);
  const [liveErrorCount, setLiveErrorCount] = useState(0);
  const liveConsecutiveErrorsRef = useRef(0);
  /** Latest live frame capture (written by LiveScreen callback, read by input handlers without re-render). */
  const latestLiveCaptureRef = useRef<ScreenshotResult | null>(null);
  const onLiveCapture = useCallback((c: ScreenshotResult) => {
    latestLiveCaptureRef.current = c;
  }, []);

  // #7: 閲覧のみ (view-only) toggle — default ON for phones/tablets (coarse pointer), OFF for desktop.
  const [viewOnly, setViewOnly] = useState<boolean>(() => {
    const saved = readLocal('mcphub.devices.viewOnly');
    if (saved === 'true') return true;
    if (saved === 'false') return false;
    try {
      return window.matchMedia('(pointer: coarse)').matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('mcphub.devices.viewOnly', String(viewOnly));
    } catch {
      // ignore quota/private mode
    }
  }, [viewOnly]);
  useEffect(() => {
    try {
      window.localStorage.setItem('mcphub.devices.liveMaxWidth', String(liveMaxWidth));
      window.localStorage.setItem('mcphub.devices.liveQuality', liveQuality);
      window.localStorage.setItem(LIVE_FPS_STORAGE_KEY, String(liveFps));
    } catch {
      // ignore
    }
  }, [liveMaxWidth, liveQuality, liveFps]);
  const liveQualityNum = LIVE_QUALITY_VALUE[liveQuality];
  const liveBandwidthMbps = estimateLiveBandwidthMbps(liveFps, liveMaxWidth, liveQualityNum);

  /** Change the live target fps. For 30 / 60 fps, gently ease quality / width to the
   *  bandwidth-safe preset when the current choice is heavier — the selects stay free. */
  const handleLiveFpsChange = (next: LiveFps) => {
    // 0 = OFF; anything else is clamped to the Hub range 1..60 so a typed or stored value
    // can never send an out-of-range fps.
    const value = next <= 0 ? 0 : clampLiveFps(next);
    setLiveFps(value);
    if (value === 0) {
      setLiveAutoNote(null);
      return;
    }
    if (!isLiveFpsPreset(value)) setLiveCustomFps(String(value));
    const tuned = autoTunedPreset(value, { maxWidth: liveMaxWidth, quality: liveQuality });
    if (tuned) {
      setLiveMaxWidth(tuned.maxWidth);
      setLiveQuality(tuned.quality);
      setLiveAutoNote(
        `${value} fps は転送量が大きいので、帯域が破綻しないよう ${tuned.maxWidth}px / 品質 ${LIVE_QUALITY_VALUE[tuned.quality]} を自動選択しました（下のプルダウンでいつでも変更できます）`,
      );
    } else {
      setLiveAutoNote(null);
    }
  };

  // Clears the last live capture ref (LiveScreen owns the canvas/bitmaps).
  const clearLiveFrame = useCallback(() => {
    latestLiveCaptureRef.current = null;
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
  const liveActive = liveFps > 0;
  // #7: input handlers use the latest live frame's capture_id when live mode is running.
  const getActiveCapture = (): ScreenshotResult | null =>
    liveActive && latestLiveCaptureRef.current ? latestLiveCaptureRef.current : capture;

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
    // #7: monitor choices follow the monitors actually reported by the agent's windows.
    const monitorSet = new Set<number>();
    for (const w of windows) {
      if (typeof w.monitor === 'number' && Number.isInteger(w.monitor) && w.monitor >= 0) {
        monitorSet.add(w.monitor);
      }
    }
    if (monitorSet.size === 0) monitorSet.add(0);
    const sortedMonitors = Array.from(monitorSet).sort((a, b) => a - b);
    return [
      { id: 'screen', label: formatWindowLabel('screen'), meta: 'screen · 主モニタ全体' },
      { id: 'screen:all', label: formatWindowLabel('screen:all'), meta: 'screen:all · 全モニタ仮想デスクトップ' },
      ...sortedMonitors.map((idx) => ({
        id: `monitor:${idx}`,
        label: formatWindowLabel(`monitor:${idx}`),
        meta: `monitor:${idx} · モニタ ${idx}`,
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
        title: isScreenTarget(selectedWindowId) ? '画面全体を撮影しました' : 'スクリーンショットを撮影しました',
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
    setLiveLatencyMs(0);
    setLiveLastUpdated(null);
  }, [selectedId, selectedWindowId, clearLiveFrame]);

  // #18: live frames are fetched, decoded and drawn inside the memoized <LiveScreen> component.

  // Stop / leave live mode -> release the last Blob URL and reset telemetry.
  useEffect(() => {
    if (liveFps !== 0) return;
    liveSessionRef.current += 1;
    clearLiveFrame();
    setLivePaused(false);
    setLiveLatencyMs(0);
    setLiveLastUpdated(null);
    setLiveAutoNote(null);
  }, [liveFps, clearLiveFrame]);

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

  const handleImageClick = async (e: React.MouseEvent<HTMLImageElement | HTMLCanvasElement>) => {
    if (!client || !selectedId || !selectedWindowId) return;
    const cap = getActiveCapture();
    if (!cap) return;
    if (viewOnly) {
      pushToast({
        tone: 'info',
        title: '「閲覧のみ」がONのためクリックを送信しません',
        detail: '操作する場合は「閲覧のみ」をOFFにしてください。',
      });
      return;
    }
    // The picture is drawn with object-contain (aspect-ratio stage clamped by max-height, 1px
    // border), so the element box can include dark letterbox / pillarbox bars. Map from the
    // rectangle the frame is actually drawn into and ignore taps on the bars. `pixel` uses the
    // ORIGINAL capture rect (cap.rect), not the downscaled live frame size (cap.width/height),
    // and screen targets add rect.x / rect.y (virtual-desktop absolute contract).
    const el = e.currentTarget;
    const box = el.getBoundingClientRect();
    const isCanvas = el instanceof HTMLCanvasElement;
    const mapping = resolveClick({
      clientX: e.clientX,
      clientY: e.clientY,
      box: { left: box.left, top: box.top, width: box.width, height: box.height },
      frameWidth: isCanvas ? el.width : el.naturalWidth || cap.width,
      frameHeight: isCanvas ? el.height : el.naturalHeight || cap.height,
      captureRect: cap.rect ?? null,
      captureWidth: cap.width,
      captureHeight: cap.height,
      screenTarget: isScreenCaptureTarget,
    });
    // Tap / click on the black bar (margin) around the picture: send nothing.
    if (!mapping) return;
    const mapped = coordMode === 'normalized' ? mapping.normalized : mapping.pixel;
    setLastClickCoord(mapped);
    try {
      await client.sendWindowInput(selectedId, selectedWindowId, {
        capture_id: cap.capture_id,
        action: clickButton === 'double' ? 'double_click' : 'click',
        button: clickButton === 'double' ? 'left' : clickButton,
        at: { x: mapped.x, y: mapped.y },
        ...(coordMode === 'normalized' ? { coord_mode: 'normalized' } : {}),
      });
      pushToast({
        tone: 'info',
        title: `クリック送信 (${mapped.x}, ${mapped.y})`,
        detail: `${clickButton}${coordMode === 'normalized' ? ' · 0..1000 正規化' : ' px'} · capture_id=${cap.capture_id}`,
      });
    } catch (err) {
      handleError(err);
    }
  };

  const handleSendText = async () => {
    if (!client || !selectedId || !selectedWindowId || !inputText || viewOnly) return;
    const cap = getActiveCapture();
    if (!cap?.capture_id || cap.window_id !== selectedWindowId) {
      pushToast({
        tone: 'warning',
        title: '先に対象を撮影してください',
        detail: '文字入力には現在のフレームの capture_id が必要です。',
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
        captureId: cap.capture_id,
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
    if (!client || !selectedId || !selectedWindowId || !inputKey || viewOnly) return;
    const cap = getActiveCapture();
    if (!cap?.capture_id || cap.window_id !== selectedWindowId) {
      pushToast({
        tone: 'warning',
        title: '先に対象を撮影してください',
        detail: 'キー送信には現在のフレームの capture_id が必要です。',
      });
      return;
    }
    const keys = parseKeysInput(inputKey);
    if (keys.length === 0) return;
    try {
      await client.sendWindowInput(selectedId, selectedWindowId, {
        capture_id: cap.capture_id,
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
    if (viewOnly) {
      pushToast({ tone: 'info', title: '「閲覧のみ」がONのため送信しません', detail: '操作する場合は「閲覧のみ」をOFFにしてください。' });
      return;
    }
    if (batchActions.length === 0) {
      pushToast({ tone: 'warning', title: '送信するアクションを追加してください' });
      return;
    }
    const cap = getActiveCapture();
    const needsCapture = batchActions.some(
      (a) => !['mouse_move_rel', 'key_down', 'key_up', 'key_press', 'type_text', 'paste', 'system_action', 'wait'].includes(String(a.action)),
    );
    if (needsCapture && (!cap?.capture_id || cap.window_id !== selectedWindowId)) {
      pushToast({
        tone: 'warning',
        title: '先に対象を撮影してください',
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
      if (cap?.capture_id && cap.window_id === selectedWindowId) {
        payload.capture_id = cap.capture_id;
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
                        {pickAgentVersion(d) ? `（Agent v${pickAgentVersion(d)}）` : '（Agent v—）'}
                        {d.online === false ? ' · オフライン' : ''}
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
                {pickAgentVersion(selectedDevice) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">Agent v{pickAgentVersion(selectedDevice)}</span>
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
              <section className={`${isMobile && mobileDetail ? 'hidden' : ''} lg:col-span-4 space-y-4`}>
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
                            onClick={() => {
                              setSelectedWindowId(target.id);
                              setMobileDetail(true);
                            }}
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
                              onClick={() => {
                                setSelectedWindowId(w.window_id);
                                setMobileDetail(true);
                              }}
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

              <section className={`${isMobile && !mobileDetail ? 'hidden' : ''} lg:col-span-8 panel rounded-xl p-5 space-y-4`}>
                {isMobile && (
                  <button
                    type="button"
                    onClick={() => setMobileDetail(false)}
                    className="sm:hidden inline-flex items-center gap-1 min-h-[44px] px-1 -ml-1 text-sm font-medium text-blue-700 dark:text-blue-300"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    対象一覧へ戻る
                  </button>
                )}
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
                      disabled={viewOnly}
                      onChange={(e) => setClickButton(e.target.value as typeof clickButton)}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px] shrink-0 disabled:opacity-50"
                    >
                      <option value="left">左クリック</option>
                      <option value="double">ダブルクリック</option>
                      <option value="right">右クリック</option>
                      <option value="middle">中クリック</option>
                    </select>
                    <select
                      aria-label="クリック座標モード"
                      value={coordMode}
                      disabled={viewOnly}
                      onChange={(e) => setCoordMode(e.target.value as 'pixel' | 'normalized')}
                      title="クリック座標の送り方（pixel: 画像ピクセル / normalized: 0..1000 正規化）"
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:border-blue-500 focus:outline-none min-h-[36px] shrink-0 disabled:opacity-50"
                    >
                      <option value="pixel">座標: pixel</option>
                      <option value="normalized">座標: 0..1000 正規化</option>
                    </select>
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none px-1" title="ONの間はクリック・文字・キー送信を無効にします（誤操作防止）">
                      <input type="checkbox" checked={viewOnly} onChange={(e) => setViewOnly(e.target.checked)} />
                      <span>閲覧のみ</span>
                    </label>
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

                {/* #18: Live screen monitoring with live settings (resolution / quality / interval) */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-slate-700 dark:text-slate-300">ライブ画面監視</span>
                    <select
                      aria-label="ライブ画面監視の fps（間隔）"
                      value={liveFps === 0 ? '0' : liveFpsIsCustom ? 'custom' : String(liveFps)}
                      onChange={(e) => {
                        if (e.target.value === 'custom') {
                          const typed = clampLiveFps(Number(liveCustomFps) || 20);
                          const custom = isLiveFpsPreset(typed) ? 20 : typed;
                          setLiveCustomFps(String(custom));
                          handleLiveFpsChange(custom);
                        } else {
                          handleLiveFpsChange(Number(e.target.value));
                        }
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 min-h-[36px]"
                    >
                      <option value={0}>OFF</option>
                      {LIVE_FPS_OPTIONS.map((f) => (
                        <option key={f} value={f}>
                          {f} fps（{intervalMsForFps(f)}ms 間隔）{f >= 60 ? ' — 高帯域・条件次第' : f >= 30 ? ' — なめらか・推奨' : ''}
                        </option>
                      ))}
                      <option value="custom">
                        任意の fps（{LIVE_FPS_MIN}〜{LIVE_FPS_MAX}）{liveFpsIsCustom ? ` — 現在 ${liveFps} fps` : ''}
                      </option>
                    </select>
                    {liveFpsIsCustom && (
                      <label className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
                        任意 fps
                        <input
                          type="number"
                          inputMode="numeric"
                          min={LIVE_FPS_MIN}
                          max={LIVE_FPS_MAX}
                          step={1}
                          aria-label={`ライブ画面監視の任意 fps（${LIVE_FPS_MIN}〜${LIVE_FPS_MAX}）`}
                          value={liveCustomFps}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setLiveCustomFps(raw);
                            const n = Number(raw);
                            if (/^\d+$/.test(raw.trim()) && n >= LIVE_FPS_MIN && n <= LIVE_FPS_MAX && n !== liveFps) {
                              handleLiveFpsChange(n);
                            }
                          }}
                          onBlur={() => {
                            const n = Number(liveCustomFps);
                            const clamped = clampLiveFps(Number.isFinite(n) && n > 0 ? n : 20);
                            setLiveCustomFps(String(clamped));
                            if (clamped !== liveFps) handleLiveFpsChange(clamped);
                          }}
                          className="w-16 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs text-right font-mono tabular-nums text-slate-900 dark:text-slate-100 min-h-[36px]"
                        />
                        fps（{LIVE_FPS_MIN}〜{LIVE_FPS_MAX}）
                      </label>
                    )}
                    <select
                      aria-label="ライブの解像度（max_width）"
                      value={liveMaxWidth}
                      onChange={(e) => {
                        setLiveMaxWidth(Number(e.target.value) as LiveMaxWidth);
                        setLiveAutoNote(null);
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 min-h-[36px]"
                    >
                      {LIVE_MAX_WIDTH_OPTIONS.map((w) => (
                        <option key={w} value={w}>
                          解像度 {w}px{w === 960 ? '（軽量）' : ''}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="ライブの画質（JPEG quality）"
                      value={liveQuality}
                      onChange={(e) => {
                        setLiveQuality(e.target.value as LiveQualityKey);
                        setLiveAutoNote(null);
                      }}
                      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 min-h-[36px]"
                    >
                      <option value="low">品質 低 ({LIVE_QUALITY_VALUE.low})</option>
                      <option value="medium">品質 中 ({LIVE_QUALITY_VALUE.medium})</option>
                      <option value="high">品質 高 ({LIVE_QUALITY_VALUE.high})</option>
                    </select>
                    {liveFps > 0 && (
                      <Button size="sm" variant="danger" className="ml-auto" onClick={() => handleLiveFpsChange(0)}>
                        <Square className="w-3 h-3" />
                        停止
                      </Button>
                    )}
                  </div>
                  {liveFps > 0 && (
                    <div className="space-y-1">
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        バイナリ（JPEG）受信 → createImageBitmap → canvas 二重バッファで描画します。タブを隠すと自動で一時停止し、429 や通信エラーはバックオフして自動再開します。FPS・遅延は映像の上に表示されます。
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        目標 {liveFps} fps（{liveIntervalMs}ms 間隔・Hub へ fps={liveFps} を送信）· 帯域目安 約 {liveBandwidthMbps} Mbps（{liveMaxWidth}px / 品質 {liveQualityNum} / {liveFps} fps・内容で変動）
                      </p>
                      {recommendedPresetForFps(liveFps) && (
                        <p className="text-[11px] rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 px-2 py-1 text-amber-800 dark:text-amber-300">
                          高 fps では 1 秒あたりの転送量が増えます（30 fps 以上は {recommendedPresetForFps(liveFps)!.maxWidth}px / 品質 {LIVE_QUALITY_VALUE[recommendedPresetForFps(liveFps)!.quality]} を推奨）。重い・途切れる場合は 解像度 1280px（または 960px）・品質 低 (40) に下げるか、30 fps を試してください。
                        </p>
                      )}
                      {liveAutoNote && (
                        <p className="text-[11px] text-slate-600 dark:text-slate-300">{liveAutoNote}</p>
                      )}
                    </div>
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

                {viewOnly && (
                  <p className="text-xs text-amber-800 dark:text-amber-300 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 px-3 py-2 break-words">
                    閲覧のみがONです。クリック・文字入力・キー送信は無効になっています（OFFにすると画面全体 {formatWindowLabel(selectedWindowId)} でも操作できます）。ウィンドウ操作（移動・リサイズ・最小化など）は画面全体では利用できません。
                  </p>
                )}

                {liveFps > 0 ? (
                  <LiveScreen
                    client={client!}
                    deviceId={selectedId}
                    windowId={selectedWindowId}
                    fps={liveFps}
                    intervalMs={liveIntervalMs}
                    maxWidth={liveMaxWidth}
                    quality={liveQualityNum}
                    onCapture={onLiveCapture}
                    onImageClick={(e) => void handleImageClick(e)}
                    viewOnly={viewOnly}
                  />
                ) : shownCapture ? (
                  <div className="space-y-2">
                    <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950">
                      <img
                        src={shownCapture.image_url}
                        alt={`撮影対象 ${shownCapture.window_id} のスクリーンショット`}
                        onClick={(e) => void handleImageClick(e)}
                        className={`w-full h-auto block ${viewOnly ? 'cursor-default' : 'cursor-crosshair'}`}
                        referrerPolicy="no-referrer"
                      />
                    </div>
                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 break-words max-w-full">
                      target: {formatWindowLabel(shownCapture.window_id, windows.find((w) => w.window_id === shownCapture.window_id)?.title, windows.find((w) => w.window_id === shownCapture.window_id)?.process)} · capture_id: {shownCapture.capture_id} · {shownCapture.width}×{shownCapture.height} px
                      {shownCapture.dpi ? ` · ${shownCapture.dpi} DPI` : ''}
                      {lastClickCoord ? ` · 直前クリック (${lastClickCoord.x}, ${lastClickCoord.y})` : ''}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 py-16 text-center text-sm text-slate-500 dark:text-slate-400">
                    左の「画面全体」または「ウィンドウ一覧」から対象を選び、「原寸撮影」を実行するかライブ監視を開始してください。
                  </div>
                )}

                <div className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-3">
                    <select
                      aria-label="文字入力方式"
                      value={inputMode}
                      disabled={viewOnly}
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
                          disabled={viewOnly}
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
                          disabled={viewOnly}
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
                        disabled={viewOnly}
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
                        disabled={!selectedWindowId || !inputText || viewOnly}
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
                        disabled={viewOnly}
                        onChange={(e) => setInputKey(e.target.value)}
                        placeholder="例: Ctrl+C, Return"
                        className={`${inputClass} font-mono`}
                      />
                      <Button
                        variant="secondary"
                        disabled={!selectedWindowId || !inputKey || viewOnly}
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
                  <div className="overflow-x-auto mobile-cards">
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
                  <div className="overflow-x-auto mobile-cards">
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
                  <div className="overflow-x-auto mobile-cards">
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
