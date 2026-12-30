import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGrantsPutPayload,
  describeAuditAction,
  formatInputActionSummary,
  isAuditNoise,
  isReadOnlyAuditAction,
  isRetryableApiError,
  isUnsupportedApiError,
  buildListQuery,
  buildWindowTextInputPayload,
  classifyApiError,
  clientPixelToWindowPixel,
  computeLockDecision,
  decodeCursorSeq,
  detectFilePreviewKind,
  encodeCursorSeq,
  fetchAllLatestAudit,
  filterAuditByPrefixes,
  filterKnownGrants,
  getMissingGlobalPermissions,
  isKnownPermission,
  getOAuthRedirectUri,
  isApprovalPending,
  isCimdClientId,
  isSafeRedirectUrl,
  isScreenTarget,
  isValidCapabilityName,
  isValidDeviceDisplay,
  isValidDeviceOs,
  isValidWindowsPath,
  joinWindowsPath,
  mergeGlobalAllowGrants,
  nextNumericEtag,
  normalizeGrantsEtag,
  normalizeHubUrl,
  normalizeSha256IfMatch,
  parentWindowsPath,
  parseCapabilitiesInput,
  simulatePermission,
  formatWindowLabel,
  decodeJobOutputChunks,
  validateSettingPatch,
  validateWindowTextInput,
} from './rules';
import { ALL_PERMISSIONS, GRANT_PRESETS, PERMISSION_LABELS, type Grant } from '../types/mcphub';

test('normalizeHubUrl enforces https except loopback', () => {
  assert.deepEqual(normalizeHubUrl('https://hub.example.com/'), { ok: true, url: 'https://hub.example.com' });
  assert.deepEqual(normalizeHubUrl('http://127.0.0.1:8080'), { ok: true, url: 'http://127.0.0.1:8080' });
  assert.equal(normalizeHubUrl('http://hub.example.com').ok, false);
  assert.equal(normalizeHubUrl('https://hub.example.com/api').ok, false);
  assert.equal(normalizeHubUrl('javascript:alert(1)').ok, false);
});

test('isSafeRedirectUrl and isCimdClientId validate OAuth URLs', () => {
  assert.equal(isSafeRedirectUrl('https://app.example.com/cb'), true);
  assert.equal(isSafeRedirectUrl('http://127.0.0.1:3456/cb'), true);
  assert.equal(isSafeRedirectUrl('http://evil.example.com/cb'), false);
  assert.equal(isSafeRedirectUrl('javascript:void(0)'), false);
  assert.equal(isCimdClientId('https://client.example.com/.well-known/oauth.json'), true);
  assert.equal(isCimdClientId('oauth_client_123'), false);
});

test('getOAuthRedirectUri reads mcphub v0.2.0 redirect_uri and rejects the obsolete redirect_url key', () => {
  const googleRedirect =
    'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-f76a0e4db7e94dc18e3cf7a1';
  // Real mcphub internal/hub/oauth.go:327 response shape
  const live = { redirect_uri: `${googleRedirect}?code=abc&state=${'A'.repeat(1052)}`, principal_id: 'p_1' };
  assert.equal(getOAuthRedirectUri(live), live.redirect_uri);
  assert.equal(isSafeRedirectUrl(getOAuthRedirectUri(live)!), true);
  assert.equal(getOAuthRedirectUri({ redirect_url: 'https://app.example.com/cb' }), undefined);
  assert.equal(getOAuthRedirectUri(null), undefined);
  assert.equal(getOAuthRedirectUri({ redirect_uri: '   ' }), undefined);
});

test('encodeCursorSeq and decodeCursorSeq match mcphub list.go cursors', () => {
  // Go: cur_ + base64.RawURLEncoding(big-endian int64)
  assert.equal(encodeCursorSeq(1), 'cur_AAAAAAAAAAE');
  assert.equal(decodeCursorSeq('cur_AAAAAAAAAAE'), 1);
  assert.equal(decodeCursorSeq(encodeCursorSeq(123456)), 123456);
  assert.equal(decodeCursorSeq('42'), 42);
  assert.equal(decodeCursorSeq('cur_bad'), undefined);
  assert.equal(decodeCursorSeq(undefined), undefined);
});

test('buildListQuery emits v0.1.8+ list parameters and skips empty values', () => {
  assert.equal(buildListQuery(undefined), '');
  assert.equal(buildListQuery(0), '');
  assert.equal(buildListQuery(12), '?after=12');
  assert.equal(
    buildListQuery({ order: 'desc', limit: 50, after: 'cur_AAAAAAAAAAE', q: 'hello world', since: '2026-01-01T00:00:00Z' }),
    '?order=desc&limit=50&after=cur_AAAAAAAAAAE&q=hello+world&since=2026-01-01T00%3A00%3A00Z',
  );
  assert.equal(buildListQuery({ q: '   ' }), '');
});

test('device capability validation mirrors mcphub v0.2.0 validCapabilityName and enums', () => {
  assert.equal(isValidDeviceOs('windows'), true);
  assert.equal(isValidDeviceOs('plan9'), false);
  assert.equal(isValidDeviceDisplay('headless'), true);
  assert.equal(isValidDeviceDisplay('crt'), false);
  assert.equal(isValidCapabilityName('command'), true);
  assert.equal(isValidCapabilityName('Bad Name'), false);
  assert.deepEqual(parseCapabilitiesInput('command, files\nclipboard command'), {
    ok: true,
    capabilities: ['command', 'files', 'clipboard'],
  });
  assert.equal(parseCapabilitiesInput('command, INVALID').ok, false);
  assert.equal(parseCapabilitiesInput(Array.from({ length: 33 }, (_, i) => `c${i}`).join(',')).ok, false);
});

test('simulatePermission follows DTT-JP/mcphub authz.go precedence', () => {
  // Owner (admin) has every permission allowed by default (D-2 forced grants / authz defaults)
  assert.equal(
    simulatePermission({
      principalKind: 'admin',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'device.view',
      grants: [],
    }).decision,
    'allow',
  );
  // Explicit deny still wins over the owner defaults
  assert.equal(
    simulatePermission({
      principalKind: 'admin',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'file.write',
      grants: [{ permission: 'file.write', effect: 'deny' }],
    }).decision,
    'deny',
  );
  assert.equal(
    simulatePermission({
      principalKind: 'admin',
      disabled: false,
      stopped: false,
      signForbidden: true,
      permission: 'screen.view',
      grants: [{ permission: 'screen.view', effect: 'allow' }],
    }).decision,
    'allow',
  );

  // Deny "/" but allow "/temp" => "/temp/file.txt" allowed
  const grants = [
    { permission: 'file.read' as const, effect: 'deny' as const, path_prefix: '/' },
    { permission: 'file.read' as const, effect: 'allow' as const, path_prefix: '/temp' },
    { permission: 'file.write' as const, effect: 'allow' as const, path_prefix: 'C:/workspace' },
    { permission: 'file.write' as const, effect: 'deny' as const, path_prefix: 'C:/workspace/locked' },
    { permission: 'cmd.admin' as const, effect: 'allow' as const },
  ];
  assert.equal(
    simulatePermission({
      principalKind: 'ai',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'file.read',
      path: '/temp/report.txt',
      grants,
    }).decision,
    'allow',
  );
  assert.equal(
    simulatePermission({
      principalKind: 'ai',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'file.read',
      path: '/secret/doc.txt',
      grants,
    }).decision,
    'deny',
  );
  // file.delete inherits file.write (AI requires approve), case-insensitive Windows paths
  assert.equal(
    simulatePermission({
      principalKind: 'ai',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'file.delete',
      path: 'c:\\workspace\\tmp.txt',
      grants,
    }).decision,
    'approve',
  );
  assert.equal(
    simulatePermission({
      principalKind: 'ai',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'file.delete',
      path: 'C:/workspace/locked/secret.txt',
      grants,
    }).decision,
    'deny',
  );
  // cmd.admin even if granted allow always requires approval for AI, but allow for admin
  assert.equal(
    simulatePermission({
      principalKind: 'ai',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'cmd.admin',
      grants,
    }).decision,
    'approve',
  );
  assert.equal(
    simulatePermission({
      principalKind: 'admin',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'cmd.admin',
      grants,
    }).decision,
    'allow',
  );
  // Emergency stop overrides everything
  assert.equal(
    simulatePermission({
      principalKind: 'admin',
      disabled: false,
      stopped: true,
      signForbidden: false,
      permission: 'file.read',
      path: '/temp/report.txt',
      grants,
    }).decision,
    'deny',
  );
});

test('v0.1.3 screen targets, Windows paths, and grant helpers', () => {
  assert.equal(isScreenTarget('screen'), true);
  assert.equal(isScreenTarget('screen:all'), true);
  assert.equal(isScreenTarget('monitor:0'), true);
  assert.equal(isScreenTarget('monitor:12'), true);
  assert.equal(isScreenTarget('monitor:abc'), false);
  assert.equal(isScreenTarget('hwnd_123'), false);

  assert.equal(isValidWindowsPath('C:/'), true);
  assert.equal(isValidWindowsPath('C:\\Users\\alice\\note.txt'), true);
  assert.equal(isValidWindowsPath('/workspace'), false);
  assert.equal(isValidWindowsPath('C:/foo/../bar'), false);

  assert.equal(joinWindowsPath('C:/', 'Users'), 'C:/Users');
  assert.equal(joinWindowsPath('C:/Users', 'alice'), 'C:/Users/alice');
  assert.equal(parentWindowsPath('C:/Users/alice'), 'C:/Users');
  assert.equal(parentWindowsPath('C:/Users'), 'C:/');
  assert.equal(parentWindowsPath('C:/'), 'C:/');

  const validHash = 'a'.repeat(64);
  assert.equal(normalizeSha256IfMatch(`"${validHash.toUpperCase()}"`), validHash);
  assert.equal(normalizeSha256IfMatch('not-a-sha'), undefined);

  const initial = [{ permission: 'file.read' as const, effect: 'allow' as const, device_id: 'dev_1' }];
  assert.deepEqual(getMissingGlobalPermissions(initial, ['file.read', 'device.view']), ['file.read', 'device.view']);
  const merged = mergeGlobalAllowGrants(initial, ['file.read', 'device.view']);
  assert.equal(merged.length, 3);
  assert.deepEqual(getMissingGlobalPermissions(merged, ['file.read', 'device.view']), []);
});

test('normalizeGrantsEtag and nextNumericEtag handle weak and unquoted ETags', () => {
  assert.equal(normalizeGrantsEtag('"1"'), '"1"');
  assert.equal(normalizeGrantsEtag('W/"2"'), '"2"');
  assert.equal(normalizeGrantsEtag('w/ "12" '), '"12"');
  assert.equal(normalizeGrantsEtag('3'), '"3"');
  assert.equal(normalizeGrantsEtag(''), undefined);
  assert.equal(normalizeGrantsEtag(null), undefined);
  assert.equal(normalizeGrantsEtag('W/""'), undefined);

  assert.equal(nextNumericEtag('"1"'), '"2"');
  assert.equal(nextNumericEtag('W/"5"'), '"6"');
  assert.equal(nextNumericEtag('9'), '"10"');
  assert.equal(nextNumericEtag('"abc"'), undefined);
  assert.equal(nextNumericEtag(undefined), undefined);
});

test('validateSettingPatch emits only modified in-range integer keys', () => {
  const current = {
    challenge_sec: { value: 60, default: 60, min: 10, max: 300 },
    reauth_valid_sec: { value: 300, default: 300, min: 60, max: 900 },
  };
  const ok = validateSettingPatch(current, { challenge_sec: '90', reauth_valid_sec: '300' });
  assert.deepEqual(ok.patch, { challenge_sec: 90 });
  assert.deepEqual(ok.errors, {});

  const bad = validateSettingPatch(current, { challenge_sec: '5', reauth_valid_sec: '300.5' });
  assert.ok(bad.errors.challenge_sec);
  assert.ok(bad.errors.reauth_valid_sec);
});

test('clientPixelToWindowPixel scales accurately to physical pixels', () => {
  assert.deepEqual(clientPixelToWindowPixel(250, 100, 500, 400, 1920, 1080), { x: 960, y: 270 });
});

test('mcphub v0.2.3 #67: permissions are the 10 remaining ones (call.create removed)', () => {
  assert.equal(ALL_PERMISSIONS.length, 10);
  assert.ok(!(ALL_PERMISSIONS as readonly string[]).includes('call.create'));
  assert.deepEqual([...ALL_PERMISSIONS], [
    'device.view',
    'screen.view',
    'input.control',
    'file.read',
    'file.write',
    'file.delete',
    'cmd.run',
    'cmd.admin',
    'mail.use',
    'ai.invoke',
  ]);
  assert.ok(!('call.create' in PERMISSION_LABELS));
  const allPreset = GRANT_PRESETS.find((p) => p.id === 'all');
  assert.ok(allPreset);
  assert.equal(allPreset?.label, '全権限（10種）');
  assert.equal(allPreset?.permissions.length, 10);
  assert.equal(isKnownPermission('call.create'), false);
  assert.equal(isKnownPermission('mail.use'), true);
  assert.equal(isKnownPermission(undefined), false);
});

test('filterKnownGrants / buildGrantsPutPayload drop stale call.create and unknown permissions (never 400 on save)', () => {
  const raw = [
    { permission: 'mail.use', effect: 'allow' },
    { permission: 'call.create', effect: 'allow' }, // stale row left by a pre-#67 Hub DB
    { permission: 'legacy.unknown', effect: 'deny' },
    { permission: 'file.read', effect: 'deny', path_prefix: '/secret', device_id: 'dev_1' },
    { permission: 'cmd.run', effect: 'bogus' },
  ] as unknown as Grant[];

  const loaded = filterKnownGrants(raw);
  assert.deepEqual(
    loaded.map((g) => g.permission),
    ['mail.use', 'file.read'],
  );

  const payload = buildGrantsPutPayload(raw);
  assert.deepEqual(payload, [
    { permission: 'mail.use', effect: 'allow' },
    { permission: 'file.read', effect: 'deny', device_id: 'dev_1', path_prefix: '/secret' },
  ]);
  // 10 known permissions all survive the save filter.
  const ten = ALL_PERMISSIONS.map((permission) => ({ permission, effect: 'allow' as const }));
  assert.equal(buildGrantsPutPayload(ten).length, 10);
  // Defensive against non-array input from older/broken responses.
  assert.deepEqual(filterKnownGrants(null), []);
  assert.deepEqual(filterKnownGrants(undefined), []);
});

test('v0.1.5 window text input validation and payloads match mcphub-agent', () => {
  assert.deepEqual(validateWindowTextInput('paste', '日本語テスト\n改行'), { ok: true, delayMs: 15 });
  assert.equal(validateWindowTextInput('paste', 'abc\0def').ok, false);
  assert.equal(validateWindowTextInput('paste', '').ok, false);

  assert.deepEqual(validateWindowTextInput('type_keys', 'Hello 123!\t\n', 999), { ok: true, delayMs: 200 });
  assert.deepEqual(validateWindowTextInput('type_keys', 'abc', -10), { ok: true, delayMs: 0 });
  assert.equal(validateWindowTextInput('type_keys', 'あいう').ok, false);

  assert.deepEqual(
    buildWindowTextInputPayload({ captureId: 'cap_1', mode: 'paste', text: 'テスト', restoreClipboard: false }),
    { capture_id: 'cap_1', action: 'paste', text: 'テスト', restore_clipboard: false },
  );
  assert.deepEqual(
    buildWindowTextInputPayload({ captureId: 'cap_1', mode: 'type_keys', text: 'hi', delayMs: 25 }),
    { capture_id: 'cap_1', action: 'type_keys', text: 'hi', delay_ms: 25 },
  );
  assert.deepEqual(
    buildWindowTextInputPayload({ captureId: 'cap_1', mode: 'text', text: 'hi' }),
    { capture_id: 'cap_1', action: 'text', text: 'hi' },
  );
});

test('isApprovalPending handles omitted state from live mcphub GET /api/admin/approvals', () => {
  assert.equal(isApprovalPending({}), true);
  assert.equal(isApprovalPending({ state: undefined }), true);
  assert.equal(isApprovalPending({ state: '' }), true);
  assert.equal(isApprovalPending({ state: 'pending' }), true);
  assert.equal(isApprovalPending({ state: 'allowed' }), false);
  assert.equal(isApprovalPending({ state: 'denied' }), false);
  assert.equal(isApprovalPending({ state: 'expired' }), false);

  const sample = [
    { seq: 1, action: 'approval.request' },
    { seq: 2, action: 'mail.send' },
    { seq: 3, action: 'board.post.create' },
    { seq: 4, action: 'device.sign' },
    { seq: 5, action: 'approval.deny' },
  ];
  assert.deepEqual(
    filterAuditByPrefixes(sample, ['approval.']).map((e) => e.seq),
    [1, 5],
  );
  assert.deepEqual(
    filterAuditByPrefixes(sample, ['board.', 'mail.', 'approval.']).map((e) => e.seq),
    [1, 2, 3, 5],
  );
});

test('fetchAllLatestAudit drains ascending pages and returns newest-first deduplicated items', async () => {
  const pages: Record<number, { items: Array<{ seq: number }>; next_after: number }> = {
    0: { items: [{ seq: 1 }, { seq: 2 }], next_after: 2 },
    2: { items: [{ seq: 2 }, { seq: 3 }, { seq: 4 }], next_after: 4 },
    4: { items: [], next_after: 4 },
  };
  const res = await fetchAllLatestAudit(async (after) => pages[typeof after === 'number' ? after : 0] ?? { items: [], next_after: after });
  assert.deepEqual(
    res.items.map((x) => x.seq),
    [4, 3, 2, 1],
  );
  assert.equal(res.nextAfter, 4);
  assert.equal(res.hitCap, false);
  assert.equal(res.pagesLoaded, 3);

  const capped = await fetchAllLatestAudit(
    async (after) => {
      const n = typeof after === 'number' ? after : 0;
      return { items: [{ seq: n + 1 }], next_after: n + 1 };
    },
    { maxPages: 2 },
  );
  assert.equal(capped.hitCap, true);
  assert.equal(capped.pagesLoaded, 2);
  assert.deepEqual(capped.items.map((x) => x.seq), [2, 1]);
});

test('detectFilePreviewKind classifies images, PDFs, text, and binary files', () => {
  assert.equal(detectFilePreviewKind('shot.png'), 'image');
  assert.equal(detectFilePreviewKind('file', 'image/webp; charset=binary'), 'image');
  assert.equal(detectFilePreviewKind('doc.pdf'), 'pdf');
  assert.equal(detectFilePreviewKind('report.md'), 'text');
  assert.equal(detectFilePreviewKind('data.csv'), 'text');
  assert.equal(detectFilePreviewKind('raw', 'application/json'), 'text');
  assert.equal(detectFilePreviewKind('archive.zip'), 'binary');
});

test('computeLockDecision enforces 2m idle, 30m active max, and 1m locked wipe', () => {
  const base = {
    lastActivityMs: 0,
    lastAuthMs: 0,
    lockedAtMs: null as number | null,
    idleLockSec: 120,
    maxSessionAuthSec: 1800,
    lockedWipeSec: 60,
  };
  const active = computeLockDecision({ ...base, nowMs: 60_000 });
  assert.equal(active.shouldLock, false);
  assert.equal(active.idleLeftSec, 60);
  assert.equal(active.maxAuthLeftSec, 1740);

  const idleLock = computeLockDecision({ ...base, nowMs: 120_000 });
  assert.equal(idleLock.shouldLock, true);
  assert.equal(idleLock.reason, 'idle');
  assert.equal(idleLock.shouldWipe, false);

  const maxAgeLock = computeLockDecision({
    ...base,
    lastActivityMs: 1_790_000,
    nowMs: 1_800_000,
  });
  assert.equal(maxAgeLock.shouldLock, true);
  assert.equal(maxAgeLock.reason, 'max_age');

  const grace = computeLockDecision({ ...base, lockedAtMs: 200_000, nowMs: 230_000 });
  assert.equal(grace.shouldLock, true);
  assert.equal(grace.shouldWipe, false);
  assert.equal(grace.wipeLeftSec, 30);

  const wipe = computeLockDecision({ ...base, lockedAtMs: 200_000, nowMs: 260_000 });
  assert.equal(wipe.shouldWipe, true);
  assert.equal(wipe.wipeLeftSec, 0);
});

test('classifyApiError distinguishes 401 signature_required vs unauthorized (hubctl parity)', () => {
  const sig = classifyApiError({
    status: 401,
    code: 'signature_required',
    message: 'signature invalid',
  });
  assert.equal(sig.title, 'Hub 側の署名拒否 (401)');
  assert.match(sig.guidance, /チャレンジ期限切れ/);

  const token = classifyApiError({
    status: 401,
    code: 'unauthorized',
    message: 'token expired',
  });
  assert.equal(token.title, 'Hub 側のトークン拒否 (401)');
  assert.match(token.guidance, /再ログイン/);

  const forbidden = classifyApiError({
    status: 403,
    code: 'forbidden',
    message: 'forbidden',
  });
  assert.match(forbidden.guidance, /オーナー \(Owner\)/);
  assert.doesNotMatch(forbidden.guidance, /明示的な権限付与が必要/);
});




test('formatInputActionSummary renders human-readable click/key/mouse/scroll summaries', () => {
  assert.equal(formatInputActionSummary({ action: 'click', button: 'left', at: { x: 540, y: 320 } }), '左クリック (540, 320)');
  assert.equal(formatInputActionSummary({ action: 'click', button: 'right', x: 10, y: 20 }), '右クリック (10, 20)');
  assert.equal(formatInputActionSummary({ action: 'double_click', at: { x: 100, y: 200 } }), 'ダブルクリック (100, 200)');
  assert.equal(
    formatInputActionSummary({ action: 'drag', from: { x: 100, y: 100 }, to: { x: 400, y: 300 } }),
    'ドラッグ (100, 100) → (400, 300)',
  );
  assert.equal(formatInputActionSummary({ action: 'drag', x1: 1, y1: 2, x2: 3, y2: 4 }), 'ドラッグ (1, 2) → (3, 4)');
  assert.equal(formatInputActionSummary({ action: 'keys', keys: ['Ctrl', 'C'] }), 'キー送信: Ctrl+C');
  assert.equal(formatInputActionSummary({ action: 'key_press', key: 'Return' }), 'キー入力: Return');
  assert.equal(formatInputActionSummary({ action: 'paste', text: 'こんにちは世界' }), '貼り付け: "こんにちは世界"');
  assert.equal(formatInputActionSummary({ action: 'type_text', text: 'hello' }), 'タイピング: "hello"');
  assert.equal(formatInputActionSummary({ action: 'type_keys', text: 'isi' }), 'タイピング: "isi"');
  assert.equal(formatInputActionSummary({ action: 'scroll', delta_y: -120 }), 'スクロール dy=-120');
  assert.equal(formatInputActionSummary({ action: 'scroll', delta_x: 30, delta_y: 120 }), 'スクロール dx=30, dy=120');
  assert.equal(formatInputActionSummary({ action: 'mouse_move_rel', dx: 5, dy: -3 }), 'マウス相対移動 dx=5, dy=-3');
  assert.equal(formatInputActionSummary({ action: 'wait', ms: 250 }), '待機 250ms');
  assert.equal(formatInputActionSummary({ action: 'system_action', name: 'home' }), 'システム操作: home');
  assert.equal(formatInputActionSummary({ action: 'long_press', x: 5, y: 6, duration_ms: 600 }), '長押し (5, 6) 600ms');
  assert.equal(formatInputActionSummary({ action: 'swipe', x1: 1, y1: 2, to: { x: 9, y: 8 } }), 'スワイプ (1, 2) → (9, 8)');
  assert.equal(formatInputActionSummary({ action: 'pinch', scale: 1.2 }), 'ピンチ scale=1.2');
});

test('formatInputActionSummary handles batch window_input payloads, JSON strings, windows and truncation', () => {
  const batch = {
    window_id: 'hwnd_1042',
    window_title: 'mcphub - Visual Studio Code',
    actions: [
      { action: 'click', button: 'left', at: { x: 540, y: 320 } },
      { action: 'keys', keys: ['Ctrl', 'C'] },
    ],
  };
  assert.equal(
    formatInputActionSummary(batch),
    '左クリック (540, 320) → キー送信: Ctrl+C · mcphub - Visual Studio Code #hwnd_1042',
  );
  assert.equal(
    formatInputActionSummary(JSON.stringify({ action: 'click', button: 'left', at: { x: 7, y: 8 } })),
    '左クリック (7, 8)',
  );
  assert.equal(formatInputActionSummary('screenshot'), 'スクリーンショット撮影');
  assert.equal(formatInputActionSummary('drop_table'), '操作: drop_table');
  assert.equal(formatInputActionSummary(null), '');
  assert.equal(formatInputActionSummary(undefined), '');
  const longText = 'a'.repeat(80);
  assert.equal(
    formatInputActionSummary({ action: 'paste', text: longText }, { maxText: 10 }),
    `貼り付け: "${'a'.repeat(10)}…"`,
  );
  // More than maxActions collapses the overflow count
  const many = Array.from({ length: 8 }, () => ({ action: 'wait', ms: 10 }));
  assert.equal(
    formatInputActionSummary(many, { maxActions: 3 }),
    '待機 10ms → 待機 10ms → 待機 10ms … ほか5件',
  );
});

test('isUnsupportedApiError only flags genuine 404/405/501/unsupported errors (never 429/5xx/network)', () => {
  const err = (status: number, code: string) => ({ payload: { status, code, message: code } });
  assert.equal(isUnsupportedApiError(err(404, 'not_found')), true);
  assert.equal(isUnsupportedApiError(err(405, 'method_not_allowed')), true);
  assert.equal(isUnsupportedApiError(err(501, 'not_implemented')), true);
  assert.equal(isUnsupportedApiError(err(400, 'unsupported')), true);
  assert.equal(isUnsupportedApiError(err(404, 'http_404')), true);
  // Transient / auth errors must NOT trigger legacy fallbacks
  assert.equal(isUnsupportedApiError(err(429, 'rate_limited')), false);
  assert.equal(isUnsupportedApiError(err(500, 'internal')), false);
  assert.equal(isUnsupportedApiError(err(503, 'unavailable')), false);
  assert.equal(isUnsupportedApiError(err(0, 'network_error')), false);
  assert.equal(isUnsupportedApiError(err(403, 'reauth_required')), false);
  assert.equal(isUnsupportedApiError(new Error('boom')), false);
  assert.equal(isUnsupportedApiError(null), false);
});

test('isRetryableApiError retries 429/network/5xx but not auth/validation errors', () => {
  const err = (status: number, code: string, retryable?: boolean) => ({ payload: { status, code, message: code, retryable } });
  assert.equal(isRetryableApiError(err(429, 'rate_limited')), true);
  assert.equal(isRetryableApiError(err(0, 'network_error')), true);
  assert.equal(isRetryableApiError(err(502, 'bad_gateway')), true);
  assert.equal(isRetryableApiError(err(400, 'bad_args')), false);
  assert.equal(isRetryableApiError(err(403, 'reauth_required', true)), false);
  assert.equal(isRetryableApiError(err(404, 'not_found')), false);
});

test('describeAuditAction and read-noise helpers classify audit rows in plain Japanese', () => {
  assert.equal(describeAuditAction('approval.allow'), '承認を許可');
  assert.equal(describeAuditAction('admin.audit.list'), '監査ログ閲覧');
  assert.equal(describeAuditAction('admin.dashboard'), 'ダッシュボード取得');
  assert.equal(describeAuditAction('something.custom'), 'something.custom');
  assert.equal(isReadOnlyAuditAction('admin.audit.list'), true);
  assert.equal(isReadOnlyAuditAction('admin.badges'), true);
  assert.equal(isReadOnlyAuditAction('admin.events.open'), true);
  assert.equal(isReadOnlyAuditAction('approval.allow'), false);
  // mcphub v0.2.3 #67 removed calls: call.* labels / admin.calls.* read-noise heuristics are gone.
  assert.equal(describeAuditAction('call.create'), 'call.create');
  assert.equal(isReadOnlyAuditAction('admin.calls.list'), false);
  assert.equal(isAuditNoise({ action: 'admin.mail.list' }), true);
  assert.equal(isAuditNoise({ action: 'admin.calls.cancel' }), false);
  // server-provided `read` wins over the action-name heuristic
  assert.equal(isAuditNoise({ action: 'admin.custom.read', read: true }), true);
  assert.equal(isAuditNoise({ action: 'admin.audit.list', read: false }), false);
});

test('formatWindowLabel matches mcphub refs.go formatWindowLabel (#22)', () => {
  assert.equal(formatWindowLabel('hwnd_1042', 'mcphub - Visual Studio Code', 'Code'), 'mcphub - Visual Studio Code（Code） #hwnd_1042');
  assert.equal(formatWindowLabel('hwnd_1042', 'メモ帳', ''), 'メモ帳 #hwnd_1042');
  assert.equal(formatWindowLabel('hwnd_5443546', '', ''), 'ウィンドウID hwnd_5443546');
  assert.equal(formatWindowLabel('screen', '', ''), '主モニタ全体');
  assert.equal(formatWindowLabel('screen:all', '', ''), '全モニタ');
  assert.equal(formatWindowLabel('monitor:2', '', ''), 'モニタ 2');
  assert.equal(formatWindowLabel('screen', '無視されるタイトル', 'app'), '主モニタ全体');
  assert.equal(formatWindowLabel('', '', ''), '');
  assert.equal(formatWindowLabel(null, null, null), '');
  // Screen/monitor labels win even with a title (backend parity)
  assert.equal(formatWindowLabel('monitor:0', 'デスクトップ', 'explorer'), 'モニタ 0');
});

test('decodeJobOutputChunks decodes base64 stdout/stderr chunks into text (#9)', () => {
  const enc = (s: string) => Buffer.from(s, 'utf8').toString('base64');
  assert.equal(decodeJobOutputChunks([]), '');
  assert.equal(decodeJobOutputChunks(undefined), '');
  assert.equal(
    decodeJobOutputChunks([
      { stream: 'stdout', data: enc('hello ') },
      { stream: 'stderr', data: enc('世界\n') },
    ]),
    'hello 世界\n',
  );
  // Invalid base64 chunks are tolerated without throwing
  assert.equal(decodeJobOutputChunks([{ stream: 'stdout', data: '!!!not-base64!!!' }]), '');
});
