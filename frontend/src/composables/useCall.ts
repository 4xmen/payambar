import { ref, shallowRef } from 'vue';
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
  prepareRemoteAudioElement,
  replaceCameraTrack,
  setStreamTracksEnabled,
  type CameraFacingMode,
  type MicLevelMonitor,
} from '../services/callMedia';
import {
  applyVideoBitrate,
  computeConnectionQuality,
  type ConnectionQualityLevel,
  type PacketStatsSnapshot,
} from '../services/callQuality';
import { createCallRecovery } from '../services/callRecovery';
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
const facingMode = ref<CameraFacingMode>('user');
const hasMultipleCameras = ref<boolean>(false);
const isSpeaking = ref<boolean>(false);
const micLevel = ref<number>(0);
const callConnectionState = ref<CallConnectionState>('connecting');
const connectionQuality = ref<ConnectionQualityLevel>(0);
const callDuration = ref<string>('');
const isAcceptingCall = ref<boolean>(false);

let sendWsMessageFn: SendWsMessage | undefined;
let saveCallLogFn: SaveCallLog | undefined;
let isWsConnectedFn: IsWsConnected | undefined;
let getAuthTokenFn: GetAuthToken | undefined;
let callSessionVersion = 0;
let callTimer: ReturnType<typeof setInterval> | null = null;
let callStartTime: number | null = null;
let wakeLockSentinel: any = null;
let outgoingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let incomingTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let micMonitor: MicLevelMonitor | null = null;
let qualityMonitorTimer: ReturnType<typeof setInterval> | null = null;
let prevStatsSnapshot: PacketStatsSnapshot = { lost: 0, received: 0 };
let lastAppliedVideoQuality: ConnectionQualityLevel | null = null;
let isSwitchingCamera = false;

function isPeerInCall(senderId: number, includeIncoming: boolean): boolean {
  const id = Number(senderId);
  if (activeCall.value && Number(activeCall.value.user_id) === id) return true;
  if (outgoingCall.value && Number(outgoingCall.value.receiver_id) === id) return true;
  if (includeIncoming && incomingCall.value && Number(incomingCall.value.sender_id) === id) {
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

async function syncVideoBitrate(pc: RTCPeerConnection, quality: ConnectionQualityLevel) {
  if (quality === 0 || quality === lastAppliedVideoQuality) return;
  if (await applyVideoBitrate(pc, quality)) {
    lastAppliedVideoQuality = quality;
  }
}

export function useCall() {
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
    lastAppliedVideoQuality = null;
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
      if (activeCall.value?.callType === 'video' && callConnectionState.value === 'connected') {
        await syncVideoBitrate(pc, result.quality);
      }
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
    facingMode.value = 'user';
    hasMultipleCameras.value = false;
    isSwitchingCamera = false;
    isSpeaking.value = false;
    micLevel.value = 0;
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

  function endCall({ isInitiator = true }: { isInitiator?: boolean } = {}) {
    callSessionVersion += 1;
    isAcceptingCall.value = false;
    clearCallTimeouts();
    recovery.reset();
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

  const recovery = createCallRecovery({
    getPeerConnection: () => peerConnection.value,
    getActivePeerId: () => (activeCall.value ? Number(activeCall.value.user_id) : null),
    isReconnecting: () => callConnectionState.value === 'reconnecting',
    isWsConnected: () => (isWsConnectedFn ? isWsConnectedFn() : true),
    sendWsMessage: (msg) => sendWsMessageFn?.(msg),
    flushPendingIceCandidates,
    onEnterReconnecting: () => {
      callConnectionState.value = 'reconnecting';
      connectionQuality.value = 1;
      prevStatsSnapshot = { lost: 0, received: 0 };
      if (activeCall.value?.callType === 'video' && peerConnection.value) {
        void syncVideoBitrate(peerConnection.value, 1);
      }
    },
    onRecoveryTimeout: () => {
      useToast().showToast('ارتباط تماس قطع شد', 'error');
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
      const updated = await replaceCameraTrack(
        targetStream,
        targetPc,
        facingMode.value
      );
      if (peerConnection.value !== targetPc) {
        updated.stream.getVideoTracks().forEach((t) => t.stop());
        return facingMode.value;
      }
      localStream.value = updated.stream;
      facingMode.value = updated.facingMode;
      if (!updated.switched) {
        useToast().showToast('خطا در تغییر دوربین', 'warning');
      }
    } catch (err) {
      console.warn('[WebRTC] Switch camera failed:', err);
      useToast().showToast('خطا در تغییر دوربین', 'warning');
    } finally {
      isSwitchingCamera = false;
    }
    return facingMode.value;
  }

  function handleRemoteMediaState(senderId: number, payload?: { cameraOff?: boolean }) {
    if (!isPeerInCall(senderId, false)) return;
    if (payload && typeof payload.cameraOff === 'boolean') {
      remoteCameraOff.value = payload.cameraOff;
    }
  }

  async function handleIncomingIceCandidate(senderId: number, candidate: RTCIceCandidateInit) {
    if (!candidate || !isPeerInCall(senderId, true)) return;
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

  function handleRemoteHangup(senderId: number) {
    if (isPeerInCall(senderId, true)) {
      endCall({ isInitiator: false });
    }
  }

  function setupPeerConnection(otherUserId: number) {
    const pc = new RTCPeerConnection({ iceServers: iceServers.value });
    peerConnection.value = pc;

    const handleConnected = () => {
      if (peerConnection.value !== pc) return;
      const wasReconnecting = callConnectionState.value === 'reconnecting';
      recovery.onConnected();
      callConnectionState.value = 'connected';
      if (!callStartTime) {
        startCallTimer();
      }
      if (!qualityMonitorTimer) {
        startQualityMonitor();
      }
      if (wasReconnecting && activeCall.value?.callType === 'video') {
        sendMediaState();
      }
    };

    const handleFailed = () => {
      if (peerConnection.value !== pc) return;
      if (activeCall.value) {
        recovery.onFailed();
        return;
      }
      useToast().showToast('ارتباط تماس قطع شد', 'error');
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

  async function prepareCallSession(
    callType: CallMediaType,
    peerId: number,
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
    micMonitor = createMicLevelMonitor(media.stream, {
      isMuted: () => isMuted.value,
      onSpeakingChange: (speaking) => {
        isSpeaking.value = speaking;
      },
      onLevelChange: (level) => {
        micLevel.value = isMuted.value ? 0 : level;
      },
    });
    void acquireWakeLock();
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
    recovery.reset(false);
    resetMediaState();
    stopCallTimer();

    const sessionVersion = ++callSessionVersion;
    const isStale = () => sessionVersion !== callSessionVersion;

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
      const media = await prepareCallSession(
        callType,
        receiverId,
        () => isStale() || !outgoingCall.value
      );
      if (!media || isStale() || !outgoingCall.value || !peerConnection.value) return;
      const { hasVideo, fellBackToAudio } = media;
      const effectiveType: CallMediaType = hasVideo ? 'video' : 'audio';
      if (fellBackToAudio) {
        useToast().showToast('دوربین در دسترس نیست؛ تماس به‌صورت صوتی برقرار شد', 'warning');
      }
      if (outgoingCall.value) {
        outgoingCall.value.callType = effectiveType;
      }

      const offer = await peerConnection.value.createOffer();
      if (isStale() || !peerConnection.value || !outgoingCall.value) return;
      await peerConnection.value.setLocalDescription(offer);
      if (isStale() || !outgoingCall.value) return;

      sendWsMessageFn?.({
        type: 'call_offer',
        receiver_id: receiverId,
        payload: { offer, call_type: effectiveType },
      });
    } catch (err) {
      if (isStale()) return;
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
    isAcceptingCall.value = false;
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
    if (
      !incomingCall.value ||
      isAcceptingCall.value ||
      activeCall.value ||
      outgoingCall.value
    ) {
      return;
    }
    const incoming = incomingCall.value;
    if (!incoming.offer) {
      useToast().showToast('خطا در برقراری تماس', 'error');
      rejectCall();
      return;
    }

    clearCallTimeouts();
    recovery.reset(true);
    stopMicMonitor();
    stopAllSounds();
    resetMediaState();
    pendingAutoAnswer.value = false;
    isAcceptingCall.value = true;

    const senderId = Number(incoming.sender_id);
    const requestedType = incoming.callType;
    const sessionVersion = ++callSessionVersion;
    const isStale = () => sessionVersion !== callSessionVersion;

    // Enter the call screen synchronously so accepting feels instant and the
    // incoming call modal never lingers/freezes while media is being acquired.
    callConnectionState.value = 'connecting';
    connectionQuality.value = 0;
    stopCallTimer();
    activeCall.value = {
      user_id: senderId,
      username: incoming.username,
      displayName: incoming.displayName,
      avatar_url: incoming.avatar_url,
      callType: requestedType,
    };
    incomingCall.value = null;

    try {
      const media = await prepareCallSession(requestedType, senderId, isStale);
      if (!media || isStale()) return;
      const { fellBackToAudio } = media;
      if (fellBackToAudio) {
        isCameraOff.value = true;
        useToast().showToast('دوربین در دسترس نیست؛ تنها صدا ارسال می‌شود', 'warning');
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

      sendWsMessageFn?.({
        type: 'call_answer',
        receiver_id: senderId,
        payload: { answer },
      });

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
      useToast().showToast('خطا در دسترسی به میکروفون', 'error');
      sendWsMessageFn?.({
        type: 'call_reject',
        receiver_id: senderId,
      });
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
    if (!incomingCall.value) return;
    clearCallTimeouts();
    recovery.reset();
    stopMicMonitor();
    stopAllSounds();
    dismissCallNotification();
    pendingAutoAnswer.value = false;
    isAcceptingCall.value = false;
    sendWsMessageFn?.({
      type: 'call_reject',
      receiver_id: Number(incomingCall.value.sender_id),
    });
    saveCallLogFn?.(incomingCall.value.sender_id, 'تماس ناموفق');
    pendingIceCandidates.value = [];
    incomingCall.value = null;
  }

  async function handleCallAnswer(answer: RTCSessionDescriptionInit) {
    if (!outgoingCall.value || !peerConnection.value) return;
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
      };
      outgoingCall.value = null;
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
    micLevel,
    isAcceptingCall,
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
    handleRemoteHangup,
    flushPendingIceCandidates,
    handleRenegotiate: recovery.handleRenegotiate,
    handleNetworkResume: recovery.onNetworkResume,
  };
}
