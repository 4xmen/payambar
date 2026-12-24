const DISCONNECT_RESTART_DELAY_MS = 2500;
const RECONNECT_GRACE_TIMEOUT_MS = 20000;
const INITIAL_CONNECT_TIMEOUT_MS = 22000;
const INITIAL_RESTART_DELAY_MS = 10000;
const ICE_RESTART_RETRY_DELAY_MS = 4000;
const MAX_ICE_RESTART_ATTEMPTS = 3;

export interface CallRecoveryDeps {
  getPeerConnection: () => RTCPeerConnection | null;
  getActivePeerId: () => number | null;
  getCallId?: () => string | undefined;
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
  let initialRestartTimer: ReturnType<typeof setTimeout> | null = null;
  let initialFailTimer: ReturnType<typeof setTimeout> | null = null;
  let isPolitePeer = false;
  let makingOffer = false;
  let iceRestartAttempts = 0;
  let pendingIceRestartOnReconnect = false;

  function clearInitialTimers() {
    if (initialRestartTimer) {
      clearTimeout(initialRestartTimer);
      initialRestartTimer = null;
    }
    if (initialFailTimer) {
      clearTimeout(initialFailTimer);
      initialFailTimer = null;
    }
  }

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
    clearInitialTimers();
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

  function startInitialConnectGuard() {
    clearInitialTimers();
    initialRestartTimer = setTimeout(() => {
      initialRestartTimer = null;
      const pc = deps.getPeerConnection();
      if (!pc || deps.getActivePeerId() === null) return;
      if (pc.connectionState !== 'connected' && pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') {
        void restartIce(true, true);
      }
    }, INITIAL_RESTART_DELAY_MS);
    initialFailTimer = setTimeout(() => {
      initialFailTimer = null;
      const pc = deps.getPeerConnection();
      if (!pc || deps.getActivePeerId() === null) return;
      if (pc.connectionState !== 'connected' && pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') {
        deps.onRecoveryTimeout();
      }
    }, INITIAL_CONNECT_TIMEOUT_MS);
  }

  function enterReconnecting() {
    clearInitialTimers();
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

  function scheduleRetryIfNeeded(pc: RTCPeerConnection) {
    if (
      deps.getPeerConnection() !== pc ||
      deps.getActivePeerId() === null ||
      iceRestartAttempts >= MAX_ICE_RESTART_ATTEMPTS ||
      iceRestartRetryTimer
    ) {
      return;
    }
    const stillUnhealthy =
      pc.connectionState !== 'connected' &&
      pc.iceConnectionState !== 'connected' &&
      pc.iceConnectionState !== 'completed';
    if (!stillUnhealthy) return;

    iceRestartRetryTimer = setTimeout(() => {
      iceRestartRetryTimer = null;
      void restartIce(false, true);
    }, ICE_RESTART_RETRY_DELAY_MS);
  }

  async function restartIce(resetAttempts = false, forceRollbackStaleOffer = false) {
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
      if (forceRollbackStaleOffer && pc.signalingState === 'have-local-offer') {
        try {
          await pc.setLocalDescription({ type: 'rollback' } as RTCSessionDescriptionInit);
        } catch {
          pendingIceRestartOnReconnect = true;
          return;
        }
      } else {
        pendingIceRestartOnReconnect = true;
        return;
      }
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
      const callId = deps.getCallId?.();
      const payload: Record<string, unknown> = { description: pc.localDescription || offer };
      if (callId) {
        payload.call_id = callId;
      }
      deps.sendWsMessage({
        type: 'call_renegotiate',
        receiver_id: peerId,
        payload,
      });
      scheduleRetryIfNeeded(pc);
    } catch (err) {
      console.warn('[WebRTC] ICE restart offer failed:', err);
      scheduleRetryIfNeeded(pc);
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
    void restartIce(true, true);
  }

  async function handleRenegotiate(
    senderId: number,
    payload?: { description?: RTCSessionDescriptionInit; call_id?: string }
  ) {
    const pc = deps.getPeerConnection();
    const peerId = deps.getActivePeerId();
    if (!pc || peerId === null || peerId !== Number(senderId)) return;

    const activeCallId = deps.getCallId?.();
    if (activeCallId && payload?.call_id && payload.call_id !== activeCallId) {
      return;
    }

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
        const replyPayload: Record<string, unknown> = { description: pc.localDescription || answer };
        if (activeCallId) {
          replyPayload.call_id = activeCallId;
        }
        deps.sendWsMessage({
          type: 'call_renegotiate',
          receiver_id: Number(senderId),
          payload: replyPayload,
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
    startInitialConnectGuard,
    onDisconnected,
    onFailed,
    onNetworkResume,
    handleRenegotiate,
  };
}
