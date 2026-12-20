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
    frameRate: { ideal: 30, max: 30 },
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

export async function replaceCameraTrack(
  stream: MediaStream,
  pc: RTCPeerConnection,
  currentFacing: CameraFacingMode
): Promise<{ stream: MediaStream; facingMode: CameraFacingMode }> {
  const nextMode: CameraFacingMode = currentFacing === 'user' ? 'environment' : 'user';
  let newVideoStream: MediaStream;
  try {
    newVideoStream = await navigator.mediaDevices.getUserMedia({
      video: buildVideoConstraints({ exact: nextMode }),
    });
  } catch {
    newVideoStream = await navigator.mediaDevices.getUserMedia({
      video: buildVideoConstraints(nextMode),
    });
  }

  const newTrack = newVideoStream.getVideoTracks()[0];
  if (!newTrack) {
    newVideoStream.getTracks().forEach((t) => t.stop());
    return { stream, facingMode: currentFacing };
  }

  const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
  if (sender) {
    await sender.replaceTrack(newTrack);
  }

  stream.getVideoTracks().forEach((track) => {
    track.stop();
    stream.removeTrack(track);
  });
  stream.addTrack(newTrack);

  return {
    stream: new MediaStream(stream.getTracks()),
    facingMode: nextMode,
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
  }
): MicLevelMonitor {
  let timer: ReturnType<typeof setInterval> | null = null;
  let ctx: AudioContext | null = null;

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
          options.onSpeakingChange(false);
          return;
        }
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          peak = Math.max(peak, Math.abs(data[i] - 128) / 128);
        }
        options.onSpeakingChange(peak > 0.04);
      }, 150);
    }
  } catch {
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
      options.onSpeakingChange(false);
    },
  };
}
