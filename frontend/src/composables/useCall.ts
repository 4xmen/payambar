import { computed, ref, shallowRef } from 'vue';
import type { ActiveCall, CallMediaType, IncomingCall, OutgoingCall } from '../types';
import { API_URL } from '../services/api';
import { formatRecordingDuration } from '../services/funcs';
import {
  cleanupMediaSession,
  dismissCallNotification,
  fetchWebRTCConfigDetails,
  setupMediaSession,
} from '../services/webrtc';
import {
  acquireCallMedia,
  cleanupRemoteAudioElement,
  createMicLevelMonitor,
  playRemoteAudioStream,
  prepareRemoteAudioElement,
  replaceCameraTrack,
  retryRemoteAudioPlayback,
  setStreamTracksEnabled,
  unlockRemoteAudioElement,
  type CameraFacingMode,
  type MicLevelMonitor,
} from '../services/callMedia';
import {
  createCallQualityMonitor,
  type ConnectionQualityLevel,
} from '../services/callQuality';
import { createCallRecovery } from '../services/callRecovery';
import { buildCallSignalMessage } from '../services/callSignaling';
import { playRingback, playRingtone, stopAllSounds } from '../services/sound';
import { useToast } from './useToast';

export type CallConnectionState = 'connecting' | 'connected' | 'reconnecting';
export type { CameraFacingMode, ConnectionQualityLevel };

type SendWsMessage = (msg: Record<string, unknown>) => void;
type SaveCallLog = (otherUserId: number, text: string) => void;
type IsWsConnected = () => boolean;
type GetAuthToken = () => string | null;

const DEFAULT_ICE_REFRESH_MS = 6 * 60 * 60 * 1000;
const iceServers = ref<RTCIceServer[]>([]);
let iceConfigPromise: Promise<void> | null = null;
let iceConfigLoaded = false;
let iceConfigRefreshAt = 0;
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
const remoteMuted = ref<boolean>(false);
const facingMode = ref<CameraFacingMode>('user');
const hasMultipleCameras = ref<boolean>(false);
const isSpeaking = ref<boolean>(false);
const micLevel = ref<number>(0);
const remoteSpeaking = ref<boolean>(false);
const remoteAudioLevel = ref<number>(0);
const audioPlaybackBlocked = ref<boolean>(false);
const callConnectionState = ref<CallConnectionState>('connecting');
const connectionQuality = ref<ConnectionQualityLevel>(0);
const callDuration = ref<string>('');
const isAcceptingCall = ref<boolean>(false);

const hasCallSession = computed<boolean>(() => {
  return Boolean(activeCall.value || outgoingCall.value || incomingCall.value);
});

let sendWsMessageFn: SendWsMessage | undefined;
let saveCallLogFn: SaveCallLog | undefined;
let isWsConnectedFn: IsWsConnected | undefined;
let getAuthTokenFn: GetAuthToken | undefined;
let callSessionVersion = 0;
let callTimer: ReturnType<typeof setInterval> | null = null;
let callStartTime: number | null = null;
let wakeLockSentinel: WakeLockSentinel | null = null;
let outgoingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let incomingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let micMonitor: MicLevelMonitor | null = null;
let isSwitchingCamera = false;

function generateCallId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `call-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getCurrentCallId(): string | undefined {
  return activeCall.value?.callId ?? outgoingCall.value?.callId ?? incomingCall.value?.callId;
}

function isPeerInCall(senderId: number, includeIncoming: boolean, callId?: string): boolean {
  const id = Number(senderId);
  const matches = (targetId: number | undefined, targetCallId: string | undefined) => {
    if (targetId === undefined || Number(targetId) !== id) return false;
    return !callId || !targetCallId || callId === targetCallId;
  };
  if (matches(activeCall.value?.user_id, activeCall.value?.callId)) return true;
  if (matches(outgoingCall.value?.receiver_id, outgoingCall.value?.callId)) return true;
  if (includeIncoming && matches(incomingCall.value?.sender_id, incomingCall.value?.callId)) {
    return true;
  }
  return false;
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

const qualityMonitor = createCallQualityMonitor({
  getPeerConnection: () => peerConnection.value,
  getCallType: () => activeCall.value?.callType,
  isConnected: () => callConnectionState.value === 'connected',
  isReconnecting: () => callConnectionState.value === 'reconnecting',
  isRemoteMuted: () => remoteMuted.value,
  isLocalMuted: () => isMuted.value,
  hasLocalMicMonitor: () => micMonitor !== null,
  onQualityChange: (quality) => {
    connectionQuality.value = quality;
  },
  onRemoteAudio: (level, speaking) => {
    remoteAudioLevel.value = level;
    remoteSpeaking.value = speaking;
  },
  onLocalAudioFallback: (level, speaking) => {
    micLevel.value = level;
    isSpeaking.value = speaking;
  },
});

export function useCall() {
  const toast = useToast();

  function sendSignal(
    type: string,
    receiverId: number,
    payload?: Record<string, unknown>,
    callIdOverride?: string
  ) {
    sendWsMessageFn?.(
      buildCallSignalMessage(type, receiverId, payload, callIdOverride ?? getCurrentCallId())
    );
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

  async function acquireWakeLock() {
    if (typeof navigator !== 'undefined' && navigator.wakeLock) {
      try {
        if (wakeLockSentinel) {
          await wakeLockSentinel.release().catch(() => {});
        }
        wakeLockSentinel = await navigator.wakeLock.request('screen');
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
    if (micMonitor) {
      micMonitor.stop();
      micMonitor = null;
    }
    isSpeaking.value = false;
    micLevel.value = 0;
  }

  function resetMediaState() {
    isMuted.value = false;
    isCameraOff.value = false;
    remoteCameraOff.value = false;
    remoteMuted.value = false;
    facingMode.value = 'user';
    hasMultipleCameras.value = false;
    isSwitchingCamera = false;
    isSpeaking.value = false;
    micLevel.value = 0;
    remoteSpeaking.value = false;
    remoteAudioLevel.value = 0;
    audioPlaybackBlocked.value = false;
  }

  function sendMediaState(targetUserId?: number) {
    const receiverId = targetUserId ?? activeCall.value?.user_id;
    if (!receiverId) return;
    sendSignal('call_media_state', receiverId, {
      cameraOff: isCameraOff.value,
      muted: isMuted.value,
    });
  }

  function resetSessionRuntime() {
    callSessionVersion += 1;
    clearCallTimeouts();
    recovery.reset();
    stopMicMonitor();
    stopAllSounds();
    resetMediaState();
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
    qualityMonitor.stop();
  }

  function endCall({ isInitiator = true }: { isInitiator?: boolean } = {}) {
    const currentCallId = getCurrentCallId();
    if (activeCall.value && isInitiator) {
      sendSignal('call_hangup', activeCall.value.user_id, undefined, currentCallId);
      const durationText = callDuration.value ? ` (${callDuration.value})` : '';
      const label = activeCall.value.callType === 'video' ? 'تماس تصویری' : 'تماس صوتی';
      saveCallLogFn?.(activeCall.value.user_id, `${label}${durationText}`);
    } else if (outgoingCall.value && isInitiator) {
      sendSignal('call_hangup', outgoingCall.value.receiver_id, undefined, currentCallId);
      saveCallLogFn?.(outgoingCall.value.receiver_id, 'تماس ناموفق');
    }

    isAcceptingCall.value = false;
    pendingAutoAnswer.value = false;
    releaseWakeLock();
    cleanupMediaSession();
    void dismissCallNotification();
    resetSessionRuntime();
    callConnectionState.value = 'connecting';
    activeCall.value = null;
    outgoingCall.value = null;
    incomingCall.value = null;
  }

  function cancelOutgoingForGlare() {
    resetSessionRuntime();
    outgoingCall.value = null;
  }

  function clearIncomingReject(reason?: string, logMissed = false) {
    if (!incomingCall.value) return;
    const { sender_id: senderId, callId } = incomingCall.value;
    clearCallTimeouts();
    recovery.reset();
    stopMicMonitor();
    stopAllSounds();
    void dismissCallNotification();
    pendingAutoAnswer.value = false;
    isAcceptingCall.value = false;
    sendSignal('call_reject', senderId, reason ? { reason } : undefined, callId);
    if (logMissed) {
      saveCallLogFn?.(senderId, 'تماس ناموفق');
    }
    pendingIceCandidates.value = [];
    incomingCall.value = null;
  }

  const recovery = createCallRecovery({
    getPeerConnection: () => peerConnection.value,
    getActivePeerId: () => (activeCall.value ? Number(activeCall.value.user_id) : null),
    getCallId: () => activeCall.value?.callId,
    isReconnecting: () => callConnectionState.value === 'reconnecting',
    isWsConnected: () => (isWsConnectedFn ? isWsConnectedFn() : true),
    sendWsMessage: (msg) => sendWsMessageFn?.(msg),
    flushPendingIceCandidates,
    onEnterReconnecting: () => {
      callConnectionState.value = 'reconnecting';
      connectionQuality.value = 1;
      qualityMonitor.resetSnapshotsAndThrottle();
    },
    onRecoveryTimeout: () => {
      toast.showToast('ارتباط تماس قطع شد', 'error');
      endCall({ isInitiator: true });
    },
  });

  function configureCallTransport(options: {
    sendWsMessage?: SendWsMessage;
    onSaveCallLog?: SaveCallLog;
    isWsConnected?: IsWsConnected;
    getAuthToken?: GetAuthToken;
  }) {
    if (options.sendWsMessage) sendWsMessageFn = options.sendWsMessage;
    if (options.onSaveCallLog) saveCallLogFn = options.onSaveCallLog;
    if (options.isWsConnected) isWsConnectedFn = options.isWsConnected;
    if (options.getAuthToken) getAuthTokenFn = options.getAuthToken;
  }

  function computeIceRefreshDelayMs(ttlSeconds?: number): number {
    if (typeof ttlSeconds === 'number' && Number.isFinite(ttlSeconds) && ttlSeconds > 0) {
      return Math.max(30_000, Math.floor(ttlSeconds * 1000 * 0.5));
    }
    return DEFAULT_ICE_REFRESH_MS;
  }

  async function loadWebRTCConfig(token: string) {
    if (!token) return;
    iceConfigPromise = fetchWebRTCConfigDetails(API_URL, token)
      .then((result) => {
        if (result) {
          iceServers.value = result.iceServers;
          iceConfigLoaded = true;
          iceConfigRefreshAt = Date.now() + computeIceRefreshDelayMs(result.ttlSeconds);
        } else if (iceConfigLoaded) {
          iceConfigRefreshAt = Date.now() + 60_000;
        }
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
    if (!iceConfigLoaded || Date.now() >= iceConfigRefreshAt) {
      const token = getAuthTokenFn?.();
      if (token) {
        await loadWebRTCConfig(token);
      }
    }
    if (iceServers.value.length === 0) {
      iceServers.value = [{ urls: 'stun:stun.l.google.com:19302' }];
    }
  }

  function toggleMute(): boolean {
    const nextState = !isMuted.value;
    if (!setStreamTracksEnabled(localStream.value, 'audio', !nextState)) {
      return false;
    }
    isMuted.value = nextState;
    if (nextState) {
      isSpeaking.value = false;
      micLevel.value = 0;
    }
    if (activeCall.value) {
      sendMediaState();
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
    const targetStream = localStream.value;
    const targetPc = peerConnection.value;
    if (!targetStream || !targetPc || isCameraOff.value || isSwitchingCamera) {
      return facingMode.value;
    }
    isSwitchingCamera = true;
    try {
      const updated = await replaceCameraTrack(targetStream, targetPc, facingMode.value);
      if (peerConnection.value !== targetPc) {
        updated.stream.getVideoTracks().forEach((t) => t.stop());
        return facingMode.value;
      }
      localStream.value = updated.stream;
      facingMode.value = updated.facingMode;
      if (!updated.switched) {
        toast.showToast('خطا در تغییر دوربین', 'warning');
      }
    } catch (err) {
      console.warn('[WebRTC] Switch camera failed:', err);
      if (targetStream.getVideoTracks().length === 0) {
        isCameraOff.value = true;
        sendMediaState();
      }
      toast.showToast('خطا در تغییر دوربین', 'warning');
    } finally {
      isSwitchingCamera = false;
    }
    return facingMode.value;
  }

  async function retryAudioPlayback(): Promise<boolean> {
    const ok = await retryRemoteAudioPlayback();
    if (ok) {
      audioPlaybackBlocked.value = false;
    }
    return ok;
  }

  function handleRemoteMediaState(
    senderId: number,
    payload?: { cameraOff?: boolean; muted?: boolean; call_id?: string }
  ) {
    if (!isPeerInCall(senderId, false, payload?.call_id)) return;
    if (payload && typeof payload.cameraOff === 'boolean') {
      remoteCameraOff.value = payload.cameraOff;
    }
    if (payload && typeof payload.muted === 'boolean') {
      remoteMuted.value = payload.muted;
      if (payload.muted) {
        remoteSpeaking.value = false;
        remoteAudioLevel.value = 0;
      }
    }
  }

  async function handleIncomingIceCandidate(
    senderId: number,
    candidate: RTCIceCandidateInit,
    callId?: string
  ) {
    if (!candidate || !isPeerInCall(senderId, true, callId)) return;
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

  function handleRemoteHangup(senderId: number, callId?: string) {
    if (isPeerInCall(senderId, true, callId)) {
      endCall({ isInitiator: false });
    }
  }

  function setupPeerConnection(otherUserId: number, callId?: string) {
    const pc = new RTCPeerConnection({
      iceServers: iceServers.value,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });
    peerConnection.value = pc;

    const handleConnected = () => {
      if (peerConnection.value !== pc) return;
      const wasReconnecting = callConnectionState.value === 'reconnecting';
      recovery.onConnected();
      callConnectionState.value = 'connected';
      if (!callStartTime) {
        startCallTimer();
      }
      if (!qualityMonitor.isRunning()) {
        qualityMonitor.start();
      }
      if (wasReconnecting && activeCall.value) {
        sendMediaState();
      }
    };

    const handleFailed = () => {
      if (peerConnection.value !== pc) return;
      if (activeCall.value) {
        recovery.onFailed();
        return;
      }
      toast.showToast('ارتباط تماس قطع شد', 'error');
      endCall({ isInitiator: true });
    };

    pc.onconnectionstatechange = () => {
      if (peerConnection.value !== pc) return;
      if (pc.connectionState === 'connected') {
        handleConnected();
      } else if (pc.connectionState === 'disconnected') {
        recovery.onDisconnected();
      } else if (pc.connectionState === 'failed') {
        handleFailed();
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (peerConnection.value !== pc) return;
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        handleConnected();
      } else if (pc.iceConnectionState === 'disconnected' && callConnectionState.value === 'connected') {
        recovery.onDisconnected();
      } else if (pc.iceConnectionState === 'failed' && pc.connectionState !== 'failed') {
        handleFailed();
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        sendSignal('ice_candidate', otherUserId, { candidate: event.candidate }, callId);
      }
    };

    pc.ontrack = (event) => {
      const track = event.track;
      if (track.kind === 'video') {
        remoteVideoStream.value = new MediaStream([track]);
        track.onended = () => {
          if (remoteVideoStream.value?.getVideoTracks()[0] === track) {
            remoteVideoStream.value = null;
          }
        };
        return;
      }
      if (track.kind === 'audio') {
        void playRemoteAudioStream(new MediaStream([track]), (blocked) => {
          audioPlaybackBlocked.value = blocked;
        });
      }
    };
  }

  async function prepareCallSession(
    callType: CallMediaType,
    peerId: number,
    callId?: string,
    isCancelled?: () => boolean
  ) {
    prepareRemoteAudioElement();
    const [, media] = await Promise.all([
      ensureIceServers(),
      acquireCallMedia(callType, facingMode.value),
    ]);
    if (isCancelled?.()) {
      media.stream.getTracks().forEach((t) => t.stop());
      return null;
    }
    hasMultipleCameras.value = media.hasMultipleCameras;
    localStream.value = media.stream;
    stopMicMonitor();
    if (!media.hasVideo) {
      micMonitor = createMicLevelMonitor(media.stream, {
        isMuted: () => isMuted.value,
        onSpeakingChange: (speaking) => {
          isSpeaking.value = speaking;
        },
        onLevelChange: (level) => {
          micLevel.value = isMuted.value ? 0 : level;
        },
      });
    }
    void acquireWakeLock();
    setupPeerConnection(peerId, callId);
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
    if (hasCallSession.value) return;

    unlockRemoteAudioElement();
    resetSessionRuntime();
    recovery.reset(false);

    const callId = generateCallId();
    const sessionVersion = callSessionVersion;
    const isStale = () => sessionVersion !== callSessionVersion;

    outgoingCall.value = {
      receiver_id: receiverId,
      username,
      displayName,
      avatarUrl,
      status: 'calling',
      callType,
      callId,
    };

    outgoingTimeoutTimer = setTimeout(() => {
      if (outgoingCall.value) {
        toast.showToast('پاسخی دریافت نشد');
        endCall({ isInitiator: true });
      }
    }, 40000);

    try {
      const media = await prepareCallSession(
        callType,
        receiverId,
        callId,
        () => isStale() || !outgoingCall.value
      );
      if (!media || isStale() || !outgoingCall.value || !peerConnection.value) return;
      const effectiveType: CallMediaType = media.hasVideo ? 'video' : 'audio';
      if (media.fellBackToAudio) {
        toast.showToast('دوربین در دسترس نیست؛ تماس به‌صورت صوتی برقرار شد', 'warning');
      }
      outgoingCall.value.callType = effectiveType;

      const offer = await peerConnection.value.createOffer();
      if (isStale() || !peerConnection.value || !outgoingCall.value) return;
      await peerConnection.value.setLocalDescription(offer);
      if (isStale() || !outgoingCall.value) return;

      sendSignal('call_offer', receiverId, { offer, call_type: effectiveType }, callId);
    } catch (err) {
      if (isStale()) return;
      console.error('Failed to start call:', err);
      toast.showToast('خطا در دسترسی به میکروفون', 'error');
      endCall({ isInitiator: false });
    }
  }

  function handleCallRinging(callId?: string) {
    if (!outgoingCall.value) return;
    if (callId && outgoingCall.value.callId && outgoingCall.value.callId !== callId) return;
    outgoingCall.value.status = 'ringing';
    playRingback();
  }

  function setIncomingCall(callData: IncomingCall) {
    clearCallTimeouts();
    isAcceptingCall.value = false;
    incomingCall.value = callData;
    playRingtone();

    incomingTimeoutTimer = setTimeout(() => {
      clearIncomingReject('timeout', false);
    }, 45000);
  }

  async function acceptCall(options?: { audioOnly?: boolean }) {
    if (!incomingCall.value || isAcceptingCall.value || activeCall.value || outgoingCall.value) {
      return;
    }
    const incoming = incomingCall.value;
    if (!incoming.offer) {
      toast.showToast('خطا در برقراری تماس', 'error');
      rejectCall();
      return;
    }

    unlockRemoteAudioElement();
    clearCallTimeouts();
    recovery.reset(true);
    stopMicMonitor();
    stopAllSounds();
    resetMediaState();
    pendingAutoAnswer.value = false;
    isAcceptingCall.value = true;

    const senderId = Number(incoming.sender_id);
    const requestedType = incoming.callType;
    const acquireType: CallMediaType =
      options?.audioOnly && requestedType === 'video' ? 'audio' : requestedType;
    const callId = incoming.callId;
    const sessionVersion = ++callSessionVersion;
    const isStale = () => sessionVersion !== callSessionVersion;

    callConnectionState.value = 'connecting';
    connectionQuality.value = 0;
    stopCallTimer();
    activeCall.value = {
      user_id: senderId,
      username: incoming.username,
      displayName: incoming.displayName,
      avatar_url: incoming.avatar_url,
      callType: requestedType,
      callId,
    };
    incomingCall.value = null;

    try {
      const media = await prepareCallSession(acquireType, senderId, callId, isStale);
      if (!media || isStale()) return;
      if (options?.audioOnly && requestedType === 'video') {
        isCameraOff.value = true;
      } else if (media.fellBackToAudio) {
        isCameraOff.value = true;
        toast.showToast('دوربین در دسترس نیست؛ تنها صدا ارسال می‌شود', 'warning');
      }

      const pc = peerConnection.value;
      if (!pc) return;
      await pc.setRemoteDescription(new RTCSessionDescription(incoming.offer));
      if (isStale()) return;
      await flushPendingIceCandidates();
      if (isStale()) return;
      const answer = await pc.createAnswer();
      if (isStale()) return;
      await pc.setLocalDescription(answer);
      if (isStale()) return;

      sendSignal('call_answer', senderId, { answer }, callId);
      recovery.startInitialConnectGuard();

      if (requestedType === 'video' && isCameraOff.value) {
        sendMediaState(senderId);
      }

      const active = activeCall.value;
      setupMediaSession(
        active?.displayName || active?.username || incoming.username,
        () => endCall({ isInitiator: true }),
        requestedType
      );

      void dismissCallNotification();
    } catch (err) {
      if (isStale()) return;
      console.error('Failed to accept call:', err);
      toast.showToast('خطا در دسترسی به میکروفون', 'error');
      sendSignal('call_reject', senderId, undefined, callId);
      saveCallLogFn?.(senderId, 'تماس ناموفق');
      endCall({ isInitiator: false });
      void dismissCallNotification();
    } finally {
      if (!isStale()) {
        isAcceptingCall.value = false;
      }
    }
  }

  function rejectCall() {
    clearIncomingReject(undefined, true);
  }

  async function handleCallAnswer(answer: RTCSessionDescriptionInit, callId?: string) {
    if (!outgoingCall.value || !peerConnection.value) return;
    if (callId && outgoingCall.value.callId && outgoingCall.value.callId !== callId) return;
    clearCallTimeouts();
    stopAllSounds();
    const callType = outgoingCall.value.callType;
    const receiverId = Number(outgoingCall.value.receiver_id);
    const peerInfo = { ...outgoingCall.value };
    const pc = peerConnection.value;
    const sessionVersion = callSessionVersion;
    const isStale = () => sessionVersion !== callSessionVersion;
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(answer));
      if (isStale() || !outgoingCall.value) return;
      await flushPendingIceCandidates();
      if (isStale() || !outgoingCall.value) return;
      callConnectionState.value = 'connecting';
      connectionQuality.value = 0;
      activeCall.value = {
        user_id: receiverId,
        username: peerInfo.username,
        displayName: peerInfo.displayName,
        avatar_url: peerInfo.avatarUrl,
        callType,
        callId: peerInfo.callId,
      };
      outgoingCall.value = null;
      recovery.startInitialConnectGuard();
      if (isMuted.value) {
        sendMediaState(receiverId);
      }
      void acquireWakeLock();
      setupMediaSession(
        activeCall.value.displayName || activeCall.value.username,
        () => endCall({ isInitiator: true }),
        callType
      );
      void dismissCallNotification();
    } catch (err) {
      if (isStale()) return;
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
    hasCallSession,
    pendingAutoAnswer,
    callDuration,
    callConnectionState,
    connectionQuality,
    isMuted,
    isCameraOff,
    remoteCameraOff,
    remoteMuted,
    facingMode,
    hasMultipleCameras,
    isSpeaking,
    micLevel,
    remoteSpeaking,
    remoteAudioLevel,
    audioPlaybackBlocked,
    isAcceptingCall,
    configureCallTransport,
    loadWebRTCConfig,
    startCall,
    acceptCall,
    rejectCall,
    endCall,
    cancelOutgoingForGlare,
    handleCallAnswer,
    handleCallRinging,
    setIncomingCall,
    toggleMute,
    toggleCamera,
    switchCamera,
    retryAudioPlayback,
    handleRemoteMediaState,
    handleIncomingIceCandidate,
    handleRemoteHangup,
    flushPendingIceCandidates,
    handleRenegotiate: recovery.handleRenegotiate,
    handleNetworkResume: recovery.onNetworkResume,
  };
}
