import { ref, shallowRef } from 'vue';
import type { ActiveCall, CallMediaType, IncomingCall, OutgoingCall } from '../types';
import { API_URL } from '../services/api';
import { formatRecordingDuration } from '../services/funcs';
import {
  cleanupMediaSession,
  dismissCallNotification,
  fetchWebRTCConfig as fetchWebRTCConfigApi,
  setupMediaSession,
} from '../services/webrtc';
import {
  acquireCallMedia,
  cleanupRemoteAudioElement,
  prepareRemoteAudioElement,
  replaceCameraTrack,
  setStreamTracksEnabled,
  type CameraFacingMode,
} from '../services/callMedia';
import {
  computeConnectionQuality,
  type ConnectionQualityLevel,
  type PacketStatsSnapshot,
} from '../services/callQuality';
import { playRingback, playRingtone, stopAllSounds } from '../services/sound';
import { useToast } from './useToast';

export type CallConnectionState = 'connecting' | 'connected' | 'reconnecting';
export type { CameraFacingMode, ConnectionQualityLevel };

type SendWsMessage = (msg: Record<string, unknown>) => void;
type SaveCallLog = (otherUserId: number, text: string) => void;

const iceServers = ref<RTCIceServer[]>([]);
let iceConfigPromise: Promise<void> | null = null;
const localStream = shallowRef<MediaStream | null>(null);
const remoteVideoStream = shallowRef<MediaStream | null>(null);
const peerConnection = shallowRef<RTCPeerConnection | null>(null);
const pendingIceCandidates = ref<RTCIceCandidateInit[]>([]);

const incomingCall = ref<IncomingCall | null>(null);
const outgoingCall = ref<OutgoingCall | null>(null);
const activeCall = ref<ActiveCall | null>(null);
const pendingAutoAnswer = ref<boolean>(false);
const isMuted = ref<boolean>(false);
const isCameraOff = ref<boolean>(false);
const remoteCameraOff = ref<boolean>(false);
const facingMode = ref<CameraFacingMode>('user');
const hasMultipleCameras = ref<boolean>(false);
const isSpeaking = ref<boolean>(false);
const callConnectionState = ref<CallConnectionState>('connecting');
const connectionQuality = ref<ConnectionQualityLevel>(0);
const callDuration = ref<string>('');

let sendWsMessageFn: SendWsMessage | undefined;
let saveCallLogFn: SaveCallLog | undefined;
let callTimer: any = null;
let callStartTime: number | null = null;
let wakeLockSentinel: any = null;
let outgoingTimeoutTimer: any = null;
let incomingTimeoutTimer: any = null;
let micMonitorTimer: any = null;
let micMonitorCtx: AudioContext | null = null;
let qualityMonitorTimer: any = null;
let prevStatsSnapshot: PacketStatsSnapshot = { lost: 0, received: 0 };

export function useCall() {
  function configureCallTransport(options: {
    sendWsMessage?: SendWsMessage;
    onSaveCallLog?: SaveCallLog;
  }) {
    if (options.sendWsMessage) {
      sendWsMessageFn = options.sendWsMessage;
    }
    if (options.onSaveCallLog) {
      saveCallLogFn = options.onSaveCallLog;
    }
  }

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
      const diff = Math.floor((Date.now() - callStartTime) / 1000);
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

  function stopQualityMonitor() {
    if (qualityMonitorTimer) {
      clearInterval(qualityMonitorTimer);
      qualityMonitorTimer = null;
    }
    prevStatsSnapshot = { lost: 0, received: 0 };
    connectionQuality.value = 0;
  }

  async function sampleConnectionQuality() {
    if (callConnectionState.value === 'reconnecting') {
      connectionQuality.value = 1;
      return;
    }
    const pc = peerConnection.value;
    if (!pc || typeof pc.getStats !== 'function') return;

    try {
      const stats = await pc.getStats();
      const result = computeConnectionQuality(
        stats,
        prevStatsSnapshot,
        callConnectionState.value === 'connected'
      );
      prevStatsSnapshot = result.next;
      connectionQuality.value = result.quality;
    } catch {
      connectionQuality.value = callConnectionState.value === 'connected' ? 3 : 0;
    }
  }

  function startQualityMonitor() {
    stopQualityMonitor();
    sampleConnectionQuality();
    qualityMonitorTimer = setInterval(() => {
      sampleConnectionQuality();
    }, 2000);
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

  function resetMediaState() {
    isMuted.value = false;
    isCameraOff.value = false;
    remoteCameraOff.value = false;
    facingMode.value = 'user';
    hasMultipleCameras.value = false;
  }

  function sendMediaState(targetUserId?: number) {
    const receiverId = targetUserId ?? activeCall.value?.user_id;
    if (!sendWsMessageFn || !receiverId) return;
    sendWsMessageFn({
      type: 'call_media_state',
      receiver_id: Number(receiverId),
      payload: {
        cameraOff: isCameraOff.value,
      },
    });
  }

  function toggleMute(): boolean {
    const nextState = !isMuted.value;
    if (!setStreamTracksEnabled(localStream.value, 'audio', !nextState)) {
      return false;
    }
    isMuted.value = nextState;
    if (nextState) {
      isSpeaking.value = false;
    }
    return isMuted.value;
  }

  function toggleCamera(): boolean {
    const nextState = !isCameraOff.value;
    if (!setStreamTracksEnabled(localStream.value, 'video', !nextState)) {
      return localStream.value ? true : isCameraOff.value;
    }
    isCameraOff.value = nextState;
    sendMediaState();
    return isCameraOff.value;
  }

  async function switchCamera(): Promise<CameraFacingMode> {
    if (!localStream.value || !peerConnection.value || isCameraOff.value) {
      return facingMode.value;
    }
    const updated = await replaceCameraTrack(
      localStream.value,
      peerConnection.value,
      facingMode.value
    );
    localStream.value = updated.stream;
    facingMode.value = updated.facingMode;
    return facingMode.value;
  }

  function handleRemoteMediaState(payload?: { cameraOff?: boolean }) {
    if (payload && typeof payload.cameraOff === 'boolean') {
      remoteCameraOff.value = payload.cameraOff;
    }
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

  function setupPeerConnection(otherUserId: number) {
    const pc = new RTCPeerConnection({ iceServers: iceServers.value });
    peerConnection.value = pc;

    const handleConnected = () => {
      if (peerConnection.value !== pc) return;
      callConnectionState.value = 'connected';
      if (!callStartTime) {
        startCallTimer();
      }
      if (!qualityMonitorTimer) {
        startQualityMonitor();
      }
    };

    const handleFailed = () => {
      if (peerConnection.value !== pc) return;
      useToast().showToast('ارتباط تماس قطع شد', 'error');
      endCall({ isInitiator: true });
    };

    pc.onconnectionstatechange = () => {
      if (peerConnection.value !== pc) return;
      if (pc.connectionState === 'connected') {
        handleConnected();
      } else if (pc.connectionState === 'disconnected') {
        callConnectionState.value = 'reconnecting';
        connectionQuality.value = 1;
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
        connectionQuality.value = 1;
        pc.restartIce?.();
      } else if (pc.iceConnectionState === 'failed' && pc.connectionState !== 'failed') {
        handleFailed();
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendWsMessageFn?.({
          type: 'ice_candidate',
          receiver_id: otherUserId,
          payload: { candidate: event.candidate },
        });
      }
    };

    pc.ontrack = (event) => {
      const track = event.track;
      if (track.kind === 'video') {
        remoteVideoStream.value = new MediaStream([track]);
        return;
      }
      if (track.kind === 'audio') {
        const audioStream = new MediaStream([track]);
        const remoteAudio = prepareRemoteAudioElement();
        if (remoteAudio) {
          remoteAudio.srcObject = audioStream;
          remoteAudio.play().catch((err) => console.error('Error playing remote audio:', err));
        }
      }
    };
  }

  async function prepareCallSession(callType: CallMediaType, peerId: number) {
    prepareRemoteAudioElement();
    const [, media] = await Promise.all([
      ensureIceServers(),
      acquireCallMedia(callType, facingMode.value),
    ]);
    hasMultipleCameras.value = media.hasMultipleCameras;
    localStream.value = media.stream;
    startMicMonitor(media.stream);
    await acquireWakeLock();
    setupPeerConnection(peerId);
    media.stream.getTracks().forEach((track) => {
      peerConnection.value?.addTrack(track, media.stream);
    });
    return media;
  }

  async function startCall({
    receiverId,
    username,
    displayName,
    avatarUrl,
    callType = 'audio',
  }: {
    receiverId: number;
    username: string;
    displayName?: string;
    avatarUrl?: string | null;
    callType?: CallMediaType;
  }) {
    if (activeCall.value || outgoingCall.value || incomingCall.value) return;

    clearCallTimeouts();
    resetMediaState();

    outgoingCall.value = {
      receiver_id: receiverId,
      username,
      displayName,
      avatarUrl,
      status: 'calling',
      callType,
    };

    outgoingTimeoutTimer = setTimeout(() => {
      if (outgoingCall.value) {
        endCall({ isInitiator: true });
      }
    }, 40000);

    try {
      const { hasVideo, fellBackToAudio } = await prepareCallSession(callType, receiverId);
      const effectiveType: CallMediaType = hasVideo ? 'video' : 'audio';
      if (fellBackToAudio) {
        useToast().showToast('دوربین در دسترس نیست؛ تماس به صورت صوتی برقرار شد', 'warning');
      }
      if (outgoingCall.value) {
        outgoingCall.value.callType = effectiveType;
      }

      const offer = await peerConnection.value!.createOffer();
      await peerConnection.value!.setLocalDescription(offer);

      sendWsMessageFn?.({
        type: 'call_offer',
        receiver_id: receiverId,
        payload: { offer, call_type: effectiveType },
      });
    } catch (err) {
      console.error('Failed to start call:', err);
      useToast().showToast('خطا در دسترسی به میکروفون', 'error');
      endCall({ isInitiator: false });
    }
  }

  function handleCallRinging() {
    if (outgoingCall.value) {
      outgoingCall.value.status = 'ringing';
      playRingback();
    }
  }

  function setIncomingCall(callData: IncomingCall) {
    clearCallTimeouts();
    incomingCall.value = callData;
    playRingtone();

    incomingTimeoutTimer = setTimeout(() => {
      if (incomingCall.value) {
        stopAllSounds();
        dismissCallNotification();
        sendWsMessageFn?.({
          type: 'call_reject',
          receiver_id: Number(callData.sender_id),
          payload: { reason: 'timeout' },
        });
        incomingCall.value = null;
      }
    }, 45000);
  }

  async function acceptCall() {
    if (!incomingCall.value) return;
    clearCallTimeouts();
    stopMicMonitor();
    stopAllSounds();
    resetMediaState();

    const senderId = Number(incomingCall.value.sender_id);
    const requestedType = incomingCall.value.callType;

    try {
      const { fellBackToAudio } = await prepareCallSession(requestedType, senderId);
      if (fellBackToAudio) {
        isCameraOff.value = true;
        useToast().showToast('دوربین در دسترس نیست؛ فقط صدا ارسال می‌شود', 'warning');
      }

      if (!incomingCall.value.offer) {
        throw new Error('Missing call offer');
      }
      await peerConnection.value!.setRemoteDescription(
        new RTCSessionDescription(incomingCall.value.offer)
      );
      await flushPendingIceCandidates();
      const answer = await peerConnection.value!.createAnswer();
      await peerConnection.value!.setLocalDescription(answer);

      sendWsMessageFn?.({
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
        callType: requestedType,
      };

      if (requestedType === 'video' && isCameraOff.value) {
        sendMediaState(senderId);
      }

      setupMediaSession(
        activeCall.value.displayName || activeCall.value.username,
        () => endCall({ isInitiator: true }),
        requestedType
      );

      await dismissCallNotification();
      incomingCall.value = null;
    } catch (err) {
      console.error('Failed to accept call:', err);
      useToast().showToast('خطا در دسترسی به میکروفون', 'error');
      rejectCall();
    }
  }

  function rejectCall() {
    clearCallTimeouts();
    stopMicMonitor();
    stopAllSounds();
    dismissCallNotification();
    pendingAutoAnswer.value = false;
    if (!incomingCall.value) return;
    sendWsMessageFn?.({
      type: 'call_reject',
      receiver_id: Number(incomingCall.value.sender_id),
    });
    saveCallLogFn?.(incomingCall.value.sender_id, 'تماس ناموفق');
    pendingIceCandidates.value = [];
    incomingCall.value = null;
  }

  function endCall({ isInitiator = true }: { isInitiator?: boolean } = {}) {
    clearCallTimeouts();
    stopMicMonitor();
    stopAllSounds();
    releaseWakeLock();
    cleanupMediaSession();
    dismissCallNotification();
    resetMediaState();
    pendingAutoAnswer.value = false;

    if (activeCall.value) {
      if (isInitiator) {
        sendWsMessageFn?.({
          type: 'call_hangup',
          receiver_id: Number(activeCall.value.user_id),
        });
        const durationText = callDuration.value ? ` (${callDuration.value})` : '';
        const label = activeCall.value.callType === 'video' ? 'تماس تصویری' : 'تماس صوتی';
        saveCallLogFn?.(activeCall.value.user_id, `${label}${durationText}`);
      }
    } else if (outgoingCall.value) {
      if (isInitiator) {
        sendWsMessageFn?.({
          type: 'call_hangup',
          receiver_id: Number(outgoingCall.value.receiver_id),
        });
        saveCallLogFn?.(outgoingCall.value.receiver_id, 'تماس ناموفق');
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
    remoteVideoStream.value = null;
    cleanupRemoteAudioElement();

    pendingIceCandidates.value = [];
    stopCallTimer();
    stopQualityMonitor();
    callConnectionState.value = 'connecting';
    activeCall.value = null;
    outgoingCall.value = null;
    incomingCall.value = null;
  }

  async function handleCallAnswer(answer: RTCSessionDescriptionInit) {
    if (!outgoingCall.value || !peerConnection.value) return;
    clearCallTimeouts();
    stopMicMonitor();
    stopAllSounds();
    const callType = outgoingCall.value.callType;
    try {
      await peerConnection.value.setRemoteDescription(new RTCSessionDescription(answer));
      await flushPendingIceCandidates();
      callConnectionState.value = 'connecting';
      activeCall.value = {
        user_id: Number(outgoingCall.value.receiver_id),
        username: outgoingCall.value.username,
        displayName: outgoingCall.value.displayName,
        avatar_url: outgoingCall.value.avatarUrl,
        callType,
      };
      outgoingCall.value = null;
      acquireWakeLock();
      setupMediaSession(
        activeCall.value.displayName || activeCall.value.username,
        () => endCall({ isInitiator: true }),
        callType
      );
      await dismissCallNotification();
    } catch (err) {
      console.error('[WebRTC] Error handling call_answer:', err);
      endCall({ isInitiator: true });
    }
  }

  return {
    iceServers,
    localStream,
    remoteVideoStream,
    incomingCall,
    outgoingCall,
    activeCall,
    pendingAutoAnswer,
    callDuration,
    callConnectionState,
    connectionQuality,
    isMuted,
    isCameraOff,
    remoteCameraOff,
    facingMode,
    hasMultipleCameras,
    isSpeaking,
    configureCallTransport,
    loadWebRTCConfig,
    startCall,
    acceptCall,
    rejectCall,
    endCall,
    handleCallAnswer,
    handleCallRinging,
    setIncomingCall,
    toggleMute,
    toggleCamera,
    switchCamera,
    handleRemoteMediaState,
    handleIncomingIceCandidate,
    flushPendingIceCandidates,
  };
}
