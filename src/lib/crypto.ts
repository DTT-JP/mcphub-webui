import type { KeyBackupBundle, KeyProfile, UnlockedKeyMaterial } from '../types/mcphub';

export const DEFAULT_PBKDF2_ITERATIONS = 310_000;
export const REGISTER_CHALLENGE = 'register';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getSubtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error('このブラウザ環境は WebCrypto API に対応していません（HTTPS 環境で開いてください）。');
  }
  return c.subtle;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new Error('不正な base64url 文字列です。');
  }
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  const b64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(b64);
  const buf = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function base64ToText(b64: string): string {
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return textDecoder.decode(bytes);
  } catch {
    return b64;
  }
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
  const subtle = getSubtle();
  const raw: BufferSource =
    typeof data === 'string'
      ? textEncoder.encode(data)
      : data instanceof Uint8Array
        ? new Uint8Array(data)
        : data;
  const digest = await subtle.digest('SHA-256', raw);
  return bytesToHex(new Uint8Array(digest));
}

export function buildSignedMessage(
  role: 'client' | 'user',
  challenge: string,
  method: string,
  uriWithQuery: string,
  bodySha256Hex: string,
): string {
  return ['mcphub-v1', role, challenge, method.toUpperCase(), uriWithQuery, bodySha256Hex.toLowerCase()].join('\n');
}

export async function signMcphubRequest(
  privateKey: CryptoKey,
  role: 'client' | 'user',
  challenge: string,
  method: string,
  uriWithQuery: string,
  rawBody: Uint8Array | ArrayBuffer | string,
): Promise<string> {
  const subtle = getSubtle();
  const bodyHash = await sha256Hex(rawBody);
  const msg = buildSignedMessage(role, challenge, method, uriWithQuery, bodyHash);
  // WebCrypto ECDSA signature output is raw r||s (64 bytes for P-256), accepted by DTT-JP/mcphub auth.go.
  const sig = await subtle.sign(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    privateKey,
    textEncoder.encode(msg),
  );
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function verifyMcphubSignature(
  publicKeySpkiBase64Url: string,
  signatureBase64Url: string,
  role: 'client' | 'user',
  challenge: string,
  method: string,
  uriWithQuery: string,
  rawBody: Uint8Array | ArrayBuffer | string,
): Promise<boolean> {
  const subtle = getSubtle();
  const pubKey = await subtle.importKey(
    'spki',
    base64UrlToBytes(publicKeySpkiBase64Url),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const bodyHash = await sha256Hex(rawBody);
  const msg = buildSignedMessage(role, challenge, method, uriWithQuery, bodyHash);
  return subtle.verify(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    pubKey,
    base64UrlToBytes(signatureBase64Url),
    textEncoder.encode(msg),
  );
}

export async function generateKeyPairMaterial(): Promise<{
  clientPrivateKey: CryptoKey;
  userPrivateKey: CryptoKey;
  clientPublicKey: string;
  userPublicKey: string;
}> {
  const subtle = getSubtle();
  const [clientPair, userPair] = await Promise.all([
    subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']),
    subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']),
  ]);
  const [clientSpki, userSpki] = await Promise.all([
    subtle.exportKey('spki', clientPair.publicKey),
    subtle.exportKey('spki', userPair.publicKey),
  ]);
  return {
    clientPrivateKey: clientPair.privateKey,
    userPrivateKey: userPair.privateKey,
    clientPublicKey: bytesToBase64Url(new Uint8Array(clientSpki)),
    userPublicKey: bytesToBase64Url(new Uint8Array(userSpki)),
  };
}

async function deriveAesKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey('raw', textEncoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptKeyProfile(params: {
  id?: string;
  hubUrl: string;
  clientId: string;
  name: string;
  passphrase: string;
  keys: UnlockedKeyMaterial;
  iterations?: number;
  createdAt?: string;
}): Promise<KeyProfile> {
  if (!params.passphrase || params.passphrase.length < 8) {
    throw new Error('パスフレーズは8文字以上で設定してください。');
  }
  const subtle = getSubtle();
  const iterations = params.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  const salt = new Uint8Array(new ArrayBuffer(16));
  const ivClient = new Uint8Array(new ArrayBuffer(12));
  const ivUser = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(ivClient);
  globalThis.crypto.getRandomValues(ivUser);

  const aesKey = await deriveAesKey(params.passphrase, salt, iterations);
  const [clientPkcs8, userPkcs8] = await Promise.all([
    subtle.exportKey('pkcs8', params.keys.clientPrivateKey),
    subtle.exportKey('pkcs8', params.keys.userPrivateKey),
  ]);
  const [encClient, encUser] = await Promise.all([
    subtle.encrypt({ name: 'AES-GCM', iv: ivClient }, aesKey, clientPkcs8),
    subtle.encrypt({ name: 'AES-GCM', iv: ivUser }, aesKey, userPkcs8),
  ]);

  const id = params.id ?? bytesToHex(globalThis.crypto.getRandomValues(new Uint8Array(8)));
  return {
    id,
    hubUrl: params.hubUrl,
    clientId: params.clientId,
    name: params.name,
    clientPublicKey: params.keys.clientPublicKey,
    userPublicKey: params.keys.userPublicKey,
    encryptedClientKey: bytesToBase64Url(new Uint8Array(encClient)),
    encryptedUserKey: bytesToBase64Url(new Uint8Array(encUser)),
    salt: bytesToBase64Url(salt),
    ivClient: bytesToBase64Url(ivClient),
    ivUser: bytesToBase64Url(ivUser),
    iterations,
    createdAt: params.createdAt ?? new Date().toISOString(),
  };
}

export async function decryptKeyProfile(profile: KeyProfile, passphrase: string): Promise<UnlockedKeyMaterial> {
  if (!passphrase) {
    throw new Error('パスフレーズを入力してください。');
  }
  const subtle = getSubtle();
  const salt = base64UrlToBytes(profile.salt);
  const ivClient = base64UrlToBytes(profile.ivClient);
  const ivUser = base64UrlToBytes(profile.ivUser);
  const aesKey = await deriveAesKey(passphrase, salt, profile.iterations);

  try {
    const [clientPkcs8, userPkcs8] = await Promise.all([
      subtle.decrypt({ name: 'AES-GCM', iv: ivClient }, aesKey, base64UrlToBytes(profile.encryptedClientKey)),
      subtle.decrypt({ name: 'AES-GCM', iv: ivUser }, aesKey, base64UrlToBytes(profile.encryptedUserKey)),
    ]);
    const [clientPrivateKey, userPrivateKey] = await Promise.all([
      subtle.importKey('pkcs8', clientPkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']),
      subtle.importKey('pkcs8', userPkcs8, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']),
    ]);
    return {
      clientPrivateKey,
      userPrivateKey,
      clientPublicKey: profile.clientPublicKey,
      userPublicKey: profile.userPublicKey,
    };
  } catch {
    throw new Error('パスフレーズが正しくないか、保管された鍵データが破損しています。');
  }
}

export function serializeBackupBundle(profile: KeyProfile): string {
  const bundle: KeyBackupBundle = {
    format: 'mcphub-web-key-backup-v1',
    exportedAt: new Date().toISOString(),
    profile,
  };
  return JSON.stringify(bundle, null, 2);
}

export function parseBackupBundle(jsonText: string): KeyProfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('バックアップファイルが正しい JSON 形式ではありません。');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('バックアップファイルの構造が不正です。');
  }
  const obj = parsed as Partial<KeyBackupBundle>;
  if (obj.format !== 'mcphub-web-key-backup-v1' || !obj.profile || typeof obj.profile !== 'object') {
    throw new Error('未対応のバックアップ形式です（mcphub-web-key-backup-v1 が必要です）。');
  }
  const p = obj.profile;
  const requiredStrings: (keyof KeyProfile)[] = [
    'id',
    'hubUrl',
    'clientId',
    'name',
    'clientPublicKey',
    'userPublicKey',
    'encryptedClientKey',
    'encryptedUserKey',
    'salt',
    'ivClient',
    'ivUser',
    'createdAt',
  ];
  for (const field of requiredStrings) {
    if (typeof p[field] !== 'string' || !p[field]) {
      throw new Error(`バックアップの必須項目が不足しています: ${field}`);
    }
  }
  if (typeof p.iterations !== 'number' || !Number.isFinite(p.iterations) || p.iterations < 10_000) {
    throw new Error('バックアップの反復回数（iterations）が不正です。');
  }
  return p;
}

export async function publicKeyFingerprint(spkiBase64Url: string): Promise<string> {
  const hex = await sha256Hex(base64UrlToBytes(spkiBase64Url));
  return hex.slice(0, 16).replace(/(.{4})/g, '$1:').replace(/:$/, '');
}
