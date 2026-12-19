export type ConnectionQualityLevel = 0 | 1 | 2 | 3 | 4;

export interface PacketStatsSnapshot {
  lost: number;
  received: number;
}

export interface QualityComputationResult {
  quality: ConnectionQualityLevel;
  next: PacketStatsSnapshot;
}

export function computeConnectionQuality(
  stats: RTCStatsReport | Map<string, any>,
  prev: PacketStatsSnapshot,
  isConnected: boolean
): QualityComputationResult {
  let rttMs: number | null = null;
  let totalLost = 0;
  let totalReceived = 0;

  stats.forEach((report: any) => {
    if (
      report.type === 'candidate-pair' &&
      (report.nominated || report.state === 'succeeded') &&
      typeof report.currentRoundTripTime === 'number'
    ) {
      rttMs = report.currentRoundTripTime * 1000;
    } else if (
      report.type === 'remote-inbound-rtp' &&
      rttMs === null &&
      typeof report.roundTripTime === 'number'
    ) {
      rttMs = report.roundTripTime * 1000;
    } else if (report.type === 'inbound-rtp') {
      if (typeof report.packetsLost === 'number') totalLost += Math.max(0, report.packetsLost);
      if (typeof report.packetsReceived === 'number') {
        totalReceived += Math.max(0, report.packetsReceived);
      }
    }
  });

  const deltaLost = Math.max(0, totalLost - prev.lost);
  const deltaReceived = Math.max(0, totalReceived - prev.received);
  const next: PacketStatsSnapshot = { lost: totalLost, received: totalReceived };
  const totalDelta = deltaLost + deltaReceived;
  const lossPct = totalDelta > 0 ? (deltaLost / totalDelta) * 100 : 0;

  if (rttMs === null && totalReceived === 0) {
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
