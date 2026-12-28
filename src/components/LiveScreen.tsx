import { memo, useEffect, useRef, useState } from 'react';
import type { HubClientAdapter } from '../lib/api';
import { isUnsupportedApiError } from '../lib/rules';
import type { ScreenshotResult } from '../types/mcphub';
import { formatRelativeTime } from '../lib/rules';

export interface LiveScreenProps {
  client: HubClientAdapter;
  deviceId: string;
  windowId: string;
  /** Poll interval in ms (100 / 200 / 500). */
  intervalMs: number;
  /** Downscale width sent as max_width (1280 / 1600 / 1920). */
  maxWidth: number;
  /** JPEG quality 1..100. */
  quality: number;
  /** Called with the latest capture (stable callback → parent stores it in a ref, no re-render). */
  onCapture: (capture: ScreenshotResult) => void;
  /** Click on the canvas (px coords relative to the displayed canvas). */
  onImageClick: (e: React.MouseEvent<HTMLCanvasElement>) => void;
  /** Disable pointer interaction when 閲覧のみ is ON. */
  viewOnly: boolean;
}

interface DecodedFrame {
  source: CanvasImageSource;
  width: number;
  height: number;
  close?: () => void;
}

async function decodeBlob(blob: Blob): Promise<DecodedFrame | null> {
  const type = (blob.type || '').toLowerCase();
  if (typeof createImageBitmap === 'function' && !type.includes('svg')) {
    try {
      const bitmap = await createImageBitmap(blob);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // fall through to <img>
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode failed'));
      el.src = url;
    });
    const width = img.naturalWidth || 1280;
    const height = img.naturalHeight || 720;
    return { source: img, width, height, close: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

/**
 * Fast live screen viewer (#18): binary JPEG fetch → createImageBitmap → double-buffered
 * <canvas>. Kept as a memoized child so per-frame updates never re-render the large
 * DevicesView tree.
 */
export const LiveScreen = memo(function LiveScreen({
  client,
  deviceId,
  windowId,
  intervalMs,
  maxWidth,
  quality,
  onCapture,
  onImageClick,
  viewOnly,
}: LiveScreenProps) {
  const canvasA = useRef<HTMLCanvasElement>(null);
  const canvasB = useRef<HTMLCanvasElement>(null);
  const frontRef = useRef<0 | 1>(0);
  const sessionRef = useRef(0);
  const frameTimesRef = useRef<number[]>([]);
  const onCaptureRef = useRef(onCapture);
  onCaptureRef.current = onCapture;

  const [fps, setFps] = useState(0);
  const [latencyMs, setLatencyMs] = useState(0);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [errorCount, setErrorCount] = useState(0);
  const [paused, setPaused] = useState(false);
  const [liveInfo, setLiveInfo] = useState<{ captureId: string; width: number; height: number; mime: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let inFlight = false;
    let backoff = 0;
    const token = ++sessionRef.current;
    const schedule = (ms: number) => {
      if (!cancelled) timer = window.setTimeout(() => void tick(), ms);
    };

    const drawFrame = (frame: DecodedFrame, capture: ScreenshotResult) => {
      const canvases = [canvasA.current, canvasB.current];
      const front = frontRef.current;
      const target = canvases[front === 0 ? 1 : 0]; // back buffer
      const current = canvases[front];
      if (!target) return;
      if (target.width !== frame.width || target.height !== frame.height) {
        target.width = frame.width;
        target.height = frame.height;
      }
      const ctx = target.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(frame.source, 0, 0, frame.width, frame.height);
      // Double-buffer swap: show the freshly drawn canvas and hide the old one.
      target.style.display = 'block';
      target.style.zIndex = '1';
      if (current) {
        current.style.display = 'none';
        current.style.zIndex = '0';
      }
      frontRef.current = front === 0 ? 1 : 0;
      setLiveInfo({
        captureId: capture.capture_id,
        width: frame.width,
        height: frame.height,
        mime: capture.mime_type || 'image/jpeg',
      });
    };

    const tick = async () => {
      if (cancelled || token !== sessionRef.current) return;
      if (document.visibilityState === 'hidden') {
        setPaused(true);
        schedule(500);
        return;
      }
      setPaused(false);
      if (inFlight) {
        schedule(20);
        return;
      }
      inFlight = true;
      const started = performance.now();
      try {
        let blob: Blob;
        let capture: ScreenshotResult;
        try {
          const res = await client.takeLiveScreenshot(deviceId, windowId, {
            live: true,
            format: 'jpeg',
            quality,
            max_width: maxWidth,
          });
          blob = res.blob;
          capture = res.capture;
        } catch (err) {
          // Older Hub or sandbox fallback: JSON screenshot path (data URL / base64).
          if (!isUnsupportedApiError(err)) throw err;
          const res = await client.takeScreenshot(deviceId, windowId, { live: true, max_width: maxWidth, quality, format: 'jpeg' });
          const src = res.image_url || (res.image_base64 ? `data:${res.mime_type || 'image/png'};base64,${res.image_base64}` : '');
          blob = await (await fetch(src)).blob();
          capture = res;
        }
        if (cancelled || token !== sessionRef.current) return;
        const decoded = await decodeBlob(blob);
        if (!decoded) throw new Error('フレームをデコードできませんでした');
        if (cancelled || token !== sessionRef.current) {
          decoded.close?.();
          return;
        }
        drawFrame(decoded, capture);
        decoded.close?.();
        onCaptureRef.current(capture);
        // Telemetry
        const now = performance.now();
        frameTimesRef.current = [...frameTimesRef.current.filter((t) => now - t <= 2000), now];
        const times = frameTimesRef.current;
        setFps(times.length >= 2 ? Math.round(((times.length - 1) / ((times[times.length - 1] - times[0]) / 1000)) * 10) / 10 : 0);
        setLatencyMs(Math.round(now - started));
        setLastUpdated(Date.now());
        backoff = 0;
        schedule(Math.max(0, intervalMs - (performance.now() - started)));
      } catch (err) {
        if (cancelled || token !== sessionRef.current) return;
        setErrorCount((c) => c + 1);
        const payload = (err as { payload?: { status?: number; code?: string } } | null)?.payload;
        const rateLimited = payload?.status === 429 || payload?.code === 'rate_limited';
        backoff = rateLimited
          ? Math.min(5000, Math.max(backoff * 2, intervalMs * 2 || 500))
          : Math.min(3000, Math.max(300, intervalMs));
        schedule(backoff);
      } finally {
        inFlight = false;
      }
    };

    setErrorCount(0);
    frameTimesRef.current = [];
    setPaused(document.visibilityState === 'hidden');
    schedule(0);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [client, deviceId, windowId, intervalMs, maxWidth, quality]);

  // Hide the back canvas until the first frame arrives.
  useEffect(() => {
    if (canvasB.current) canvasB.current.style.display = 'none';
    if (canvasA.current) canvasA.current.style.display = 'block';
    return () => {
      sessionRef.current += 1;
    };
  }, []);

  const canvasClass = `w-full h-auto block ${viewOnly ? 'cursor-default' : 'cursor-crosshair'}`;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-sans font-medium whitespace-nowrap ${
            paused ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300' : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
          }`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${paused ? 'bg-amber-500' : 'bg-emerald-500 animate-pulse'}`} aria-hidden="true" />
          {paused ? '一時停止（タブ非表示）' : '監視中'}
        </span>
        <span>実測 {fps.toFixed(1)} fps</span>
        <span>遅延 {latencyMs} ms</span>
        <span>更新 {lastUpdated ? formatRelativeTime(new Date(lastUpdated).toISOString()) : '—'}</span>
        <span className={errorCount > 0 ? 'text-red-600 dark:text-red-400' : undefined}>エラー {errorCount} 件</span>
        <span>
          配信: {maxWidth}px 上限 / JPEG 品質 {quality}
        </span>
      </div>
      <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950 relative">
        <canvas
          ref={canvasA}
          onClick={viewOnly ? undefined : onImageClick}
          className={canvasClass}
          aria-label={`ライブ画面 ${windowId}`}
        />
        <canvas
          ref={canvasB}
          onClick={viewOnly ? undefined : onImageClick}
          className={`${canvasClass} absolute top-0 left-0`}
          aria-label={`ライブ画面 ${windowId}（バックバッファ）`}
        />
      </div>
      {liveInfo && (
        <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 break-words max-w-full">
          target: {windowId} · capture_id: {liveInfo.captureId} · {liveInfo.width}×{liveInfo.height} px · {liveInfo.mime}
          {paused ? '' : ` · ライブ ${fps.toFixed(1)} fps`}
        </p>
      )}
    </div>
  );
});
