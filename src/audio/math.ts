/**
 * Pure TypeScript audio math & routing helpers for the Bijak Laras Web Audio engine.
 * Zero DOM or AudioContext runtime dependencies — directly unit-testable in Vitest.
 *
 * STRICT RULE: Master Volume (`sliderToMasterDb` / `masterDbToLinear`) and `listeningTrimDb`
 * are engine-only monitoring controls. They NEVER enter Auto-Preamp, consolidation,
 * My Sound, or PEQ exports.
 */

import type {
  ConsolidationMode,
  ConsolidationResult,
  ExportHardwareConstraints,
  LayerAState,
  LayerBFilter,
  PEQFilter,
} from '../types/index.ts';
import {
  cascadeMagnitudeDb,
  computeFilterChainAutoPreamp,
  computeKWeightedLoudnessDb,
  computeKWeightingPower,
  computeLayerAResponse,
  consolidatePEQ,
  type JointSource,
  DEFAULT_PREAMP_MARGIN_DB,
  DEFAULT_SAMPLE_RATE,
  layerAToFilters,
} from '../dsp/index.ts';
import { fftRadix2 } from './smartLoopMath.ts';

export const MASTER_MIN_DB = -40;
export const MASTER_MAX_DB = 0;

export const DEFAULT_TRACK_TARGET_RMS_DB = -14;
export const DEFAULT_TRACK_MIN_TRIM_DB = -12;
export const DEFAULT_TRACK_MAX_TRIM_DB = 9;
export const DEFAULT_TRACK_PEAK_CEILING_DB = -1.0;

/** Max safe engine-only makeup gain on music bus to recover EQ preamp/floor attenuation. */
export const MAX_MUSIC_MAKEUP_NORM_DB = 6.0;
export const MAX_MUSIC_MAKEUP_RAW_DB = 3.0;
export const MANUAL_MATCH_MIN_DB = -6.0;
export const MANUAL_MATCH_MAX_DB = 6.0;

export type AuditionMode = 'raw' | 'ief2025Base' | 'tuned';
export type ActiveBranchKey = 'raw' | 'ief2025Base' | 'fullEngine' | 'layerBBypass' | 'preview10Band';
export type LoudnessMatchMode = 'auto' | 'off' | 'manual';
export type TuningAudioContext = 'liveLaras' | 'compareAB';

export interface TrackLoudnessOptions {
  minTrimDb?: number;
  maxTrimDb?: number;
  peakCeilingDb?: number;
  gateThresholdDb?: number;
  blockSize?: number;
}

export interface TrackLoudnessAnalysis {
  trimDb: number;
  rmsDb: number;
  peakDb: number;
}

export interface MusicMakeupPeakSafety {
  /** Measured peak level of the decoded track in dBFS (e.g. -0.2 dBFS). */
  trackPeakDb: number;
  /** Effective track trim applied upstream (0 dB when normalization is off). */
  effectiveTrimDb: number;
  /** Worst-case EQ + preamp + A/B match peak gain across active branches (dB, typically <= 0). */
  maxPostPreampPeakDb?: number;
  /** Hard pre-master peak ceiling in dBFS (defaults to -1.0 dBFS so safetyLimiter at -0.5 dBFS stays idle). */
  ceilingDb?: number;
}

export interface RoutingBranchConfig {
  filters: PEQFilter[];
  preampDb: number;
  abMatchDb: number;
  midbandLoudnessDb: number;
  /** Maximum magnitude (dB) of this branch after Auto-Preamp and A/B match gain across `freqs`. */
  maxPostPreampPeakDb: number;
}

export interface RoutingSnapshotInput {
  joint?: JointSource;
  layer0Filters: readonly PEQFilter[];
  layerA: LayerAState;
  layerBFilters: readonly LayerBFilter[];
  freqs: Float64Array;
  auditionMode: AuditionMode;
  layerBBypassed: boolean;
  preview10Band: boolean;
  consolidationMode?: ConsolidationMode;
  /** Hardware export constraints used by the consolidated PEQ preview branch. */
  constraints?: Partial<ExportHardwareConstraints>;
  sampleRate?: number;
  /** Optional cached consolidation result matching this EQ state + mode + constraints + sampleRate. */
  precomputedConsolidation?: ConsolidationResult;
  /** Optional K-weighted power spectrum of the active music segment aligned to `freqs`. */
  spectrumWeights?: Float64Array | null;
  /**
   * Audio workflow context:
   *  - `'liveLaras'`: dragging sliders on Laras tab (keeps vocals rock-steady, no cross-branch K-weight drop).
   *  - `'compareAB'` (default): comparing A vs B in Confirm/Blind sheets (applies `loudnessMatchMode`).
   */
  tuningContext?: TuningAudioContext;
  /** Loudness matching mode used when `tuningContext === 'compareAB'`. Defaults to `'auto'`. */
  loudnessMatchMode?: LoudnessMatchMode;
  /** Relative tuned-vs-reference trim (dB, [-6, +6]) used when `loudnessMatchMode === 'manual'`. */
  manualMatchDb?: number;
}

export interface RoutingSnapshot {
  sampleRate: number;
  auditionMode: AuditionMode;
  layerBBypassed: boolean;
  preview10Band: boolean;
  consolidationMode: ConsolidationMode;
  consolidation: ConsolidationResult;
  activeBranch: ActiveBranchKey;
  tuningContext: TuningAudioContext;
  loudnessMatchMode: LoudnessMatchMode;
  /** Lowest K-weighted post-preamp loudness (dB) among active A/B comparison branches. */
  refFloorMidbandDb: number;
  /** Worst-case post-preamp + abMatch peak across active candidate branches (dB, <= 0). */
  maxCandidatePeakDb: number;
  branches: Record<ActiveBranchKey, RoutingBranchConfig>;
  active: RoutingBranchConfig;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max);
}

/**
 * Maps a normalized [0, 1] Master Volume slider position to dB:
 *   0      -> -Infinity (clean mute)
 *   (0, 1] -> (-40, 0] dB linearly in dB (logarithmic in amplitude)
 */
export function sliderToMasterDb(norm01: number): number {
  if (!Number.isFinite(norm01) || norm01 <= 0) {
    return -Infinity;
  }
  const clamped = Math.min(norm01, 1);
  return MASTER_MIN_DB + clamped * (MASTER_MAX_DB - MASTER_MIN_DB);
}

/**
 * Inverse helper mapping a Master Volume dB value back to normalized [0, 1].
 */
export function masterDbToSlider(db: number): number {
  if (!Number.isFinite(db) || db <= MASTER_MIN_DB) {
    return 0;
  }
  if (db >= MASTER_MAX_DB) {
    return 1;
  }
  return (db - MASTER_MIN_DB) / (MASTER_MAX_DB - MASTER_MIN_DB);
}

/**
 * Converts a Master Volume dB setting to linear GainNode amplitude.
 * Enforces a clean mute (`0`) for `-Infinity` or `<= -40 dB`, and never amplifies above `0 dB` (`1.0`).
 */
export function masterDbToLinear(db: number): number {
  if (!Number.isFinite(db) || db <= MASTER_MIN_DB) {
    return 0;
  }
  const safeDb = Math.min(db, MASTER_MAX_DB);
  return Math.pow(10, safeDb / 20);
}

/**
 * Converts a dB gain to linear amplitude (general helper for preamp / trim / A/B match).
 */
export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) {
    return 0;
  }
  return Math.pow(10, db / 20);
}

/**
 * Analyzes decoded PCM channel buffers to estimate gated RMS loudness, true sample peak,
 * and a safe pre-EQ track trim gain targeting `targetRmsDb` (default -19 dBFS RMS)
 * while respecting a strict peak ceiling (`peakDb + trimDb <= -1.0 dBFS`).
 */
export function analyzeTrackLoudness(
  channels: readonly Float32Array[],
  targetRmsDb: number = DEFAULT_TRACK_TARGET_RMS_DB,
  options: TrackLoudnessOptions = {},
): TrackLoudnessAnalysis {
  const minTrimDb = options.minTrimDb ?? DEFAULT_TRACK_MIN_TRIM_DB;
  const maxTrimDb = options.maxTrimDb ?? DEFAULT_TRACK_MAX_TRIM_DB;
  const peakCeilingDb = options.peakCeilingDb ?? DEFAULT_TRACK_PEAK_CEILING_DB;
  const gateThresholdDb = options.gateThresholdDb ?? -55;
  const blockSize = Math.max(256, Math.round(options.blockSize ?? 2048));

  const validChannels = channels.filter((c) => c.length > 0);
  if (validChannels.length === 0) {
    return { trimDb: 0, rmsDb: -Infinity, peakDb: -Infinity };
  }

  const totalFrames = validChannels[0]!.length;
  const numChannels = validChannels.length;
  const absGateEnergy = Math.pow(10, gateThresholdDb / 10);

  let maxAbsPeak = 0;
  const blockEnergies: number[] = [];

  for (let start = 0; start < totalFrames; start += blockSize) {
    const end = Math.min(start + blockSize, totalFrames);
    const len = end - start;
    if (len <= 0) continue;

    let sumSq = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const buf = validChannels[ch]!;
      const chEnd = Math.min(end, buf.length);
      for (let i = start; i < chEnd; i++) {
        const s = buf[i] ?? 0;
        const absS = Math.abs(s);
        if (absS > maxAbsPeak) {
          maxAbsPeak = absS;
        }
        sumSq += s * s;
      }
    }

    const meanSq = sumSq / (len * numChannels);
    if (meanSq >= absGateEnergy) {
      blockEnergies.push(meanSq);
    }
  }

  if (maxAbsPeak <= 1e-12 || blockEnergies.length === 0) {
    return {
      trimDb: 0,
      rmsDb: -Infinity,
      peakDb: maxAbsPeak > 1e-12 ? 20 * Math.log10(maxAbsPeak) : -Infinity,
    };
  }

  // First-pass mean across non-silent blocks, followed by -10 dB relative gate
  let absMeanSq = 0;
  for (let i = 0; i < blockEnergies.length; i++) {
    absMeanSq += blockEnergies[i]!;
  }
  absMeanSq /= blockEnergies.length;

  const relGateEnergy = absMeanSq * 0.1; // -10 dB below first-pass loudness
  let gatedSum = 0;
  let gatedCount = 0;
  for (let i = 0; i < blockEnergies.length; i++) {
    const e = blockEnergies[i]!;
    if (e >= relGateEnergy) {
      gatedSum += e;
      gatedCount++;
    }
  }

  const finalMeanSq = gatedCount > 0 ? gatedSum / gatedCount : absMeanSq;
  const rmsDb = 10 * Math.log10(Math.max(finalMeanSq, 1e-30));
  const peakDb = 20 * Math.log10(maxAbsPeak);

  const rawTrim = targetRmsDb - rmsDb;
  const clampedTrim = clamp(rawTrim, minTrimDb, maxTrimDb);
  const peakSafeMaxTrim = peakCeilingDb - peakDb;
  const trimDb = Math.min(clampedTrim, peakSafeMaxTrim);

  return {
    trimDb: Object.is(trimDb, -0) ? 0 : trimDb,
    rmsDb,
    peakDb,
  };
}

/**
 * Convenience wrapper returning only the safe track loudness trim gain (in dB).
 */
export function computeTrackLoudnessTrimDb(
  channels: readonly Float32Array[],
  targetRmsDb: number = DEFAULT_TRACK_TARGET_RMS_DB,
  options: TrackLoudnessOptions = {},
): number {
  return analyzeTrackLoudness(channels, targetRmsDb, options).trimDb;
}

const SPECTRUM_FFT_SIZE = 4096;
const SPECTRUM_MAX_FRAMES = 24;
const SPECTRUM_SILENCE_MEAN_SQ = Math.pow(10, -55 / 10);
const SPECTRUM_PINK_PRIOR_BLEND = 0.02;

let cachedHann4096: Float64Array | null = null;
function getHann4096(): Float64Array {
  if (!cachedHann4096) {
    const win = new Float64Array(SPECTRUM_FFT_SIZE);
    const denom = SPECTRUM_FFT_SIZE - 1;
    for (let i = 0; i < SPECTRUM_FFT_SIZE; i++) {
      win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
    }
    cachedHann4096 = win;
  }
  return cachedHann4096;
}

function findNearestGridIndex(freqs: Float64Array, targetHz: number): number {
  let lo = 0;
  let hi = freqs.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if ((freqs[mid] ?? 0) <= targetHz) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const dLo = Math.abs(Math.log2(targetHz / Math.max(freqs[lo] ?? 1, 1e-6)));
  const dHi = Math.abs(Math.log2(targetHz / Math.max(freqs[hi] ?? 1, 1e-6)));
  return dHi < dLo ? hi : lo;
}

/**
 * Computes normalized ITU-R BS.1770-4 K-weighted musical power weights aligned to `freqs`
 * from the actual decoded PCM segment `[startSec, endSec]` (or the full track when omitted).
 *
 * Returns `null` if the audio segment is silent or too short to analyze, allowing callers
 * to fall back seamlessly to standard pink-weighted BS.1770 K-weighting.
 *
 * Strictly engine-only monitoring analysis (never enters Auto-Preamp or PEQ exports).
 */
export function computeAudioSpectrumWeights(
  channels: readonly Float32Array[],
  sampleRate: number,
  freqs: Float64Array,
  startSec: number = 0,
  endSec: number | null = null,
): Float64Array | null {
  const validChannels = channels.filter((c) => c.length > 0);
  const nGrid = freqs.length;
  if (validChannels.length === 0 || nGrid === 0 || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    return null;
  }

  const totalFrames = validChannels[0]!.length;
  const startIdx = Math.max(0, Math.min(totalFrames - 1, Math.floor(Math.max(0, startSec) * sampleRate)));
  const rawEndIdx =
    endSec !== null && Number.isFinite(endSec) && endSec > startSec
      ? Math.ceil(endSec * sampleRate)
      : totalFrames;
  const endIdx = Math.max(startIdx + 1, Math.min(totalFrames, rawEndIdx));
  const span = endIdx - startIdx;
  if (span < 256) {
    return null;
  }

  const fftSize = SPECTRUM_FFT_SIZE;
  const halfBins = fftSize >>> 1;
  const hann = getHann4096();
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const binPower = new Float64Array(halfBins + 1);

  const usableSpan = Math.max(0, span - fftSize);
  const frameCount = usableSpan === 0 ? 1 : Math.min(SPECTRUM_MAX_FRAMES, Math.max(1, Math.floor(span / fftSize) * 2));
  const numCh = validChannels.length;
  const invCh = 1 / numCh;
  let activeFrames = 0;

  for (let frame = 0; frame < frameCount; frame++) {
    const offset =
      frameCount === 1
        ? startIdx
        : startIdx + Math.floor((usableSpan * frame) / Math.max(1, frameCount - 1));

    let energySq = 0;
    const copyLen = Math.min(fftSize, endIdx - offset);
    for (let i = 0; i < copyLen; i++) {
      let s = 0;
      const sampleIdx = offset + i;
      for (let ch = 0; ch < numCh; ch++) {
        s += validChannels[ch]![sampleIdx] ?? 0;
      }
      s *= invCh;
      energySq += s * s;
      re[i] = s * hann[i]!;
      im[i] = 0;
    }
    for (let i = copyLen; i < fftSize; i++) {
      re[i] = 0;
      im[i] = 0;
    }

    if (energySq / Math.max(1, copyLen) < SPECTRUM_SILENCE_MEAN_SQ) {
      continue;
    }

    fftRadix2(re, im);
    activeFrames++;
    for (let k = 1; k <= halfBins; k++) {
      const r = re[k]!;
      const m = im[k]!;
      binPower[k] = (binPower[k] ?? 0) + r * r + m * m;
    }
  }

  if (activeFrames === 0) {
    return null;
  }

  const fMin = freqs[0] ?? 20;
  const fMax = freqs[nGrid - 1] ?? 20000;
  const gridMusicPower = new Float64Array(nGrid);
  const binHz = sampleRate / fftSize;

  for (let k = 1; k <= halfBins; k++) {
    const f = k * binHz;
    if (f < fMin * 0.9 || f > fMax * 1.05) continue;
    const idx = findNearestGridIndex(freqs, Math.min(fMax, Math.max(fMin, f)));
    gridMusicPower[idx] = (gridMusicPower[idx] ?? 0) + (binPower[k] ?? 0);
  }

  // Weight each frequency bin by ITU-R BS.1770-4 K-weighting and normalize
  const musicK = new Float64Array(nGrid);
  const pinkK = new Float64Array(nGrid);
  let musicKSum = 0;
  let pinkKSum = 0;

  for (let i = 0; i < nGrid; i++) {
    const f = freqs[i] ?? 0;
    const kw = computeKWeightingPower(f);
    if (kw <= 0) continue;
    pinkK[i] = kw;
    pinkKSum += kw;
    const mk = (gridMusicPower[i] ?? 0) * kw;
    musicK[i] = mk;
    musicKSum += mk;
  }

  if (musicKSum <= 1e-30 || pinkKSum <= 1e-30) {
    return null;
  }

  const weights = new Float64Array(nGrid);
  const invMusic = (1 - SPECTRUM_PINK_PRIOR_BLEND) / musicKSum;
  const invPink = SPECTRUM_PINK_PRIOR_BLEND / pinkKSum;
  for (let i = 0; i < nGrid; i++) {
    weights[i] = musicK[i]! * invMusic + pinkK[i]! * invPink;
  }

  return weights;
}

/**
 * Computes the A/B loudness match gain (dB) to apply to `altResponseDb` so its
 * ITU-R BS.1770-4 K-weighted perceptual loudness matches `refResponseDb`
 * (weighted by `spectrumWeights` when the active music segment spectrum is available).
 */
export function computeABMatchGainDb(
  freqs: Float64Array,
  refResponseDb: ArrayLike<number>,
  altResponseDb: ArrayLike<number>,
  spectrumWeights?: ArrayLike<number> | null,
): number {
  const refLoud = computeKWeightedLoudnessDb(freqs, refResponseDb, spectrumWeights);
  const altLoud = computeKWeightedLoudnessDb(freqs, altResponseDb, spectrumWeights);
  const delta = refLoud - altLoud;
  return Object.is(delta, -0) ? 0 : delta;
}

/**
 * Aligns an AudioBufferSourceNode start timestamp to an exact integer audio sample frame
 * (`targetFrame / sampleRate`) to avoid Chromium/WebAudio fractional-sample resampling
 * attenuation at high frequencies (especially on 44.1 kHz music).
 */
export function alignPlaybackStart(
  currentTimeSec: number,
  sampleRate: number,
  minDelaySec: number = 0.004,
): number {
  const safeNow = Math.max(0, Number.isFinite(currentTimeSec) ? currentTimeSec : 0);
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return safeNow;
  }
  const delayFrames = Math.max(0, Math.ceil(Math.max(0, minDelaySec) * sampleRate));
  const targetFrame = Math.round(safeNow * sampleRate) + delayFrames;
  return targetFrame / sampleRate;
}

/**
 * Computes safe engine-only makeup gain (dB) on the music input bus to recover midband
 * loudness lost to Auto-Preamp + A/B loudness-floor attenuation.
 *
 * Strictly music-only (never applied to sweep tones, never alters A vs B relative loudness,
 * and never enters DSP / Auto-Preamp / PEQ exports).
 *
 * When `peakSafety` is provided (always in the live audio engine once a track is decoded),
 * makeup gain is additionally capped so `trackPeakDb + effectiveTrimDb + makeupDb + maxPostPreampPeakDb`
 * NEVER exceeds `ceilingDb` (default `-1.0 dBFS`), guaranteeing bit-transparent playback
 * below the downstream `-0.5 dBFS` safety limiter.
 */
export function computeMusicMakeupDb(
  refFloorMidbandDb: number,
  trackNormalizeEnabled: boolean,
  peakSafety?: MusicMakeupPeakSafety,
): number {
  if (!Number.isFinite(refFloorMidbandDb) || refFloorMidbandDb >= 0) {
    return 0;
  }
  let maxMakeup = trackNormalizeEnabled ? MAX_MUSIC_MAKEUP_NORM_DB : MAX_MUSIC_MAKEUP_RAW_DB;
  if (
    peakSafety &&
    Number.isFinite(peakSafety.trackPeakDb) &&
    Number.isFinite(peakSafety.effectiveTrimDb)
  ) {
    const ceilingDb = peakSafety.ceilingDb ?? DEFAULT_TRACK_PEAK_CEILING_DB;
    const branchPeakDb =
      peakSafety.maxPostPreampPeakDb !== undefined && Number.isFinite(peakSafety.maxPostPreampPeakDb)
        ? peakSafety.maxPostPreampPeakDb
        : 0;
    const availableHeadroomDb = Math.max(
      0,
      ceilingDb - (peakSafety.trackPeakDb + peakSafety.effectiveTrimDb + branchPeakDb),
    );
    maxMakeup = Math.min(maxMakeup, availableHeadroomDb);
  }
  const makeup = clamp(-refFloorMidbandDb, 0, maxMakeup);
  return Object.is(makeup, -0) ? 0 : makeup;
}

/**
 * Builds a complete, deterministic routing snapshot for every audition branch
 * (`raw`, `ief2025Base`, `fullEngine`, `layerBBypass`, `preview10Band`) at the real
 * AudioContext `sampleRate`.
 *
 * Notice: Master Volume and `listeningTrimDb` are intentionally absent from this
 * function's signature so they can NEVER leak into Auto-Preamp or PEQ consolidation.
 */
export function buildRoutingSnapshot(input: RoutingSnapshotInput): RoutingSnapshot {
  const {
    layer0Filters,
    layerA,
    layerBFilters,
    freqs,
    auditionMode,
    layerBBypassed,
    preview10Band,
    consolidationMode = 'full',
    constraints,
    sampleRate = DEFAULT_SAMPLE_RATE,
    precomputedConsolidation,
    spectrumWeights = null,
    tuningContext = 'compareAB',
    loudnessMatchMode = 'auto',
    manualMatchDb = 0,
  } = input;

  const n = freqs.length;
  const clampedManualDb = clamp(
    Number.isFinite(manualMatchDb) ? manualMatchDb : 0,
    MANUAL_MATCH_MIN_DB,
    MANUAL_MATCH_MAX_DB,
  );

  const activeLayer0 = layer0Filters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-9);
  const activeLayerA = layerAToFilters(layerA).filter((f) => f.enabled && Math.abs(f.gain) > 1e-9);
  const activeLayerB = layerBFilters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-9);

  const respLayer0 = cascadeMagnitudeDb(activeLayer0, freqs, sampleRate);
  const respLayerA = computeLayerAResponse(layerA, freqs, sampleRate);
  const respLayerB = cascadeMagnitudeDb(activeLayerB, freqs, sampleRate);

  const respTonal = new Float64Array(n);
  const respFull = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const t = (respLayer0[i] ?? 0) + (respLayerA[i] ?? 0);
    respTonal[i] = t;
    respFull[i] = t + (respLayerB[i] ?? 0);
  }

  const consolidation =
    precomputedConsolidation ??
    consolidatePEQ({
      joint: input.joint,
      layer0Filters,
      layerA,
      layerBFilters,
      freqs,
      mode: consolidationMode,
      constraints,
      sampleRate,
    });
  const resp10Band = cascadeMagnitudeDb(consolidation.filters, freqs, sampleRate);

  const makePostPreamp = (
    filters: PEQFilter[],
    resp: Float64Array,
    hardwarePreamp?: number,
  ): {
    filters: PEQFilter[];
    preampDb: number;
    postPreampResp: Float64Array;
    midbandDb: number;
    maxPostPreampPeakDb: number;
  } => {
    const preampDb = hardwarePreamp ?? computeFilterChainAutoPreamp(
      filters,
      freqs,
      sampleRate,
      DEFAULT_PREAMP_MARGIN_DB,
      0.1,
      resp,
    );
    const postPreampResp = new Float64Array(n);
    let maxPeak = -Infinity;
    for (let i = 0; i < n; i++) {
      const val = (resp[i] ?? 0) + preampDb;
      postPreampResp[i] = val;
      if (val > maxPeak) maxPeak = val;
    }
    const maxPostPreampPeakDb = Number.isFinite(maxPeak) ? maxPeak : preampDb;
    const midbandDb = computeKWeightedLoudnessDb(freqs, postPreampResp, spectrumWeights);
    return { filters, preampDb, postPreampResp, midbandDb, maxPostPreampPeakDb };
  };

  const rawBranch = makePostPreamp([], new Float64Array(n));
  const ief2025Branch = makePostPreamp(activeLayer0, respLayer0);
  const layerBBypassBranch = makePostPreamp([...activeLayer0, ...activeLayerA], respTonal);
  const fullBranch = makePostPreamp([...activeLayer0, ...activeLayerA, ...activeLayerB], respFull);
  const preview10Branch = makePostPreamp(consolidation.filters, resp10Band, consolidation.preampDb);

  // Align audition modes to the lowest post-preamp midband floor so A/B matching
  // NEVER amplifies any branch above its Auto-Preamp headroom ceiling (abMatchDb <= 0).
  // Exclude `preview10Branch` when `preview10Band` is inactive so deferred/cached
  // consolidation never drags down the loudness floor of live branches.
  const floorCandidates = preview10Band
    ? [rawBranch, ief2025Branch, layerBBypassBranch, fullBranch, preview10Branch]
    : [rawBranch, ief2025Branch, layerBBypassBranch, fullBranch];
  const refFloorBranch = floorCandidates.reduce((lowest, cand) =>
    cand.midbandDb < lowest.midbandDb ? cand : lowest,
  );

  const finalize = (
    key: ActiveBranchKey,
    b: ReturnType<typeof makePostPreamp>,
  ): RoutingBranchConfig => {
    let abMatchDb = 0;
    if (tuningContext === 'compareAB') {
      if (loudnessMatchMode === 'auto') {
        const rawMatch = computeABMatchGainDb(
          freqs,
          refFloorBranch.postPreampResp,
          b.postPreampResp,
          spectrumWeights,
        );
        // Clamp to [-18, 0] to preserve headroom safety while matching within +-0.5 dB
        abMatchDb = clamp(rawMatch, -18, 0);
      } else if (loudnessMatchMode === 'manual') {
        const isReference = key === 'raw' || key === 'ief2025Base';
        // Positive manualMatchDb makes tuned relatively louder by trimming reference down;
        // negative manualMatchDb trims tuned down — BOTH branches stay <= 0 dB (zero clipping).
        if (clampedManualDb > 0 && isReference) {
          abMatchDb = -clampedManualDb;
        } else if (clampedManualDb < 0 && !isReference) {
          abMatchDb = clampedManualDb;
        }
      }
      // loudnessMatchMode === 'off' leaves abMatchDb = 0
    }
    // tuningContext === 'liveLaras' intentionally leaves abMatchDb = 0 so moving Bass/Treble
    // sliders never shifts vocal loudness unexpectedly.
    const cleanMatch = Object.is(abMatchDb, -0) ? 0 : abMatchDb;
    return {
      filters: b.filters,
      preampDb: b.preampDb,
      abMatchDb: cleanMatch,
      midbandLoudnessDb: b.midbandDb + cleanMatch,
      maxPostPreampPeakDb: b.maxPostPreampPeakDb + cleanMatch,
    };
  };

  const branches: Record<ActiveBranchKey, RoutingBranchConfig> = {
    raw: finalize('raw', rawBranch),
    ief2025Base: finalize('ief2025Base', ief2025Branch),
    fullEngine: finalize('fullEngine', fullBranch),
    layerBBypass: finalize('layerBBypass', layerBBypassBranch),
    preview10Band: finalize('preview10Band', preview10Branch),
  };

  let activeBranch: ActiveBranchKey;
  if (auditionMode === 'raw') {
    activeBranch = 'raw';
  } else if (auditionMode === 'ief2025Base') {
    activeBranch = 'ief2025Base';
  } else if (layerBBypassed) {
    activeBranch = 'layerBBypass';
  } else if (preview10Band) {
    activeBranch = 'preview10Band';
  } else {
    activeBranch = 'fullEngine';
  }

  const candidateKeys: ActiveBranchKey[] = preview10Band
    ? ['raw', 'ief2025Base', 'layerBBypass', 'fullEngine', 'preview10Band']
    : ['raw', 'ief2025Base', 'layerBBypass', 'fullEngine'];
  const maxCandidatePeakDb = candidateKeys.reduce(
    (maxVal, key) => Math.max(maxVal, branches[key].maxPostPreampPeakDb),
    -Infinity,
  );

  return {
    sampleRate,
    auditionMode,
    layerBBypassed,
    preview10Band,
    consolidationMode,
    consolidation,
    activeBranch,
    tuningContext,
    loudnessMatchMode,
    refFloorMidbandDb: refFloorBranch.midbandDb,
    maxCandidatePeakDb: Number.isFinite(maxCandidatePeakDb) ? maxCandidatePeakDb : 0,
    branches,
    active: branches[activeBranch],
  };
}
