/**
 * Live screen frame-rate options and bandwidth guidance (mcphub v0.3.0-Suzume.7: up to 60 fps).
 *
 * The Hub live screenshot API takes `fps` 1..60 (older Hubs accept the field and clamp it to
 * 10), and the viewer polls one frame per request. The WebUI therefore picks a target fps and
 * derives the poll interval as `Math.round(1000 / fps)`.
 *
 * High frame rates multiply the bytes per second. Selecting 30 / 60 fps therefore nudges the
 * quality / max width to a lighter preset — but only when the current choice is heavier than
 * the recommendation, and never locked: the user can always pick any quality / width again.
 */

/**
 * Selected target frame rate: 0 = live OFF, 1..60 = frames per second
 * (any preset below, or a custom value typed in the 1..60 number input).
 */
export type LiveFps = number;
export type LiveQualityKey = 'low' | 'medium' | 'high';
export type LiveMaxWidth = 960 | 1280 | 1600 | 1920;

/** Frame rates offered as one-click presets in the live monitor select (0 = OFF is rendered separately). */
export const LIVE_FPS_OPTIONS: readonly number[] = [60, 30, 15, 10, 5, 2];

/** Hub-side fps range for continuous live delivery (v0.3.0-Suzume.7+). */
export const LIVE_FPS_MIN = 1;
export const LIVE_FPS_MAX = 60;

/** localStorage key where DevicesView saves the chosen live target fps (0 = OFF). */
export const LIVE_FPS_STORAGE_KEY = 'mcphub.devices.liveFps';

/** True when `fps` is one of the one-click preset frame rates (60 / 30 / 15 / 10 / 5 / 2). */
export function isLiveFpsPreset(fps: number): boolean {
  return LIVE_FPS_OPTIONS.includes(fps);
}

/**
 * Restore the live target fps saved in localStorage. 0 (OFF) and unparseable values
 * become 0; positive integers are clamped into the Hub range 1..60, so both presets and
 * custom fps values (e.g. 45) come back exactly as chosen.
 */
export function parseStoredLiveFps(raw: string | null | undefined): number {
  if (raw === null || raw === undefined) return 0;
  const trimmed = String(raw).trim();
  if (!/^-?\d+$/.test(trimmed)) return 0;
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n <= 0) return 0;
  return clampLiveFps(n);
}

/** JPEG quality values behind the three quality keys. */
export const LIVE_QUALITY_VALUE: Record<LiveQualityKey, number> = { low: 40, medium: 70, high: 90 };

export const LIVE_MAX_WIDTH_OPTIONS: readonly LiveMaxWidth[] = [960, 1280, 1600, 1920];

export interface LiveStreamPreset {
  maxWidth: LiveMaxWidth;
  quality: LiveQualityKey;
}

const QUALITY_RANK: Record<LiveQualityKey, number> = { low: 0, medium: 1, high: 2 };

/** Poll interval (ms) for a target fps. 0 (or invalid) = live off. */
export function intervalMsForFps(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return 0;
  return Math.max(1, Math.round(1000 / fps));
}

/** Clamp the requested fps to what the Hub accepts (1..60). */
export function clampLiveFps(fps: number): number {
  if (!Number.isFinite(fps)) return LIVE_FPS_MIN;
  return Math.min(LIVE_FPS_MAX, Math.max(LIVE_FPS_MIN, Math.round(fps)));
}

/**
 * How many live frame requests may be in flight at once. The Hub wakes each waiting
 * request with the next frame, so at 30 fps and above a second waiter hides the
 * decode/draw gap between frames (below 30 fps one serial request is enough).
 */
export function liveMaxInFlight(intervalMs: number): number {
  return intervalMs <= 34 ? 2 : 1;
}

/** Cap (ms) of the 429 / error backoff for live frame requests (was 5 s before 60 fps support). */
export const LIVE_BACKOFF_MAX_MS = 2000;

/**
 * Delay (ms) before the next live frame request after a failure. Rate limits (429) back off
 * exponentially from twice the frame interval, capped at 2 s so a burst-triggered limit no
 * longer freezes the stream for up to 5 s; other errors retry after ~300 ms.
 */
export function nextLiveBackoff(rateLimited: boolean, previousMs: number, intervalMs: number): number {
  if (rateLimited) return Math.min(LIVE_BACKOFF_MAX_MS, Math.max(previousMs * 2, intervalMs * 2 || 100));
  return Math.min(LIVE_BACKOFF_MAX_MS, Math.max(300, intervalMs));
}

/**
 * Bandwidth-safe preset recommended for a target fps, or null when the current defaults are
 * already fine. 30 fps and above recommend the lightest standard quality at 1280 px
 * (the approved "60 fps は画質 40〜50 / 最大幅 1280 寄り" line).
 */
export function recommendedPresetForFps(fps: number): LiveStreamPreset | null {
  if (fps >= 30) return { maxWidth: 1280, quality: 'low' };
  return null;
}

/**
 * The preset to apply when the user picks `fps`: only moved lighter (smaller width / lower
 * quality) when the current selection is heavier than the recommendation. Returns null when
 * nothing changes (including for fps < 30).
 */
export function autoTunedPreset(fps: number, current: LiveStreamPreset): LiveStreamPreset | null {
  const rec = recommendedPresetForFps(fps);
  if (!rec) return null;
  const maxWidth = (Math.min(current.maxWidth, rec.maxWidth) as LiveMaxWidth);
  const quality = QUALITY_RANK[current.quality] > QUALITY_RANK[rec.quality] ? rec.quality : current.quality;
  if (maxWidth === current.maxWidth && quality === current.quality) return null;
  return { maxWidth, quality };
}

/**
 * Rough bandwidth estimate in Mbps for a JPEG live stream — guidance only (screen content
 * compresses very differently: text-heavy desktops are larger, flat video smaller).
 * Model: ~ (0.01 + quality/100 * 0.13) bytes per pixel per frame at 16:9.
 */
export function estimateLiveBandwidthMbps(fps: number, maxWidth: number, quality: number): number {
  if (!Number.isFinite(fps) || fps <= 0 || !Number.isFinite(maxWidth) || maxWidth <= 0) return 0;
  const q = Math.min(100, Math.max(1, quality));
  const height = (maxWidth * 9) / 16;
  const bytesPerFrame = maxWidth * height * (0.01 + (q / 100) * 0.13);
  return Math.round(((bytesPerFrame * fps * 8) / 1_000_000) * 10) / 10;
}
