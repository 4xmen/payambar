import type { DeviceKey, E2EEEncryptedPayload, E2EEEnvelope, Message } from '../types';

const MIN_KDF_ITERATIONS = 100000;
const MAX_KDF_ITERATIONS = 2000000;
const MAX_DEVICES_PER_USER = 10;

export function getCrypto(): Crypto {
  const c = typeof crypto !== 'undefined' ? crypto : (typeof window !== 'undefined' ? window.crypto : null);
  if (!c?.subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is not available');
  }
  return c;
}

// --- Encoding helpers ---

export function utf8ToBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  return bytesToBase64Url(bytes);
}

export function base64UrlToUtf8(value: string): string {
  const bytes = base64UrlToBytes(value);
  return new TextDecoder().decode(bytes);
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((b) => {
    binary += String.fromCharCode(b);
  });
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlToBytes(value: string): Uint8Array {
  const base64 =
    value.replace(/-/g, '+').replace(/_/g, '/') +
    '==='.slice((value.length + 3) % 4);
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

// --- Password-based key backup ---

export async function derivePasswordKey(
  password: string,
  saltBytes: Uint8Array,
  iterations: number
): Promise<CryptoKey> {
  const crypto = getCrypto();
  const enc = new TextEncoder().encode(password);
  const baseKey = await crypto.subtle.importKey('raw', enc as BufferSource, 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptPrivateKeyForBackup(
  privateJwk: JsonWebKey,
  password: string
): Promise<{
  enc_private_key: string;
  enc_private_key_iv: string;
  kdf_salt: string;
  kdf_iterations: number;
  kdf_alg: string;
  key_wrap_version: number;
}> {
  const crypto = getCrypto();
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const derivedKey = await derivePasswordKey(password, saltBytes, 150000);
  const encoded = new TextEncoder().encode(JSON.stringify(privateJwk));
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBytes as BufferSource },
    derivedKey,
    encoded as BufferSource
  );
  return {
    enc_private_key: bytesToBase64Url(new Uint8Array(encrypted)),
    enc_private_key_iv: bytesToBase64Url(ivBytes),
    kdf_salt: bytesToBase64Url(saltBytes),
    kdf_iterations: 150000,
    kdf_alg: 'PBKDF2-SHA256',
    key_wrap_version: 1,
  };
}

export function sanitizePublicECDHJwk(raw: unknown): JsonWebKey {
  const jwk = raw as Partial<JsonWebKey> | null | undefined;
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('invalid ECDH public JWK');
  }
  if (base64UrlToBytes(jwk.x).length !== 32 || base64UrlToBytes(jwk.y).length !== 32) {
    throw new Error('invalid ECDH coordinate length');
  }
  return {
    kty: 'EC',
    crv: 'P-256',
    x: jwk.x,
    y: jwk.y,
  };
}

function encodePublicJwk(jwk: JsonWebKey): string {
  return utf8ToBase64Url(JSON.stringify(sanitizePublicECDHJwk(jwk)));
}

let cachedPrivateKeyId = '';
let cachedPrivateCryptoKey: CryptoKey | null = null;
const publicCryptoKeyCache = new Map<string, CryptoKey>();
const MAX_PUBLIC_KEY_CACHE = 200;

async function importECDHPrivateKey(privateJwk: JsonWebKey): Promise<CryptoKey> {
  const cacheId = `${privateJwk.x || ''}:${privateJwk.y || ''}:${privateJwk.d || ''}`;
  if (cachedPrivateCryptoKey && cachedPrivateKeyId === cacheId) {
    return cachedPrivateCryptoKey;
  }
  const key = await getCrypto().subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  cachedPrivateKeyId = cacheId;
  cachedPrivateCryptoKey = key;
  return key;
}

async function importECDHPublicKeyFromB64(encoded: string): Promise<CryptoKey> {
  const cached = publicCryptoKeyCache.get(encoded);
  if (cached) return cached;
  const publicJwk = sanitizePublicECDHJwk(JSON.parse(base64UrlToUtf8(encoded)));
  const key = await getCrypto().subtle.importKey(
    'jwk',
    publicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  if (publicCryptoKeyCache.size >= MAX_PUBLIC_KEY_CACHE) {
    const oldest = publicCryptoKeyCache.keys().next().value;
    if (oldest !== undefined) publicCryptoKeyCache.delete(oldest);
  }
  publicCryptoKeyCache.set(encoded, key);
  return key;
}

async function importAesGcmKey(rawBytes: BufferSource, usages: KeyUsage[]): Promise<CryptoKey> {
  return getCrypto().subtle.importKey('raw', rawBytes, { name: 'AES-GCM' }, false, usages);
}

export async function decryptPrivateKeyBackup(
  device: Partial<DeviceKey>,
  password: string
): Promise<{
  privateJwk: JsonWebKey;
  publicJwk: JsonWebKey;
}> {
  if (
    !device?.enc_private_key ||
    !device?.enc_private_key_iv ||
    !device?.kdf_salt ||
    !device?.kdf_iterations
  ) {
    throw new Error('missing backup fields');
  }
  if (device.kdf_alg && device.kdf_alg !== 'PBKDF2-SHA256') {
    throw new Error('unsupported backup KDF algorithm');
  }
  if (device.key_wrap_version != null && device.key_wrap_version !== 1) {
    throw new Error('unsupported key wrap version');
  }
  if (device.kdf_iterations < MIN_KDF_ITERATIONS || device.kdf_iterations > MAX_KDF_ITERATIONS) {
    throw new Error('invalid KDF iteration count');
  }
  const crypto = getCrypto();
  const derivedKey = await derivePasswordKey(
    password,
    base64UrlToBytes(device.kdf_salt),
    device.kdf_iterations
  );
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64UrlToBytes(device.enc_private_key_iv) as BufferSource },
    derivedKey,
    base64UrlToBytes(device.enc_private_key) as BufferSource
  );
  const privateJwk = JSON.parse(new TextDecoder().decode(decrypted)) as JsonWebKey;
  if (typeof privateJwk?.d !== 'string') {
    throw new Error('invalid decrypted private JWK');
  }
  const publicJwk = sanitizePublicECDHJwk(privateJwk);
  if (device.public_key) {
    const serverPub = sanitizePublicECDHJwk(JSON.parse(base64UrlToUtf8(device.public_key)));
    if (serverPub.x !== publicJwk.x || serverPub.y !== publicJwk.y) {
      throw new Error('server public key does not match private key backup');
    }
  }
  return { privateJwk, publicJwk };
}

export async function deriveAesKeyFromDevice(
  privateJwk: JsonWebKey,
  device: Partial<DeviceKey>
): Promise<CryptoKey> {
  const [privateKey, recipientPublicKey] = await Promise.all([
    importECDHPrivateKey(privateJwk),
    importECDHPublicKeyFromB64(device.public_key || ''),
  ]);
  const bits = await getCrypto().subtle.deriveBits(
    { name: 'ECDH', public: recipientPublicKey },
    privateKey,
    256
  );
  return importAesGcmKey(bits as BufferSource, ['encrypt', 'decrypt']);
}

export function buildMessageAADBytes(params: {
  e2eeVersion: number;
  alg: string;
  senderId: number;
  receiverId: number;
  senderDeviceId: string;
  senderKeyId: string;
  clientMessageId: string;
  ephPub: string;
}): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify([
      params.e2eeVersion,
      params.alg,
      Number(params.senderId),
      Number(params.receiverId),
      params.senderDeviceId,
      params.senderKeyId,
      params.clientMessageId,
      params.ephPub,
    ])
  );
}

async function deriveV2WrappingKey(
  privKey1: CryptoKey,
  pubKey1: CryptoKey,
  privKey2: CryptoKey,
  pubKey2: CryptoKey,
  saltBytes: Uint8Array,
  infoStr: string
): Promise<CryptoKey> {
  const crypto = getCrypto();
  const [ss1Buf, ss2Buf] = await Promise.all([
    crypto.subtle.deriveBits({ name: 'ECDH', public: pubKey1 }, privKey1, 256),
    crypto.subtle.deriveBits({ name: 'ECDH', public: pubKey2 }, privKey2, 256),
  ]);
  const ikm = new Uint8Array(ss1Buf.byteLength + ss2Buf.byteLength);
  ikm.set(new Uint8Array(ss1Buf), 0);
  ikm.set(new Uint8Array(ss2Buf), ss1Buf.byteLength);
  const hkdfKey = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltBytes as BufferSource,
      info: new TextEncoder().encode(infoStr) as BufferSource,
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function buildEnvelopeInfo(
  senderId: number,
  senderDeviceId: string,
  senderKeyId: string,
  targetUserId: number,
  targetDeviceId: string,
  targetKeyId: string
): string {
  return `payambar-e2ee-v2|${Number(senderId)}|${senderDeviceId}|${senderKeyId}->${Number(targetUserId)}|${targetDeviceId}|${targetKeyId}`;
}

async function wrapMessageKeyForTarget(params: {
  ephPrivKey: CryptoKey;
  senderStaticPrivKey: CryptoKey;
  senderId: number;
  senderDeviceId: string;
  senderKeyId: string;
  targetUserId: number;
  targetDeviceId: string;
  targetKeyId: string;
  targetPublicKeyB64: string;
  ivBytes: Uint8Array;
  aadBytes: Uint8Array;
  mkBytes: Uint8Array;
}): Promise<E2EEEnvelope> {
  const crypto = getCrypto();
  const targetPubKey = await importECDHPublicKeyFromB64(params.targetPublicKeyB64);
  const wrapKey = await deriveV2WrappingKey(
    params.ephPrivKey,
    targetPubKey,
    params.senderStaticPrivKey,
    targetPubKey,
    params.ivBytes,
    buildEnvelopeInfo(
      params.senderId,
      params.senderDeviceId,
      params.senderKeyId,
      params.targetUserId,
      params.targetDeviceId,
      params.targetKeyId
    )
  );
  const wrapIv = crypto.getRandomValues(new Uint8Array(12));
  const wrappedBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: wrapIv as BufferSource, additionalData: params.aadBytes as BufferSource },
    wrapKey,
    params.mkBytes as BufferSource
  );
  return {
    u: params.targetUserId,
    d: params.targetDeviceId,
    k: params.targetKeyId,
    iv: bytesToBase64Url(wrapIv),
    wk: bytesToBase64Url(new Uint8Array(wrappedBuf)),
  };
}

export async function encryptTextV2(params: {
  senderId: number;
  senderPrivateJwk: JsonWebKey;
  senderPublicJwk: JsonWebKey;
  senderDeviceId: string;
  senderKeyId: string;
  receiverId: number;
  recipientDevices: Partial<DeviceKey>[];
  senderDevices?: Partial<DeviceKey>[];
  clientMessageId: string;
  plainText: string;
}): Promise<E2EEEncryptedPayload> {
  const crypto = getCrypto();
  if (!params.clientMessageId) {
    throw new Error('clientMessageId is required for E2EE v2');
  }
  const [senderStaticPriv, ephPair] = await Promise.all([
    importECDHPrivateKey(params.senderPrivateJwk),
    crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
  ]);
  const ephPub = encodePublicJwk(await crypto.subtle.exportKey('jwk', ephPair.publicKey));
  const mkBytes = crypto.getRandomValues(new Uint8Array(32));
  const mkKey = await importAesGcmKey(mkBytes as BufferSource, ['encrypt']);
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const aadBytes = buildMessageAADBytes({
    e2eeVersion: 2,
    alg: 'AES-256-GCM',
    senderId: params.senderId,
    receiverId: params.receiverId,
    senderDeviceId: params.senderDeviceId,
    senderKeyId: params.senderKeyId,
    clientMessageId: params.clientMessageId,
    ephPub,
  });
  const ciphertextBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBytes as BufferSource, additionalData: aadBytes as BufferSource },
    mkKey,
    new TextEncoder().encode(params.plainText) as BufferSource
  );

  const targets: Array<{ userId: number; device: Partial<DeviceKey> }> = [
    ...(params.recipientDevices || []).slice(0, MAX_DEVICES_PER_USER).map((device) => ({
      userId: Number(params.receiverId),
      device,
    })),
    {
      userId: Number(params.senderId),
      device: {
        device_id: params.senderDeviceId,
        key_id: params.senderKeyId,
        public_key: encodePublicJwk(params.senderPublicJwk),
      },
    },
    ...(params.senderDevices || []).slice(0, MAX_DEVICES_PER_USER).map((device) => ({
      userId: Number(params.senderId),
      device,
    })),
  ];

  const seen = new Set<string>();
  const envelopes: E2EEEnvelope[] = [];
  let hasRecipientEnvelope = false;

  for (const target of targets) {
    const devId = target.device.device_id;
    const keyId = target.device.key_id;
    const pubStr = target.device.public_key;
    if (!devId || !keyId || !pubStr) continue;
    const dedupKey = `${target.userId}:${devId}:${keyId}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    if (envelopes.length >= 20) break;

    try {
      const envelope = await wrapMessageKeyForTarget({
        ephPrivKey: ephPair.privateKey,
        senderStaticPrivKey: senderStaticPriv,
        senderId: params.senderId,
        senderDeviceId: params.senderDeviceId,
        senderKeyId: params.senderKeyId,
        targetUserId: target.userId,
        targetDeviceId: devId,
        targetKeyId: keyId,
        targetPublicKeyB64: pubStr,
        ivBytes,
        aadBytes,
        mkBytes,
      });
      envelopes.push(envelope);
      if (target.userId === Number(params.receiverId)) {
        hasRecipientEnvelope = true;
      }
    } catch {
      continue;
    }
  }

  if (!hasRecipientEnvelope) {
    throw new Error('no valid recipient device keys');
  }

  return {
    encrypted: true,
    e2ee_v: 2,
    alg: 'AES-256-GCM',
    sender_device_id: params.senderDeviceId,
    key_id: params.senderKeyId,
    iv: bytesToBase64Url(ivBytes),
    ciphertext: bytesToBase64Url(new Uint8Array(ciphertextBuffer)),
    aad: bytesToBase64Url(aadBytes),
    eph_pub: ephPub,
    envelopes,
  };
}

export async function decryptTextV2(params: {
  myUserId: number;
  myPrivateJwk: JsonWebKey;
  myDeviceId: string;
  myKeyId: string;
  senderStaticPublicKeyB64: string;
  msg: Partial<Message>;
}): Promise<string> {
  const crypto = getCrypto();
  const { msg } = params;
  if (
    msg.e2ee_v !== 2 ||
    msg.alg !== 'AES-256-GCM' ||
    !msg.sender_id ||
    !msg.receiver_id ||
    !msg.sender_device_id ||
    !msg.key_id ||
    !msg.client_message_id ||
    !msg.eph_pub ||
    !msg.aad ||
    !msg.iv ||
    !msg.ciphertext ||
    !Array.isArray(msg.envelopes)
  ) {
    throw new Error('missing E2EE v2 fields');
  }

  const expectedAadBytes = buildMessageAADBytes({
    e2eeVersion: 2,
    alg: msg.alg,
    senderId: msg.sender_id,
    receiverId: msg.receiver_id,
    senderDeviceId: msg.sender_device_id,
    senderKeyId: msg.key_id,
    clientMessageId: msg.client_message_id,
    ephPub: msg.eph_pub,
  });
  if (msg.aad !== bytesToBase64Url(expectedAadBytes)) {
    throw new Error('AAD mismatch');
  }

  const envelope = msg.envelopes.find(
    (e) =>
      Number(e.u) === Number(params.myUserId) &&
      e.d === params.myDeviceId &&
      e.k === params.myKeyId
  );
  if (!envelope) {
    throw new Error('no matching key envelope for this device');
  }

  const [myStaticPriv, ephPubKey, senderPubKey] = await Promise.all([
    importECDHPrivateKey(params.myPrivateJwk),
    importECDHPublicKeyFromB64(msg.eph_pub),
    importECDHPublicKeyFromB64(params.senderStaticPublicKeyB64),
  ]);

  const ivBytes = base64UrlToBytes(msg.iv);
  const wrapKey = await deriveV2WrappingKey(
    myStaticPriv,
    ephPubKey,
    myStaticPriv,
    senderPubKey,
    ivBytes,
    buildEnvelopeInfo(
      msg.sender_id,
      msg.sender_device_id,
      msg.key_id,
      params.myUserId,
      params.myDeviceId,
      params.myKeyId
    )
  );

  const mkBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64UrlToBytes(envelope.iv) as BufferSource, additionalData: expectedAadBytes as BufferSource },
    wrapKey,
    base64UrlToBytes(envelope.wk) as BufferSource
  );
  const mkKey = await importAesGcmKey(mkBuffer, ['decrypt']);
  const plaintextBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes as BufferSource, additionalData: expectedAadBytes as BufferSource },
    mkKey,
    base64UrlToBytes(msg.ciphertext) as BufferSource
  );
  return new TextDecoder().decode(plaintextBuffer);
}

export async function encryptTextWithDevice(
  privateJwk: JsonWebKey,
  deviceId: string,
  keyId: string,
  recipientDevice: Partial<DeviceKey>,
  plainText: string
): Promise<E2EEEncryptedPayload> {
  const crypto = getCrypto();
  const aesKey = await deriveAesKeyFromDevice(privateJwk, recipientDevice);
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plainText);
  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBytes as BufferSource },
    aesKey,
    encoded as BufferSource
  );
  return {
    encrypted: true,
    e2ee_v: 1,
    alg: 'AES-256-GCM',
    sender_device_id: deviceId,
    key_id: keyId,
    iv: bytesToBase64Url(ivBytes),
    ciphertext: bytesToBase64Url(new Uint8Array(encryptedBuffer)),
  };
}

export async function decryptTextWithDevice(
  privateJwk: JsonWebKey,
  device: Partial<DeviceKey>,
  iv: string,
  ciphertext: string
): Promise<string> {
  const crypto = getCrypto();
  const aesKey = await deriveAesKeyFromDevice(privateJwk, device);
  const plaintextBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64UrlToBytes(iv) as BufferSource },
    aesKey,
    base64UrlToBytes(ciphertext) as BufferSource
  );
  return new TextDecoder().decode(plaintextBuffer);
}

export function hasEncryptedEnvelope(msg: any): boolean {
  return Boolean(msg && msg.encrypted && msg.ciphertext && msg.iv && msg.e2ee_v);
}
