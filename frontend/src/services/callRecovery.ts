const DISCONNECT_RESTART_DELAY_MS = 2500;
const RECONNECT_GRACE_TIMEOUT_MS = 20000;
const ICE_RESTART_RETRY_DELAY_MS = 2000;
const MAX_ICE_RESTART_ATTEMPTS = 3;

export interface CallRecoveryDeps {
  getPeerConnection: () => RTCPeerConnection | null;
  getActivePeerId: () => number | null;
  isReconnecting: () => boolean;
  isWsConnected: () => boolean;
  sendWsMessage: (msg: Record<string, unknown>) => void;
  flushPendingIceCandidates: () => Promise<void>;
  onEnterReconnecting: () => void;
  onRecoveryTimeout: () => void;
}

export function createCallRecovery(deps: CallRecoveryDeps) {
  let disconnectRestartTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectFailTimer: ReturnType<typeof setTimeout> | null = null;
  let iceRestartRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let isPolitePeer = false;
  let makingOffer = false;
  let iceRestartAttempts = 0;
  let pendingIceRestartOnReconnect = false;

  function clearTimers() {
    if (disconnectRestartTimer) {
      clearTimeout(disconnectRestartTimer);
      disconnectRestartTimer = null;
    }
    if (reconnectFailTimer) {
      clearTimeout(reconnectFailTimer);
      reconnectFailTimer = null;
    }
    if (iceRestartRetryTimer) {
      clearTimeout(iceRestartRetryTimer);
      iceRestartRetryTimer = null;
    }
  }

  function reset(polite = false) {
    clearTimers();
    isPolitePeer = polite;
    makingOffer = false;
    iceRestartAttempts = 0;
    pendingIceRestartOnReconnect = false;
  }

  function onConnected() {
    clearTimers();
    iceRestartAttempts = 0;
    pendingIceRestartOnReconnect = false;
  }

  function enterReconnecting() {
    deps.onEnterReconnecting();
    if (!reconnectFailTimer) {
      reconnectFailTimer = setTimeout(() => {
        reconnectFailTimer = null;
        if (deps.getActivePeerId() !== null && deps.isReconnecting()) {
          deps.onRecoveryTimeout();
        }
      }, RECONNECT_GRACE_TIMEOUT_MS);
    }
  }

  async function restartIce(resetAttempts = false) {
    const pc = deps.getPeerConnection();
    const peerId = deps.getActivePeerId();
    if (!pc || peerId === null) return;

    const alreadyHealthy =
      pc.connectionState === 'connected' &&
      (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
    if (alreadyHealthy) return;

    if (!deps.isWsConnected()) {
      pendingIceRestartOnReconnect = true;
      return;
    }

    if (resetAttempts) {
      iceRestartAttempts = 0;
    }

    if (makingOffer || iceRestartAttempts >= MAX_ICE_RESTART_ATTEMPTS) {
      return;
    }

    if (pc.signalingState && pc.signalingState !== 'stable') {
      pendingIceRestartOnReconnect = true;
      return;
    }

    makingOffer = true;
    iceRestartAttempts += 1;
    pendingIceRestartOnReconnect = false;

    try {
      pc.restartIce?.();
      const offer = await pc.createOffer({ iceRestart: true });
      if (deps.getPeerConnection() !== pc || deps.getActivePeerId() !== peerId) return;
      if (pc.signalingState && pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      deps.sendWsMessage({
        type: 'call_renegotiate',
        receiver_id: peerId,
        payload: { description: pc.localDescription || offer },
      });
    } catch (err) {
      console.warn('[WebRTC] ICE restart offer failed:', err);
      if (
        deps.getActivePeerId() !== null &&
        deps.isReconnecting() &&
        iceRestartAttempts < MAX_ICE_RESTART_ATTEMPTS &&
        !iceRestartRetryTimer
      ) {
        iceRestartRetryTimer = setTimeout(() => {
          iceRestartRetryTimer = null;
          void restartIce();
        }, ICE_RESTART_RETRY_DELAY_MS);
      }
    } finally {
      makingOffer = false;
    }
  }

  function onDisconnected() {
    if (!deps.getPeerConnection() || deps.getActivePeerId() === null) return;
    enterReconnecting();
    if (!disconnectRestartTimer) {
      disconnectRestartTimer = setTimeout(() => {
        disconnectRestartTimer = null;
        void restartIce();
      }, DISCONNECT_RESTART_DELAY_MS);
    }
  }

  function onFailed() {
    if (!deps.getPeerConnection() || deps.getActivePeerId() === null) return;
    enterReconnecting();
    if (disconnectRestartTimer) {
      clearTimeout(disconnectRestartTimer);
      disconnectRestartTimer = null;
    }
    void restartIce();
  }

  function onNetworkResume() {
    const pc = deps.getPeerConnection();
    if (!pc || deps.getActivePeerId() === null) return;

    const needsRecovery =
      pendingIceRestartOnReconnect ||
      deps.isReconnecting() ||
      pc.connectionState === 'disconnected' ||
      pc.connectionState === 'failed' ||
      pc.iceConnectionState === 'disconnected' ||
      pc.iceConnectionState === 'failed';

    if (!needsRecovery) return;

    enterReconnecting();
    if (disconnectRestartTimer) {
      clearTimeout(disconnectRestartTimer);
      disconnectRestartTimer = null;
    }
    void restartIce(true);
  }

  async function handleRenegotiate(
    senderId: number,
    payload?: { description?: RTCSessionDescriptionInit }
  ) {
    const pc = deps.getPeerConnection();
    const peerId = deps.getActivePeerId();
    if (!pc || peerId === null || peerId !== Number(senderId)) return;

    const description = payload?.description;
    if (!description?.type) return;

    try {
      if (description.type === 'offer') {
        const signalingState = pc.signalingState || 'stable';
        const offerCollision = makingOffer || signalingState !== 'stable';
        if (!isPolitePeer && offerCollision) {
          return;
        }
        if (offerCollision && isPolitePeer && signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
        }
        await pc.setRemoteDescription(new RTCSessionDescription(description));
        await deps.flushPendingIceCandidates();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        deps.sendWsMessage({
          type: 'call_renegotiate',
          receiver_id: Number(senderId),
          payload: { description: pc.localDescription || answer },
        });
      } else if (description.type === 'answer') {
        if (pc.signalingState && pc.signalingState !== 'have-local-offer') {
          return;
        }
        await pc.setRemoteDescription(new RTCSessionDescription(description));
        await deps.flushPendingIceCandidates();
      }
    } catch (err) {
      console.error('[WebRTC] Renegotiation error:', err);
    }
  }

  return {
    reset,
    onConnected,
    onDisconnected,
    onFailed,
    onNetworkResume,
    handleRenegotiate,
  };
}
