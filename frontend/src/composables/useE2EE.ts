import { reactive } from 'vue';
import type { DeviceKey, E2EEEncryptedPayload, E2EEState, Message } from '../types';
import { API_URL, authHeaders } from '../services/api';
import {
  decryptPrivateKeyBackup,
  decryptTextV2,
  decryptTextWithDevice,
  encryptPrivateKeyForBackup,
  encryptTextV2,
  sanitizePublicECDHJwk,
  utf8ToBase64Url,
} from '../services/e2ee';

const TTL_POPULATED_MS = 30000;
const TTL_EMPTY_MS = 3000;

interface LocalIdentity {
  privateJwk: JsonWebKey;
  publicJwk: JsonWebKey;
  deviceId: string;
  keyId: string;
}

const e2ee = reactive<E2EEState>({
  enabled: true,
  ready: false,
  ownerUserId: null,
  deviceId: '',
  keyId: '',
  privateJwk: null,
  publicJwk: null,
  recipientKeys: {},
  recipientKeyPromises: {},
  recipientKeyMeta: {},
  noKeyWarnedRecipients: {},
});

let readyPromise: Promise<boolean> | null = null;
let readyPromiseUserId: number | null = null;
let selfDevicesCache: DeviceKey[] = [];
let selfDevicesFetchedAt = 0;
let selfDevicesOwnerId: number | null = null;

function filterECDHDevices(devices: unknown): DeviceKey[] {
  if (!Array.isArray(devices)) return [];
  return devices.filter(
    (d): d is DeviceKey =>
      Boolean(d) &&
      typeof d === 'object' &&
      String((d as DeviceKey).algorithm || '').toUpperCase() === 'ECDH-P256' &&
      Boolean((d as DeviceKey).public_key)
  );
}

function persistStoredKeys(userId: number, identity: LocalIdentity) {
  const prefix = `payambar:e2ee:${userId}`;
  localStorage.setItem(`${prefix}:private_jwk`, JSON.stringify(identity.privateJwk));
  localStorage.setItem(`${prefix}:public_jwk`, JSON.stringify(identity.publicJwk));
  localStorage.setItem(`${prefix}:device_id`, identity.deviceId);
  localStorage.setItem(`${prefix}:key_id`, identity.keyId);
}

function loadStoredKeysForUser(userId: number): LocalIdentity | null {
  const prefix = `payambar:e2ee:${userId}`;
  const storedPrivate = localStorage.getItem(`${prefix}:private_jwk`);
  const storedPublic = localStorage.getItem(`${prefix}:public_jwk`);
  const storedDeviceId = localStorage.getItem(`${prefix}:device_id`);
  const storedKeyId = localStorage.getItem(`${prefix}:key_id`);
  if (!storedPrivate || !storedPublic || !storedDeviceId || !storedKeyId) {
    return null;
  }
  try {
    const privateJwk = JSON.parse(storedPrivate) as JsonWebKey;
    const publicJwk = sanitizePublicECDHJwk(JSON.parse(storedPublic));
    if (typeof privateJwk?.d !== 'string') return null;
    return {
      privateJwk,
      publicJwk,
      deviceId: storedDeviceId,
      keyId: storedKeyId,
    };
  } catch {
    return null;
  }
}

function applyIdentity(userId: number, identity: LocalIdentity) {
  e2ee.privateJwk = identity.privateJwk;
  e2ee.publicJwk = identity.publicJwk;
  e2ee.deviceId = identity.deviceId;
  e2ee.keyId = identity.keyId;
  e2ee.ownerUserId = userId;
}

export function useE2EE() {
  function resetE2EEState() {
    e2ee.ready = false;
    e2ee.ownerUserId = null;
    e2ee.deviceId = '';
    e2ee.keyId = '';
    e2ee.privateJwk = null;
    e2ee.publicJwk = null;
    e2ee.recipientKeys = {};
    e2ee.recipientKeyPromises = {};
    e2ee.recipientKeyMeta = {};
    e2ee.noKeyWarnedRecipients = {};
    readyPromise = null;
    readyPromiseUserId = null;
    selfDevicesCache = [];
    selfDevicesFetchedAt = 0;
    selfDevicesOwnerId = null;
  }

  async function getMyDeviceKeys(token: string, forceRefresh = false): Promise<DeviceKey[]> {
    const currentOwner = e2ee.ownerUserId;
    if (
      !forceRefresh &&
      currentOwner != null &&
      selfDevicesOwnerId === currentOwner &&
      selfDevicesCache.length > 0 &&
      Date.now() - selfDevicesFetchedAt < TTL_POPULATED_MS
    ) {
      return selfDevicesCache;
    }
    try {
      const res = await fetch(`${API_URL}/keys/devices/self`, {
        headers: authHeaders(token),
      });
      if (!res.ok) return [];
      const data = await res.json();
      const devices = filterECDHDevices(data.devices);
      selfDevicesCache = devices;
      selfDevicesFetchedAt = Date.now();
      selfDevicesOwnerId = currentOwner;
      return devices;
    } catch {
      return [];
    }
  }

  async function getUserDeviceKeys(
    token: string,
    userId: number,
    forceRefresh = false
  ): Promise<DeviceKey[]> {
    const meta = e2ee.recipientKeyMeta[userId];
    if (!forceRefresh && e2ee.recipientKeys[userId] && meta && Date.now() - meta.fetchedAt < meta.ttl) {
      return e2ee.recipientKeys[userId];
    }
    const existingPromise = e2ee.recipientKeyPromises[userId];
    if (!forceRefresh && existingPromise) {
      return existingPromise;
    }

    const fetchPromise = (async () => {
      const res = await fetch(`${API_URL}/keys/users/${userId}/devices`, {
        headers: authHeaders(token),
      });
      if (!res.ok) throw new Error('failed to fetch device keys');
      const data = await res.json();
      const devices = filterECDHDevices(data.devices);
      e2ee.recipientKeys[userId] = devices;
      e2ee.recipientKeyMeta[userId] = {
        fetchedAt: Date.now(),
        ttl: devices.length ? TTL_POPULATED_MS : TTL_EMPTY_MS,
      };
      return devices;
    })();

    e2ee.recipientKeyPromises[userId] = fetchPromise.finally(() => {
      delete e2ee.recipientKeyPromises[userId];
    });

    return fetchPromise;
  }

  async function getRecipientDeviceKey(
    token: string,
    userId: number,
    options?: { keyId?: string | null; deviceId?: string | null }
  ): Promise<DeviceKey | null> {
    let devices = await getUserDeviceKeys(token, userId);
    if (!devices.length) return null;

    if (options?.keyId || options?.deviceId) {
      const match = (list: DeviceKey[]) =>
        list.find(
          (d) =>
            (!options.keyId || d.key_id === options.keyId) &&
            (!options.deviceId || d.device_id === options.deviceId)
        ) || null;
      return match(devices) || match(await getUserDeviceKeys(token, userId, true));
    }

    return devices[0] || null;
  }

  async function ensureE2EEReady(
    token: string | null,
    userId: number | null,
    authPassword = ''
  ): Promise<boolean> {
    if (!e2ee.enabled || typeof window === 'undefined' || !window.crypto?.subtle || !token || !userId) {
      return false;
    }

    if (
      e2ee.ready &&
      e2ee.privateJwk &&
      e2ee.publicJwk &&
      Number(e2ee.ownerUserId) === Number(userId)
    ) {
      return true;
    }

    if (readyPromise && Number(readyPromiseUserId) === Number(userId)) {
      return readyPromise;
    }

    readyPromiseUserId = Number(userId);
    readyPromise = (async () => {
      if (Number(e2ee.ownerUserId) !== Number(userId)) {
        resetE2EEState();
        readyPromiseUserId = Number(userId);
      }

      let identity = loadStoredKeysForUser(userId);
      let keysFromExistingSource = Boolean(identity);

      if (!identity && authPassword) {
        const myDevices = await getMyDeviceKeys(token, true);
        const backupDevice = myDevices.find((d) => d.enc_private_key);
        if (backupDevice) {
          try {
            const { privateJwk, publicJwk } = await decryptPrivateKeyBackup(
              backupDevice,
              authPassword
            );
            identity = {
              privateJwk,
              publicJwk,
              deviceId: backupDevice.device_id,
              keyId: backupDevice.key_id,
            };
            persistStoredKeys(userId, identity);
            keysFromExistingSource = true;
          } catch (err) {
            console.warn('Failed to decrypt backed up key', err);
          }
        }
      }

      if (!identity) {
        const keyPair = await window.crypto.subtle.generateKey(
          { name: 'ECDH', namedCurve: 'P-256' },
          true,
          ['deriveBits']
        );
        identity = {
          privateJwk: await window.crypto.subtle.exportKey('jwk', keyPair.privateKey),
          publicJwk: sanitizePublicECDHJwk(
            await window.crypto.subtle.exportKey('jwk', keyPair.publicKey)
          ),
          deviceId:
            typeof window.crypto.randomUUID === 'function'
              ? window.crypto.randomUUID()
              : `web-${Date.now()}`,
          keyId: `k-${Date.now()}`,
        };
        persistStoredKeys(userId, identity);
      }

      applyIdentity(userId, identity);

      let backupPayload: Record<string, unknown> = {};
      if (authPassword) {
        try {
          backupPayload = await encryptPrivateKeyForBackup(identity.privateJwk, authPassword);
        } catch (err) {
          console.warn('Encrypt private key for backup failed', err);
        }
      }

      try {
        const res = await fetch(`${API_URL}/keys/devices`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders(token),
          },
          body: JSON.stringify({
            device_id: identity.deviceId,
            algorithm: 'ECDH-P256',
            public_key: utf8ToBase64Url(JSON.stringify(identity.publicJwk)),
            key_id: identity.keyId,
            ...backupPayload,
          }),
        });
        if (!res.ok) throw new Error('Device key publish failed');
        selfDevicesFetchedAt = 0;
      } catch (err) {
        console.warn('Failed to publish device key:', err);
        if (!keysFromExistingSource) {
          return false;
        }
      }

      e2ee.ready = true;
      return true;
    })().finally(() => {
      readyPromise = null;
      readyPromiseUserId = null;
    });

    return readyPromise;
  }

  async function encryptTextMessage(
    token: string,
    receiverId: number,
    plainText: string,
    clientMessageId = ''
  ): Promise<E2EEEncryptedPayload | null> {
    try {
      if (readyPromise) {
        await readyPromise.catch(() => false);
      }
      if (!e2ee.ready || !e2ee.privateJwk || !e2ee.publicJwk || !e2ee.ownerUserId) return null;
      const [recipientDevices, selfDevices] = await Promise.all([
        getUserDeviceKeys(token, receiverId),
        getMyDeviceKeys(token),
      ]);
      if (!recipientDevices.length) return null;
      return encryptTextV2({
        senderId: Number(e2ee.ownerUserId),
        senderPrivateJwk: e2ee.privateJwk,
        senderPublicJwk: e2ee.publicJwk,
        senderDeviceId: e2ee.deviceId,
        senderKeyId: e2ee.keyId,
        receiverId: Number(receiverId),
        recipientDevices,
        senderDevices: selfDevices,
        clientMessageId: clientMessageId || `client-${Date.now()}`,
        plainText,
      });
    } catch (err) {
      console.warn('E2EE encryption failed, will send plaintext:', err);
      return null;
    }
  }

  async function maybeDecryptMessage(
    token: string,
    myUserId: number,
    msg: Message
  ): Promise<Message> {
    if (!msg?.encrypted || !msg?.ciphertext || !msg?.iv) return msg;
    try {
      if (readyPromise) {
        await readyPromise.catch(() => false);
      }
      if (!e2ee.privateJwk && myUserId && typeof window !== 'undefined') {
        const stored = loadStoredKeysForUser(myUserId);
        if (stored) {
          applyIdentity(myUserId, stored);
        }
      }
      if (!e2ee.privateJwk) return { ...msg, content: '🔒 پیام رمزنگاری‌شده' };

      if (msg.e2ee_v === 2 && msg.eph_pub && Array.isArray(msg.envelopes)) {
        const isOwnCurrentDevice =
          Number(msg.sender_id) === Number(myUserId) &&
          msg.sender_device_id === e2ee.deviceId &&
          msg.key_id === e2ee.keyId &&
          e2ee.publicJwk;
        const senderStaticPub = isOwnCurrentDevice
          ? utf8ToBase64Url(JSON.stringify(sanitizePublicECDHJwk(e2ee.publicJwk!)))
          : (
              await getRecipientDeviceKey(token, Number(msg.sender_id), {
                keyId: msg.key_id,
                deviceId: msg.sender_device_id,
              })
            )?.public_key || '';
        if (!senderStaticPub) return { ...msg, content: '🔒 پیام رمزنگاری‌شده' };
        const content = await decryptTextV2({
          myUserId: Number(myUserId),
          myPrivateJwk: e2ee.privateJwk,
          myDeviceId: e2ee.deviceId,
          myKeyId: e2ee.keyId,
          senderStaticPublicKeyB64: senderStaticPub,
          msg,
        });
        return { ...msg, content };
      }

      const isOutgoing = Number(msg.sender_id) === Number(myUserId);
      const peerId = isOutgoing ? Number(msg.receiver_id) : Number(msg.sender_id);
      if (!isOutgoing) {
        const device = await getRecipientDeviceKey(token, peerId, {
          keyId: msg.key_id,
          deviceId: msg.sender_device_id,
        });
        if (!device) return { ...msg, content: '🔒 پیام رمزنگاری‌شده' };
        const content = await decryptTextWithDevice(e2ee.privateJwk, device, msg.iv, msg.ciphertext);
        return { ...msg, content };
      }

      const devices = await getUserDeviceKeys(token, peerId);
      if (!devices.length) return { ...msg, content: '🔒 پیام رمزنگاری‌شده' };
      for (const device of devices) {
        try {
          const content = await decryptTextWithDevice(e2ee.privateJwk, device, msg.iv, msg.ciphertext);
          return { ...msg, content };
        } catch {
          continue;
        }
      }
      return { ...msg, content: '🔒 پیام رمزنگاری‌شده (قابل رمزگشایی نیست)' };
    } catch (err) {
      console.warn('Decrypt failed', err);
      return { ...msg, content: '🔒 پیام رمزنگاری‌شده (قابل رمزگشایی نیست)' };
    }
  }

  async function decryptMessageList(
    token: string,
    myUserId: number,
    messages: Message[]
  ): Promise<Message[]> {
    if (!Array.isArray(messages) || messages.length === 0) return [];
    return Promise.all(messages.map((m) => maybeDecryptMessage(token, myUserId, m)));
  }

  return {
    e2ee,
    resetE2EEState,
    ensureE2EEReady,
    encryptTextMessage,
    maybeDecryptMessage,
    decryptMessageList,
    getMyDeviceKeys,
    getUserDeviceKeys,
    getRecipientDeviceKey,
  };
}
