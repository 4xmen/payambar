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

export function computeConnectionQuality(
  stats: RTCStatsReport | Map<string, any>,
  prev: PacketStatsSnapshot,
  isConnected: boolean
): QualityComputationResult {
  let nominatedSucceededRttMs: number | null = null;
  let fallbackCandidateRttMs: number | null = null;
  let remoteInboundRttMs: number | null = null;
  let remoteFractionLossPct = 0;
  let totalLost = 0;
  let totalReceived = 0;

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
    } else if (report.type === 'inbound-rtp') {
      if (typeof report.packetsLost === 'number') totalLost += Math.max(0, report.packetsLost);
      if (typeof report.packetsReceived === 'number') {
        totalReceived += Math.max(0, report.packetsReceived);
      }
    }
  });

  const rttMs = nominatedSucceededRttMs ?? fallbackCandidateRttMs ?? remoteInboundRttMs;
  const deltaLost = Math.max(0, totalLost - prev.lost);
  const deltaReceived = Math.max(0, totalReceived - prev.received);
  const next: PacketStatsSnapshot = { lost: totalLost, received: totalReceived };
  const totalDelta = deltaLost + deltaReceived;
  const inboundLossPct = totalDelta > 0 ? (deltaLost / totalDelta) * 100 : 0;
  const lossPct = Math.max(inboundLossPct, remoteFractionLossPct);

  if (rttMs === null && totalReceived === 0 && remoteFractionLossPct === 0) {
    return { quality: isConnected ? 3 : 0, next };
  }

  const rtt = rttMs ?? 0;
  if (rtt >= 500 || lossPct >= 8) {
    return { quality: 1, next };
  }
  if (rtt >= 280 || lossPct >= 3) {
    return { quality: 2, next };
  }
  if (rtt >= 140 || lossPct >= 1) {
    return { quality: 3, next };
  }
  return { quality: 4, next };
}

async function applySenderEncoding(
  sender: RTCRtpSender,
  encoding: Partial<RTCRtpEncodingParameters>
): Promise<boolean> {
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    Object.assign(params.encodings[0], encoding);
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
      if (await applySenderEncoding(sender, encoding)) {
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
