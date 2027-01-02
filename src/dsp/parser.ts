/**
 * Frequency Response (.txt / .csv) parser for Squiglink, REW, and AutoEq formats.
 * Pure TypeScript — zero DOM, React, or Web Audio dependencies.
 */

import type { FRCurve, RigType } from '../types/index.ts';
import {
  computeBandMedian,
  createLogGrid,
  DEFAULT_MAX_HZ,
  DEFAULT_MIN_HZ,
  DEFAULT_PPO,
  DEFAULT_REF_HZ,
  interpolateLogLinear,
  normalizeAtFrequency,
} from './grid.ts';

export interface ParseFROptions {
  rigType?: RigType;
  sourceName?: string;
}

const MIN_VALID_POINTS = 20;
const MIN_REQUIRED_LOW_HZ = 100;
const MIN_REQUIRED_HIGH_HZ = 8000;

const INVALID_NUMERIC_TOKENS = new Set(['nan', 'infinity', '+infinity', '-infinity', 'inf', '+inf', '-inf']);

function isHeaderLine(firstToken: string, secondToken: string): boolean {
  const t0 = firstToken.toLowerCase();
  const t1 = secondToken.toLowerCase();
  if (INVALID_NUMERIC_TOKENS.has(t0) || INVALID_NUMERIC_TOKENS.has(t1)) {
    return false;
  }
  // Header lines start with alphabetic characters or quotes around column titles
  return /^[a-z"']/i.test(firstToken);
}

/** A decimal comma is a comma with a digit on both sides ("63,2"). A comma followed by a space ("63, 80.5") is not. */
const DECIMAL_COMMA = /\d,\d/;

type DecimalCommaIssue =
  | { value: string; separator: string }
  | { value: string; ambiguous: true };

/** Distinguish whitespace columns from padding around CSV delimiters. */
function findDecimalComma(trimmed: string): DecimalCommaIssue | null {
  if (!DECIMAL_COMMA.test(trimmed)) return null;
  const fields = trimmed.split(',').map(field => field.trim());
  const compact = fields.join(',');
  const value = /[+-]?\d+,\d+/.exec(compact)?.[0] ?? '';

  if (trimmed.includes(';')) {
    return { value, separator: ';' };
  }
  if (compact.includes('\t')) {
    return { value, separator: 'tab' };
  }
  if (/\s/.test(compact)) {
    return { value, separator: 'ruang kosong' };
  }

  // Four integer fields could be two decimal-comma values. Explicit dot
  // decimals in both required fields indicate ordinary multi-column CSV.
  const explicitDecimals = fields[0]?.includes('.') && fields[1]?.includes('.');
  if (!explicitDecimals && fields.length >= 4 && fields.length % 2 === 0 &&
      fields.every(t => Number.isFinite(Number(t)))) {
    return { value, ambiguous: true };
  }

  return null;
}

function decimalCommaError(lineNumber: number, issue: DecimalCommaIssue): Error {
  if ('ambiguous' in issue) {
    return new Error(
      `Baris ${lineNumber}: pemisah lajur tidak dapat ditentukan kerana fail menggunakan koma ` +
        `sebagai pemisah lajur dan juga sebagai pemisah perpuluhan ("${issue.value}"). ` +
        'Gunakan titik perpuluhan dan satu pemisah lajur yang konsisten, contoh: 63.2,80.5 atau 63.2;80.5.',
    );
  }
  const delimiter = issue.separator === 'tab' ? '\t' : issue.separator === ';' ? ';' : ' ';
  return new Error(
    `Baris ${lineNumber}: nilai "${issue.value}" menggunakan koma sebagai pemisah perpuluhan, ` +
      `tetapi fail ini menggunakan ${issue.separator} sebagai pemisah lajur, ` +
      'jadi nilai itu akan dibaca sebagai dua lajur yang berbeza. ' +
      `Gunakan titik perpuluhan, contoh: 63.2${delimiter}80.5.`,
  );
}

/**
 * Parses Squiglink .txt, REW .txt, or AutoEq .csv text into a normalized 48-PPO FRCurve
 * aligned to 1,000 Hz = 0 dB.
 */
export function parseFRText(rawText: string, options: ParseFROptions = {}): FRCurve {
  if (!rawText || rawText.trim().length === 0) {
    throw new Error('Fail data FR kosong. Sila muat naik fail .txt atau .csv yang sah.');
  }

  // Strip UTF-8 BOM if present
  const cleaned = rawText.replace(/^\uFEFF/, '');
  const lines = cleaned.split(/\r?\n/);

  const rawPoints: Array<{ freq: number; spl: number }> = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const trimmed = (lines[lineIdx] ?? '').trim();
    if (trimmed.length === 0) {
      continue;
    }

    // Skip REW / Squiglink comment lines
    if (trimmed.startsWith('*') || trimmed.startsWith('#') || trimmed.startsWith('//')) {
      continue;
    }

    // Split on tabs, spaces, commas, or semicolons
    const tokens = trimmed.split(/[\s,;]+/).filter((t) => t.length > 0);
    if (tokens.length < 2) {
      // Single-word metadata/header text line
      if (/^[a-z]/i.test(tokens[0] ?? '')) {
        continue;
      }
      throw new Error(
        `Baris ${lineIdx + 1} tidak lengkap: memerlukan sekurang-kurangnya lajur frekuensi dan SPL.`,
      );
    }

    const tok0 = tokens[0] ?? '';
    const tok1 = tokens[1] ?? '';

    if (INVALID_NUMERIC_TOKENS.has(tok0.toLowerCase()) || INVALID_NUMERIC_TOKENS.has(tok1.toLowerCase())) {
      throw new Error(
        `Data FR mengandungi nilai tidak sah (NaN atau Infinity) pada baris ${lineIdx + 1}.`,
      );
    }

    if (isHeaderLine(tok0, tok1)) {
      continue;
    }

    // The token split collapses empty CSV fields; never let phase replace SPL.
    if (/^[,;]|^[^\s,;]+\s*[,;]\s*[,;]/.test(trimmed)) {
      throw new Error(`Baris ${lineIdx + 1} tidak lengkap: lajur frekuensi atau SPL kosong.`);
    }

    const decimalComma = findDecimalComma(trimmed);
    if (decimalComma !== null) {
      throw decimalCommaError(lineIdx + 1, decimalComma);
    }

    const freq = Number(tok0);
    const spl = Number(tok1);

    if (!Number.isFinite(freq) || !Number.isFinite(spl)) {
      throw new Error(
        `Nilai nombor tidak sah ditemui pada baris ${lineIdx + 1} ("${tok0}", "${tok1}").`,
      );
    }

    if (freq <= 0) {
      throw new Error(
        `Nilai frekuensi mestilah melebihi 0 Hz (ditemui ${freq} Hz pada baris ${lineIdx + 1}).`,
      );
    }

    // Ignore any 3rd (phase) or subsequent columns automatically
    rawPoints.push({ freq, spl });
  }

  if (rawPoints.length < MIN_VALID_POINTS) {
    throw new Error(
      `Data FR memerlukan sekurang-kurangnya ${MIN_VALID_POINTS} titik frekuensi yang sah (hanya ditemui ${rawPoints.length}).`,
    );
  }

  // Sort ascending by frequency
  rawPoints.sort((a, b) => a.freq - b.freq);

  // Deduplicate identical frequencies by averaging their SPL values
  const dedupFreqs: number[] = [];
  const dedupSpl: number[] = [];
  const freqEps = 1e-9;

  let i = 0;
  while (i < rawPoints.length) {
    const startPt = rawPoints[i]!;
    let sumSpl = startPt.spl;
    let count = 1;
    let j = i + 1;
    while (j < rawPoints.length) {
      const nextPt = rawPoints[j]!;
      if (Math.abs(nextPt.freq - startPt.freq) <= freqEps) {
        sumSpl += nextPt.spl;
        count++;
        j++;
      } else {
        break;
      }
    }
    dedupFreqs.push(startPt.freq);
    dedupSpl.push(sumSpl / count);
    i = j;
  }

  if (dedupFreqs.length < MIN_VALID_POINTS) {
    throw new Error(
      `Data FR memerlukan sekurang-kurangnya ${MIN_VALID_POINTS} titik frekuensi unik yang sah (hanya ditemui ${dedupFreqs.length}).`,
    );
  }

  const minMeasuredHz = dedupFreqs[0] ?? Infinity;
  const maxMeasuredHz = dedupFreqs[dedupFreqs.length - 1] ?? 0;

  if (minMeasuredHz > MIN_REQUIRED_LOW_HZ || maxMeasuredHz < MIN_REQUIRED_HIGH_HZ) {
    throw new Error(
      `Julat frekuensi data FR (${Math.round(minMeasuredHz)} Hz–${Math.round(maxMeasuredHz)} Hz) terlalu sempit; mesti meliputi sekurang-kurangnya ${MIN_REQUIRED_LOW_HZ} Hz hingga ${MIN_REQUIRED_HIGH_HZ} Hz.`,
    );
  }

  const extrapolatedLow = minMeasuredHz > 20.5;
  const extrapolatedHigh = maxMeasuredHz < 19900;

  const grid = createLogGrid(DEFAULT_MIN_HZ, DEFAULT_MAX_HZ, DEFAULT_PPO);
  const { spl: interpSpl } = interpolateLogLinear(
    dedupFreqs,
    dedupSpl,
    grid,
  );
  const normalizedSpl = normalizeAtFrequency(grid, interpSpl, DEFAULT_REF_HZ);

  if (!normalizedSpl.every(Number.isFinite)) {
    throw new Error('Nilai SPL di luar julat selepas pemprosesan data FR.');
  }

  const curve: FRCurve = {
    freqs: grid,
    spl: normalizedSpl,
    ppo: 48,
    normalizedAtHz: 1000,
    extrapolatedLow,
    extrapolatedHigh,
    minMeasuredHz,
    maxMeasuredHz,
  };

  if (options.rigType !== undefined) {
    curve.rigType = options.rigType;
  }
  if (options.sourceName !== undefined) {
    curve.sourceName = options.sourceName;
  }

  return curve;
}

export const LR_IMBALANCE_WARNING_DB = 2.5;
export const LR_IMBALANCE_MIN_HZ = 50;
export const LR_IMBALANCE_MAX_HZ = 4000;
export const LR_ALIGN_MIN_HZ = 300;
export const LR_ALIGN_MAX_HZ = 3000;

export interface AverageLRResult {
  curve: FRCurve;
  /** Midband (300–3,000 Hz) level offset removed from Right relative to Left before averaging (dB). */
  midbandOffsetDb: number;
  /** Maximum absolute L/R difference across 50 Hz – 4,000 Hz after midband alignment (dB). */
  maxImbalanceDb: number;
  /** Frequency (Hz) where maximum L/R channel imbalance occurred. */
  imbalanceFreqHz: number;
  /** True when maxImbalanceDb > 2.5 dB below 4 kHz (possible clogged nozzle filter / driver mismatch). */
  hasImbalanceWarning: boolean;
}

/**
 * Averages Left and Right IEM FR measurements in the dB domain after 300–3,000 Hz midband
 * level alignment, and flags physical channel imbalance (> 2.5 dB between 50 Hz and 4 kHz).
 */
export function averageLeftRightFR(
  left: FRCurve,
  right: FRCurve,
  sourceName?: string,
): AverageLRResult {
  if (left.rigType !== right.rigType) throw new Error('Rig L/R tidak sepadan.');
  const freqs = new Float64Array(left.freqs);
  const n = freqs.length;
  const leftSpl = left.spl;
  const rightSpl =
    right.freqs.length === n &&
    right.freqs.every((f, i) => Math.abs(f - freqs[i]!) < 1e-6)
      ? right.spl
      : interpolateLogLinear(right.freqs, right.spl, freqs).spl;

  const minMeasuredHz = Math.max(left.minMeasuredHz ?? 20, right.minMeasuredHz ?? 20);
  const maxMeasuredHz = Math.min(left.maxMeasuredHz ?? 20000, right.maxMeasuredHz ?? 20000);
  if (minMeasuredHz >= maxMeasuredHz) throw new Error('Tiada julat pengukuran L/R bersama.');

  const rawDiff = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    rawDiff[i] = (rightSpl[i] ?? 0) - (leftSpl[i] ?? 0);
  }

  const alignMin = Math.max(minMeasuredHz, LR_ALIGN_MIN_HZ);
  const alignMax = Math.min(maxMeasuredHz, LR_ALIGN_MAX_HZ);
  const midbandOffsetDb =
    alignMax > alignMin ? computeBandMedian(freqs, rawDiff, alignMin, alignMax) : 0;

  const avgRaw = new Float64Array(n);
  let maxImbalanceDb = 0;
  let imbalanceFreqHz = 1000;
  const checkMin = Math.max(minMeasuredHz, LR_IMBALANCE_MIN_HZ);
  const checkMax = Math.min(maxMeasuredHz, LR_IMBALANCE_MAX_HZ);

  for (let i = 0; i < n; i++) {
    const lVal = leftSpl[i] ?? 0;
    const rAligned = (rightSpl[i] ?? 0) - midbandOffsetDb;
    avgRaw[i] = 0.5 * (lVal + rAligned);

    const f = freqs[i] ?? 0;
    if (f >= checkMin - 1e-6 && f <= checkMax + 1e-6) {
      const diffAbs = Math.abs(lVal - rAligned);
      if (diffAbs > maxImbalanceDb) {
        maxImbalanceDb = diffAbs;
        imbalanceFreqHz = f;
      }
    }
  }

  const normalizedSpl = normalizeAtFrequency(freqs, avgRaw, DEFAULT_REF_HZ);

  const curve: FRCurve = {
    freqs,
    spl: normalizedSpl,
    ppo: left.ppo,
    lr: {differenceDb: rawDiff.map(v => Math.abs(v - midbandOffsetDb)), weighting: false},
    normalizedAtHz: 1000,
    extrapolatedLow: left.extrapolatedLow || right.extrapolatedLow,
    extrapolatedHigh: left.extrapolatedHigh || right.extrapolatedHigh,
    minMeasuredHz,
    maxMeasuredHz,
    ...(left.rigType !== undefined ? { rigType: left.rigType } : {}),
    ...(sourceName !== undefined
      ? { sourceName }
      : left.sourceName
        ? { sourceName: `${left.sourceName} (L+R)` }
        : {}),
  };

  return {
    curve,
    midbandOffsetDb,
    maxImbalanceDb,
    imbalanceFreqHz,
    hasImbalanceWarning: maxImbalanceDb > LR_IMBALANCE_WARNING_DB,
  };
}
