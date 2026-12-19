import { nextTick, reactive, ref } from 'vue';
import { WS_URL } from '../services/api';
import { canConnect, createConnection, reconnectDelay, shouldReconnect } from '../services/ws';
import { updateMessageStatus } from '../services/funcs';
import { applyIncomingMessage, updateMessageReactions } from '../services/messages';
import { findByUserId } from '../services/conversations';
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
}

const serverOffline = ref<boolean>(false);
const wsConnected = ref<boolean>(false);
const wsReconnectAttempts = ref<number>(0);
const wsMaxReconnectAttempts = 50;
const wsReconnectBaseDelay = 1000;
const wsReconnectMaxDelay = 30000;
const typingUsers = reactive<Record<number, boolean>>({});
const typingTimers: Record<number, any> = {};

let wsReconnectTimer: any = null;
let wsIntentionalClose = false;
let wsInstance: WebSocket | null = null;

export function useAppWebSocket(options?: AppWebSocketOptions) {
  const auth = useAuth();
  const convs = useConversations();
  const msgs = useMessages();
  const call = useCall();
  const e2ee = useE2EE();
  const toast = useToast();

  function sendWsJson(payload: Record<string, unknown>) {
    if (wsInstance && wsInstance.readyState === WebSocket.OPEN) {
      wsInstance.send(JSON.stringify(payload));
    }
  }

  call.configureCallTransport({
    sendWsMessage: sendWsJson,
    onSaveCallLog: options?.onSaveCallLog,
  });

  function closeWebSocket(intentional = true) {
    wsIntentionalClose = intentional;
    wsConnected.value = false;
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
    if (intentional) {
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

  function connectWebSocket() {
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

    let wasDisconnected = false;
    const socket = createConnection({
      wsUrl: WS_URL,
      token: auth.token.value!,
      onOpen: () => {
        if (wsInstance !== socket) return;
        const shouldRefresh = wasDisconnected || wsReconnectAttempts.value > 0;
        wsReconnectAttempts.value = 0;
        serverOffline.value = false;
        wsConnected.value = true;
        if (shouldRefresh && auth.token.value) {
          convs.loadConversationsList(auth.token.value, msgs.messages);
        }
      },
      onMessage: (data) => {
        if (wsInstance !== socket) return;
        handleWebSocketMessage(data);
      },
      onError: () => {
        if (wsInstance !== socket) return;
        if (!auth.isAuthed.value || wsIntentionalClose) return;
        wasDisconnected = true;
        serverOffline.value = true;
        wsConnected.value = false;
        convs.clearAllOnlineStatuses();
      },
      onClose: () => {
        // Ignore close events from sockets that were already replaced.
        if (wsInstance !== socket) return;
        const intentionalClose = wsIntentionalClose;
        wasDisconnected = true;
        wsInstance = null;
        wsConnected.value = false;
        convs.clearAllOnlineStatuses();
        if (
          !shouldReconnect({
            isAuthed: auth.isAuthed.value,
            intentionalClose: intentionalClose || !auth.isAuthed.value,
            attempts: wsReconnectAttempts.value,
            maxAttempts: wsMaxReconnectAttempts,
          })
        ) {
          if (intentionalClose || !auth.isAuthed.value) {
            wsIntentionalClose = false;
          }
          if (!intentionalClose && auth.isAuthed.value) {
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
      },
    });
    wsInstance = socket;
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
      const senderId = Number(data.sender_id);
      if (
        (call.activeCall.value && Number(call.activeCall.value.user_id) === senderId) ||
        (call.outgoingCall.value && Number(call.outgoingCall.value.receiver_id) === senderId)
      ) {
        call.handleRemoteMediaState(data.payload);
      }
    } else if (data.type === 'ice_candidate') {
      await call.handleIncomingIceCandidate(data.payload?.candidate);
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
      if (
        (call.activeCall.value && Number(call.activeCall.value.user_id) === Number(data.sender_id)) ||
        (call.incomingCall.value && Number(call.incomingCall.value.sender_id) === Number(data.sender_id)) ||
        (call.outgoingCall.value && Number(call.outgoingCall.value.receiver_id) === Number(data.sender_id))
      ) {
        call.endCall({ isInitiator: false });
      }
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
          }
          if (nearBottom) {
            nextTick(() => {
              options?.onIncomingMessageScroll?.();
            });
          }
        } else {
          sendWsJson({ type: 'mark_delivered', message_id: data.message_id });
          convs.loadConversationsList(auth.token.value || '', msgs.messages);
        }
      } else {
        nextTick(() => {
          options?.onIncomingMessageScroll?.();
        });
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
    sendWsJson,
  };
}
