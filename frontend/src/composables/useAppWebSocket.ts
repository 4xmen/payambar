import { nextTick, reactive, ref } from 'vue';
import { WS_URL } from '../services/api';
import { canConnect, createConnection, reconnectDelay, shouldReconnect } from '../services/ws';
import { updateMessageStatus } from '../services/funcs';
import { applyIncomingMessage, updateMessageReactions } from '../services/messages';
import { clearUnreadCount, findByUserId } from '../services/conversations';
import { useAuth } from './useAuth';
import { useConversations } from './useConversations';
import { useMessages } from './useMessages';
import { useCall } from './useCall';
import { useE2EE } from './useE2EE';
import { useToast } from './useToast';
import { playBusyTone } from '../services/sound';

export interface AppWebSocketOptions {
  onIncomingMessageScroll?: () => void;
  isChatNearBottom?: () => boolean;
  onSaveCallLog?: (otherUserId: number, text: string) => void;
  onConnected?: () => void;
  onReconnectRefreshChat?: (convUserId: number) => void;
}

const serverOffline = ref<boolean>(false);
const wsConnected = ref<boolean>(false);
const wsReconnectAttempts = ref<number>(0);
const wsMaxReconnectAttempts = 50;
const wsReconnectBaseDelay = 1000;
const wsReconnectMaxDelay = 30000;
const WS_CONNECT_TIMEOUT_MS = 10000;
const WS_HEARTBEAT_INTERVAL_MS = 25000;
const WS_PONG_TIMEOUT_MS = 6000;
const typingUsers = reactive<Record<number, boolean>>({});
const typingTimers: Record<number, any> = {};

let wsReconnectTimer: any = null;
let wsConnectTimeoutTimer: any = null;
let wsHeartbeatTimer: any = null;
let wsPongTimeoutTimer: any = null;
let wsIntentionalClose = false;
let wsHadDisconnect = false;
let wsInstance: WebSocket | null = null;

export function useAppWebSocket(options?: AppWebSocketOptions) {
  const auth = useAuth();
  const convs = useConversations();
  const msgs = useMessages();
  const call = useCall();
  const e2ee = useE2EE();
  const toast = useToast();

  function clearHeartbeatTimers() {
    if (wsConnectTimeoutTimer) {
      clearTimeout(wsConnectTimeoutTimer);
      wsConnectTimeoutTimer = null;
    }
    if (wsHeartbeatTimer) {
      clearInterval(wsHeartbeatTimer);
      wsHeartbeatTimer = null;
    }
    if (wsPongTimeoutTimer) {
      clearTimeout(wsPongTimeoutTimer);
      wsPongTimeoutTimer = null;
    }
  }

  function clearPongTimeout() {
    if (wsPongTimeoutTimer) {
      clearTimeout(wsPongTimeoutTimer);
      wsPongTimeoutTimer = null;
    }
  }

  function sendWsJson(payload: Record<string, unknown>) {
    if (wsInstance && wsInstance.readyState === WebSocket.OPEN) {
      try {
        wsInstance.send(JSON.stringify(payload));
      } catch {
      }
    }
  }

  call.configureCallTransport({
    sendWsMessage: sendWsJson,
    onSaveCallLog: options?.onSaveCallLog,
    isWsConnected: () => wsConnected.value,
    getAuthToken: () => auth.token.value,
  });

  function forceDropSocket(socket: WebSocket | null) {
    if (!socket) return;
    if (wsInstance === socket) {
      wsInstance = null;
    }
    wsConnected.value = false;
    clearHeartbeatTimers();
    try {
      socket.close();
    } catch {
    }
  }

  function verifyConnection(timeoutMs = 2500) {
    if (!auth.isAuthed.value || !auth.token.value) return;
    if (!wsInstance || wsInstance.readyState !== WebSocket.OPEN) {
      connectWebSocket({ force: true });
      return;
    }
    const targetSocket = wsInstance;
    clearPongTimeout();
    try {
      targetSocket.send(JSON.stringify({ type: 'ping' }));
    } catch {
      wsHadDisconnect = true;
      forceDropSocket(targetSocket);
      connectWebSocket({ force: true });
      return;
    }
    wsPongTimeoutTimer = setTimeout(() => {
      wsPongTimeoutTimer = null;
      if (wsInstance === targetSocket) {
        wsHadDisconnect = true;
        forceDropSocket(targetSocket);
        connectWebSocket({ force: true });
      }
    }, timeoutMs);
  }

  function startHeartbeat(socket: WebSocket) {
    clearHeartbeatTimers();
    wsHeartbeatTimer = setInterval(() => {
      if (wsInstance !== socket || socket.readyState !== WebSocket.OPEN) {
        clearHeartbeatTimers();
        return;
      }
      verifyConnection(WS_PONG_TIMEOUT_MS);
    }, WS_HEARTBEAT_INTERVAL_MS);
  }

  function closeWebSocket(intentional = true) {
    wsIntentionalClose = intentional;
    wsConnected.value = false;
    clearHeartbeatTimers();
    convs.clearAllOnlineStatuses();
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    if (wsInstance) {
      try {
        wsInstance.close();
      } catch {}
      wsInstance = null;
    }
    if (!intentional) {
      wsHadDisconnect = true;
    } else {
      wsHadDisconnect = false;
      wsReconnectAttempts.value = 0;
      serverOffline.value = false;
      Object.keys(typingTimers).forEach((k) => {
        clearTimeout(typingTimers[Number(k)]);
        delete typingTimers[Number(k)];
      });
      Object.keys(typingUsers).forEach((k) => {
        delete typingUsers[Number(k)];
      });
    }
  }

  function scheduleReconnect() {
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    if (
      !shouldReconnect({
        isAuthed: auth.isAuthed.value,
        intentionalClose: wsIntentionalClose || !auth.isAuthed.value,
        attempts: wsReconnectAttempts.value,
        maxAttempts: wsMaxReconnectAttempts,
      })
    ) {
      if (wsIntentionalClose || !auth.isAuthed.value) {
        wsIntentionalClose = false;
      }
      if (!wsIntentionalClose && auth.isAuthed.value) {
        serverOffline.value = true;
      }
      return;
    }
    serverOffline.value = true;
    wsReconnectAttempts.value++;
    const delay = reconnectDelay(
      wsReconnectAttempts.value,
      wsReconnectBaseDelay,
      wsReconnectMaxDelay
    );
    wsReconnectTimer = setTimeout(() => {
      wsReconnectTimer = null;
      connectWebSocket();
    }, delay);
  }

  function connectWebSocket(connectOpts?: { force?: boolean }) {
    if (connectOpts?.force) {
      wsReconnectAttempts.value = 0;
      if (wsInstance) {
        wsHadDisconnect = true;
        forceDropSocket(wsInstance);
      }
    }
    if (
      !canConnect({
        isAuthed: auth.isAuthed.value,
        token: auth.token.value,
        existingWs: wsInstance,
      })
    ) {
      return;
    }
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    wsIntentionalClose = false;
    wsConnected.value = false;

    const socket = createConnection({
      wsUrl: WS_URL,
      token: auth.token.value!,
      onOpen: () => {
        if (wsInstance !== socket) return;
        clearHeartbeatTimers();
        const shouldRefresh = wsHadDisconnect || wsReconnectAttempts.value > 0;
        wsHadDisconnect = false;
        wsReconnectAttempts.value = 0;
        serverOffline.value = false;
        wsConnected.value = true;
        options?.onConnected?.();
        startHeartbeat(socket);
        if (shouldRefresh && auth.token.value) {
          const decryptFn = (mList: any[]) =>
            e2ee.decryptMessageList(auth.token.value || '', auth.userId.value || 0, mList);
          void convs.loadConversationsList(auth.token.value, msgs.messages, decryptFn);
          if (convs.currentConversationId.value) {
            options?.onReconnectRefreshChat?.(Number(convs.currentConversationId.value));
          }
          call.handleNetworkResume();
        }
      },
      onMessage: (data) => {
        if (wsInstance !== socket) return;
        clearPongTimeout();
        if (data?.type === 'pong') return;
        handleWebSocketMessage(data);
      },
      onError: () => {
        if (wsInstance !== socket) return;
        if (!auth.isAuthed.value || wsIntentionalClose) return;
        wsHadDisconnect = true;
        serverOffline.value = true;
        wsConnected.value = false;
        convs.clearAllOnlineStatuses();
      },
      onClose: () => {
        if (wsInstance !== socket) return;
        clearHeartbeatTimers();
        wsHadDisconnect = true;
        wsInstance = null;
        wsConnected.value = false;
        convs.clearAllOnlineStatuses();
        scheduleReconnect();
      },
    });
    wsInstance = socket;
    wsConnectTimeoutTimer = setTimeout(() => {
      wsConnectTimeoutTimer = null;
      if (wsInstance === socket && socket.readyState === WebSocket.CONNECTING) {
        wsHadDisconnect = true;
        forceDropSocket(socket);
        scheduleReconnect();
      }
    }, WS_CONNECT_TIMEOUT_MS);
  }

  async function handleWebSocketMessage(data: any) {
    if (data.type === 'call_offer') {
      if (call.activeCall.value || call.incomingCall.value || call.outgoingCall.value) {
        sendWsJson({
          type: 'call_reject',
          receiver_id: Number(data.sender_id),
          payload: { reason: 'busy' },
        });
        return;
      }
      const found = findByUserId(convs.conversations.value, data.sender_id);
      const sender = found || {
        id: 0,
        username: 'کاربر',
        user_id: data.sender_id,
        display_name: '',
        avatar_url: null,
      };

      call.setIncomingCall({
        sender_id: Number(data.sender_id),
        username: sender.username,
        displayName: sender.display_name,
        avatar_url: sender.avatar_url,
        offer: data.payload.offer,
        callType: data.payload?.call_type === 'video' ? 'video' : 'audio',
      });

      sendWsJson({
        type: 'call_ringing',
        receiver_id: Number(data.sender_id),
      });

      if (call.pendingAutoAnswer.value) {
        call.pendingAutoAnswer.value = false;
        nextTick(() => {
          call.acceptCall();
        });
      }
    } else if (data.type === 'call_ringing') {
      if (
        call.outgoingCall.value &&
        Number(call.outgoingCall.value.receiver_id) === Number(data.sender_id)
      ) {
        call.handleCallRinging();
      }
    } else if (data.type === 'call_answer') {
      if (
        call.outgoingCall.value &&
        Number(call.outgoingCall.value.receiver_id) === Number(data.sender_id)
      ) {
        await call.handleCallAnswer(data.payload.answer);
      }
    } else if (data.type === 'call_media_state') {
      call.handleRemoteMediaState(Number(data.sender_id), data.payload);
    } else if (data.type === 'call_renegotiate') {
      await call.handleRenegotiate(Number(data.sender_id), data.payload);
    } else if (data.type === 'ice_candidate') {
      await call.handleIncomingIceCandidate(Number(data.sender_id), data.payload?.candidate);
    } else if (data.type === 'call_reject') {
      if (
        call.outgoingCall.value &&
        Number(call.outgoingCall.value.receiver_id) === Number(data.sender_id)
      ) {
        const reason = data.payload?.reason;
        call.endCall({ isInitiator: false });
        if (reason === 'busy') {
          playBusyTone();
          toast.showToast('کاربر در حال مکالمه است');
        } else if (reason === 'timeout') {
          toast.showToast('پاسخی دریافت نشد');
          options?.onSaveCallLog?.(Number(data.sender_id), 'تماس ناموفق');
        } else {
          toast.showToast('تماس رد شد');
        }
      }
    } else if (data.type === 'call_hangup') {
      call.handleRemoteHangup(Number(data.sender_id));
    } else if (data.type === 'message') {
      const normalizedMessage = await e2ee.maybeDecryptMessage(
        auth.token.value || '',
        auth.userId.value || 0,
        data
      );
      const incomingContent = normalizedMessage.content;
      const senderId = Number(normalizedMessage.sender_id);
      const isFromMe = senderId === Number(auth.userId.value);
      const { convUser } = applyIncomingMessage(
        msgs.messages,
        auth.userId.value || 0,
        normalizedMessage,
        incomingContent
      );

      convs.updateConversationLastMessage(
        convUser,
        normalizedMessage.created_at || new Date().toISOString(),
        msgs.messages
      );

      if (!isFromMe) {
        if (typingTimers[senderId]) {
          clearTimeout(typingTimers[senderId]);
          delete typingTimers[senderId];
        }
        typingUsers[senderId] = false;
        convs.setConversationOnlineStatus(convUser, true);
        if (Number(convs.currentConversationId.value) === convUser) {
          sendWsJson({ type: 'mark_delivered', message_id: data.message_id });
          const nearBottom = options?.isChatNearBottom ? options.isChatNearBottom() : true;
          if ((typeof document === 'undefined' || !document.hidden) && nearBottom) {
            sendWsJson({ type: 'mark_read', message_id: data.message_id });
            clearUnreadCount(convs.conversations.value, convUser);
          }
          if (nearBottom) {
            nextTick(() => {
              options?.onIncomingMessageScroll?.();
            });
          }
        } else {
          sendWsJson({ type: 'mark_delivered', message_id: data.message_id });
          const decryptFn = (mList: any[]) =>
            e2ee.decryptMessageList(auth.token.value || '', auth.userId.value || 0, mList);
          void convs.loadConversationsList(auth.token.value || '', msgs.messages, decryptFn);
        }
      } else {
        if (!findByUserId(convs.conversations.value, convUser) && auth.token.value) {
          const decryptFn = (mList: any[]) =>
            e2ee.decryptMessageList(auth.token.value || '', auth.userId.value || 0, mList);
          void convs.loadConversationsList(auth.token.value, msgs.messages, decryptFn);
        }
        if (Number(convs.currentConversationId.value) === convUser) {
          nextTick(() => {
            options?.onIncomingMessageScroll?.();
          });
        }
      }
    } else if (data.type === 'status_update') {
      if (Array.isArray(data.message_ids)) {
        for (const id of data.message_ids) {
          updateMessageStatus(msgs.messages, id, data.status);
        }
      } else if (data.message_id != null) {
        updateMessageStatus(msgs.messages, data.message_id, data.status);
      }
    } else if (data.type === 'typing') {
      const senderId = Number(data.sender_id);
      if (senderId > 0) {
        typingUsers[senderId] = true;
        if (typingTimers[senderId]) {
          clearTimeout(typingTimers[senderId]);
        }
        typingTimers[senderId] = setTimeout(() => {
          typingUsers[senderId] = false;
          delete typingTimers[senderId];
        }, 3500);
      }
    } else if (data.type === 'user_status') {
      const uid = Number(data.user_id);
      if (uid > 0) {
        convs.setConversationOnlineStatus(uid, Boolean(data.is_online));
      }
    } else if (data.type === 'reaction_update') {
      updateMessageReactions(
        msgs.messages,
        Number(data.message_id),
        data.reactions || []
      );
    }
  }

  return {
    serverOffline,
    wsConnected,
    wsReconnectAttempts,
    wsMaxReconnectAttempts,
    typingUsers,
    connectWebSocket,
    closeWebSocket,
    verifyConnection,
    sendWsJson,
  };
}
