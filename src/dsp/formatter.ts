/**
 * Export formatters for AutoEq Parametric EQ (.txt) and Wavelet 127-band GraphicEQ (.txt).
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 */

import type { ConsolidationResult } from '../types/index.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { computeAutoPreamp, floorToStep, interpolateLogLinear, roundTo1Decimal } from './grid.ts';

/**
 * Standard 127-band Wavelet / AutoEq GraphicEQ frequency grid (20 Hz to 19,871 Hz).
 */
export const WAVELET_127_FREQS: readonly number[] = [
  20, 21, 22, 23, 24, 26, 27, 29, 30, 32,
  34, 36, 38, 40, 43, 45, 48, 50, 53, 56,
  59, 63, 66, 70, 74, 78, 83, 87, 92, 97,
  103, 109, 115, 121, 128, 136, 143, 151, 160, 169,
  178, 188, 199, 210, 222, 235, 248, 262, 277, 292,
  309, 326, 345, 364, 385, 406, 429, 453, 479, 506,
  534, 565, 596, 630, 665, 703, 743, 784, 829, 875,
  924, 977, 1032, 1090, 1151, 1216, 1284, 1357, 1433, 1514,
  1599, 1689, 1784, 1885, 1991, 2103, 2221, 2347, 2479, 2618,
  2766, 2921, 3086, 3260, 3443, 3637, 3842, 4058, 4287, 4528,
  4783, 5052, 5337, 5637, 5955, 6290, 6644, 7018, 7414, 7831,
  8272, 8738, 9230, 9749, 10298, 10878, 11490, 12137, 12821, 13543,
  14305, 15110, 15961, 16860, 17809, 18812, 19871,
] as const;

const WAVELET_127_GRID = Float64Array.from(WAVELET_127_FREQS);

function formatFixed1(value: number): string {
  const clean = roundTo1Decimal(value);
  return clean.toFixed(1);
}

/**
 * Formats a ConsolidationResult into standard Equalizer APO / AutoEq PEQ `.txt` syntax.
 * If `filters.length === 0`, returns only `Preamp: 0.0 dB` with no empty filter lines.
 */
export function formatAutoEqPEQ(
  result: Pick<ConsolidationResult, 'preampDb' | 'filters'>,
): string {
  if (result.filters.length === 0) {
    return 'Preamp: 0.0 dB';
  }

  const lines: string[] = [`Preamp: ${formatFixed1(result.preampDb)} dB`];

  for (let i = 0; i < result.filters.length; i++) {
    const f = result.filters[i]!;
    const state = f.enabled ? 'ON' : 'OFF';
    const fc = Math.round(f.fc);
    const gain = formatFixed1(f.gain);
    const q = f.q.toFixed(2);
    lines.push(`Filter ${i + 1}: ${state} ${f.type} Fc ${fc} Hz Gain ${gain} dB Q ${q}`);
  }

  return lines.join('\n');
}

/**
 * Formats an EQ frequency response onto the standard 127-band Wavelet GraphicEQ `.txt` format,
 * shifting values down if needed so the maximum peak is strictly <= 0.0 dB.
 */
export function formatWaveletGraphicEQ(
  freqs: Float64Array,
  responseDb: Float64Array,
): string {
  const { spl } = interpolateLogLinear(freqs, responseDb, WAVELET_127_GRID);

  let maxVal = -Infinity;
  for (let i = 0; i < spl.length; i++) {
    const v = spl[i] ?? -Infinity;
    if (v > maxVal) maxVal = v;
  }

  const shift = Number.isFinite(maxVal) && maxVal > 0 ? maxVal : 0;

  const pairs: string[] = [];
  for (let i = 0; i < WAVELET_127_FREQS.length; i++) {
    const f = WAVELET_127_FREQS[i]!;
    const shifted = (spl[i] ?? 0) - shift;
    const rounded = Math.min(roundTo1Decimal(shifted), 0);
    pairs.push(`${f} ${formatFixed1(rounded)}`);
  }

  return `GraphicEQ: ${pairs.join('; ')}`;
}

export interface HardwareQuantizationSpec {
  gainStepDb?: number;
  qStep?: number;
  freqStepHz?: number;
  preampStepDb?: number;
}

export interface QuantizedPEQResult {
  filters: ConsolidationResult['filters'];
  preampDb: number;
  quantizationRmseDb: number;
  quantizationMaxErrorDb: number;
}

function roundToStep(value: number, step: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(step) || step <= 0) return value;
  const r = Math.round(value / step) * step;
  const clean = Math.round(r * 1e6) / 1e6;
  return Object.is(clean, -0) || clean === 0 ? 0 : clean;
}

/**
 * Quantizes a consolidated PEQ filter bank to a hardware device's exact step resolution
 * (e.g. Qudelix 5K / Equalizer APO: 1 Hz, 0.1 dB gain, 0.01 Q), recomputes safe downward-floored
 * preamp from the quantized response, and reports post-quantization error vs the unquantized PEQ.
 */
export function quantizePEQForHardware(
  result: Pick<ConsolidationResult, 'preampDb' | 'filters'>,
  freqs: Float64Array,
  spec: HardwareQuantizationSpec = {},
  sampleRate: number = DEFAULT_SAMPLE_RATE,
): QuantizedPEQResult {
  const gainStep = spec.gainStepDb ?? 0.1;
  const qStep = spec.qStep ?? 0.01;
  const freqStep = spec.freqStepHz ?? 1;
  const preampStep = spec.preampStepDb ?? 0.1;

  const quantizedFilters = result.filters.map((f) => ({
    ...f,
    fc: Math.max(20, Math.min(20000, roundToStep(f.fc, freqStep))),
    gain: roundToStep(f.gain, gainStep),
    q: Math.max(0.1, roundToStep(f.q, qStep)),
  }));

  const origResp = cascadeMagnitudeDb(result.filters, freqs, sampleRate);
  const quantResp = cascadeMagnitudeDb(quantizedFilters, freqs, sampleRate);

  let sse = 0;
  let maxErr = 0;
  for (let i = 0; i < freqs.length; i++) {
    const diff = Math.abs((origResp[i] ?? 0) - (quantResp[i] ?? 0));
    sse += diff * diff;
    if (diff > maxErr) maxErr = diff;
  }

  const rawPreamp = computeAutoPreamp(quantResp, 0.5);
  const preampDb = rawPreamp < 0 ? floorToStep(rawPreamp, preampStep) : 0;

  return {
    filters: quantizedFilters,
    preampDb,
    quantizationRmseDb: freqs.length > 0 ? Math.sqrt(sse / freqs.length) : 0,
    quantizationMaxErrorDb: maxErr,
  };
}

/**
 * Formats a ConsolidationResult into Poweramp Equalizer Parametric JSON array format
 * (root array with neutral Bass/Treble tone slots + parametric bands:
 *  type 3 = Peaking, type 4 = Low Shelf, type 5 = High Shelf).
 */
export function formatPowerampEQJson(
  presetName: string,
  result: Pick<ConsolidationResult, 'preampDb' | 'filters'>,
): string {
  const cleanName = presetName.trim() || 'Bijak Laras PEQ';
  const activeFilters = result.filters.filter((f) => f.enabled && Math.abs(f.gain) >= 0.05);

  const bands: Array<{
    type: number;
    channels: number;
    frequency: number;
    q: number;
    gain: number;
    color: number;
  }> = [
    // Poweramp reserves slot 0 (Bass tone) and slot 1 (Treble tone); keep both neutral at 0 dB
    { type: 0, channels: 0, frequency: 90, q: 0.8, gain: 0, color: 0 },
    { type: 1, channels: 0, frequency: 10000, q: 0.6, gain: 0, color: 0 },
  ];

  for (const f of activeFilters) {
    const typeCode = f.type === 'LSC' ? 4 : f.type === 'HSC' ? 5 : 3;
    bands.push({
      type: typeCode,
      channels: 0,
      frequency: Math.round(f.fc),
      q: Number(f.q.toFixed(2)),
      gain: Number(roundTo1Decimal(f.gain).toFixed(1)),
      color: 0,
    });
  }

  const payload = [
    {
      name: cleanName,
      preamp: activeFilters.length === 0 ? 0 : Number(roundTo1Decimal(result.preampDb).toFixed(1)),
      parametric: true,
      bands,
    },
  ];

  return JSON.stringify(payload, null, 2);
}
