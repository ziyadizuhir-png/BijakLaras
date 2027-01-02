import { describe, expect, it } from 'vitest';
import type { LayerBFilter, PEQFilter } from '../../types/index.ts';
import { biquadCoeffs, cascadeMagnitudeDb, computeFilterChainAutoPreamp } from '../biquad.ts';
import { auditSerialized } from '../exportAudit.ts';
import { createLogGrid } from '../grid.ts';
import { detectLayerBOverlap, peakAudit, validateLayerBFilterBounds } from '../layerB.ts';
import { referenceDb } from '../reference.ts';

type PairDef = {
  id: 'stack' | 'cancel' | 'adjacent' | 'broadStack' | 'narrowStack' | 'deepDip' | 'mixed';
  first: [fc: number, gain: number, q: number];
  second: [fc: number, gain: number, q: number];
};

const CASCADE_PAIRS: PairDef[] = [
  { id: 'stack', first: [1000, 3, 3], second: [1000, 3, 3] },
  { id: 'cancel', first: [1000, 3, 3], second: [1000, -3, 3] },
  { id: 'adjacent', first: [6000, -4, 10], second: [6500, -4, 10] },
  { id: 'broadStack', first: [3000, 4, 2], second: [3500, 4, 2] },
  { id: 'narrowStack', first: [12000, 4, 5], second: [12200, 3, 5] },
  { id: 'deepDip', first: [6000, -18, 5], second: [6000, 2, 5] },
  { id: 'mixed', first: [6000, -4, 10], second: [6200, 2, 4] },
];

const SAMPLE_RATES = [44100, 48000, 88200, 96000] as const;

function toPeq(id: string, [fc, gain, q]: [number, number, number]): PEQFilter {
  return { id, type: 'PK', enabled: true, fc, gain, q };
}

function toLayerB(id: string, [fc, gain, q]: [number, number, number]): LayerBFilter {
  return {
    id,
    type: 'PK',
    enabled: true,
    kind: gain >= 0 ? 'dip' : 'peak',
    fc,
    gain,
    q,
  };
}

function assertSchurCohnStable(filter: PEQFilter, rate: number): void {
  const c = biquadCoeffs(filter, rate);
  for (const v of [c.b0, c.b1, c.b2, c.a0, c.a1, c.a2]) {
    expect(Number.isFinite(v)).toBe(true);
  }
  expect(Math.abs(c.a2)).toBeLessThan(1);
  expect(1 + c.a1 + c.a2).toBeGreaterThan(0);
  expect(1 - c.a1 + c.a2).toBeGreaterThan(0);
}

describe('Batch 10.1 — 28 automated cascade controls', () => {
  const cases = SAMPLE_RATES.flatMap((sampleRate) =>
    CASCADE_PAIRS.map((pair) => ({ sampleRate, pair })),
  );

  it('contains exactly 28 cascade controls (4 sample rates × 7 pairs)', () => {
    expect(cases).toHaveLength(28);
  });

  it.each(cases)(
    'validates $pair.id at $sampleRate Hz against independent reference, stability, preamp and exports',
    ({ sampleRate, pair }) => {
      const a = toPeq('band-1', pair.first);
      const b = toPeq('band-2', pair.second);
      const filters = [a, b];

      for (const f of filters) {
        assertSchurCohnStable(f, sampleRate);
      }

      const defaultGrid = createLogGrid();
      const maxEvalHz = Math.min(20000, sampleRate * 0.4999);
      const grid = Float64Array.from(
        new Set([
          ...createLogGrid(20, maxEvalHz, 768),
          a.fc,
          b.fc,
        ]),
      ).sort();

      const refResp = referenceDb(filters, grid, sampleRate);
      const prodResp = cascadeMagnitudeDb(filters, grid, sampleRate);
      let maxRefDelta = 0;
      let rawPeakDb = -Infinity;
      for (let i = 0; i < grid.length; i++) {
        expect(Number.isFinite(refResp[i]!)).toBe(true);
        expect(Number.isFinite(prodResp[i]!)).toBe(true);
        const diff = Math.abs(prodResp[i]! - refResp[i]!);
        if (diff > maxRefDelta) maxRefDelta = diff;
        if (refResp[i]! > rawPeakDb) rawPeakDb = refResp[i]!;
      }
      expect(maxRefDelta).toBeLessThan(1e-9);

      const preampDb = computeFilterChainAutoPreamp(filters, defaultGrid, sampleRate, 0.5, 0.1);
      if (rawPeakDb > 1e-9) {
        expect(preampDb).toBeLessThanOrEqual(-rawPeakDb - 0.5 + 1e-6);
        expect(rawPeakDb + preampDb).toBeLessThanOrEqual(-0.49);
      } else {
        // 1-ULP IEEE-754 Nyquist noise (~1e-15 dB) can conservatively trigger -marginDb (-0.5 dB)
        expect(preampDb).toBeLessThanOrEqual(0);
        expect(preampDb).toBeGreaterThanOrEqual(-0.5 - 1e-9);
        expect(rawPeakDb + preampDb).toBeLessThanOrEqual(1e-9);
      }

      const serialized = auditSerialized({ filters, preampDb }, grid, refResp, preampDb, sampleRate);
      expect(serialized.txt.error.max).toBeLessThan(1e-4);
      expect(serialized.poweramp.error.max).toBeLessThan(1e-4);

      const lbA = toLayerB('lb-1', pair.first);
      const lbB = toLayerB('lb-2', pair.second);
      const overlap = detectLayerBOverlap({
        existingFilters: [lbA],
        candidateKind: lbB.kind,
        candidateFc: lbB.fc,
        candidateGain: lbB.gain,
        candidateQ: lbB.q,
        sampleRate,
      });

      const centreA = referenceDb(filters, Float64Array.of(a.fc), sampleRate)[0]!;
      const centreB = referenceDb(filters, Float64Array.of(b.fc), sampleRate)[0]!;

      switch (pair.id) {
        case 'stack': {
          // Largest single boost alone (+3 dB) would leave +3 dB; combined centre is +6 dB
          expect(centreA).toBeCloseTo(6, 2);
          expect(preampDb).toBeLessThanOrEqual(-6.5);
          expect(overlap.hasOverlap).toBe(true);
          expect(overlap.shouldWarn).toBe(true);
          break;
        }
        case 'cancel': {
          expect(Math.abs(centreA)).toBeLessThan(1e-6);
          expect(preampDb).toBeLessThanOrEqual(0);
          expect(preampDb).toBeGreaterThanOrEqual(-0.5 - 1e-9);
          expect(overlap.hasCancellation).toBe(true);
          expect(overlap.shouldWarn).toBe(true);
          break;
        }
        case 'adjacent': {
          // Check both centres and incremental response of second band
          const auditB = peakAudit(b, filters, sampleRate)!;
          expect(auditB).not.toBeNull();
          expect(auditB.center).toBeCloseTo(-4, 5);
          expect(auditB.total).toBeLessThan(-4);
          expect(centreA).toBeLessThan(-4);
          expect(centreB).toBeLessThan(-4);
          break;
        }
        case 'broadStack': {
          const betweenPeak = Math.max(
            ...Array.from(grid).flatMap((hz, i) => (hz >= 3000 && hz <= 3500 ? [refResp[i]!] : [])),
          );
          expect(betweenPeak).toBeGreaterThan(4.0);
          expect(betweenPeak + preampDb).toBeLessThanOrEqual(-0.49);
          expect(overlap.hasOverlap).toBe(true);
          break;
        }
        case 'narrowStack': {
          const betweenPeak = Math.max(
            ...Array.from(grid).flatMap((hz, i) => (hz >= 12000 && hz <= 12200 ? [refResp[i]!] : [])),
          );
          expect(betweenPeak).toBeGreaterThan(4.0);
          expect(betweenPeak + preampDb).toBeLessThanOrEqual(-0.49);
          expect(overlap.hasOverlap).toBe(true);
          break;
        }
        case 'deepDip': {
          // Centre remains -16 dB; -18 dB defect input is rejected by manual Layer B bounds
          expect(centreA).toBeCloseTo(-16, 2);
          expect(preampDb).toBeLessThanOrEqual(0);
          expect(preampDb).toBeGreaterThanOrEqual(-0.5 - 1e-9);
          expect(() => validateLayerBFilterBounds(lbA, 'deepDip')).toThrow();
          break;
        }
        case 'mixed': {
          // Partial opposition is NOT flagged as duplicate same-direction overlap
          expect(overlap.hasOverlap).toBe(false);
          expect(overlap.hasCancellation).toBe(true);
          expect(centreA).toBeGreaterThan(-4);
          expect(centreB).toBeLessThan(2);
          break;
        }
      }
    },
  );
});
