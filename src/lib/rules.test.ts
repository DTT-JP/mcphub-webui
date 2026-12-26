import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clientPixelToWindowPixel,
  isCimdClientId,
  isSafeRedirectUrl,
  normalizeHubUrl,
  simulatePermission,
  validateSettingPatch,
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

test('simulatePermission follows DTT-JP/mcphub SPEC §3 precedence', () => {
  // Deny "/" but allow "/temp" => "/temp/file.txt" allowed
  const grants = [
    { permission: 'file.read' as const, effect: 'deny' as const, path_prefix: '/' },
    { permission: 'file.read' as const, effect: 'allow' as const, path_prefix: '/temp' },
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
  // cmd.admin even if granted allow always requires approval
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
  // Emergency stop overrides everything
  assert.equal(
    simulatePermission({
      principalKind: 'ai',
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
