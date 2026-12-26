import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSignedMessage,
  decryptKeyProfile,
  encryptKeyProfile,
  generateKeyPairMaterial,
  parseBackupBundle,
  serializeBackupBundle,
  sha256Hex,
  signMcphubRequest,
  verifyMcphubSignature,
} from './crypto';

test('buildSignedMessage matches mcphub-v1 canonical format with no trailing newline', () => {
  const msg = buildSignedMessage('client', 'abc123', 'post', '/api/admin/audit?after=10', 'deadbeef');
  assert.equal(
    msg,
    'mcphub-v1\nclient\nabc123\nPOST\n/api/admin/audit?after=10\ndeadbeef',
  );
  assert.equal(msg.endsWith('\n'), false);
});

test('sha256Hex returns lowercase empty string digest', async () => {
  const emptyHash = await sha256Hex('');
  assert.equal(emptyHash, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('ECDSA P-256 dual-signature sign and verify round-trips cleanly', async () => {
  const keys = await generateKeyPairMaterial();
  const body = JSON.stringify({ client_id: 'cli_1' });
  const clientSig = await signMcphubRequest(
    keys.clientPrivateKey,
    'client',
    'chal_01',
    'POST',
    '/api/v1/auth/login',
    body,
  );
  const userSig = await signMcphubRequest(
    keys.userPrivateKey,
    'user',
    'chal_01',
    'POST',
    '/api/v1/auth/login',
    body,
  );

  assert.equal(
    await verifyMcphubSignature(keys.clientPublicKey, clientSig, 'client', 'chal_01', 'POST', '/api/v1/auth/login', body),
    true,
  );
  assert.equal(
    await verifyMcphubSignature(keys.userPublicKey, userSig, 'user', 'chal_01', 'POST', '/api/v1/auth/login', body),
    true,
  );
  // Tampered challenge or wrong role must fail
  assert.equal(
    await verifyMcphubSignature(keys.clientPublicKey, clientSig, 'user', 'chal_01', 'POST', '/api/v1/auth/login', body),
    false,
  );
  assert.equal(
    await verifyMcphubSignature(keys.clientPublicKey, clientSig, 'client', 'chal_02', 'POST', '/api/v1/auth/login', body),
    false,
  );
});

test('AES-GCM encrypted key profile round-trips and rejects wrong passphrase', async () => {
  const keys = await generateKeyPairMaterial();
  const profile = await encryptKeyProfile({
    hubUrl: 'https://hub.example.com',
    clientId: 'cli_test',
    name: 'Test Browser',
    passphrase: 'strong-passphrase-123',
    keys,
    iterations: 20_000,
  });

  const json = serializeBackupBundle(profile);
  const restored = parseBackupBundle(json);
  const unlocked = await decryptKeyProfile(restored, 'strong-passphrase-123');
  const sig = await signMcphubRequest(unlocked.userPrivateKey, 'user', 'register', 'POST', '/api/v1/auth/bootstrap', '{}');
  assert.equal(
    await verifyMcphubSignature(restored.userPublicKey, sig, 'user', 'register', 'POST', '/api/v1/auth/bootstrap', '{}'),
    true,
  );

  await assert.rejects(() => decryptKeyProfile(restored, 'wrong-passphrase'));
});
