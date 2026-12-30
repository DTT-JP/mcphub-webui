import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatIecBytes,
  formatSettingChange,
  formatSettingHuman,
  groupVisibleSettings,
  isDangerousSetting,
  matchesSettingQuery,
  settingCategoryLabel,
  settingLimitHint,
  visibleSettings,
} from './settings';
import { validateSettingPatch } from './rules';
import type { SettingBound, SettingsMap } from '../types/mcphub';

test('formatSettingHuman converts bytes and seconds to human units (#12)', () => {
  assert.equal(formatSettingHuman(32212254720, 'バイト'), '30 GiB (32,212,254,720 バイト)');
  assert.equal(formatSettingHuman(8388608, 'バイト'), '8 MiB (8,388,608 バイト)');
  assert.equal(formatSettingHuman(86400, '秒'), '24 時間');
  assert.equal(formatSettingHuman(604800, '秒'), '7 日');
  assert.equal(formatSettingHuman(3600, '秒'), '1 時間');
  assert.equal(formatSettingHuman(90, '秒'), '1.5 分');
  assert.equal(formatSettingHuman(45, '秒'), '45 秒');
  assert.equal(formatSettingHuman(90, '日'), '90 日');
  assert.equal(formatSettingHuman(12, '時間'), '12 時間');
  assert.equal(formatSettingHuman(48, '時間'), '2 日');
  assert.equal(formatSettingHuman(16, '件'), '16 件');
  assert.equal(formatIecBytes(1024), '1 KiB');
});

test('visibleSettings hides deprecated keys and searches title/description/key (#12)', () => {
  const settings: SettingsMap = {
    shared_storage_max_bytes: {
      value: 32212254720,
      default: 32212254720,
      min: 1073741824,
      max: 1099511627776,
      title: '共有ストレージ上限',
      description: '共有ファイルが使用できるストレージの上限バイト数。',
      unit: 'バイト',
      category: 'files',
    },
    bootstrap_code_sec: {
      value: 600,
      default: 600,
      min: 60,
      max: 3600,
      title: '旧ブートストラップコード有効期間（廃止・非推奨）',
      description: '廃止された旧ブートストラップ登録のコード有効秒数。',
      unit: '秒',
      category: 'auth',
      deprecated: true,
    },
    reauth_valid_sec: {
      value: 300,
      default: 300,
      min: 60,
      max: 900,
      title: '再認証の有効期間',
      description: '重要操作の本人再認証（reauth）が有効な秒数。',
      unit: '秒',
      category: 'auth',
    },
  };
  const all = visibleSettings(settings, '');
  assert.deepEqual(all.map((e) => e.key).sort(), ['reauth_valid_sec', 'shared_storage_max_bytes']);
  // Japanese title hit
  const byTitle = visibleSettings(settings, 'ストレージ');
  assert.deepEqual(byTitle.map((e) => e.key), ['shared_storage_max_bytes']);
  // Description hit
  const byDesc = visibleSettings(settings, '本人再認証');
  assert.deepEqual(byDesc.map((e) => e.key), ['reauth_valid_sec']);
  // Raw key hit
  const byKey = visibleSettings(settings, 'reauth');
  assert.deepEqual(byKey.map((e) => e.key), ['reauth_valid_sec']);
  // Deprecated key is never shown even when searched directly
  assert.equal(visibleSettings(settings, 'bootstrap').length, 0);
});

test('groupVisibleSettings groups by Japanese category and sorts (#12)', () => {
  const settings: SettingsMap = {
    reauth_valid_sec: { value: 300, default: 300, min: 60, max: 900, title: '再認証の有効期間', description: 'd', unit: '秒', category: 'auth' },
    shared_storage_max_bytes: { value: 1, default: 1, min: 1, max: 10, title: '共有ストレージ上限', description: 'd', unit: 'バイト', category: 'files' },
    audit_retention_days: { value: 90, default: 90, min: 7, max: 365, title: '監査ログ保持日数', description: 'd', unit: '日', category: 'retention' },
  };
  const groups = groupVisibleSettings(visibleSettings(settings, ''));
  assert.deepEqual(groups.map((g) => g.label), ['認証・セッション', '共有ファイル', '保持期間・掃除']);
  assert.equal(settingCategoryLabel('unknown_cat'), 'unknown_cat');
  assert.equal(settingCategoryLabel(undefined), 'その他');
});

test('isDangerousSetting flags retention and capacity/quota limits (#12)', () => {
  const ret: SettingBound = { value: 90, default: 90, min: 7, max: 365, category: 'retention' };
  assert.equal(isDangerousSetting('audit_retention_days', ret), true);
  assert.equal(isDangerousSetting('shared_storage_max_bytes', { value: 1, default: 1, min: 1, max: 2 }), true);
  assert.equal(isDangerousSetting('challenge_sec', { value: 60, default: 60, min: 10, max: 300, category: 'auth' }), false);
});

test('formatSettingChange shows before → after with human units (#12)', () => {
  const bound: SettingBound = { value: 32212254720, default: 32212254720, min: 1, max: 1e13, unit: 'バイト', title: '共有ストレージ上限' };
  const text = formatSettingChange('shared_storage_max_bytes', bound, 32212254720, 64424509440);
  assert.match(text, /shared_storage_max_bytes: 32,212,254,720 → 64,424,509,440/);
  assert.match(text, /30 GiB.*→.*60 GiB/);
  assert.equal(matchesSettingQuery('shared_storage_max_bytes', bound, '30 gib'), false);
  assert.equal(matchesSettingQuery('shared_storage_max_bytes', bound, '共有ストレージ'), true);
});

test('live_screenshot_fps accepts 1..60 (60 saves) and rejects out-of-range values', () => {
  // mcphub v0.3.0-Suzume.7: live_screenshot_fps = {value:5, default:5, min:1, max:60}
  const current: SettingsMap = {
    live_screenshot_fps: {
      value: 5,
      default: 5,
      min: 1,
      max: 60,
      title: 'ライブ画面監視の配信フレームレート',
      description: '連続ライブ配信で PC が 1 秒あたりに撮って送るフレーム数（1〜60、既定 5）。',
      unit: 'fps',
      category: 'screen',
    },
  };
  const ok = validateSettingPatch(current, { live_screenshot_fps: '60' });
  assert.deepEqual(ok.patch, { live_screenshot_fps: 60 });
  assert.deepEqual(ok.errors, {});
  const ok30 = validateSettingPatch(current, { live_screenshot_fps: '30' });
  assert.deepEqual(ok30.patch, { live_screenshot_fps: 30 });
  const tooHigh = validateSettingPatch(current, { live_screenshot_fps: '61' });
  assert.equal(tooHigh.errors.live_screenshot_fps, '1〜60 の範囲で指定してください。');
  const tooLow = validateSettingPatch(current, { live_screenshot_fps: '0' });
  assert.equal(tooLow.errors.live_screenshot_fps, '1〜60 の範囲で指定してください。');
  const unchanged = validateSettingPatch(current, { live_screenshot_fps: '5' });
  assert.deepEqual(unchanged.patch, {});
});

test('settingLimitHint explains an older Hub whose live fps ceiling is below 60', () => {
  const v7: SettingBound = { value: 5, default: 5, min: 1, max: 60, unit: 'fps', category: 'screen' };
  assert.equal(settingLimitHint('live_screenshot_fps', v7), null, 'v0.3.0-Suzume.7 (1..60) needs no note');
  // mcphub v0.3.0-Suzume.6 capped live_screenshot_fps at 10: the screen explains why 60 cannot be saved.
  const v6: SettingBound = { value: 5, default: 5, min: 1, max: 10, unit: 'fps', category: 'screen' };
  const note = settingLimitHint('live_screenshot_fps', v6);
  assert.ok(note);
  assert.match(note ?? '', /上限は 10 fps/);
  assert.match(note ?? '', /1〜60 fps/);
  assert.match(note ?? '', /v0\.3\.0-Suzume\.7/);
  // Other settings never get the fps note.
  assert.equal(settingLimitHint('live_screenshot_quality', { value: 70, default: 70, min: 1, max: 10 }), null);
});
