import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useCall } from '@/composables/useCall';
import { computeConnectionQuality } from '@/services/callQuality';

class MockTrack {
  kind: 'audio' | 'video';
  enabled = true;
  stopped = false;
  constructor(kind: 'audio' | 'video') {
    this.kind = kind;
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
});

describe('useCall', () => {
  let lastPeerConnection: any = null;
  let replaceTrackMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    replaceTrackMock = vi.fn().mockResolvedValue(undefined);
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
        connectionState = 'new';
        iceConnectionState = 'new';
        onconnectionstatechange: any = null;
        oniceconnectionstatechange: any = null;
        onicecandidate: any = null;
        ontrack: any = null;
        getStats: any = vi.fn().mockResolvedValue(new Map());
        private senders: any[] = [];

        constructor() {
          lastPeerConnection = this;
        }
        addTrack(track: MockTrack) {
          this.senders.push({ track, replaceTrack: replaceTrackMock });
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
        setLocalDescription() {
          return Promise.resolve();
        }
        setRemoteDescription(desc: any) {
          this.remoteDescription = desc;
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
        audio: true,
        video: expect.objectContaining({ facingMode: 'user' }),
      })
    );
    expect(call.hasMultipleCameras.value).toBe(true);
    expect(sendWs).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'call_offer',
        receiver_id: 42,
        payload: expect.objectContaining({ call_type: 'video' }),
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
      payload: { cameraOff: true },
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
      payload: { cameraOff: true },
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
      expect(call.connectionQuality.value).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
