/**
 * Export formatters for AutoEq Parametric EQ (.txt) and Wavelet 127-band GraphicEQ (.txt).
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 */

import type { ConsolidationResult } from '../types/index.ts';
import { interpolateLogLinear, roundTo1Decimal } from './grid.ts';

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
