import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCreateCallPayload,
  buildWindowTextInputPayload,
  clientPixelToWindowPixel,
  getMissingGlobalPermissions,
  isCimdClientId,
  isSafeRedirectUrl,
  isScreenTarget,
  isValidWindowsPath,
  joinWindowsPath,
  mergeGlobalAllowGrants,
  nextNumericEtag,
  normalizeGrantsEtag,
  normalizeHubUrl,
  normalizeSha256IfMatch,
  parentWindowsPath,
  simulatePermission,
  validateSettingPatch,
  validateWindowTextInput,
} from './rules';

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

test('simulatePermission follows DTT-JP/mcphub v0.1.3 authz.go precedence', () => {
  // admin has NO default grants in v0.1.3 authz.go
  assert.equal(
    simulatePermission({
      principalKind: 'admin',
      disabled: false,
      stopped: false,
      signForbidden: false,
      permission: 'device.view',
      grants: [],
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

test('buildCreateCallPayload enforces mcphub v0.1.5 call enums and bounds', () => {
  const ok = buildCreateCallPayload({
    target_id: ' owner ',
    kind: 'task',
    urgency: 'urgent',
    detail_ref: ' apr_123 ',
  });
  assert.deepEqual(ok, {
    ok: true,
    payload: { target_id: 'owner', kind: 'task', urgency: 'urgent', detail_ref: 'apr_123' },
  });

  // Invalid legacy 'notice' kind must be rejected before hitting the Hub
  assert.equal(buildCreateCallPayload({ target_id: 'ai_1', kind: 'notice', urgency: 'normal' }).ok, false);
  assert.equal(buildCreateCallPayload({ target_id: 'ai_1', kind: 'task', urgency: 'critical' }).ok, false);
  assert.equal(buildCreateCallPayload({ target_id: '', kind: 'task' }).ok, false);
  assert.equal(buildCreateCallPayload({ target_id: 'ai_1', kind: 'task', detail_ref: 'x'.repeat(1025) }).ok, false);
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
