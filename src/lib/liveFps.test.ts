import test from 'node:test';
import assert from 'node:assert/strict';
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
  liveMaxInFlight,
  LIVE_BACKOFF_MAX_MS,
  nextLiveBackoff,
  parseStoredLiveFps,
  recommendedPresetForFps,
} from './liveFps';

test('live fps options cover 60 / 30 / 15 / 10 / 5 / 2 with intervalMs = round(1000 / fps)', () => {
  assert.deepEqual([...LIVE_FPS_OPTIONS], [60, 30, 15, 10, 5, 2]);
  assert.equal(intervalMsForFps(60), 17);
  assert.equal(intervalMsForFps(30), 33);
  assert.equal(intervalMsForFps(15), 67);
  assert.equal(intervalMsForFps(10), 100);
  assert.equal(intervalMsForFps(5), 200);
  assert.equal(intervalMsForFps(2), 500);
  assert.equal(intervalMsForFps(0), 0);
  assert.equal(intervalMsForFps(-5), 0);
  assert.equal(intervalMsForFps(Number.NaN), 0);
});

test('clampLiveFps keeps the Hub range 1..60', () => {
  assert.equal(LIVE_FPS_MIN, 1);
  assert.equal(LIVE_FPS_MAX, 60);
  assert.equal(clampLiveFps(60), 60);
  assert.equal(clampLiveFps(120), 60);
  assert.equal(clampLiveFps(0), 1);
  assert.equal(clampLiveFps(29.6), 30);
  assert.equal(clampLiveFps(Number.NaN), 1);
});

test('saved live fps restores presets and custom 1..60 values, falling back to OFF', () => {
  assert.equal(LIVE_FPS_STORAGE_KEY, 'mcphub.devices.liveFps');
  assert.equal(parseStoredLiveFps(null), 0);
  assert.equal(parseStoredLiveFps(undefined), 0);
  assert.equal(parseStoredLiveFps(''), 0);
  assert.equal(parseStoredLiveFps('0'), 0);
  assert.equal(parseStoredLiveFps('-5'), 0);
  assert.equal(parseStoredLiveFps('abc'), 0);
  assert.equal(parseStoredLiveFps('2.5'), 0);
  // Presets come back as saved, including the 60 fps choice.
  assert.equal(parseStoredLiveFps('60'), 60);
  assert.equal(parseStoredLiveFps('30'), 30);
  assert.equal(parseStoredLiveFps('15'), 15);
  assert.equal(parseStoredLiveFps('10'), 10);
  assert.equal(parseStoredLiveFps('5'), 5);
  assert.equal(parseStoredLiveFps('2'), 2);
  // Custom 1..60 values are kept; out-of-range values are clamped into 1..60.
  assert.equal(parseStoredLiveFps('1'), 1);
  assert.equal(parseStoredLiveFps('45'), 45);
  assert.equal(parseStoredLiveFps('60'), 60);
  assert.equal(parseStoredLiveFps('120'), 60);
  assert.equal(isLiveFpsPreset(60), true);
  assert.equal(isLiveFpsPreset(45), false);
  assert.equal(isLiveFpsPreset(0), false);
});

test('30 / 60 fps recommend the bandwidth-safe preset; lower fps leave the choice alone', () => {
  assert.deepEqual(recommendedPresetForFps(60), { maxWidth: 1280, quality: 'low' });
  assert.deepEqual(recommendedPresetForFps(30), { maxWidth: 1280, quality: 'low' });
  assert.equal(recommendedPresetForFps(15), null);
  assert.equal(recommendedPresetForFps(10), null);
  assert.equal(recommendedPresetForFps(5), null);
  assert.equal(recommendedPresetForFps(0), null);
});

test('selecting 30 / 60 fps only eases heavier settings down (never locks or upgrades)', () => {
  // Heavy current choice -> moved to the recommended preset.
  assert.deepEqual(autoTunedPreset(60, { maxWidth: 1920, quality: 'high' }), { maxWidth: 1280, quality: 'low' });
  assert.deepEqual(autoTunedPreset(30, { maxWidth: 1600, quality: 'medium' }), { maxWidth: 1280, quality: 'low' });
  // Already at or lighter than the recommendation -> nothing changes.
  assert.equal(autoTunedPreset(60, { maxWidth: 1280, quality: 'low' }), null);
  assert.equal(autoTunedPreset(60, { maxWidth: 960, quality: 'low' }), null);
  assert.equal(autoTunedPreset(30, { maxWidth: 960, quality: 'low' }), null);
  // A lighter width with a heavier quality only drops the quality.
  assert.deepEqual(autoTunedPreset(60, { maxWidth: 960, quality: 'high' }), { maxWidth: 960, quality: 'low' });
  // Below 30 fps nothing is touched.
  assert.equal(autoTunedPreset(15, { maxWidth: 1920, quality: 'high' }), null);
  assert.equal(autoTunedPreset(5, { maxWidth: 1920, quality: 'high' }), null);
});

test('bandwidth estimate grows with fps, width and quality and is 0 when live is off', () => {
  assert.equal(estimateLiveBandwidthMbps(0, 1280, 40), 0);
  const low = estimateLiveBandwidthMbps(60, 1280, LIVE_QUALITY_VALUE.low);
  assert.ok(low > 0);
  assert.ok(estimateLiveBandwidthMbps(60, 1280, 70) > low);
  assert.ok(estimateLiveBandwidthMbps(60, 1920, 40) > low);
  assert.ok(low > estimateLiveBandwidthMbps(30, 1280, 40));
  assert.equal(estimateLiveBandwidthMbps(30, 1920, 90) > estimateLiveBandwidthMbps(30, 1280, 90), true);
});

test('max width choices include the light 960 option and the three original widths', () => {
  assert.deepEqual([...LIVE_MAX_WIDTH_OPTIONS], [960, 1280, 1600, 1920]);
  assert.deepEqual(LIVE_QUALITY_VALUE, { low: 40, medium: 70, high: 90 });
});

test('30 / 60 fps keep two requests in flight to hide the decode gap; slower rates stay serial', () => {
  assert.equal(liveMaxInFlight(intervalMsForFps(60)), 2);
  assert.equal(liveMaxInFlight(intervalMsForFps(30)), 2);
  assert.equal(liveMaxInFlight(intervalMsForFps(15)), 1);
  assert.equal(liveMaxInFlight(intervalMsForFps(10)), 1);
  assert.equal(liveMaxInFlight(intervalMsForFps(5)), 1);
  assert.equal(liveMaxInFlight(intervalMsForFps(2)), 1);
});

test('live backoff: 429 doubles from the frame interval, capped at 2 s; other errors ~300 ms', () => {
  assert.equal(LIVE_BACKOFF_MAX_MS, 2000);
  // 60 fps: 17 ms interval -> first 429 waits 34 ms, then doubles, never beyond 2 s.
  assert.equal(nextLiveBackoff(true, 0, 17), 34);
  assert.equal(nextLiveBackoff(true, 34, 17), 68);
  assert.equal(nextLiveBackoff(true, 136, 17), 272);
  assert.equal(nextLiveBackoff(true, 1500, 17), 2000);
  assert.equal(nextLiveBackoff(true, 5000, 17), 2000);
  // 2 fps: 500 ms interval -> 1 s first backoff.
  assert.equal(nextLiveBackoff(true, 0, 500), 1000);
  // Non-rate-limit errors retry after 300 ms (or the interval when slower) and stay capped.
  assert.equal(nextLiveBackoff(false, 0, 17), 300);
  assert.equal(nextLiveBackoff(false, 0, 500), 500);
  assert.equal(nextLiveBackoff(false, 0, 5000), 2000);
});
