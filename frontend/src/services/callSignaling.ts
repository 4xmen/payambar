import { nextTick } from 'vue';
import type { Conversation, IncomingCall, OutgoingCall } from '../types';
import { findByUserId } from './conversations';
import { playBusyTone } from './sound';

export interface CallSignalingContext {
  myUserId: number;
  conversations: Conversation[];
  activeCallUserId: number | null;
  incomingCall: IncomingCall | null;
  outgoingCall: OutgoingCall | null;
  sendWsJson: (payload: Record<string, unknown>) => void;
  showToast: (msg: string, type?: 'info' | 'success' | 'warning' | 'error', duration?: number) => void;
  onSaveCallLog?: (otherUserId: number, text: string) => void;
  actions: {
    cancelOutgoingForGlare: () => void;
    setIncomingCall: (callData: IncomingCall) => void;
    acceptCall: () => void;
    handleCallRinging: (callId?: string) => void;
    handleCallAnswer: (answer: RTCSessionDescriptionInit, callId?: string) => Promise<void>;
    handleRemoteMediaState: (senderId: number, payload?: any) => void;
    handleRenegotiate: (senderId: number, payload?: any) => Promise<void>;
    handleIncomingIceCandidate: (
      senderId: number,
      candidate: RTCIceCandidateInit,
      callId?: string
    ) => Promise<void>;
    endCall: (opts?: { isInitiator?: boolean }) => void;
    handleRemoteHangup: (senderId: number, callId?: string) => void;
  };
}

const CALL_SIGNAL_TYPES = new Set([
  'call_offer',
  'call_ringing',
  'call_answer',
  'call_media_state',
  'call_renegotiate',
  'ice_candidate',
  'call_reject',
  'call_hangup',
]);

export function isCallSignalingType(type: unknown): type is string {
  return typeof type === 'string' && CALL_SIGNAL_TYPES.has(type);
}

export function buildCallSignalMessage(
  type: string,
  receiverId: number,
  payload?: Record<string, unknown>,
  callId?: string
): Record<string, unknown> {
  const mergedPayload =
    callId || payload
      ? { ...(payload || {}), ...(callId ? { call_id: callId } : {}) }
      : undefined;
  return {
    type,
    receiver_id: Number(receiverId),
    ...(mergedPayload ? { payload: mergedPayload } : {}),
  };
}

export async function dispatchCallSignalingEvent(
  data: any,
  ctx: CallSignalingContext
): Promise<void> {
  const senderId = Number(data.sender_id);
  const callId = typeof data.payload?.call_id === 'string' ? data.payload.call_id : undefined;

  switch (data.type) {
    case 'call_offer': {
      // The server can redeliver an offer after a reconnect.
      if (callId && ctx.incomingCall?.callId === callId) {
        ctx.sendWsJson(buildCallSignalMessage('call_ringing', senderId, undefined, callId));
        return;
      }

      let autoAcceptGlare = false;
      const isMutualGlare =
        ctx.outgoingCall &&
        Number(ctx.outgoingCall.receiver_id) === senderId &&
        ctx.activeCallUserId === null &&
        !ctx.incomingCall;

      if (isMutualGlare) {
        if (ctx.myUserId > 0 && ctx.myUserId < senderId) {
          ctx.actions.cancelOutgoingForGlare();
          autoAcceptGlare = true;
        } else {
          return;
        }
      }

      if (!autoAcceptGlare && (ctx.activeCallUserId !== null || ctx.incomingCall || ctx.outgoingCall)) {
        ctx.sendWsJson(buildCallSignalMessage('call_reject', senderId, { reason: 'busy' }, callId));
        return;
      }

      const found = findByUserId(ctx.conversations, senderId);
      const sender = found || {
        username: data.payload?.sender_username || 'کاربر',
        display_name: data.payload?.sender_display_name || '',
        avatar_url: data.payload?.sender_avatar_url || null,
      };

      ctx.actions.setIncomingCall({
        sender_id: senderId,
        username: sender.username,
        displayName: sender.display_name,
        avatar_url: sender.avatar_url,
        offer: data.payload.offer,
        callType: data.payload?.call_type === 'video' ? 'video' : 'audio',
        callId,
      });

      ctx.sendWsJson(buildCallSignalMessage('call_ringing', senderId, undefined, callId));

      if (autoAcceptGlare) {
        nextTick(() => {
          ctx.actions.acceptCall();
        });
      }
      return;
    }

    case 'call_ringing':
      if (ctx.outgoingCall && Number(ctx.outgoingCall.receiver_id) === senderId) {
        ctx.actions.handleCallRinging(callId);
      }
      return;

    case 'call_answer':
      if (ctx.outgoingCall && Number(ctx.outgoingCall.receiver_id) === senderId) {
        await ctx.actions.handleCallAnswer(data.payload.answer, callId);
      }
      return;

    case 'call_media_state':
      ctx.actions.handleRemoteMediaState(senderId, data.payload);
      return;

    case 'call_renegotiate':
      await ctx.actions.handleRenegotiate(senderId, data.payload);
      return;

    case 'ice_candidate':
      await ctx.actions.handleIncomingIceCandidate(senderId, data.payload?.candidate, callId);
      return;

    case 'call_reject': {
      const matchesCallId =
        !callId || !ctx.outgoingCall?.callId || callId === ctx.outgoingCall.callId;
      if (ctx.outgoingCall && Number(ctx.outgoingCall.receiver_id) === senderId && matchesCallId) {
        const reason = data.payload?.reason;
        ctx.actions.endCall({ isInitiator: false });
        if (reason === 'busy') {
          playBusyTone();
          ctx.showToast('کاربر در حال مکالمه است');
        } else if (reason === 'timeout') {
          ctx.showToast('پاسخی دریافت نشد');
          ctx.onSaveCallLog?.(senderId, 'تماس ناموفق');
        } else {
          ctx.showToast('تماس رد شد');
        }
      }
      return;
    }

    case 'call_hangup':
      ctx.actions.handleRemoteHangup(senderId, callId);
      return;
  }
}
