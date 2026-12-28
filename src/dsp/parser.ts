/**
 * Frequency Response (.txt / .csv) parser for Squiglink, REW, and AutoEq formats.
 * Pure TypeScript — zero DOM, React, or Web Audio dependencies.
 */

import type { FRCurve, RigType } from '../types/index.ts';
import {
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
