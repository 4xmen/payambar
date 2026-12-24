import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useCall } from '@/composables/useCall';
import { applyVideoBitrate, computeConnectionQuality } from '@/services/callQuality';

class MockTrack {
  kind: 'audio' | 'video';
  enabled = true;
  stopped = false;
  settings: MediaTrackSettings;
  constructor(kind: 'audio' | 'video', settings: MediaTrackSettings = {}) {
    this.kind = kind;
    this.settings = settings;
  }
  getSettings() {
    return this.settings;
  }
  stop() {
    this.stopped = true;
  }
}

class MockMediaStream {
  private tracks: MockTrack[];
  constructor(tracks: MockTrack[] = []) {
    this.tracks = [...tracks];
  }
  getTracks() {
    return [...this.tracks];
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  addTrack(track: MockTrack) {
    this.tracks.push(track);
  }
  removeTrack(track: MockTrack) {
    this.tracks = this.tracks.filter((t) => t !== track);
  }
}

describe('computeConnectionQuality', () => {
  it('scores RTT and packet loss deltas across levels 1 to 4', () => {
    const excellent = computeConnectionQuality(
      new Map([
        ['cp', { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.05 }],
        ['in', { type: 'inbound-rtp', packetsLost: 0, packetsReceived: 200 }],
      ]),
      { lost: 0, received: 0 },
      true
    );
    expect(excellent.quality).toBe(4);
    expect(excellent.next).toEqual({ lost: 0, received: 200 });

    const fair = computeConnectionQuality(
      new Map([
        ['cp', { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.32 }],
        ['in', { type: 'inbound-rtp', packetsLost: 0, packetsReceived: 300 }],
      ]),
      excellent.next,
      true
    );
    expect(fair.quality).toBe(2);

    const poor = computeConnectionQuality(
      new Map([
        ['cp', { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.1 }],
        ['in', { type: 'inbound-rtp', packetsLost: 20, packetsReceived: 400 }],
      ]),
      fair.next,
      true
    );
    expect(poor.quality).toBe(1);
  });

  it('returns fallback level when stats have no RTT or packets yet', () => {
    expect(computeConnectionQuality(new Map(), { lost: 0, received: 0 }, true).quality).toBe(3);
    expect(computeConnectionQuality(new Map(), { lost: 0, received: 0 }, false).quality).toBe(0);
  });

  it('prefers nominated succeeded candidate-pair and accounts for remote-inbound fractionLost', () => {
    const res = computeConnectionQuality(
      new Map([
        ['cp-other', { type: 'candidate-pair', state: 'succeeded', nominated: false, currentRoundTripTime: 0.9 }],
        ['cp-active', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.04 }],
        ['rem', { type: 'remote-inbound-rtp', fractionLost: 0.1 }],
      ]),
      { lost: 0, received: 0 },
      true
    );
    expect(res.quality).toBe(1);
  });

  it('applies video sender bitrate parameters for each quality tier', async () => {
    const setParameters = vi.fn().mockResolvedValue(undefined);
    const getParameters = vi.fn().mockReturnValue({ encodings: [{}] });
    const pc = {
      getSenders: () => [{ track: { kind: 'video' }, getParameters, setParameters }],
    } as unknown as RTCPeerConnection;

    expect(await applyVideoBitrate(pc, 0)).toBe(false);
    expect(setParameters).not.toHaveBeenCalled();

    expect(await applyVideoBitrate(pc, 1)).toBe(true);
    expect(setParameters).toHaveBeenCalledWith({
      encodings: [{ maxBitrate: 180000, scaleResolutionDownBy: 2 }],
    });

    expect(await applyVideoBitrate(pc, 4)).toBe(true);
    expect(setParameters).toHaveBeenLastCalledWith({
      encodings: [{ maxBitrate: 1500000, scaleResolutionDownBy: 1 }],
    });
  });
});

describe('useCall', () => {
  let lastPeerConnection: any = null;
  let replaceTrackMock: ReturnType<typeof vi.fn>;
  let setParametersMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    replaceTrackMock = vi.fn().mockResolvedValue(undefined);
    setParametersMock = vi.fn().mockResolvedValue(undefined);
    lastPeerConnection = null;

    vi.stubGlobal('MediaStream', MockMediaStream);
    vi.stubGlobal('RTCSessionDescription', class {
      type: string;
      sdp: string;
      constructor(init: { type: string; sdp: string }) {
        this.type = init.type;
        this.sdp = init.sdp;
      }
    });
    vi.stubGlobal('RTCIceCandidate', class {
      candidate: any;
      constructor(init: any) {
        this.candidate = init;
      }
    });
    vi.stubGlobal(
      'RTCPeerConnection',
      class {
        remoteDescription: any = null;
        localDescription: any = null;
        signalingState = 'stable';
        connectionState = 'new';
        iceConnectionState = 'new';
        onconnectionstatechange: any = null;
        oniceconnectionstatechange: any = null;
        onicecandidate: any = null;
        ontrack: any = null;
        getStats: any = vi.fn().mockResolvedValue(new Map());
        restartIce: any = vi.fn();
        private senders: any[] = [];

        constructor() {
          lastPeerConnection = this;
        }
        addTrack(track: MockTrack) {
          this.senders.push({
            track,
            replaceTrack: replaceTrackMock,
            getParameters: () => ({ encodings: [{}] }),
            setParameters: setParametersMock,
          });
        }
        getSenders() {
          return this.senders;
        }
        createOffer() {
          return Promise.resolve({ type: 'offer', sdp: 'mock-offer' });
        }
        createAnswer() {
          return Promise.resolve({ type: 'answer', sdp: 'mock-answer' });
        }
        setLocalDescription(desc: any) {
          this.localDescription = desc;
          if (desc?.type === 'offer') {
            this.signalingState = 'have-local-offer';
          } else if (desc?.type === 'answer' || desc?.type === 'rollback') {
            this.signalingState = 'stable';
          }
          return Promise.resolve();
        }
        setRemoteDescription(desc: any) {
          this.remoteDescription = desc;
          if (desc?.type === 'offer') {
            this.signalingState = 'have-remote-offer';
          } else if (desc?.type === 'answer') {
            this.signalingState = 'stable';
          }
          return Promise.resolve();
        }
        close() {}
      }
    );

    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  });

  afterEach(() => {
    const call = useCall();
    call.endCall({ isInitiator: false });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('starts a video call with video constraints and sends call_type video', async () => {
    const audioTrack = new MockTrack('audio');
    const videoTrack = new MockTrack('video');
    const getUserMedia = vi
      .fn()
      .mockResolvedValue(new MockMediaStream([audioTrack, videoTrack]));
    const enumerateDevices = vi
      .fn()
      .mockResolvedValue([{ kind: 'videoinput' }, { kind: 'videoinput' }]);

    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, enumerateDevices },
    });

    const call = useCall();
    const sendWs = vi.fn();
    call.configureCallTransport({ sendWsMessage: sendWs });

    await call.startCall({
      receiverId: 42,
      username: 'ali',
      callType: 'video',
    });

    expect(getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: expect.objectContaining({
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        }),
        video: expect.objectContaining({ facingMode: 'user' }),
      })
    );
    expect(call.hasMultipleCameras.value).toBe(true);
    expect(sendWs).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'call_offer',
        receiver_id: 42,
        payload: expect.objectContaining({ call_type: 'video', call_id: expect.any(String) }),
      })
    );
  });

  it('falls back to audio-only when camera access fails on outgoing video call', async () => {
    const audioTrack = new MockTrack('audio');
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error('NotFoundError'))
      .mockResolvedValueOnce(new MockMediaStream([audioTrack]));

    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia },
    });

    const call = useCall();
    const sendWs = vi.fn();
    call.configureCallTransport({ sendWsMessage: sendWs });

    await call.startCall({
      receiverId: 7,
      username: 'sara',
      callType: 'video',
    });

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(call.outgoingCall.value?.callType).toBe('audio');
    expect(sendWs).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'call_offer',
        payload: expect.objectContaining({ call_type: 'audio' }),
      })
    );
  });

  it('toggles camera, switches facingMode with replaceTrack, and logs video call on hangup', async () => {
    const audioTrack = new MockTrack('audio');
    const frontVideo = new MockTrack('video');
    const backVideo = new MockTrack('video');

    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(new MockMediaStream([audioTrack, frontVideo]))
      .mockResolvedValueOnce(new MockMediaStream([backVideo]));

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia,
        enumerateDevices: vi.fn().mockResolvedValue([{ kind: 'videoinput' }, { kind: 'videoinput' }]),
      },
    });

    const call = useCall();
    const sendWs = vi.fn();
    const saveLog = vi.fn();
    call.configureCallTransport({ sendWsMessage: sendWs, onSaveCallLog: saveLog });

    await call.startCall({
      receiverId: 12,
      username: 'mina',
      callType: 'video',
    });

    await call.handleCallAnswer({ type: 'answer', sdp: 'ans' });
    expect(call.activeCall.value?.callType).toBe('video');

    const cameraOff = call.toggleCamera();
    expect(cameraOff).toBe(true);
    expect(frontVideo.enabled).toBe(false);
    expect(sendWs).toHaveBeenCalledWith({
      type: 'call_media_state',
      receiver_id: 12,
      payload: expect.objectContaining({ cameraOff: true, muted: false }),
    });

    call.toggleCamera();
    expect(frontVideo.enabled).toBe(true);

    const nextFacing = await call.switchCamera();
    expect(nextFacing).toBe('environment');
    expect(replaceTrackMock).toHaveBeenCalledWith(backVideo);
    expect(frontVideo.stopped).toBe(true);

    lastPeerConnection.ontrack({
      track: new MockTrack('video'),
      streams: [],
    });
    expect(call.remoteVideoStream.value).not.toBeNull();

    call.endCall({ isInitiator: true });
    expect(saveLog).toHaveBeenCalledWith(12, 'تماس تصویری');
  });

  it('keeps video call type and marks camera off when callee falls back to audio-only', async () => {
    const audioTrack = new MockTrack('audio');
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new Error('PermissionDenied'))
      .mockResolvedValueOnce(new MockMediaStream([audioTrack]));

    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia },
    });

    const call = useCall();
    const sendWs = vi.fn();
    call.configureCallTransport({ sendWsMessage: sendWs });

    call.setIncomingCall({
      sender_id: 99,
      username: 'reza',
      offer: { type: 'offer', sdp: 'sdp' },
      callType: 'video',
    });

    await call.acceptCall();

    expect(call.activeCall.value?.callType).toBe('video');
    expect(call.isCameraOff.value).toBe(true);
    expect(sendWs).toHaveBeenCalledWith({
      type: 'call_media_state',
      receiver_id: 99,
      payload: expect.objectContaining({ cameraOff: true, muted: false }),
    });
  });

  it('updates connectionQuality during connected peer lifecycle', async () => {
    vi.useFakeTimers();
    try {
      const audioTrack = new MockTrack('audio');
      const videoTrack = new MockTrack('video');
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(new MockMediaStream([audioTrack, videoTrack])),
        },
      });

      const call = useCall();
      call.configureCallTransport({ sendWsMessage: vi.fn() });
      await call.startCall({
        receiverId: 5,
        username: 'ali',
        callType: 'video',
      });

      lastPeerConnection.getStats = vi.fn().mockResolvedValue(
        new Map([
          ['cp', { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.08 }],
          ['in', { type: 'inbound-rtp', packetsLost: 0, packetsReceived: 100 }],
        ])
      );
      lastPeerConnection.connectionState = 'connected';
      lastPeerConnection.onconnectionstatechange();
      await vi.advanceTimersByTimeAsync(0);
      expect(call.connectionQuality.value).toBe(4);

      lastPeerConnection.getStats = vi.fn().mockResolvedValue(
        new Map([
          ['cp', { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.65 }],
          ['in', { type: 'inbound-rtp', packetsLost: 15, packetsReceived: 100 }],
        ])
      );
      await vi.advanceTimersByTimeAsync(2000);
      expect(call.connectionQuality.value).toBe(2);
      await vi.advanceTimersByTimeAsync(2000);
      expect(call.connectionQuality.value).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('triggers ICE restart renegotiation on disconnect and recovers when answer arrives', async () => {
    vi.useFakeTimers();
    try {
      const audioTrack = new MockTrack('audio');
      const videoTrack = new MockTrack('video');
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(new MockMediaStream([audioTrack, videoTrack])),
        },
      });

      const call = useCall();
      const sendWs = vi.fn();
      call.configureCallTransport({ sendWsMessage: sendWs, isWsConnected: () => true });

      await call.startCall({ receiverId: 21, username: 'ali', callType: 'video' });
      await call.handleCallAnswer({ type: 'answer', sdp: 'initial-answer' });

      lastPeerConnection.connectionState = 'connected';
      lastPeerConnection.onconnectionstatechange();
      expect(call.callConnectionState.value).toBe('connected');

      sendWs.mockClear();
      lastPeerConnection.connectionState = 'disconnected';
      lastPeerConnection.onconnectionstatechange();
      expect(call.callConnectionState.value).toBe('reconnecting');
      expect(sendWs).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2500);
      expect(lastPeerConnection.restartIce).toHaveBeenCalledTimes(1);
      expect(sendWs).toHaveBeenCalledWith({
        type: 'call_renegotiate',
        receiver_id: 21,
        payload: expect.objectContaining({
          description: { type: 'offer', sdp: 'mock-offer' },
          call_id: expect.any(String),
        }),
      });

      await call.handleRenegotiate(21, {
        description: { type: 'answer', sdp: 'renegotiate-answer' },
      });
      expect(lastPeerConnection.remoteDescription).toEqual({
        type: 'answer',
        sdp: 'renegotiate-answer',
      });

      lastPeerConnection.connectionState = 'connected';
      lastPeerConnection.onconnectionstatechange();
      expect(call.callConnectionState.value).toBe('connected');
    } finally {
      vi.useRealTimers();
    }
  });

  it('defers ICE restart while WS is offline, resumes on reconnect, and ends call after grace timeout', async () => {
    vi.useFakeTimers();
    try {
      const audioTrack = new MockTrack('audio');
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(new MockMediaStream([audioTrack])),
        },
      });

      let wsOnline = true;
      const call = useCall();
      const sendWs = vi.fn();
      call.configureCallTransport({
        sendWsMessage: sendWs,
        isWsConnected: () => wsOnline,
      });

      await call.startCall({ receiverId: 33, username: 'reza', callType: 'audio' });
      await call.handleCallAnswer({ type: 'answer', sdp: 'initial-answer' });
      lastPeerConnection.connectionState = 'connected';
      lastPeerConnection.onconnectionstatechange();

      sendWs.mockClear();
      wsOnline = false;
      lastPeerConnection.connectionState = 'failed';
      lastPeerConnection.onconnectionstatechange();

      expect(call.activeCall.value).not.toBeNull();
      expect(call.callConnectionState.value).toBe('reconnecting');
      expect(sendWs).not.toHaveBeenCalled();

      wsOnline = true;
      call.handleNetworkResume();
      await vi.advanceTimersByTimeAsync(0);

      expect(sendWs).toHaveBeenCalledWith({
        type: 'call_renegotiate',
        receiver_id: 33,
        payload: expect.objectContaining({
          description: { type: 'offer', sdp: 'mock-offer' },
          call_id: expect.any(String),
        }),
      });

      await vi.advanceTimersByTimeAsync(20000);
      expect(call.activeCall.value).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles incoming call_renegotiate offer with polite rollback', async () => {
    const audioTrack = new MockTrack('audio');
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(new MockMediaStream([audioTrack])),
      },
    });

    const call = useCall();
    const sendWs = vi.fn();
    call.configureCallTransport({ sendWsMessage: sendWs, isWsConnected: () => true });

    call.setIncomingCall({
      sender_id: 77,
      username: 'sara',
      offer: { type: 'offer', sdp: 'caller-offer' },
      callType: 'audio',
    });
    await call.acceptCall();

    sendWs.mockClear();
    lastPeerConnection.signalingState = 'have-local-offer';
    await call.handleRenegotiate(77, {
      description: { type: 'offer', sdp: 'caller-restart-offer' },
    });

    expect(sendWs).toHaveBeenCalledWith({
      type: 'call_renegotiate',
      receiver_id: 77,
      payload: { description: { type: 'answer', sdp: 'mock-answer' } },
    });
  });

  it('ignores media state, hangup, and ice candidates from non-peer senders', async () => {
    const audioTrack = new MockTrack('audio');
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(new MockMediaStream([audioTrack])),
      },
    });

    const call = useCall();
    call.configureCallTransport({ sendWsMessage: vi.fn() });
    await call.startCall({ receiverId: 50, username: 'mina', callType: 'video' });
    await call.handleCallAnswer({ type: 'answer', sdp: 'ans' });

    call.handleRemoteMediaState(999, { cameraOff: true });
    expect(call.remoteCameraOff.value).toBe(false);

    await call.handleIncomingIceCandidate(999, { candidate: 'c1' });
    call.handleRemoteHangup(999);
    expect(call.activeCall.value).not.toBeNull();

    call.handleRemoteMediaState(50, { cameraOff: true });
    expect(call.remoteCameraOff.value).toBe(true);

    call.handleRemoteHangup(50);
    expect(call.activeCall.value).toBeNull();
  });

  it('stops active camera before requesting back camera and retries after NotReadableError', async () => {
    vi.useFakeTimers();
    try {
      const audioTrack = new MockTrack('audio');
      const frontVideo = new MockTrack('video', { deviceId: 'front-id', facingMode: 'user' });
      const backVideo = new MockTrack('video', { deviceId: 'back-id', facingMode: 'environment' });

      let callCount = 0;
      const getUserMedia = vi.fn().mockImplementation(async () => {
        callCount += 1;
        if (callCount === 1) {
          return new MockMediaStream([audioTrack, frontVideo]);
        }
        expect(frontVideo.stopped).toBe(true);
        if (callCount === 2) {
          const err = new Error('Camera busy');
          err.name = 'NotReadableError';
          throw err;
        }
        return new MockMediaStream([backVideo]);
      });

      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia,
          enumerateDevices: vi.fn().mockResolvedValue([
            { kind: 'videoinput', deviceId: 'front-id', label: 'Front Camera' },
            { kind: 'videoinput', deviceId: 'back-id', label: 'Back Camera' },
          ]),
        },
      });

      const call = useCall();
      call.configureCallTransport({ sendWsMessage: vi.fn() });
      await call.startCall({ receiverId: 12, username: 'mina', callType: 'video' });
      await call.handleCallAnswer({ type: 'answer', sdp: 'ans' });

      const switchPromise = call.switchCamera();
      await vi.advanceTimersByTimeAsync(150);
      const nextFacing = await switchPromise;

      expect(nextFacing).toBe('environment');
      expect(call.facingMode.value).toBe('environment');
      expect(replaceTrackMock).toHaveBeenCalledWith(backVideo);
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to deviceId when exact facingMode fails during camera switch', async () => {
    const audioTrack = new MockTrack('audio');
    const frontVideo = new MockTrack('video', { deviceId: 'cam-front', facingMode: 'user' });
    const backVideo = new MockTrack('video', { deviceId: 'cam-back', facingMode: 'environment' });

    const getUserMedia = vi.fn().mockImplementation(async (constraints: any) => {
      if (constraints?.audio) {
        return new MockMediaStream([audioTrack, frontVideo]);
      }
      if (constraints?.video?.facingMode?.exact === 'environment') {
        const err = new Error('Overconstrained');
        err.name = 'OverconstrainedError';
        throw err;
      }
      if (constraints?.video?.deviceId?.exact === 'cam-back') {
        return new MockMediaStream([backVideo]);
      }
      throw new Error('Unexpected constraints');
    });

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia,
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'videoinput', deviceId: 'cam-front', label: 'camera2 1, facing front' },
          { kind: 'videoinput', deviceId: 'cam-back', label: 'camera2 0, facing back' },
        ]),
      },
    });

    const call = useCall();
    call.configureCallTransport({ sendWsMessage: vi.fn() });
    await call.startCall({ receiverId: 15, username: 'ali', callType: 'video' });
    await call.handleCallAnswer({ type: 'answer', sdp: 'ans' });

    const nextFacing = await call.switchCamera();
    expect(nextFacing).toBe('environment');
    expect(replaceTrackMock).toHaveBeenCalledWith(backVideo);
  });

  it('switches to the active call screen immediately when accepting and ignores duplicate accept taps', async () => {
    const audioTrack = new MockTrack('audio');
    const videoTrack = new MockTrack('video');
    let resolveMedia: (stream: MockMediaStream) => void = () => {};
    const mediaPromise = new Promise<MockMediaStream>((resolve) => {
      resolveMedia = resolve;
    });
    const getUserMedia = vi.fn().mockReturnValue(mediaPromise);
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });

    const call = useCall();
    const sendWs = vi.fn();
    call.configureCallTransport({ sendWsMessage: sendWs });
    call.setIncomingCall({
      sender_id: 99,
      username: 'reza',
      offer: { type: 'offer', sdp: 'sdp' },
      callType: 'video',
    });

    const acceptPromise = call.acceptCall();
    // Active call screen is entered synchronously; no frozen incoming modal.
    expect(call.incomingCall.value).toBeNull();
    expect(call.activeCall.value?.user_id).toBe(99);
    expect(call.activeCall.value?.callType).toBe('video');
    expect(call.callConnectionState.value).toBe('connecting');

    // Double tap while media is pending must not start a second session.
    await call.acceptCall();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(sendWs).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'call_answer' })
    );

    resolveMedia(new MockMediaStream([audioTrack, videoTrack]));
    await acceptPromise;

    expect(sendWs).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'call_answer', receiver_id: 99 })
    );
  });

  it('cancels an in-flight accept cleanly when the call ends before media resolves', async () => {
    const audioTrack = new MockTrack('audio');
    const videoTrack = new MockTrack('video');
    let resolveMedia: (stream: MockMediaStream) => void = () => {};
    const mediaPromise = new Promise<MockMediaStream>((resolve) => {
      resolveMedia = resolve;
    });
    const getUserMedia = vi.fn().mockReturnValue(mediaPromise);
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });

    const call = useCall();
    const sendWs = vi.fn();
    call.configureCallTransport({ sendWsMessage: sendWs });
    call.setIncomingCall({
      sender_id: 55,
      username: 'mina',
      offer: { type: 'offer', sdp: 'sdp' },
      callType: 'video',
    });

    const acceptPromise = call.acceptCall();
    call.endCall({ isInitiator: true });
    resolveMedia(new MockMediaStream([audioTrack, videoTrack]));
    await acceptPromise;

    expect(audioTrack.stopped).toBe(true);
    expect(videoTrack.stopped).toBe(true);
    expect(call.activeCall.value).toBeNull();
    expect(sendWs).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'call_answer' })
    );
  });

  it('restores previous camera and keeps facingMode if fallback returns same camera', async () => {
    const audioTrack = new MockTrack('audio');
    const frontVideo = new MockTrack('video', { deviceId: 'cam-front', facingMode: 'user' });
    const duplicateFront = new MockTrack('video', { deviceId: 'cam-front', facingMode: 'user' });
    const restoredFront = new MockTrack('video', { deviceId: 'cam-front', facingMode: 'user' });

    const getUserMedia = vi.fn().mockImplementation(async (constraints: any) => {
      if (constraints?.audio) {
        return new MockMediaStream([audioTrack, frontVideo]);
      }
      if (constraints?.video?.facingMode?.exact === 'environment') {
        const err = new Error('Overconstrained');
        err.name = 'OverconstrainedError';
        throw err;
      }
      if (constraints?.video?.facingMode === 'environment') {
        return new MockMediaStream([duplicateFront]);
      }
      if (constraints?.video?.deviceId?.exact === 'cam-front') {
        return new MockMediaStream([restoredFront]);
      }
      throw new Error('Unexpected constraints');
    });

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia,
        enumerateDevices: vi.fn().mockResolvedValue([
          { kind: 'videoinput', deviceId: 'cam-front', label: 'Front Camera' },
        ]),
      },
    });

    const call = useCall();
    call.configureCallTransport({ sendWsMessage: vi.fn() });
    await call.startCall({ receiverId: 18, username: 'sara', callType: 'video' });
    await call.handleCallAnswer({ type: 'answer', sdp: 'ans' });

    const nextFacing = await call.switchCamera();
    expect(nextFacing).toBe('user');
    expect(call.facingMode.value).toBe('user');
    expect(duplicateFront.stopped).toBe(true);
    expect(replaceTrackMock).toHaveBeenCalledWith(restoredFront);
    expect(call.localStream.value?.getVideoTracks()).toEqual([restoredFront]);
  });

  it('refreshes ephemeral TURN config before expiry and preserves existing config on error', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-23T10:00:00Z'));

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            iceServers: [
              { urls: 'stun:stun.example.com:19302' },
              { urls: 'turn:turn.example.com:3478', username: '100:1', credential: 'cred-1' },
            ],
            ttl: 120,
          }),
        })
        .mockResolvedValueOnce({
          ok: false,
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            iceServers: [
              { urls: 'stun:stun.example.com:19302' },
              { urls: 'turn:turn.example.com:3478', username: '200:1', credential: 'cred-2' },
            ],
            ttl: 120,
          }),
        });
      vi.stubGlobal('fetch', fetchMock);

      const audioTrack = new MockTrack('audio');
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockImplementation(async () => new MockMediaStream([audioTrack])),
          enumerateDevices: vi.fn().mockResolvedValue([]),
        },
      });

      const call = useCall();
      call.configureCallTransport({
        sendWsMessage: vi.fn(),
        getAuthToken: () => 'jwt-token',
      });

      await call.loadWebRTCConfig('jwt-token');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(call.iceServers.value[1]).toEqual({
        urls: 'turn:turn.example.com:3478',
        username: '100:1',
        credential: 'cred-1',
      });

      vi.advanceTimersByTime(30_000);
      await call.startCall({ receiverId: 21, username: 'ali', callType: 'audio' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      call.endCall({ isInitiator: false });

      vi.advanceTimersByTime(31_000);
      await call.startCall({ receiverId: 21, username: 'ali', callType: 'audio' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(call.iceServers.value[1]).toEqual({
        urls: 'turn:turn.example.com:3478',
        username: '100:1',
        credential: 'cred-1',
      });
      call.endCall({ isInitiator: false });

      vi.advanceTimersByTime(60_000);
      await call.startCall({ receiverId: 21, username: 'ali', callType: 'audio' });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(call.iceServers.value[1]).toEqual({
        urls: 'turn:turn.example.com:3478',
        username: '200:1',
        credential: 'cred-2',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('supports audio-only answer on incoming video call and syncs mute state', async () => {
    const audioTrack = new MockTrack('audio');
    const getUserMedia = vi.fn().mockResolvedValue(new MockMediaStream([audioTrack]));
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });

    const call = useCall();
    const sendWs = vi.fn();
    call.configureCallTransport({ sendWsMessage: sendWs });

    call.setIncomingCall({
      sender_id: 88,
      username: 'nima',
      offer: { type: 'offer', sdp: 'sdp' },
      callType: 'video',
      callId: 'call-audio-only-1',
    });

    await call.acceptCall({ audioOnly: true });

    expect(getUserMedia).toHaveBeenCalledWith(
      expect.objectContaining({ video: false })
    );
    expect(call.isCameraOff.value).toBe(true);
    expect(sendWs).toHaveBeenCalledWith({
      type: 'call_media_state',
      receiver_id: 88,
      payload: expect.objectContaining({ cameraOff: true, muted: false, call_id: 'call-audio-only-1' }),
    });

    call.toggleMute();
    expect(call.isMuted.value).toBe(true);
    expect(sendWs).toHaveBeenLastCalledWith({
      type: 'call_media_state',
      receiver_id: 88,
      payload: expect.objectContaining({ muted: true, call_id: 'call-audio-only-1' }),
    });

    call.handleRemoteMediaState(88, { muted: true, call_id: 'call-audio-only-1' });
    expect(call.remoteMuted.value).toBe(true);
  });

  it('ignores hangup from stale call_id and retries ICE restart while disconnected', async () => {
    vi.useFakeTimers();
    try {
      const audioTrack = new MockTrack('audio');
      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(new MockMediaStream([audioTrack])),
          enumerateDevices: vi.fn().mockResolvedValue([]),
        },
      });

      const call = useCall();
      const sendWs = vi.fn();
      call.configureCallTransport({ sendWsMessage: sendWs, isWsConnected: () => true });

      await call.startCall({ receiverId: 61, username: 'amir', callType: 'audio' });
      await call.handleCallAnswer({ type: 'answer', sdp: 'ans' });

      call.handleRemoteHangup(61, 'old-call-id');
      expect(call.activeCall.value).not.toBeNull();

      lastPeerConnection.connectionState = 'connected';
      lastPeerConnection.onconnectionstatechange();

      sendWs.mockClear();
      lastPeerConnection.connectionState = 'disconnected';
      lastPeerConnection.onconnectionstatechange();

      await vi.advanceTimersByTimeAsync(2500);
      expect(lastPeerConnection.restartIce).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(4000);
      expect(lastPeerConnection.restartIce).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
