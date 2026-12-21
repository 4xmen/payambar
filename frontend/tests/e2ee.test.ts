import { describe, it, expect } from 'vitest';
import * as PayambarE2EE from '@/services/e2ee';

describe('PayambarE2EE', () => {
  it('encodes and decodes base64url', () => {
    const raw = 'سلام دنیا hello world 123!@#';
    const b64 = PayambarE2EE.utf8ToBase64Url(raw);
    expect(typeof b64).toBe('string');
    expect(b64).not.toContain('+');
    expect(b64).not.toContain('/');
    expect(b64).not.toContain('=');

    const decoded = PayambarE2EE.base64UrlToUtf8(b64);
    expect(decoded).toBe(raw);
  });

  it('encrypts and decrypts private key backup using password', async () => {
    const keyPair = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );

    const privateJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);
    const publicJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);

    const backup = await PayambarE2EE.encryptPrivateKeyForBackup(privateJwk, 'my-secure-password');
    expect(backup.enc_private_key).toBeDefined();
    expect(backup.enc_private_key_iv).toBeDefined();
    expect(backup.kdf_salt).toBeDefined();
    expect(backup.kdf_iterations).toBe(150000);

    const device = {
      ...backup,
      public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(publicJwk)),
    };

    const restored = await PayambarE2EE.decryptPrivateKeyBackup(device, 'my-secure-password');
    expect(restored.privateJwk.kty).toBe('EC');
    expect(restored.privateJwk.crv).toBe('P-256');
    expect(restored.publicJwk.x).toBe(publicJwk.x);
    expect(restored.publicJwk.y).toBe(publicJwk.y);
  });

  it('fails to decrypt key backup with wrong password', async () => {
    const keyPair = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );

    const privateJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);
    const publicJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const backup = await PayambarE2EE.encryptPrivateKeyForBackup(privateJwk, 'correct-password');

    const device = {
      ...backup,
      public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(publicJwk)),
    };

    await expect(
      PayambarE2EE.decryptPrivateKeyBackup(device, 'wrong-password')
    ).rejects.toThrow();
  });

  it('encrypts and decrypts 1-on-1 text message between Alice and Bob', async () => {
    // Generate Alice key pair
    const alicePair = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const alicePriv = await window.crypto.subtle.exportKey('jwk', alicePair.privateKey);
    const alicePub = await window.crypto.subtle.exportKey('jwk', alicePair.publicKey);

    // Generate Bob key pair
    const bobPair = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const bobPriv = await window.crypto.subtle.exportKey('jwk', bobPair.privateKey);
    const bobPub = await window.crypto.subtle.exportKey('jwk', bobPair.publicKey);

    const bobDevice = {
      device_id: 'bob-device-1',
      key_id: 'bob-key-1',
      public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(bobPub)),
    };

    const aliceDevice = {
      device_id: 'alice-device-1',
      key_id: 'alice-key-1',
      public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(alicePub)),
    };

    const secretText = 'پیام کاملا محرمانه و رمزنگاری شده!';

    // Alice encrypts for Bob
    const encryptedPayload = await PayambarE2EE.encryptTextWithDevice(
      alicePriv,
      'alice-device-1',
      'alice-key-1',
      bobDevice,
      secretText
    );

    expect(encryptedPayload.encrypted).toBe(true);
    expect(encryptedPayload.ciphertext).toBeDefined();
    expect(encryptedPayload.iv).toBeDefined();

    // Bob decrypts from Alice
    const decrypted = await PayambarE2EE.decryptTextWithDevice(
      bobPriv,
      aliceDevice,
      encryptedPayload.iv,
      encryptedPayload.ciphertext
    );

    expect(decrypted).toBe(secretText);
  });

  it('rejects backup with invalid iterations, algorithm, or mismatched public_key', async () => {
    const keyPair = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const otherPair = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const privateJwk = await window.crypto.subtle.exportKey('jwk', keyPair.privateKey);
    const publicJwk = await window.crypto.subtle.exportKey('jwk', keyPair.publicKey);
    const otherPub = await window.crypto.subtle.exportKey('jwk', otherPair.publicKey);
    const backup = await PayambarE2EE.encryptPrivateKeyForBackup(privateJwk, 'pw');

    await expect(
      PayambarE2EE.decryptPrivateKeyBackup(
        {
          ...backup,
          kdf_iterations: 1,
          public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(publicJwk)),
        },
        'pw'
      )
    ).rejects.toThrow();

    await expect(
      PayambarE2EE.decryptPrivateKeyBackup(
        {
          ...backup,
          kdf_alg: 'UNKNOWN',
          public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(publicJwk)),
        },
        'pw'
      )
    ).rejects.toThrow();

    await expect(
      PayambarE2EE.decryptPrivateKeyBackup(
        {
          ...backup,
          public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(otherPub)),
        },
        'pw'
      )
    ).rejects.toThrow();
  });

  it('encrypts and decrypts v2 messages across multiple devices, preserves sender history, and rejects reflection/tampering', async () => {
    const alicePair = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const alicePriv = await window.crypto.subtle.exportKey('jwk', alicePair.privateKey);
    const alicePub = await window.crypto.subtle.exportKey('jwk', alicePair.publicKey);
    const alicePubB64 = PayambarE2EE.utf8ToBase64Url(JSON.stringify(alicePub));

    const bobPair1 = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const bobPriv1 = await window.crypto.subtle.exportKey('jwk', bobPair1.privateKey);
    const bobPub1 = await window.crypto.subtle.exportKey('jwk', bobPair1.publicKey);

    const bobPair2 = await window.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      ['deriveBits']
    );
    const bobPriv2 = await window.crypto.subtle.exportKey('jwk', bobPair2.privateKey);
    const bobPub2 = await window.crypto.subtle.exportKey('jwk', bobPair2.publicKey);

    const payload = await PayambarE2EE.encryptTextV2({
      senderId: 1,
      senderPrivateJwk: alicePriv,
      senderPublicJwk: alicePub,
      senderDeviceId: 'alice-d1',
      senderKeyId: 'alice-k1',
      receiverId: 2,
      recipientDevices: [
        {
          device_id: 'bob-d1',
          key_id: 'bob-k1',
          public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(bobPub1)),
        },
        {
          device_id: 'bob-d2',
          key_id: 'bob-k2',
          public_key: PayambarE2EE.utf8ToBase64Url(JSON.stringify(bobPub2)),
        },
      ],
      clientMessageId: 'client-v2-1',
      plainText: 'hello v2 multi-device',
    });

    expect(payload.e2ee_v).toBe(2);
    expect(payload.eph_pub).toBeDefined();
    expect(payload.aad).toBeDefined();
    expect(payload.envelopes).toHaveLength(3);

    const wireMsg = {
      id: 100,
      sender_id: 1,
      receiver_id: 2,
      client_message_id: 'client-v2-1',
      content: '',
      status: 'sent',
      created_at: new Date().toISOString(),
      ...payload,
    };

    const bob1Decrypted = await PayambarE2EE.decryptTextV2({
      myUserId: 2,
      myPrivateJwk: bobPriv1,
      myDeviceId: 'bob-d1',
      myKeyId: 'bob-k1',
      senderStaticPublicKeyB64: alicePubB64,
      msg: wireMsg,
    });
    expect(bob1Decrypted).toBe('hello v2 multi-device');

    const bob2Decrypted = await PayambarE2EE.decryptTextV2({
      myUserId: 2,
      myPrivateJwk: bobPriv2,
      myDeviceId: 'bob-d2',
      myKeyId: 'bob-k2',
      senderStaticPublicKeyB64: alicePubB64,
      msg: wireMsg,
    });
    expect(bob2Decrypted).toBe('hello v2 multi-device');

    const aliceSelfDecrypted = await PayambarE2EE.decryptTextV2({
      myUserId: 1,
      myPrivateJwk: alicePriv,
      myDeviceId: 'alice-d1',
      myKeyId: 'alice-k1',
      senderStaticPublicKeyB64: alicePubB64,
      msg: wireMsg,
    });
    expect(aliceSelfDecrypted).toBe('hello v2 multi-device');

    await expect(
      PayambarE2EE.decryptTextV2({
        myUserId: 1,
        myPrivateJwk: alicePriv,
        myDeviceId: 'alice-d1',
        myKeyId: 'alice-k1',
        senderStaticPublicKeyB64: PayambarE2EE.utf8ToBase64Url(JSON.stringify(bobPub1)),
        msg: { ...wireMsg, sender_id: 2, receiver_id: 1 },
      })
    ).rejects.toThrow();

    await expect(
      PayambarE2EE.decryptTextV2({
        myUserId: 2,
        myPrivateJwk: bobPriv1,
        myDeviceId: 'bob-d1',
        myKeyId: 'bob-k1',
        senderStaticPublicKeyB64: alicePubB64,
        msg: { ...wireMsg, client_message_id: 'tampered-id' },
      })
    ).rejects.toThrow();
  });
});
