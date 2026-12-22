import type { CallMediaType } from '../types';

export type CameraFacingMode = 'user' | 'environment';

export interface AcquiredCallMedia {
  stream: MediaStream;
  hasVideo: boolean;
  fellBackToAudio: boolean;
  hasMultipleCameras: boolean;
}

export function buildVideoConstraints(
  facing: CameraFacingMode | { exact: CameraFacingMode }
): MediaTrackConstraints {
  return {
    facingMode: facing,
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30 },
  };
}

export async function detectMultipleCameras(): Promise<boolean> {
  try {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return false;
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'videoinput').length > 1;
  } catch {
    return false;
  }
}

export async function acquireCallMedia(
  requestedType: CallMediaType,
  facing: CameraFacingMode
): Promise<AcquiredCallMedia> {
  if (requestedType === 'video') {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: buildVideoConstraints(facing),
      });
      const hasMultipleCameras = await detectMultipleCameras();
      return { stream, hasVideo: true, fellBackToAudio: false, hasMultipleCameras };
    } catch (videoErr) {
      console.warn('[WebRTC] Video acquisition failed, falling back to audio-only:', videoErr);
      const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      return { stream: audioStream, hasVideo: false, fellBackToAudio: true, hasMultipleCameras: false };
    }
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  return { stream, hasVideo: false, fellBackToAudio: false, hasMultipleCameras: false };
}

function getErrorName(err: unknown): string | undefined {
  if (err instanceof Error) return err.name;
  if (typeof err === 'object' && err !== null && 'name' in err && typeof err.name === 'string') {
    return err.name;
  }
  return undefined;
}

function isCameraBusyError(err: unknown): boolean {
  const name = getErrorName(err);
  return name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError';
}

function isPermissionError(err: unknown): boolean {
  const name = getErrorName(err);
  return name === 'NotAllowedError' || name === 'SecurityError';
}

function findVideoSender(pc: RTCPeerConnection): RTCRtpSender | undefined {
  const byTrack = pc.getSenders().find((s) => s.track?.kind === 'video');
  if (byTrack) return byTrack;
  if (typeof pc.getTransceivers === 'function') {
    return pc.getTransceivers().find((t) => t.receiver?.track?.kind === 'video')?.sender;
  }
  return undefined;
}

async function tryGetVideoStream(
  constraints: MediaTrackConstraints,
  allowBusyRetry = false
): Promise<MediaStream | null> {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: constraints });
  } catch (err) {
    if (isPermissionError(err)) {
      throw err;
    }
    if (allowBusyRetry && isCameraBusyError(err)) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      try {
        return await navigator.mediaDevices.getUserMedia({ video: constraints });
      } catch (retryErr) {
        if (isPermissionError(retryErr)) {
          throw retryErr;
        }
        return null;
      }
    }
    return null;
  }
}

async function findAlternativeCameraDeviceId(
  nextMode: CameraFacingMode,
  oldDeviceId?: string
): Promise<string | null> {
  try {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return null;
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
    const candidates = oldDeviceId
      ? videoInputs.filter((d) => d.deviceId !== oldDeviceId)
      : videoInputs;
    if (candidates.length === 0) {
      return null;
    }
    const pattern = nextMode === 'environment' ? /back|rear|environment/i : /front|user/i;
    const matched = candidates.find((d) => pattern.test(d.label || ''));
    return (matched ?? candidates[0]).deviceId;
  } catch {
    return null;
  }
}

function isSameCameraTrack(
  track: MediaStreamTrack,
  currentFacing: CameraFacingMode,
  oldDeviceId?: string
): boolean {
  const settings = typeof track.getSettings === 'function' ? track.getSettings() : undefined;
  if (!settings) return false;
  if (oldDeviceId && settings.deviceId && settings.deviceId === oldDeviceId) {
    return true;
  }
  if (settings.facingMode && settings.facingMode === currentFacing) {
    return true;
  }
  return false;
}

function takeFirstVideoTrack(candidateStream: MediaStream | null): MediaStreamTrack | null {
  if (!candidateStream) return null;
  const tracks = candidateStream.getVideoTracks();
  const [first, ...rest] = tracks;
  rest.forEach((t) => t.stop());
  candidateStream.getAudioTracks().forEach((t) => t.stop());
  return first ?? null;
}

async function acquireSwitchedVideoTrack(
  nextMode: CameraFacingMode,
  currentFacing: CameraFacingMode,
  oldDeviceId?: string
): Promise<MediaStreamTrack | null> {
  const primaryTrack = takeFirstVideoTrack(
    await tryGetVideoStream(buildVideoConstraints({ exact: nextMode }), true)
  );
  if (primaryTrack) {
    return primaryTrack;
  }

  const fallbacks: MediaTrackConstraints[] = [{ facingMode: { exact: nextMode } }];
  const altDeviceId = await findAlternativeCameraDeviceId(nextMode, oldDeviceId);
  if (altDeviceId) {
    fallbacks.push(
      {
        deviceId: { exact: altDeviceId },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      { deviceId: { exact: altDeviceId } }
    );
  }

  for (const constraints of fallbacks) {
    const track = takeFirstVideoTrack(await tryGetVideoStream(constraints));
    if (track) {
      return track;
    }
  }

  const idealTrack = takeFirstVideoTrack(await tryGetVideoStream(buildVideoConstraints(nextMode)));
  if (idealTrack) {
    if (isSameCameraTrack(idealTrack, currentFacing, oldDeviceId)) {
      idealTrack.stop();
      return null;
    }
    return idealTrack;
  }

  return null;
}

export async function replaceCameraTrack(
  stream: MediaStream,
  pc: RTCPeerConnection,
  currentFacing: CameraFacingMode
): Promise<{ stream: MediaStream; facingMode: CameraFacingMode; switched: boolean }> {
  const nextMode: CameraFacingMode = currentFacing === 'user' ? 'environment' : 'user';
  const oldTracks = stream.getVideoTracks();
  const oldTrack = oldTracks[0];
  const oldDeviceId =
    oldTrack && typeof oldTrack.getSettings === 'function'
      ? oldTrack.getSettings().deviceId
      : undefined;
  const sender = findVideoSender(pc);

  oldTracks.forEach((track) => {
    track.stop();
    stream.removeTrack(track);
  });

  const newTrack = await acquireSwitchedVideoTrack(nextMode, currentFacing, oldDeviceId);
  if (!newTrack) {
    const restoreConstraints: MediaTrackConstraints = oldDeviceId
      ? { deviceId: { exact: oldDeviceId } }
      : buildVideoConstraints(currentFacing);
    const restoredTrack = takeFirstVideoTrack(await tryGetVideoStream(restoreConstraints));
    if (restoredTrack) {
      if (sender) {
        await sender.replaceTrack(restoredTrack);
      }
      stream.addTrack(restoredTrack);
      return {
        stream: new MediaStream(stream.getTracks()),
        facingMode: currentFacing,
        switched: false,
      };
    }
    throw new Error('Failed to switch camera');
  }

  if (sender) {
    await sender.replaceTrack(newTrack);
  }
  stream.addTrack(newTrack);

  const reportedFacing =
    typeof newTrack.getSettings === 'function' ? newTrack.getSettings().facingMode : undefined;
  const resolvedFacing: CameraFacingMode =
    reportedFacing === 'user' || reportedFacing === 'environment' ? reportedFacing : nextMode;

  return {
    stream: new MediaStream(stream.getTracks()),
    facingMode: resolvedFacing,
    switched: true,
  };
}

export function setStreamTracksEnabled(
  stream: MediaStream | null,
  kind: 'audio' | 'video',
  enabled: boolean
): boolean {
  if (!stream) return false;
  const tracks = kind === 'audio' ? stream.getAudioTracks() : stream.getVideoTracks();
  if (tracks.length === 0) return false;
  tracks.forEach((track) => {
    track.enabled = enabled;
  });
  return true;
}

export function prepareRemoteAudioElement(): HTMLAudioElement | null {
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

export function cleanupRemoteAudioElement(): void {
  if (typeof document === 'undefined') return;
  const remoteAudio = document.getElementById('remote-audio') as HTMLAudioElement | null;
  if (remoteAudio) {
    remoteAudio.srcObject = null;
    remoteAudio.remove();
  }
}

export interface MicLevelMonitor {
  stop: () => void;
}

export function createMicLevelMonitor(
  stream: MediaStream,
  options: {
    isMuted: () => boolean;
    onSpeakingChange: (speaking: boolean) => void;
    onLevelChange?: (level: number) => void;
  }
): MicLevelMonitor {
  let timer: ReturnType<typeof setInterval> | null = null;
  let ctx: AudioContext | null = null;
  let smoothedLevel = 0;

  try {
    const Ctx =
      typeof window !== 'undefined' &&
      (window.AudioContext || (window as any).webkitAudioContext);
    if (Ctx) {
      ctx = new Ctx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      timer = setInterval(() => {
        if (options.isMuted()) {
          smoothedLevel = 0;
          options.onLevelChange?.(0);
          options.onSpeakingChange(false);
          return;
        }
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        let sumSquares = 0;
        for (let i = 0; i < data.length; i++) {
          const sample = (data[i] - 128) / 128;
          peak = Math.max(peak, Math.abs(sample));
          sumSquares += sample * sample;
        }
        const rms = Math.sqrt(sumSquares / data.length);
        const targetLevel = Math.min(1, rms * 4.5);
        smoothedLevel =
          targetLevel > smoothedLevel
            ? targetLevel
            : smoothedLevel * 0.65 + targetLevel * 0.35;
        if (smoothedLevel < 0.015) smoothedLevel = 0;
        options.onLevelChange?.(smoothedLevel);
        options.onSpeakingChange(peak > 0.04);
      }, 100);
    }
  } catch {
    options.onLevelChange?.(0);
    options.onSpeakingChange(false);
  }

  return {
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (ctx) {
        ctx.close().catch(() => {});
        ctx = null;
      }
      smoothedLevel = 0;
      options.onLevelChange?.(0);
      options.onSpeakingChange(false);
    },
  };
}
