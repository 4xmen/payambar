import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useAuth } from '@/composables/useAuth';
import { useConversations } from '@/composables/useConversations';
import { useMessages } from '@/composables/useMessages';
import { useToast } from '@/composables/useToast';
import { useE2EE } from '@/composables/useE2EE';
import { useNetworkStatus } from '@/composables/useNetworkStatus';
import { useAppWebSocket } from '@/composables/useAppWebSocket';
import { useTheme } from '@/composables/useTheme';
import { useConfirm } from '@/composables/useConfirm';

describe('Composables', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('useToast', () => {
    it('shows toast and hides after duration', () => {
      vi.useFakeTimers();
      const { toastText, isVisible, showToast } = useToast();
      showToast('پیام تست', 1000);
      expect(toastText.value).toBe('پیام تست');
      expect(isVisible.value).toBe(true);

      vi.advanceTimersByTime(1100);
      expect(isVisible.value).toBe(false);
      vi.useRealTimers();
    });
  });

  describe('useAuth', () => {
    it('initializes auth and sets auth session', () => {
      const auth = useAuth();
      auth.clearAuth();
      expect(auth.isAuthed.value).toBe(false);

      auth.setAuth({
        token: 'test.jwt.token',
        user_id: 123,
        username: 'testuser',
        display_name: 'Test User',
      });

      expect(auth.isAuthed.value).toBe(true);
      expect(auth.userId.value).toBe(123);
      expect(auth.username.value).toBe('testuser');
      expect(auth.profileDisplayName.value).toBe('Test User');

      auth.clearAuth();
      expect(auth.isAuthed.value).toBe(false);
      expect(auth.token.value).toBeNull();
    });
  });

  describe('useConversations', () => {
    it('selects and filters conversations', () => {
      const {
        conversations,
        filteredConversations,
        searchQuery,
        selectConversation,
        closeConversation,
        currentConversationId,
        chatListOpen,
      } = useConversations();

      conversations.value = [
        { id: 1, user_id: 10, username: 'sadegh', display_name: 'صادق' },
        { id: 2, user_id: 20, username: 'ali', display_name: 'علی' },
      ];

      searchQuery.value = 'علی';
      expect(filteredConversations.value).toHaveLength(1);
      expect(filteredConversations.value[0].user_id).toBe(20);

      searchQuery.value = '';
      expect(filteredConversations.value).toHaveLength(2);

      selectConversation(conversations.value[0]);
      expect(currentConversationId.value).toBe(10);
      expect(chatListOpen.value).toBe(false);

      closeConversation();
      expect(currentConversationId.value).toBeNull();
      expect(chatListOpen.value).toBe(true);
    });
    it('updates conversation online status via setConversationOnlineStatus', () => {
      const { conversations, setConversationOnlineStatus } = useConversations();
      conversations.value = [
        { id: 1, user_id: 10, username: 'sadegh', is_online: false },
      ];
      setConversationOnlineStatus(10, true);
      expect(conversations.value[0].is_online).toBe(true);
    });

    it('reconciles newer server last_message into non-empty local messagesByUser and removes deleted tail', async () => {
      const { conversations, loadConversationsList } = useConversations();
      const { getConversationPreview } = await import('@/services/funcs');
      conversations.value = [];

      const messagesByUser: Record<number, any[]> = {
        10: [
          {
            id: 5,
            sender_id: 10,
            receiver_id: 1,
            content: 'old text',
            status: 'read',
            created_at: '2026-12-22T10:00:00Z',
          },
        ],
      };

      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              conversations: [
                {
                  id: 1,
                  user_id: 10,
                  username: 'pcuser',
                  unread_count: 1,
                  last_message_at: '2026-12-22T10:05:00Z',
                  last_message_preview: 'pic.jpg',
                  last_message: {
                    id: 9,
                    sender_id: 10,
                    receiver_id: 1,
                    content: '📎 pic.jpg',
                    file_name: 'pic.jpg',
                    file_url: '/api/files/pic.jpg',
                    status: 'sent',
                    created_at: '2026-12-22T10:05:00Z',
                  },
                },
              ],
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              conversations: [
                {
                  id: 1,
                  user_id: 10,
                  username: 'pcuser',
                  unread_count: 0,
                  last_message_at: '2026-12-22T10:00:00Z',
                  last_message_preview: 'old text',
                  last_message: {
                    id: 5,
                    sender_id: 10,
                    receiver_id: 1,
                    content: 'old text',
                    status: 'read',
                    created_at: '2026-12-22T10:00:00Z',
                  },
                },
              ],
            }),
            { status: 200 }
          )
        );

      try {
        await loadConversationsList('tok', messagesByUser);
        expect(messagesByUser[10].map((m) => m.id)).toEqual([5, 9]);
        expect(getConversationPreview(conversations.value[0], messagesByUser)).toBe('pic.jpg');

        await loadConversationsList('tok', messagesByUser);
        expect(messagesByUser[10].map((m) => m.id)).toEqual([5]);
        expect(getConversationPreview(conversations.value[0], messagesByUser)).toBe('old text');
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  describe('useMessages', () => {
    it('adds optimistic text message and retrieves messages for user', () => {
      const {
        sendTextMessageOptimistic,
        getMessagesForUser,
      } = useMessages();

      const msg = sendTextMessageOptimistic({
        myUserId: 1,
        receiverId: 2,
        content: 'تست پیام',
        clientMessageId: 'client-1',
      });

      expect(msg.content).toBe('تست پیام');
      const userMessages = getMessagesForUser(2);
      expect(userMessages).toHaveLength(1);
      expect(userMessages[0].client_message_id).toBe('client-1');
    });

    it('handles pull to refresh gestures', async () => {
      const msgs = useMessages();
      const mockContainer = {
        scrollHeight: 1000,
        scrollTop: 800,
        clientHeight: 200,
      } as any;

      // When near bottom, pull-start activates
      msgs.handlePullStart(
        { touches: [{ clientY: 500 }] } as any,
        mockContainer,
        2
      );
      expect(msgs.pullToRefresh.pulling).toBe(true);

      // Move up (negative delta)
      msgs.handlePullMove({ touches: [{ clientY: 400 }] } as any);
      expect(msgs.pullToRefresh.currentY).toBe(100);

      // Release triggers refresh
      let refreshed = false;
      await msgs.handlePullEnd(async () => {
        refreshed = true;
      });
      expect(refreshed).toBe(true);
      expect(msgs.pullToRefresh.pulling).toBe(false);

      msgs.handlePullStart({ touches: [{ clientY: 500 }] } as any, mockContainer, 2);
      expect(msgs.pullToRefresh.pulling).toBe(true);
      msgs.handlePullMove({ touches: [{ clientY: 530 }] } as any);
      expect(msgs.pullToRefresh.pulling).toBe(false);
    });

    it('adds optimistic voice message during upload and reconciles with server response', async () => {
      const msgs = useMessages();
      msgs.clearAllMessages();

      const createObjUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local-voice');
      const revokeObjUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      let optimisticSeen = false;
      let progressSeen = 0;

      class MockXHR {
        upload: { onprogress: ((ev: ProgressEvent) => void) | null } = { onprogress: null };
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        status = 200;
        responseText = '';
        open() {}
        setRequestHeader() {}
        abort() {
          this.onabort?.();
        }
        send() {
          const list = msgs.getMessagesForUser(2);
          optimisticSeen = list.length === 1 && list[0].status === 'sending' && list[0].file_url === 'blob:local-voice';
          this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 } as ProgressEvent);
          progressSeen = msgs.getMessagesForUser(2)[0]?.upload_progress || 0;
          this.responseText = JSON.stringify({
            message_id: 777,
            file_name: 'voice-1.webm',
            file_url: '/api/files/voice-1.webm',
            file_content_type: 'audio/webm',
            file_size: 5,
          });
          this.onload?.();
        }
      }

      const origXHR = globalThis.XMLHttpRequest;
      (globalThis as any).XMLHttpRequest = MockXHR;

      try {
        const file = new File(['audio'], 'voice-1.webm', { type: 'audio/webm' });
        const result = await msgs.uploadFileMessage({
          token: 'tok',
          receiverId: 2,
          myUserId: 1,
          file,
          isWsOpen: true,
          voiceDurationSec: 9,
        });

        expect(optimisticSeen).toBe(true);
        expect(progressSeen).toBe(50);
        expect(result?.id).toBe(777);
        expect(result?.status).toBe('sent');
        expect(result?.file_url).toBe('/api/files/voice-1.webm');
        expect(result?.voice_duration).toBe(9);
        expect(revokeObjUrl).toHaveBeenCalledWith('blob:local-voice');
      } finally {
        (globalThis as any).XMLHttpRequest = origXHR;
        createObjUrl.mockRestore();
        revokeObjUrl.mockRestore();
        msgs.clearAllMessages();
      }
    });

    it('reconciles upload in-place when WS arrives before HTTP response and preserves order', async () => {
      const msgs = useMessages();
      msgs.clearAllMessages();

      const createObjUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:local-img');
      const revokeObjUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      let sentClientMsgId = '';

      class MockXHR {
        upload: { onprogress: ((ev: ProgressEvent) => void) | null } = { onprogress: null };
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        onabort: (() => void) | null = null;
        status = 200;
        responseText = '';
        open() {}
        setRequestHeader() {}
        abort() {
          this.onabort?.();
        }
        send(body: FormData) {
          sentClientMsgId = String(body.get('client_message_id') || '');
          msgs.sendTextMessageOptimistic({
            myUserId: 1,
            receiverId: 2,
            content: 'follow up text',
            clientMessageId: 'text-after',
          });
          const list = msgs.getMessagesForUser(2);
          list[0] = {
            ...list[0],
            id: 888,
            status: 'sent',
            file_name: 'pic.jpg',
            file_url: '/api/files/pic.jpg',
            file_content_type: 'image/jpeg',
            upload_progress: undefined,
          };
          this.responseText = JSON.stringify({
            message_id: 888,
            client_message_id: sentClientMsgId,
            file_name: 'pic.jpg',
            file_url: '/api/files/pic.jpg',
            file_content_type: 'image/jpeg',
            file_size: 1234,
          });
          this.onload?.();
        }
      }

      const origXHR = globalThis.XMLHttpRequest;
      (globalThis as any).XMLHttpRequest = MockXHR;

      try {
        const file = new File(['img'], 'pic.jpg', { type: 'image/jpeg' });
        const result = await msgs.uploadFileMessage({
          token: 'tok',
          receiverId: 2,
          myUserId: 1,
          file,
          isWsOpen: true,
        });

        const list = msgs.getMessagesForUser(2);
        expect(sentClientMsgId).toMatch(/^upload-/);
        expect(list).toHaveLength(2);
        expect(list[0].id).toBe(888);
        expect(list[0].file_size).toBe(1234);
        expect(list[0].upload_progress).toBeUndefined();
        expect(list[1].client_message_id).toBe('text-after');
        expect(result?.id).toBe(888);
      } finally {
        (globalThis as any).XMLHttpRequest = origXHR;
        createObjUrl.mockRestore();
        revokeObjUrl.mockRestore();
        msgs.clearAllMessages();
      }
    });

    it('validates max file size when staging attachments', () => {
      const msgs = useMessages();
      msgs.clearPendingAttachments();
      msgs.setMaxUploadSize(10);

      const small = new File(['12345'], 'ok.txt', { type: 'text/plain' });
      const tooBig = new File(['123456789012345'], 'big.txt', { type: 'text/plain' });
      msgs.stageAttachments([small, tooBig]);

      expect(msgs.pendingAttachments.value).toHaveLength(1);
      expect(msgs.pendingAttachments.value[0].file.name).toBe('ok.txt');
      msgs.removePendingAttachment(msgs.pendingAttachments.value[0].id);
      expect(msgs.pendingAttachments.value).toHaveLength(0);
    });
  });

  describe('useE2EE', () => {
    it('resets state properly', () => {
      const { e2ee, resetE2EEState } = useE2EE();
      e2ee.ready = true;
      e2ee.ownerUserId = 123;
      resetE2EEState();
      expect(e2ee.ready).toBe(false);
      expect(e2ee.ownerUserId).toBeNull();
    });

    it('shares singleton state across multiple instances', () => {
      const inst1 = useE2EE();
      const inst2 = useE2EE();
      inst1.e2ee.ready = true;
      inst1.e2ee.deviceId = 'dev-singleton';
      expect(inst2.e2ee.ready).toBe(true);
      expect(inst2.e2ee.deviceId).toBe('dev-singleton');
      inst1.resetE2EEState();
      expect(inst2.e2ee.ready).toBe(false);
    });

    it('awaits initialization before encrypting and recovers legacy v1 outgoing messages across recipient key rotation', async () => {
      const { resetE2EEState, ensureE2EEReady, encryptTextMessage, maybeDecryptMessage, e2ee } = useE2EE();
      resetE2EEState();

      const bobOldPair = await window.crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits']
      );
      const bobOldPub = await window.crypto.subtle.exportKey('jwk', bobOldPair.publicKey);
      const bobNewPair = await window.crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        true,
        ['deriveBits']
      );
      const bobNewPub = await window.crypto.subtle.exportKey('jwk', bobNewPair.publicKey);

      const { utf8ToBase64Url, encryptTextWithDevice } = await import('@/services/e2ee');
      const bobOldDevice = {
        device_id: 'bob-old',
        key_id: 'k-old',
        algorithm: 'ECDH-P256',
        public_key: utf8ToBase64Url(JSON.stringify(bobOldPub)),
      };
      const bobNewDevice = {
        device_id: 'bob-new',
        key_id: 'k-new',
        algorithm: 'ECDH-P256',
        public_key: utf8ToBase64Url(JSON.stringify(bobNewPub)),
      };

      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
        const url = String(input);
        if (url.includes('/keys/devices/self')) {
          return new Response(JSON.stringify({ devices: [] }), { status: 200 });
        }
        if (url.includes('/keys/devices')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (url.includes('/keys/users/2/devices')) {
          return new Response(JSON.stringify({ devices: [bobNewDevice, bobOldDevice] }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      });

      try {
        const initPromise = ensureE2EEReady('tok', 1, 'pw');
        const encryptedV2 = await encryptTextMessage('tok', 2, 'race-safe v2', 'cmid-10');
        await initPromise;

        expect(encryptedV2).not.toBeNull();
        if (!encryptedV2) throw new Error('expected encrypted payload');
        expect(encryptedV2.e2ee_v).toBe(2);

        const decryptedV2Self = await maybeDecryptMessage('tok', 1, {
          id: 50,
          sender_id: 1,
          receiver_id: 2,
          client_message_id: 'cmid-10',
          content: '',
          status: 'sent',
          created_at: new Date().toISOString(),
          ...encryptedV2,
        });
        expect(decryptedV2Self.content).toBe('race-safe v2');

        const legacyV1Payload = await encryptTextWithDevice(
          e2ee.privateJwk!,
          e2ee.deviceId,
          e2ee.keyId,
          bobOldDevice,
          'legacy v1 history'
        );
        const decryptedV1Self = await maybeDecryptMessage('tok', 1, {
          id: 51,
          sender_id: 1,
          receiver_id: 2,
          content: '',
          status: 'sent',
          created_at: new Date().toISOString(),
          ...legacyV1Payload,
        });
        expect(decryptedV1Self.content).toBe('legacy v1 history');
      } finally {
        fetchSpy.mockRestore();
        resetE2EEState();
      }
    });
  });

  describe('useNetworkStatus', () => {
    it('tracks online status and triggers callback', () => {
      let onlineTriggered = false;
      const { isOffline, cleanup } = useNetworkStatus({
        onOnline: () => {
          onlineTriggered = true;
        },
      });

      expect(typeof isOffline.value).toBe('boolean');
      window.dispatchEvent(new Event('online'));
      expect(onlineTriggered).toBe(true);
      expect(isOffline.value).toBe(false);
      cleanup();
    });

    it('tracks offline status and triggers callback', () => {
      let offlineTriggered = false;
      const { isOffline, cleanup } = useNetworkStatus({
        onOffline: () => {
          offlineTriggered = true;
        },
      });

      window.dispatchEvent(new Event('offline'));
      expect(offlineTriggered).toBe(true);
      expect(isOffline.value).toBe(true);
      cleanup();
    });

    it('syncs isOffline on visibilitychange', () => {
      let visibleTriggered = false;
      const { isOffline, cleanup } = useNetworkStatus({
        onVisible: () => {
          visibleTriggered = true;
        },
      });

      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(visibleTriggered).toBe(true);
      expect(isOffline.value).toBe(true);

      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(isOffline.value).toBe(false);
      cleanup();
    });

    it('recovers from stuck offline state via health probe and connection change', async () => {
      let onlineCount = 0;
      let networkChanges = 0;
      const connTarget = new EventTarget();
      Object.defineProperty(navigator, 'connection', { value: connTarget, configurable: true });
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"status":"ok"}', { status: 200 }));

      try {
        const { isOffline, checkConnectivity, cleanup } = useNetworkStatus({
          probeUrl: '/health',
          onOnline: () => {
            onlineCount += 1;
          },
          onNetworkChange: () => {
            networkChanges += 1;
          },
        });

        window.dispatchEvent(new Event('offline'));
        expect(isOffline.value).toBe(true);

        const ok = await checkConnectivity();
        expect(ok).toBe(true);
        expect(isOffline.value).toBe(false);
        expect(onlineCount).toBe(1);

        connTarget.dispatchEvent(new Event('change'));
        expect(networkChanges).toBe(1);
        cleanup();
      } finally {
        fetchSpy.mockRestore();
        delete (navigator as any).connection;
      }
    });
  });

  describe('useAppWebSocket', () => {
    it('exposes connection state and controls', () => {
      const { wsConnected, serverOffline, wsReconnectAttempts, closeWebSocket } = useAppWebSocket();
      expect(wsConnected.value).toBe(false);
      expect(serverOffline.value).toBe(false);
      expect(wsReconnectAttempts.value).toBe(0);
      expect(typeof closeWebSocket).toBe('function');
    });

    it('replaces stale open socket on force reconnect and detects missing pong on verifyConnection', () => {
      vi.useFakeTimers();
      const auth = useAuth();
      auth.setAuth({ token: 'tok', user_id: 1, username: 'u1', display_name: 'U1' });

      const sockets: any[] = [];
      class MockWS {
        static OPEN = 1;
        static CONNECTING = 0;
        readyState = 1;
        sent: string[] = [];
        onopen: (() => void) | null = null;
        onmessage: ((e: MessageEvent) => void) | null = null;
        onerror: ((e: Event) => void) | null = null;
        onclose: (() => void) | null = null;
        closed = false;
        constructor() {
          sockets.push(this);
        }
        send(data: string) {
          this.sent.push(data);
        }
        close() {
          this.closed = true;
          this.readyState = 3;
        }
      }

      const origWS = globalThis.WebSocket;
      (globalThis as any).WebSocket = MockWS;
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"conversations":[]}', { status: 200 }));

      try {
        let connectedCount = 0;
        const ws = useAppWebSocket({
          onConnected: () => {
            connectedCount += 1;
          },
        });
        ws.connectWebSocket();
        expect(sockets).toHaveLength(1);
        sockets[0].onopen?.();
        expect(ws.wsConnected.value).toBe(true);
        expect(connectedCount).toBe(1);

        ws.connectWebSocket({ force: true });
        expect(sockets[0].closed).toBe(true);
        expect(sockets).toHaveLength(2);
        sockets[1].onopen?.();
        expect(ws.wsConnected.value).toBe(true);

        ws.verifyConnection(1000);
        expect(sockets[1].sent.some((s: string) => s.includes('"ping"'))).toBe(true);
        vi.advanceTimersByTime(1100);
        expect(sockets[1].closed).toBe(true);
        expect(sockets).toHaveLength(3);

        ws.closeWebSocket(true);
      } finally {
        fetchSpy.mockRestore();
        (globalThis as any).WebSocket = origWS;
        auth.clearAuth();
        vi.useRealTimers();
      }
    });
  });

  describe('useTheme', () => {
    it('initializes and switches theme preferences', () => {
      const { preference, isDark, setTheme, toggleTheme } = useTheme();

      setTheme('dark');
      expect(preference.value).toBe('dark');
      expect(isDark.value).toBe(true);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
      expect(localStorage.getItem('payambar_theme_pref')).toBe('dark');

      setTheme('light');
      expect(preference.value).toBe('light');
      expect(isDark.value).toBe(false);
      expect(document.documentElement.getAttribute('data-theme')).toBeNull();
      expect(localStorage.getItem('payambar_theme_pref')).toBe('light');

      toggleTheme();
      expect(preference.value).toBe('dark');
      expect(isDark.value).toBe(true);
      expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

      toggleTheme();
      expect(preference.value).toBe('light');
      expect(isDark.value).toBe(false);
    });
  });

  describe('useConfirm', () => {
    it('opens confirm modal and resolves on handleConfirm and handleCancel', async () => {
      const { state, confirm, handleConfirm, handleCancel } = useConfirm();

      expect(state.value.isOpen).toBe(false);

      const promise = confirm({
        title: 'تأیید حذف',
        message: 'آیا مطمئن هستید؟',
        variant: 'danger',
      });

      expect(state.value.isOpen).toBe(true);
      expect(state.value.title).toBe('تأیید حذف');
      expect(state.value.variant).toBe('danger');

      handleConfirm();
      const result = await promise;
      expect(result).toBe(true);
      expect(state.value.isOpen).toBe(false);

      const cancelPromise = confirm('تست انصراف');
      expect(state.value.isOpen).toBe(true);
      handleCancel();
      const cancelResult = await cancelPromise;
      expect(cancelResult).toBe(false);
      expect(state.value.isOpen).toBe(false);
    });
  });
});
