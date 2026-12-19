import { ref } from 'vue';
import type { ActiveCall, IncomingCall, OutgoingCall } from '../types';
import { API_URL } from '../services/api';
import { formatRecordingDuration } from '../services/funcs';
import {
  cleanupMediaSession,
  dismissCallNotification,
  fetchWebRTCConfig as fetchWebRTCConfigApi,
  setupMediaSession,
} from '../services/webrtc';
import { playRingback, playRingtone, stopAllSounds } from '../services/sound';
import { useToast } from './useToast';

export type CallConnectionState = 'connecting' | 'connected' | 'reconnecting';

const iceServers = ref<RTCIceServer[]>([]);
let iceConfigPromise: Promise<void> | null = null;
const localStream = ref<MediaStream | null>(null);
const remoteStream = ref<MediaStream | null>(null);
const peerConnection = ref<RTCPeerConnection | null>(null);
const pendingIceCandidates = ref<RTCIceCandidateInit[]>([]);

const incomingCall = ref<IncomingCall | null>(null);
const outgoingCall = ref<OutgoingCall | null>(null);
const activeCall = ref<ActiveCall | null>(null);
const pendingAutoAnswer = ref<boolean>(false);
const isMuted = ref<boolean>(false);
const isSpeaking = ref<boolean>(false);
const callConnectionState = ref<CallConnectionState>('connecting');

const callDuration = ref<string>('');
let callTimer: any = null;
let callStartTime: number | null = null;
let wakeLockSentinel: any = null;
let outgoingTimeoutTimer: any = null;
let incomingTimeoutTimer: any = null;
let micMonitorTimer: any = null;
let micMonitorCtx: AudioContext | null = null;

export function useCall() {
  async function loadWebRTCConfig(token: string) {
    if (!token) return;
    iceConfigPromise = fetchWebRTCConfigApi(API_URL, token)
      .then((servers) => {
        iceServers.value = servers;
      })
      .finally(() => {
        iceConfigPromise = null;
      });
    await iceConfigPromise;
  }

  async function ensureIceServers() {
    if (iceConfigPromise) {
      await iceConfigPromise;
    }
    if (iceServers.value.length === 0) {
      iceServers.value = [{ urls: 'stun:stun.l.google.com:19302' }];
    }
  }

  function clearCallTimeouts() {
    if (outgoingTimeoutTimer) {
      clearTimeout(outgoingTimeoutTimer);
      outgoingTimeoutTimer = null;
    }
    if (incomingTimeoutTimer) {
      clearTimeout(incomingTimeoutTimer);
      incomingTimeoutTimer = null;
    }
  }

  function startCallTimer() {
    callStartTime = Date.now();
    callTimer = setInterval(() => {
      if (!callStartTime) return;
      const now = Date.now();
      const diff = Math.floor((now - callStartTime) / 1000);
      callDuration.value = formatRecordingDuration(diff);
    }, 1000);
  }

  function stopCallTimer() {
    if (callTimer) {
      clearInterval(callTimer);
      callTimer = null;
    }
    callDuration.value = '';
    callStartTime = null;
  }

  async function acquireWakeLock() {
    if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
      try {
        if (wakeLockSentinel) {
          await wakeLockSentinel.release().catch(() => {});
        }
        wakeLockSentinel = await (navigator as any).wakeLock.request('screen');
      } catch (err) {
        console.warn('[WebRTC] Could not acquire screen wake lock:', err);
      }
    }
  }

  function releaseWakeLock() {
    if (wakeLockSentinel) {
      wakeLockSentinel.release().catch(() => {});
      wakeLockSentinel = null;
    }
  }

  function stopMicMonitor() {
    if (micMonitorTimer) {
      clearInterval(micMonitorTimer);
      micMonitorTimer = null;
    }
    if (micMonitorCtx) {
      micMonitorCtx.close().catch(() => {});
      micMonitorCtx = null;
    }
    isSpeaking.value = false;
  }

  function startMicMonitor(stream: MediaStream) {
    stopMicMonitor();
    try {
      const Ctx = typeof window !== 'undefined' && (window.AudioContext || (window as any).webkitAudioContext);
      if (!Ctx) return;
      micMonitorCtx = new Ctx();
      const analyser = micMonitorCtx.createAnalyser();
      analyser.fftSize = 256;
      micMonitorCtx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      micMonitorTimer = setInterval(() => {
        if (isMuted.value) {
          isSpeaking.value = false;
          return;
        }
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          peak = Math.max(peak, Math.abs(data[i] - 128) / 128);
        }
        isSpeaking.value = peak > 0.04;
      }, 150);
    } catch {
      isSpeaking.value = false;
    }
  }

  function prepareRemoteAudio(): HTMLAudioElement | null {
    if (typeof document === 'undefined') return null;
    let remoteAudio = document.getElementById('remote-audio') as HTMLAudioElement | null;
    if (!remoteAudio) {
      remoteAudio = document.createElement('audio');
      remoteAudio.id = 'remote-audio';
      remoteAudio.autoplay = true;
      (remoteAudio as any).playsInline = true;
      document.body.appendChild(remoteAudio);
    }
    return remoteAudio;
  }

  function toggleMute(): boolean {
    if (!localStream.value) return false;
    const tracks = localStream.value.getAudioTracks();
    if (tracks.length === 0) return false;
    const nextState = !isMuted.value;
    tracks.forEach((track) => {
      track.enabled = !nextState;
    });
    isMuted.value = nextState;
    if (nextState) {
      isSpeaking.value = false;
    }
    return isMuted.value;
  }

  async function flushPendingIceCandidates() {
    if (!peerConnection.value || !peerConnection.value.remoteDescription) return;
    const pending = pendingIceCandidates.value.splice(0);
    for (const candidate of pending) {
      try {
        await peerConnection.value.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.error('[WebRTC] flush addIceCandidate failed:', err);
      }
    }
  }

  async function handleIncomingIceCandidate(candidate: RTCIceCandidateInit) {
    if (!candidate) return;
    if (!peerConnection.value || !peerConnection.value.remoteDescription) {
      pendingIceCandidates.value.push(candidate);
      return;
    }
    try {
      await peerConnection.value.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (err) {
      console.error('[WebRTC] addIceCandidate failed:', err);
    }
  }

  function setupPeerConnection(
    otherUserId: number,
    sendWsMessage: (msg: Record<string, unknown>) => void,
    onSaveCallLog?: (otherUserId: number, text: string) => void
  ) {
    const pc = new RTCPeerConnection({ iceServers: iceServers.value });
    peerConnection.value = pc;

    const handleConnected = () => {
      if (peerConnection.value !== pc) return;
      callConnectionState.value = 'connected';
      if (!callStartTime) {
        startCallTimer();
      }
    };

    const handleFailed = () => {
      if (peerConnection.value !== pc) return;
      useToast().showToast('ارتباط صوتی قطع شد', 'error');
      endCall({ isInitiator: true, sendWsMessage, onSaveCallLog });
    };

    pc.onconnectionstatechange = () => {
      if (peerConnection.value !== pc) return;
      if (pc.connectionState === 'connected') {
        handleConnected();
      } else if (pc.connectionState === 'disconnected') {
        callConnectionState.value = 'reconnecting';
        pc.restartIce?.();
      } else if (pc.connectionState === 'failed') {
        handleFailed();
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (peerConnection.value !== pc) return;
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        handleConnected();
      } else if (pc.iceConnectionState === 'disconnected' && callConnectionState.value === 'connected') {
        callConnectionState.value = 'reconnecting';
        pc.restartIce?.();
      } else if (pc.iceConnectionState === 'failed' && pc.connectionState !== 'failed') {
        handleFailed();
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendWsMessage({
          type: 'ice_candidate',
          receiver_id: otherUserId,
          payload: { candidate: event.candidate },
        });
      }
    };

    pc.ontrack = (event) => {
      remoteStream.value =
        event.streams && event.streams[0] ? event.streams[0] : new MediaStream([event.track]);
      const remoteAudio = prepareRemoteAudio();
      if (remoteAudio) {
        remoteAudio.srcObject = remoteStream.value;
        remoteAudio.play().catch((err) => console.error('Error playing remote audio:', err));
      }
    };
  }

  async function startCall({
    receiverId,
    username,
    displayName,
    avatarUrl,
    sendWsMessage,
    onSaveCallLog,
  }: {
    receiverId: number;
    username: string;
    displayName?: string;
    avatarUrl?: string | null;
    sendWsMessage: (msg: Record<string, unknown>) => void;
    onSaveCallLog?: (otherUserId: number, text: string) => void;
  }) {
    if (activeCall.value || outgoingCall.value || incomingCall.value) return;

    clearCallTimeouts();
    isMuted.value = false;

    outgoingCall.value = {
      receiver_id: receiverId,
      username,
      displayName,
      avatarUrl,
      status: 'calling',
    };

    // Auto-cancel after 40s if no answer
    outgoingTimeoutTimer = setTimeout(() => {
      if (outgoingCall.value) {
        endCall({
          isInitiator: true,
          sendWsMessage,
          onSaveCallLog,
        });
      }
    }, 40000);

    try {
      prepareRemoteAudio();
      await ensureIceServers();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      localStream.value = stream;
      startMicMonitor(stream);
      await acquireWakeLock();
      setupPeerConnection(receiverId, sendWsMessage, onSaveCallLog);

      stream.getTracks().forEach((track) => {
        peerConnection.value?.addTrack(track, stream);
      });

      const offer = await peerConnection.value!.createOffer();
      await peerConnection.value!.setLocalDescription(offer);

      sendWsMessage({
        type: 'call_offer',
        receiver_id: receiverId,
        payload: { offer },
      });
    } catch (err) {
      console.error('Failed to start call:', err);
      useToast().showToast('خطا در دسترسی به میکروفون', 'error');
      endCall({ isInitiator: false, sendWsMessage, onSaveCallLog });
    }
  }

  function handleCallRinging() {
    if (outgoingCall.value) {
      outgoingCall.value.status = 'ringing';
      playRingback();
    }
  }

  function setIncomingCall(
    callData: IncomingCall,
    sendWsMessage?: (msg: Record<string, unknown>) => void
  ) {
    clearCallTimeouts();
    incomingCall.value = callData;
    playRingtone();

    // Auto-dismiss after 45s if unanswered
    incomingTimeoutTimer = setTimeout(() => {
      if (incomingCall.value) {
        stopAllSounds();
        dismissCallNotification();
        sendWsMessage?.({
          type: 'call_reject',
          receiver_id: Number(callData.sender_id),
          payload: { reason: 'timeout' },
        });
        incomingCall.value = null;
      }
    }, 45000);
  }

  async function acceptCall(
    sendWsMessage: (msg: Record<string, unknown>) => void,
    onSaveCallLog?: (otherUserId: number, text: string) => void
  ) {
    if (!incomingCall.value) return;
    clearCallTimeouts();
    stopMicMonitor();
    stopAllSounds();
    isMuted.value = false;

    const senderId = Number(incomingCall.value.sender_id);

    try {
      prepareRemoteAudio();
      await ensureIceServers();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      localStream.value = stream;
      startMicMonitor(stream);
      await acquireWakeLock();
      setupPeerConnection(senderId, sendWsMessage, onSaveCallLog);

      stream.getTracks().forEach((track) => {
        peerConnection.value?.addTrack(track, stream);
      });

      if (!incomingCall.value.offer) {
        throw new Error('Missing call offer');
      }
      await peerConnection.value!.setRemoteDescription(
        new RTCSessionDescription(incomingCall.value.offer)
      );
      await flushPendingIceCandidates();
      const answer = await peerConnection.value!.createAnswer();
      await peerConnection.value!.setLocalDescription(answer);

      sendWsMessage({
        type: 'call_answer',
        receiver_id: senderId,
        payload: { answer },
      });

      callConnectionState.value = 'connecting';
      activeCall.value = {
        user_id: senderId,
        username: incomingCall.value.username,
        displayName: incomingCall.value.displayName,
        avatar_url: incomingCall.value.avatar_url,
      };

      setupMediaSession(activeCall.value.displayName || activeCall.value.username, () => {
        endCall({ isInitiator: true, sendWsMessage, onSaveCallLog });
      });

      await dismissCallNotification();
      incomingCall.value = null;
    } catch (err) {
      console.error('Failed to accept call:', err);
      useToast().showToast('خطا در دسترسی به میکروفون', 'error');
      rejectCall(sendWsMessage, onSaveCallLog);
    }
  }

  function rejectCall(
    sendWsMessage: (msg: Record<string, unknown>) => void,
    onSaveCallLog?: (otherUserId: number, text: string) => void
  ) {
    clearCallTimeouts();
    stopMicMonitor();
    stopAllSounds();
    dismissCallNotification();
    pendingAutoAnswer.value = false;
    if (!incomingCall.value) return;
    sendWsMessage({
      type: 'call_reject',
      receiver_id: Number(incomingCall.value.sender_id),
    });
    onSaveCallLog?.(incomingCall.value.sender_id, 'تماس ناموفق');
    pendingIceCandidates.value = [];
    incomingCall.value = null;
  }

  function endCall({
    isInitiator = true,
    sendWsMessage,
    onSaveCallLog,
  }: {
    isInitiator?: boolean;
    sendWsMessage?: (msg: Record<string, unknown>) => void;
    onSaveCallLog?: (otherUserId: number, text: string) => void;
  }) {
    clearCallTimeouts();
    stopMicMonitor();
    stopAllSounds();
    releaseWakeLock();
    cleanupMediaSession();
    dismissCallNotification();
    isMuted.value = false;
    pendingAutoAnswer.value = false;

    if (activeCall.value) {
      if (isInitiator && sendWsMessage) {
        sendWsMessage({
          type: 'call_hangup',
          receiver_id: Number(activeCall.value.user_id),
        });
        const durationText = callDuration.value ? ` (${callDuration.value})` : '';
        onSaveCallLog?.(activeCall.value.user_id, `تماس صوتی${durationText}`);
      }
    } else if (outgoingCall.value) {
      if (isInitiator && sendWsMessage) {
        sendWsMessage({
          type: 'call_hangup',
          receiver_id: Number(outgoingCall.value.receiver_id),
        });
        onSaveCallLog?.(outgoingCall.value.receiver_id, 'تماس ناموفق');
      }
    }

    if (peerConnection.value) {
      peerConnection.value.close();
      peerConnection.value = null;
    }
    if (localStream.value) {
      localStream.value.getTracks().forEach((t) => t.stop());
      localStream.value = null;
    }

    const remoteAudio = document.getElementById('remote-audio') as HTMLAudioElement;
    if (remoteAudio) {
      remoteAudio.srcObject = null;
      remoteAudio.remove();
    }

    pendingIceCandidates.value = [];
    stopCallTimer();
    callConnectionState.value = 'connecting';
    activeCall.value = null;
    outgoingCall.value = null;
    incomingCall.value = null;
  }

  async function handleCallAnswer(
    answer: RTCSessionDescriptionInit,
    sendWsMessage?: (msg: Record<string, unknown>) => void,
    onSaveCallLog?: (otherUserId: number, text: string) => void
  ) {
    if (!outgoingCall.value || !peerConnection.value) return;
    clearCallTimeouts();
    stopMicMonitor();
    stopAllSounds();
    try {
      await peerConnection.value.setRemoteDescription(new RTCSessionDescription(answer));
      await flushPendingIceCandidates();
      callConnectionState.value = 'connecting';
      activeCall.value = {
        user_id: Number(outgoingCall.value.receiver_id),
        username: outgoingCall.value.username,
        displayName: outgoingCall.value.displayName,
        avatar_url: outgoingCall.value.avatarUrl,
      };
      outgoingCall.value = null;
      acquireWakeLock();
      setupMediaSession(activeCall.value.displayName || activeCall.value.username, () => {
        endCall({ isInitiator: true, sendWsMessage, onSaveCallLog });
      });
      await dismissCallNotification();
    } catch (err) {
      console.error('[WebRTC] Error handling call_answer:', err);
      endCall({ isInitiator: true, sendWsMessage, onSaveCallLog });
    }
  }

  return {
    iceServers,
    incomingCall,
    outgoingCall,
    activeCall,
    pendingAutoAnswer,
    callDuration,
    callConnectionState,
    isMuted,
    isSpeaking,
    loadWebRTCConfig,
    startCall,
    acceptCall,
    rejectCall,
    endCall,
    handleCallAnswer,
    handleCallRinging,
    setIncomingCall,
    toggleMute,
    handleIncomingIceCandidate,
    flushPendingIceCandidates,
  };
}
