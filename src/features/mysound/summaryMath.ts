/**
 * Pure Bahasa Melayu psychoacoustic summary & baseline mismatch detection for My Sound.
 * Zero DOM or Web Audio dependencies — unit-tested directly in Vitest.
 */

import type { ConfidenceLevel, MySoundResult } from '../../types/index.ts';

export type MySoundRegionKey = 'bass' | 'mid' | 'vocal' | 'air';

export interface RegionalSummary {
  key: MySoundRegionKey;
  label: string;
  minHz: number;
  maxHz: number;
  meanDeltaDb: number;
  confidence: ConfidenceLevel;
  descriptor: string;
}

export interface MySoundSummary {
  regions: RegionalSummary[];
  headline: string;
  caveat: string | null;
}

export interface BaselineMismatchSummary {
  mismatchCount: number;
  totalCount: number;
}

interface RegionSpec {
  key: MySoundRegionKey;
  label: string;
  minHz: number;
  maxHz: number;
  highPos: string;
  mildPos: string;
  neutral: string;
  mildNeg: string;
  highNeg: string;
}

const REGION_SPECS: readonly RegionSpec[] = [
  {
    key: 'bass',
    label: 'Bass',
    minHz: 20,
    maxHz: 160,
    highPos: 'lebih padat',
    mildPos: 'sedikit padat',
    neutral: 'neutral',
    mildNeg: 'sedikit ringan',
    highNeg: 'lebih ringan',
  },
  {
    key: 'mid',
    label: 'Tona / Mid',
    minHz: 250,
    maxHz: 1200,
    highPos: 'lebih hangat',
    mildPos: 'sedikit hangat',
    neutral: 'neutral',
    mildNeg: 'sedikit cerah',
    highNeg: 'lebih cerah',
  },
  {
    key: 'vocal',
    label: 'Vokal',
    minHz: 1500,
    maxHz: 4000,
    highPos: 'lebih dekat',
    mildPos: 'sedikit dekat',
    neutral: 'neutral',
    mildNeg: 'sedikit santai',
    highNeg: 'lebih santai',
  },
  {
    key: 'air',
    label: 'Air',
    minHz: 6000,
    maxHz: 14000,
    highPos: 'lebih terbuka',
    mildPos: 'sedikit terbuka',
    neutral: 'neutral',
    mildNeg: 'sedikit lembut',
    highNeg: 'lebih lembut',
  },
];

function classifyDescriptor(deltaDb: number, spec: RegionSpec): string {
  if (deltaDb >= 2.5) return spec.highPos;
  if (deltaDb >= 0.8) return spec.mildPos;
  if (deltaDb <= -2.5) return spec.highNeg;
  if (deltaDb <= -0.8) return spec.mildNeg;
  return spec.neutral;
}

function dominantConfidence(levels: readonly ConfidenceLevel[]): ConfidenceLevel {
  if (levels.length === 0) return 'low';
  let high = 0;
  let med = 0;
  let low = 0;
  for (let i = 0; i < levels.length; i++) {
    const l = levels[i];
    if (l === 'high') high++;
    else if (l === 'medium') med++;
    else low++;
  }
  if (high >= med && high >= low) return 'high';
  if (med >= low) return 'medium';
  return 'low';
}

/**
 * Summarizes a rig-isolated `MySoundResult` into 4 intuitive psychoacoustic regions
 * and a concise natural Bahasa Melayu headline.
 */
export function summarizeMySound(result: MySoundResult): MySoundSummary {
  const { freqs, meanDelta, confidence, iemCount } = result;
  const regions: RegionalSummary[] = [];

  for (const spec of REGION_SPECS) {
    let sum = 0;
    let count = 0;
    const regionConf: ConfidenceLevel[] = [];

    for (let i = 0; i < freqs.length; i++) {
      const f = freqs[i] ?? 0;
      if (f >= spec.minHz && f <= spec.maxHz) {
        sum += meanDelta[i] ?? 0;
        regionConf.push(confidence[i] ?? 'low');
        count++;
      }
    }

    const avg = count > 0 ? sum / count : 0;
    const cleanAvg = Math.abs(avg) < 0.05 ? 0 : Math.round(avg * 10) / 10;

    regions.push({
      key: spec.key,
      label: spec.label,
      minHz: spec.minHz,
      maxHz: spec.maxHz,
      meanDeltaDb: cleanAvg,
      confidence: dominantConfidence(regionConf),
      descriptor: classifyDescriptor(avg, spec),
    });
  }

  let headline: string;
  if (iemCount === 0) {
    headline = 'Belum ada sesi disahkan untuk rig ini.';
  } else {
    const notable = regions
      .filter((r) => r.descriptor !== 'neutral')
      .sort((a, b) => Math.abs(b.meanDeltaDb) - Math.abs(a.meanDeltaDb));

    if (notable.length === 0) {
      headline = 'Citarasa anda sangat hampir dengan sasaran neutral JM-1.';
    } else {
      const phrases = notable.slice(0, 3).map((r) => `${r.label.toLowerCase()} ${r.descriptor}`);
      if (phrases.length === 1) {
        headline = `Kecenderungan anda menunjukkan ${phrases[0]} berbanding asas JM-1.`;
      } else if (phrases.length === 2) {
        headline = `Kecenderungan anda menunjukkan ${phrases[0]} dengan ${phrases[1]} berbanding JM-1.`;
      } else {
        headline = `Kecenderungan anda menggabungkan ${phrases[0]}, ${phrases[1]}, dan ${phrases[2]}.`;
      }
    }
  }

  const caveat =
    iemCount > 0 && iemCount < 3
      ? `Keyakinan masih membina (${iemCount}/3 IEM unik) — sahkan sekurang-kurangnya 3 IEM untuk Confidence Band tinggi.`
      : null;

  return { regions, headline, caveat };
}

/**
 * Detects confirmed sessions whose stored target checksum differs from the currently active
 * target checksum for the selected rig (e.g. after a user replaces a custom DF/target file).
 */
export function detectBaselineMismatch(
  sessions: readonly { targetChecksum: string | null }[],
  currentTargetChecksum: string | null,
): BaselineMismatchSummary {
  const totalCount = sessions.length;
  if (totalCount === 0 || !currentTargetChecksum) {
    return { mismatchCount: 0, totalCount };
  }

  let mismatchCount = 0;
  for (let i = 0; i < sessions.length; i++) {
    const cs = sessions[i]?.targetChecksum ?? null;
    if (cs !== null && cs !== currentTargetChecksum) {
      mismatchCount++;
    }
  }

  return { mismatchCount, totalCount };
}
