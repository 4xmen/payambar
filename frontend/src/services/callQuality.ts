export type ConnectionQualityLevel = 0 | 1 | 2 | 3 | 4;

export interface PacketStatsSnapshot {
  lost: number;
  received: number;
}

export interface QualityComputationResult {
  quality: ConnectionQualityLevel;
  next: PacketStatsSnapshot;
}

const VIDEO_BITRATE_TIERS: Record<
  Exclude<ConnectionQualityLevel, 0>,
  { maxBitrate: number; scaleResolutionDownBy: number }
> = {
  4: { maxBitrate: 1_500_000, scaleResolutionDownBy: 1 },
  3: { maxBitrate: 900_000, scaleResolutionDownBy: 1 },
  2: { maxBitrate: 450_000, scaleResolutionDownBy: 1.5 },
  1: { maxBitrate: 180_000, scaleResolutionDownBy: 2 },
};

const AUDIO_BITRATE_TIERS: Record<Exclude<ConnectionQualityLevel, 0>, number> = {
  4: 48_000,
  3: 40_000,
  2: 28_000,
  1: 18_000,
};

export function normalizeAudioLevel(rawLevel: number): { level: number; speaking: boolean } {
  const scaled = Math.min(1, Math.max(0, rawLevel) * 3.2);
  return {
    level: scaled < 0.015 ? 0 : scaled,
    speaking: rawLevel > 0.025,
  };
}

export function computeConnectionQuality(
  stats: RTCStatsReport | Map<string, any>,
  prev: PacketStatsSnapshot,
  isConnected: boolean
): QualityComputationResult {
  let nominatedSucceededRttMs: number | null = null;
  let fallbackCandidateRttMs: number | null = null;
  let remoteInboundRttMs: number | null = null;
  let remoteFractionLossPct = 0;
  let maxJitterMs = 0;
  let totalLost = 0;
  let totalReceived = 0;
  let framesDropped = 0;
  let framesDecoded = 0;

  stats.forEach((report: any) => {
    if (report.type === 'candidate-pair' && typeof report.currentRoundTripTime === 'number') {
      if (report.nominated && report.state === 'succeeded') {
        if (nominatedSucceededRttMs === null) {
          nominatedSucceededRttMs = report.currentRoundTripTime * 1000;
        }
      } else if ((report.nominated || report.state === 'succeeded') && fallbackCandidateRttMs === null) {
        fallbackCandidateRttMs = report.currentRoundTripTime * 1000;
      }
    } else if (report.type === 'remote-inbound-rtp') {
      if (remoteInboundRttMs === null && typeof report.roundTripTime === 'number') {
        remoteInboundRttMs = report.roundTripTime * 1000;
      }
      if (typeof report.fractionLost === 'number') {
        remoteFractionLossPct = Math.max(remoteFractionLossPct, report.fractionLost * 100);
      }
      if (typeof report.jitter === 'number') {
        maxJitterMs = Math.max(maxJitterMs, report.jitter * 1000);
      }
    } else if (report.type === 'inbound-rtp') {
      if (typeof report.packetsLost === 'number') totalLost += Math.max(0, report.packetsLost);
      if (typeof report.packetsReceived === 'number') {
        totalReceived += Math.max(0, report.packetsReceived);
      }
      if (typeof report.jitter === 'number') {
        maxJitterMs = Math.max(maxJitterMs, report.jitter * 1000);
      }
      if (typeof report.framesDropped === 'number') framesDropped += Math.max(0, report.framesDropped);
      if (typeof report.framesDecoded === 'number') framesDecoded += Math.max(0, report.framesDecoded);
    }
  });

  const rttMs = nominatedSucceededRttMs ?? fallbackCandidateRttMs ?? remoteInboundRttMs;
  const deltaLost = Math.max(0, totalLost - prev.lost);
  const deltaReceived = Math.max(0, totalReceived - prev.received);
  const next: PacketStatsSnapshot = { lost: totalLost, received: totalReceived };
  const totalDelta = deltaLost + deltaReceived;
  const inboundLossPct = totalDelta > 0 ? (deltaLost / totalDelta) * 100 : 0;
  const lossPct = Math.max(inboundLossPct, remoteFractionLossPct);
  const totalFrames = framesDropped + framesDecoded;
  const dropPct = totalFrames > 30 ? (framesDropped / totalFrames) * 100 : 0;

  if (rttMs === null && totalReceived === 0 && remoteFractionLossPct === 0) {
    return { quality: isConnected ? 3 : 0, next };
  }

  const rtt = rttMs ?? 0;
  if (rtt >= 500 || lossPct >= 8 || maxJitterMs >= 80 || dropPct >= 15) {
    return { quality: 1, next };
  }
  if (rtt >= 280 || lossPct >= 3 || maxJitterMs >= 45 || dropPct >= 7) {
    return { quality: 2, next };
  }
  if (rtt >= 140 || lossPct >= 1 || maxJitterMs >= 25 || rttMs === null) {
    return { quality: 3, next };
  }
  return { quality: 4, next };
}

export function createQualitySmoother() {
  let current: ConnectionQualityLevel = 0;
  let worseStreak = 0;
  let betterStreak = 0;

  function update(raw: ConnectionQualityLevel): ConnectionQualityLevel {
    if (raw === 0) {
      current = 0;
      worseStreak = 0;
      betterStreak = 0;
      return 0;
    }
    if (current === 0) {
      current = raw;
      worseStreak = 0;
      betterStreak = 0;
      return current;
    }
    if (raw < current) {
      betterStreak = 0;
      worseStreak += 1;
      if (raw === 1 && current >= 3) {
        current = 2;
        worseStreak = 1;
      } else if (worseStreak >= 2) {
        current = raw;
        worseStreak = 0;
      }
      return current;
    }
    if (raw > current) {
      worseStreak = 0;
      betterStreak += 1;
      if (betterStreak >= 4) {
        current = raw;
        betterStreak = 0;
      }
      return current;
    }
    worseStreak = 0;
    betterStreak = 0;
    return current;
  }

  function reset() {
    current = 0;
    worseStreak = 0;
    betterStreak = 0;
  }

  return { update, reset };
}

export function sampleRemoteAudioLevel(pc: RTCPeerConnection): number | null {
  if (typeof pc.getReceivers !== 'function') return null;
  let maxLevel: number | null = null;
  for (const receiver of pc.getReceivers()) {
    if (receiver.track?.kind !== 'audio' || typeof receiver.getSynchronizationSources !== 'function') {
      continue;
    }
    try {
      for (const src of receiver.getSynchronizationSources()) {
        if (typeof src.audioLevel === 'number') {
          maxLevel = Math.max(maxLevel ?? 0, src.audioLevel);
        }
      }
    } catch {
    }
  }
  return maxLevel;
}

export function extractAudioLevels(
  pc: RTCPeerConnection,
  stats: RTCStatsReport | Map<string, any>
): { remoteLevel: number | null; localLevel: number | null } {
  let remoteLevel = sampleRemoteAudioLevel(pc);
  let localLevel: number | null = null;

  stats.forEach((report: any) => {
    if (report.type === 'inbound-rtp' && report.kind === 'audio' && typeof report.audioLevel === 'number') {
      remoteLevel = Math.max(remoteLevel ?? 0, report.audioLevel);
    } else if (report.type === 'media-source' && report.kind === 'audio' && typeof report.audioLevel === 'number') {
      localLevel = Math.max(localLevel ?? 0, report.audioLevel);
    }
  });

  return { remoteLevel, localLevel };
}

async function applySenderEncoding(
  sender: RTCRtpSender,
  encoding: Partial<RTCRtpEncodingParameters>,
  degradationPreference?: RTCDegradationPreference
): Promise<boolean> {
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    Object.assign(params.encodings[0], encoding);
    if (degradationPreference && 'degradationPreference' in params) {
      (params as RTCRtpSendParameters & { degradationPreference?: RTCDegradationPreference }).degradationPreference =
        degradationPreference;
    }
    await sender.setParameters(params);
    return true;
  } catch {
    return false;
  }
}

export async function applyVideoBitrate(
  pc: RTCPeerConnection,
  quality: ConnectionQualityLevel
): Promise<boolean> {
  if (quality === 0 || typeof pc.getSenders !== 'function') {
    return false;
  }

  const videoSenders = pc
    .getSenders()
    .filter(
      (s) =>
        s.track?.kind === 'video' &&
        typeof s.getParameters === 'function' &&
        typeof s.setParameters === 'function'
    );

  if (videoSenders.length === 0) {
    return false;
  }

  const tier = VIDEO_BITRATE_TIERS[quality];
  const candidates: Partial<RTCRtpEncodingParameters>[] = [
    tier,
    { maxBitrate: tier.maxBitrate },
  ];

  let allApplied = true;
  for (const sender of videoSenders) {
    let applied = false;
    for (const encoding of candidates) {
      if (await applySenderEncoding(sender, encoding, 'balanced')) {
        applied = true;
        break;
      }
    }
    if (!applied) {
      allApplied = false;
    }
  }

  return allApplied;
}

export async function applyAudioBitrate(
  pc: RTCPeerConnection,
  quality: ConnectionQualityLevel
): Promise<boolean> {
  if (quality === 0 || typeof pc.getSenders !== 'function') {
    return false;
  }

  const audioSenders = pc
    .getSenders()
    .filter(
      (s) =>
        s.track?.kind === 'audio' &&
        typeof s.getParameters === 'function' &&
        typeof s.setParameters === 'function'
    );

  if (audioSenders.length === 0) {
    return false;
  }

  const maxBitrate = AUDIO_BITRATE_TIERS[quality];
  let allApplied = true;
  for (const sender of audioSenders) {
    if (!(await applySenderEncoding(sender, { maxBitrate }))) {
      allApplied = false;
    }
  }
  return allApplied;
}

export interface CallQualityMonitorDeps {
  getPeerConnection: () => RTCPeerConnection | null;
  getCallType: () => 'audio' | 'video' | undefined;
  isConnected: () => boolean;
  isReconnecting: () => boolean;
  isRemoteMuted: () => boolean;
  isLocalMuted: () => boolean;
  hasLocalMicMonitor: () => boolean;
  onQualityChange: (quality: ConnectionQualityLevel) => void;
  onRemoteAudio: (level: number, speaking: boolean) => void;
  onLocalAudioFallback: (level: number, speaking: boolean) => void;
}

export function createCallQualityMonitor(deps: CallQualityMonitorDeps) {
  let statsTimer: ReturnType<typeof setInterval> | null = null;
  let remoteAudioTimer: ReturnType<typeof setInterval> | null = null;
  let prevStatsSnapshot: PacketStatsSnapshot = { lost: 0, received: 0 };
  let lastAppliedVideoQuality: ConnectionQualityLevel | null = null;
  let lastAppliedAudioQuality: ConnectionQualityLevel | null = null;
  const smoother = createQualitySmoother();

  async function syncBitrates(pc: RTCPeerConnection, quality: ConnectionQualityLevel) {
    if (quality === 0) return;
    if (deps.getCallType() === 'video' && quality !== lastAppliedVideoQuality) {
      if (await applyVideoBitrate(pc, quality)) {
        lastAppliedVideoQuality = quality;
      }
    }
    if (quality !== lastAppliedAudioQuality) {
      if (await applyAudioBitrate(pc, quality)) {
        lastAppliedAudioQuality = quality;
      }
    }
  }

  function sampleRemoteAudio() {
    const pc = deps.getPeerConnection();
    if (!pc || !deps.isConnected() || deps.isRemoteMuted()) {
      deps.onRemoteAudio(0, false);
      return;
    }
    const rawLevel = sampleRemoteAudioLevel(pc);
    if (rawLevel === null) {
      deps.onRemoteAudio(0, false);
      return;
    }
    const normalized = normalizeAudioLevel(rawLevel);
    deps.onRemoteAudio(normalized.level, normalized.speaking);
  }

  async function sampleStats() {
    if (deps.isReconnecting()) {
      deps.onQualityChange(1);
      return;
    }
    const pc = deps.getPeerConnection();
    if (!pc || typeof pc.getStats !== 'function') return;

    try {
      const stats = await pc.getStats();
      const result = computeConnectionQuality(stats, prevStatsSnapshot, deps.isConnected());
      prevStatsSnapshot = result.next;
      const smoothed = smoother.update(result.quality);
      deps.onQualityChange(smoothed);

      if (!deps.isConnected()) return;

      await syncBitrates(pc, smoothed);
      const levels = extractAudioLevels(pc, stats);
      if (levels.remoteLevel !== null) {
        if (deps.isRemoteMuted()) {
          deps.onRemoteAudio(0, false);
        } else {
          const normalized = normalizeAudioLevel(levels.remoteLevel);
          deps.onRemoteAudio(normalized.level, normalized.speaking);
        }
      }
      if (!deps.hasLocalMicMonitor() && levels.localLevel !== null && !deps.isLocalMuted()) {
        const normalizedLocal = normalizeAudioLevel(levels.localLevel);
        deps.onLocalAudioFallback(normalizedLocal.level, normalizedLocal.speaking);
      }
    } catch {
      deps.onQualityChange(deps.isConnected() ? 3 : 0);
    }
  }

  function start() {
    stop();
    void sampleStats();
    statsTimer = setInterval(() => {
      void sampleStats();
    }, 2000);
    remoteAudioTimer = setInterval(sampleRemoteAudio, 160);
  }

  function stop() {
    if (statsTimer) {
      clearInterval(statsTimer);
      statsTimer = null;
    }
    if (remoteAudioTimer) {
      clearInterval(remoteAudioTimer);
      remoteAudioTimer = null;
    }
    prevStatsSnapshot = { lost: 0, received: 0 };
    lastAppliedVideoQuality = null;
    lastAppliedAudioQuality = null;
    smoother.reset();
    deps.onQualityChange(0);
    deps.onRemoteAudio(0, false);
  }

  function resetSnapshotsAndThrottle() {
    prevStatsSnapshot = { lost: 0, received: 0 };
    const pc = deps.getPeerConnection();
    if (pc) {
      void syncBitrates(pc, 1);
    }
  }

  return {
    start,
    stop,
    isRunning: () => statsTimer !== null,
    resetSnapshotsAndThrottle,
  };
}
