/**
 * Pure bilingual (BM / EN) psychoacoustic summary & baseline mismatch detection for My Sound v2.
 * Zero DOM or Web Audio dependencies — unit-tested directly in Vitest.
 */

import type { ConfidenceLevel, MySoundResult } from '../../types/index.ts';

export type SummaryLocale = 'ms' | 'en';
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
  label: Record<SummaryLocale, string>;
  minHz: number;
  maxHz: number;
  highPos: Record<SummaryLocale, string>;
  mildPos: Record<SummaryLocale, string>;
  neutral: Record<SummaryLocale, string>;
  mildNeg: Record<SummaryLocale, string>;
  highNeg: Record<SummaryLocale, string>;
}

const REGION_SPECS: readonly RegionSpec[] = [
  {
    key: 'bass',
    label: { ms: 'Bass', en: 'Bass' },
    minHz: 20,
    maxHz: 160,
    highPos: { ms: 'lebih padat', en: 'fuller' },
    mildPos: { ms: 'sedikit padat', en: 'slightly fuller' },
    neutral: { ms: 'neutral', en: 'neutral' },
    mildNeg: { ms: 'sedikit ringan', en: 'slightly leaner' },
    highNeg: { ms: 'lebih ringan', en: 'leaner' },
  },
  {
    key: 'mid',
    label: { ms: 'Tona / Mid', en: 'Tone / Mid' },
    minHz: 250,
    maxHz: 1200,
    highPos: { ms: 'lebih hangat', en: 'warmer' },
    mildPos: { ms: 'sedikit hangat', en: 'slightly warmer' },
    neutral: { ms: 'neutral', en: 'neutral' },
    mildNeg: { ms: 'sedikit cerah', en: 'slightly brighter' },
    highNeg: { ms: 'lebih cerah', en: 'brighter' },
  },
  {
    key: 'vocal',
    label: { ms: 'Vokal', en: 'Vocal' },
    minHz: 1500,
    maxHz: 4000,
    highPos: { ms: 'lebih dekat', en: 'more forward' },
    mildPos: { ms: 'sedikit dekat', en: 'slightly forward' },
    neutral: { ms: 'neutral', en: 'neutral' },
    mildNeg: { ms: 'sedikit santai', en: 'slightly relaxed' },
    highNeg: { ms: 'lebih santai', en: 'more relaxed' },
  },
  {
    key: 'air',
    label: { ms: 'Air', en: 'Air' },
    minHz: 6000,
    maxHz: 14000,
    highPos: { ms: 'lebih terbuka', en: 'airier' },
    mildPos: { ms: 'sedikit terbuka', en: 'slightly airier' },
    neutral: { ms: 'neutral', en: 'neutral' },
    mildNeg: { ms: 'sedikit lembut', en: 'slightly smoother' },
    highNeg: { ms: 'lebih lembut', en: 'smoother' },
  },
];

function classifyDescriptor(deltaDb: number, spec: RegionSpec, locale: SummaryLocale): string {
  if (deltaDb >= 2.5) return spec.highPos[locale];
  if (deltaDb >= 0.8) return spec.mildPos[locale];
  if (deltaDb <= -2.5) return spec.highNeg[locale];
  if (deltaDb <= -0.8) return spec.mildNeg[locale];
  return spec.neutral[locale];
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
 * and a concise headline in Bahasa Melayu or English.
 */
export function summarizeMySound(
  result: MySoundResult,
  locale: SummaryLocale = 'ms',
): MySoundSummary {
  const { freqs, meanDelta, confidence, iemCount, effectiveSampleSize, profileStatus } = result;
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
      label: spec.label[locale],
      minHz: spec.minHz,
      maxHz: spec.maxHz,
      meanDeltaDb: cleanAvg,
      confidence: dominantConfidence(regionConf),
      descriptor: classifyDescriptor(avg, spec, locale),
    });
  }

  let headline: string;
  if (iemCount === 0) {
    headline =
      locale === 'en'
        ? 'No valid confirmed sessions for this rig yet.'
        : 'Belum ada sesi disahkan yang sah untuk rig ini.';
  } else {
    const notable = regions
      .filter((r) => r.descriptor !== 'neutral')
      .sort((a, b) => Math.abs(b.meanDeltaDb) - Math.abs(a.meanDeltaDb));

    if (notable.length === 0) {
      headline =
        locale === 'en'
          ? 'Your preference tracks very closely to the IEF 2025 reference.'
          : 'Citarasa anda sangat hampir dengan sasaran rujukan IEF 2025.';
    } else if (locale === 'en') {
      const phrases = notable.slice(0, 3).map((r) => `${r.descriptor} ${r.label.toLowerCase()}`);
      if (phrases.length === 1) {
        headline = `Your profile leans toward ${phrases[0]} compared to IEF 2025.`;
      } else if (phrases.length === 2) {
        headline = `Your profile leans toward ${phrases[0]} with ${phrases[1]} compared to IEF 2025.`;
      } else {
        headline = `Your profile combines ${phrases[0]}, ${phrases[1]}, and ${phrases[2]}.`;
      }
    } else {
      const phrases = notable.slice(0, 3).map((r) => `${r.label.toLowerCase()} ${r.descriptor}`);
      if (phrases.length === 1) {
        headline = `Kecenderungan anda menunjukkan ${phrases[0]} berbanding asas IEF 2025.`;
      } else if (phrases.length === 2) {
        headline = `Kecenderungan anda menunjukkan ${phrases[0]} dengan ${phrases[1]} berbanding IEF 2025.`;
      } else {
        headline = `Kecenderungan anda menggabungkan ${phrases[0]}, ${phrases[1]}, dan ${phrases[2]}.`;
      }
    }
  }

  let caveat: string | null = null;
  if (iemCount > 0 && profileStatus !== 'high_confidence') {
    const nEffText = effectiveSampleSize.toFixed(1);
    if (locale === 'en') {
      caveat =
        profileStatus === 'provisional'
          ? `Provisional profile (N_eff ${nEffText}) — complete blind A/B checks across ≥3 unique IEMs to reach High Confidence.`
          : `Verified profile (N_eff ${nEffText}) — add more blind-verified IEMs with tight agreement to reach High Confidence.`;
    } else {
      caveat =
        profileStatus === 'provisional'
          ? `Profil sementara (N_eff ${nEffText}) — lengkapkan ujian buta A/B pada ≥3 IEM unik untuk Keyakinan Tinggi.`
          : `Profil disahkan (N_eff ${nEffText}) — tambah IEM yang disahkan ujian buta dengan konsistensi rapat untuk Keyakinan Tinggi.`;
    }
  }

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
