import type { CallMediaType, WebRTCConfig } from '../types';
import { authHeaders } from './api';

export interface WebRTCConfigResult {
  iceServers: RTCIceServer[];
  ttlSeconds?: number;
}

export async function fetchWebRTCConfigDetails(
  apiUrl: string,
  token: string
): Promise<WebRTCConfigResult | null> {
  try {
    const res = await fetch(`${apiUrl}/webrtc/config`, {
      headers: authHeaders(token),
    });
    if (res.ok) {
      const data: WebRTCConfig = await res.json();
      return {
        iceServers: data.iceServers || [],
        ttlSeconds: typeof data.ttl === 'number' && Number.isFinite(data.ttl) && data.ttl > 0
          ? data.ttl
          : undefined,
      };
    }
  } catch (err) {
    console.error('Error fetching WebRTC config:', err);
  }
  return null;
}

export async function fetchWebRTCConfig(
  apiUrl: string,
  token: string
): Promise<RTCIceServer[] | null> {
  const result = await fetchWebRTCConfigDetails(apiUrl, token);
  return result ? result.iceServers : null;
}

export function setupMediaSession(
  name: string,
  onHangup: () => void,
  callType: CallMediaType = 'audio'
): void {
  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      const label = callType === 'video' ? 'تماس تصویری' : 'تماس صوتی';
      navigator.mediaSession.metadata = new MediaMetadata({
        title: name || label,
        artist: 'Payambar',
        album: `${label} در حال انجام`,
      });
      navigator.mediaSession.playbackState = 'playing';
      navigator.mediaSession.setActionHandler('hangup' as MediaSessionAction, onHangup);
    } catch (e) {
      console.warn('[WebRTC] MediaSession error:', e);
    }
  }
}

export function cleanupMediaSession(): void {
  if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = 'none';
    } catch {
    }
  }
}

export async function dismissCallNotification(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    const ready = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
    ]);
    if (!ready) return;
    const notifications = await ready.getNotifications();
    notifications.forEach((n) => {
      if (n.tag?.startsWith('call-') || n.tag?.startsWith('incoming-call')) {
        n.close();
      }
    });
  } catch {
  }
}
