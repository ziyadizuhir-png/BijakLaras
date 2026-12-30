/**
 * Pure TypeScript export filename sanitizers, My Sound TSV target exporter,
 * and mode-accurate Wavelet response computation.
 * Zero React, DOM, window, or Web Audio dependencies.
 * NEVER uses `listeningTrimDb` or Master Volume.
 */

import type {
  ConsolidationMode,
  LayerAState,
  LayerBFilter,
  MySoundResult,
  PEQFilter,
  RigType,
} from '../types/index.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { computeLayerAResponse } from './layerA.ts';
import { APP_VERSION_LABEL } from '../version.ts';

export interface MySoundExportMeta {
  targetName?: string;
  targetChecksum?: string | null;
  exportedAt: number;
}

export interface WaveletModeResponseInput {
  layer0Filters: readonly PEQFilter[];
  layerA: LayerAState;
  layerBFilters: readonly LayerBFilter[];
  freqs: Float64Array;
  mode: ConsolidationMode;
  sampleRate?: number;
}

const MODE_FILENAME_SLUG: Record<ConsolidationMode, string> = {
  full: 'penuh',
  tasteOnly: 'laras',
  sweepOnly: 'peak-dip',
};

/**
 * Sanitizes an arbitrary IEM or rig name into a lowercase, filesystem-safe ASCII slug.
 * Falls back to `'iem'` when empty after sanitization.
 */
export function sanitizeExportFilename(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');

  return slug.length > 0 ? slug : 'iem';
}

export function buildPeqFilename(iemName: string, mode: ConsolidationMode): string {
  const base = sanitizeExportFilename(iemName);
  return `${base}-${MODE_FILENAME_SLUG[mode]}-peq.txt`;
}

export function buildWaveletFilename(iemName: string, mode: ConsolidationMode): string {
  const base = sanitizeExportFilename(iemName);
  return `${base}-${MODE_FILENAME_SLUG[mode]}-wavelet.txt`;
}

export function buildPowerampFilename(iemName: string, mode: ConsolidationMode): string {
  const base = sanitizeExportFilename(iemName);
  return `${base}-${MODE_FILENAME_SLUG[mode]}-poweramp.json`;
}

export function buildMySoundTargetFilename(rigType: RigType): string {
  return `bijak-laras-mysound-${sanitizeExportFilename(rigType)}.txt`;
}

/**
 * Formats a `MySoundResult` into a standard 2-column TSV target file (`Freq\tSPL`)
 * on the 48-PPO grid (1,000 Hz = 0.0 dB), parseable directly by `parseFRText` / `parseCustomDFTarget`.
 */
export function buildMySoundTargetTxt(
  result: MySoundResult,
  meta: MySoundExportMeta,
): string {
  const isoDate = new Date(meta.exportedAt).toISOString().slice(0, 10);
  const lines: string[] = [
    `# Bijak Laras ${APP_VERSION_LABEL} — Sasaran My Sound (48 PPO, 1000 Hz = 0.0 dB)`,
    `# Rig: ${result.rigType}`,
    `# IEM Sah: ${result.iemCount} (N_eff: ${result.effectiveSampleSize.toFixed(1)})`,
    `# Tarikh Eksport: ${isoDate}`,
  ];

  if (meta.targetName) {
    lines.push(`# Sasaran Asas: ${meta.targetName}`);
  }
  if (meta.targetChecksum) {
    lines.push(`# Checksum Asas: ${meta.targetChecksum}`);
  }

  lines.push('Freq\tSPL');

  const n = Math.min(result.freqs.length, result.mySound.length);
  for (let i = 0; i < n; i++) {
    const f = result.freqs[i] ?? 20;
    const rawSpl = result.mySound[i] ?? 0;
    const spl = Math.abs(rawSpl) < 1e-9 ? 0 : rawSpl;
    lines.push(`${f.toFixed(2)}\t${spl.toFixed(4)}`);
  }

  return lines.join('\n');
}

/**
 * Computes the exact pre-consolidation EQ magnitude response (dB) for Wavelet 127-band export
 * matching the user's selected mode without unnecessary 10-band compression loss:
 *  - `'full'`      : H_Layer0(f) + H_LayerA(f) + H_LayerB_active(f)
 *  - `'tasteOnly'` : H_Layer0(f) + H_LayerA(f)
 *  - `'sweepOnly'` : H_LayerB_active(f)
 */
export function computeModeResponseForWavelet(input: WaveletModeResponseInput): Float64Array {
  const {
    layer0Filters,
    layerA,
    layerBFilters,
    freqs,
    mode,
    sampleRate = DEFAULT_SAMPLE_RATE,
  } = input;

  const n = freqs.length;
  const out = new Float64Array(n);

  if (mode === 'full' || mode === 'tasteOnly') {
    const resp0 = cascadeMagnitudeDb(layer0Filters, freqs, sampleRate);
    const respA = computeLayerAResponse(layerA, freqs, sampleRate);
    for (let i = 0; i < n; i++) {
      out[i] = (out[i] ?? 0) + (resp0[i] ?? 0) + (respA[i] ?? 0);
    }
  }

  if (mode === 'full' || mode === 'sweepOnly') {
    const activeB = layerBFilters.filter((f) => f.enabled).slice(0, 10);
    const respB = cascadeMagnitudeDb(activeB, freqs, sampleRate);
    for (let i = 0; i < n; i++) {
      out[i] = (out[i] ?? 0) + (respB[i] ?? 0);
    }
  }

  return out;
}
