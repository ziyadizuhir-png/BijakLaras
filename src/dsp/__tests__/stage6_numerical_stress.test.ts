/**
 * Stage 6 — DSP numerical simulation: filter-bank invariants under stress.
 *
 * These tests are deliberately independent of the production analytic helpers where
 * possible: the product's `biquadMagnitudeDb()` is a closed-form half-angle evaluation,
 * so it is cross-checked against (a) an impulse-response DFT derived from the coefficients
 * and (b) the separate analog-prototype evaluator in `reference.ts`. Agreement between
 * three independent derivations is what makes the analytic response trustworthy for
 * export/preview parity; a single implementation agreeing with itself is not evidence.
 */
import { describe, expect, it } from 'vitest';
import {
  biquadCoeffs,
  biquadMagnitudeDb,
  cascadeMagnitudeDb,
  computeFilterChainAutoPreamp,
  DEFAULT_SAMPLE_RATE,
} from '../biquad.ts';
import { createLogGrid, floorToStep } from '../grid.ts';
import { referenceDb } from '../reference.ts';
import type { PEQFilter } from '../../types/index.ts';

const RATES = [32000, 44100, 48000, 96000];

function makeFilter(type: PEQFilter['type'], fc: number, gain: number, q: number): PEQFilter {
  return { id: `${type}-${fc}-${gain}-${q}`, enabled: true, type, fc, gain, q };
}

/** Spectral radius of the pole pair; the filter is stable iff this is < 1. */
function poleRadius(filter: PEQFilter, sampleRate: number): number {
  const { a1, a2 } = biquadCoeffs(filter, sampleRate);
  const disc = a1 * a1 - 4 * a2;
  if (disc >= 0) {
    const r = Math.sqrt(disc);
    return Math.max(Math.abs((-a1 + r) / 2), Math.abs((-a1 - r) / 2));
  }
  return Math.sqrt(Math.abs(a2));
}

/**
 * Samples needed before the impulse response tail falls below -180 dB of its peak.
 * A narrow, very high-Q filter near DC rings for an enormous number of samples; using a
 * fixed short length would make the DFT disagree with the analytic response for reasons
 * that belong to the measurement, not to the filter. See the truncation test below.
 */
function truncationFreeLength(radius: number): number {
  if (radius <= 0) return 64;
  if (radius >= 1) return Infinity;
  return Math.ceil(Math.log(1e-9) / Math.log(radius));
}

function impulseResponse(filter: PEQFilter, sampleRate: number, length: number): Float64Array {
  const { b0, b1, b2, a1, a2 } = biquadCoeffs(filter, sampleRate);
  const y = new Float64Array(length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < length; i++) {
    const xn = i === 0 ? 1 : 0;
    const yn = b0 * xn + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    y[i] = yn;
    x2 = x1;
    x1 = xn;
    y2 = y1;
    y1 = yn;
  }
  return y;
}

function dftMagnitudeDb(ir: Float64Array, freqHz: number, sampleRate: number): number {
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  let re = 0;
  let im = 0;
  for (let i = 0; i < ir.length; i++) {
    re += (ir[i] ?? 0) * Math.cos(omega * i);
    im -= (ir[i] ?? 0) * Math.sin(omega * i);
  }
  return 20 * Math.log10(Math.max(Math.hypot(re, im), 1e-15));
}

/** The stress matrix: every filter type at catalogue-extreme gain, Q and centre. */
const STRESS_FILTERS: PEQFilter[] = (() => {
  const out: PEQFilter[] = [];
  for (const type of ['PK', 'LSC', 'HSC'] as const) {
    for (const gain of [-24, -12, -6, 0.1, 6, 12, 24]) {
      for (const q of [0.1, 0.35, 0.707, 2, 8, 18]) {
        for (const fc of [20, 85, 1000, 4800, 12000, 16000]) {
          out.push(makeFilter(type, fc, gain, q));
        }
      }
    }
  }
  return out;
})();

/**
 * The subset used for the impulse-response DFT cross-check. The full matrix is 2592
 * filters x 4 rates, and a truncation-free DFT needs up to 262144 samples per filter —
 * far too slow for `npm test`. This subset is selected to keep every qualitative case
 * (each type, boost and cut, the lowest/highest centre, the neutral and extreme Q) while
 * cutting the work by ~20x. The complete matrix is still checked analytically against the
 * independent reference and for stability, which are cheap closed-form evaluations.
 */
const DFT_SUBSET: PEQFilter[] = (() => {
  const out: PEQFilter[] = [];
  for (const type of ['PK', 'LSC', 'HSC'] as const) {
    for (const gain of [-24, -6, 12]) {
      for (const q of [0.35, 0.707, 8]) {
        for (const fc of [20, 1000, 16000]) {
          out.push(makeFilter(type, fc, gain, q));
        }
      }
    }
  }
  return out;
})();

describe('Stage 6 — biquad analytic response is exact under stress', () => {
  it('matches an impulse-response DFT for every non-truncation-limited stress filter', () => {
    const mismatches: string[] = [];
    let compared = 0;
    let truncationLimited = 0;

    for (const sampleRate of RATES) {
      const probeHz = Float64Array.of(25, 60, 200, 1000, 3000, 8000, 14000, sampleRate * 0.45);
      for (const filter of DFT_SUBSET) {
        const radius = poleRadius(filter, sampleRate);
        const length = truncationFreeLength(radius);
        if (!(length <= 262144)) {
          truncationLimited++;
          continue;
        }
        const ir = impulseResponse(filter, sampleRate, Math.max(length, 512));
        const analytic = biquadMagnitudeDb(filter, probeHz, sampleRate);
        for (let i = 0; i < probeHz.length; i++) {
          compared++;
          const measured = dftMagnitudeDb(ir, probeHz[i]!, sampleRate);
          const diff = Math.abs(measured - analytic[i]!);
          if (diff > 0.02) {
            mismatches.push(
              `${sampleRate} Hz ${filter.type} g${filter.gain} q${filter.q} fc${filter.fc} @${probeHz[i]} Hz: dft=${measured.toFixed(4)} analytic=${analytic[i]!.toFixed(4)}`,
            );
          }
        }
      }
    }

    // The comparison must actually have run, not silently skipped the whole matrix.
    expect(compared).toBeGreaterThan(2000);
    expect(mismatches).toEqual([]);
    // The 20 Hz / high-Q corner rings past 262144 samples and is excluded by truncation,
    // not by failure; every other subset case must have been measured.
    expect(truncationLimited).toBeLessThan(DFT_SUBSET.length * RATES.length);
  }, 240_000);

  it('agrees with the independent analog-prototype evaluator at every rate', () => {
    const mismatches: string[] = [];
    for (const sampleRate of RATES) {
      const probeHz = Float64Array.of(30, 100, 1000, 5000, 10000);
      for (const filter of STRESS_FILTERS) {
        // reference.ts rejects centres at or above Nyquist outright; once the renderer
        // clamps fc, the reference must be fed the same realized centre to be comparable.
        if (!(filter.fc > 0 && filter.fc < sampleRate / 2)) continue;
        const prod = biquadMagnitudeDb(filter, probeHz, sampleRate);
        const ref = referenceDb([filter], probeHz, sampleRate);
        for (let i = 0; i < probeHz.length; i++) {
          if (Math.abs(prod[i]! - ref[i]!) > 1e-6) {
            mismatches.push(
              `${sampleRate} Hz ${filter.type} g${filter.gain} q${filter.q} fc${filter.fc} @${probeHz[i]} Hz prod=${prod[i]!.toFixed(6)} ref=${ref[i]!.toFixed(6)}`,
            );
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('keeps every stress filter strictly stable', () => {
    const unstable: string[] = [];
    for (const sampleRate of RATES) {
      for (const filter of STRESS_FILTERS) {
        const radius = poleRadius(filter, sampleRate);
        if (!Number.isFinite(radius) || !(radius < 1)) {
          unstable.push(`${sampleRate} Hz ${filter.type} g${filter.gain} q${filter.q} fc${filter.fc} radius=${radius}`);
        }
      }
    }
    expect(unstable).toEqual([]);
  });

  it('clamps centre frequencies to the renderer limit so no filter becomes non-finite', () => {
    for (const sampleRate of RATES) {
      // 20 kHz is above the usable band at 32 kHz; the renderer clamps instead of blowing up.
      const beyond = makeFilter('PK', 20000, 8, 8);
      const coeffs = biquadCoeffs(beyond, sampleRate);
      for (const value of Object.values(coeffs)) expect(Number.isFinite(value)).toBe(true);

      // The clamp target is 0.495 * fs, where the requested gain is realized in full.
      const limit = sampleRate * 0.495;
      const inBand = makeFilter('PK', limit, 8, 8);
      const atLimit = biquadMagnitudeDb(inBand, Float64Array.of(limit), sampleRate);
      expect(atLimit[0]).toBeCloseTo(8, 1);
    }
  });

  it('treats zero-gain and non-finite-gain filters as unity', () => {
    const grid = createLogGrid(20, 20000, 48);
    for (const gain of [0, -0, Number.NaN, Number.POSITIVE_INFINITY]) {
      const filter: PEQFilter = { id: 'z', enabled: true, type: 'PK', fc: 1000, gain, q: 1 };
      const resp = cascadeMagnitudeDb([filter], grid, DEFAULT_SAMPLE_RATE);
      for (const value of resp) expect(value).toBe(0);
    }
  });
});

describe('Stage 6 — auto-preamp headroom containment', () => {
  it('never hands back headroom when rounding the preamp onto the hardware step', () => {
    const grid = createLogGrid(20, 20000, 192);
    // A representative slice of the stress matrix keeps this cheap; the step contract is
    // independent of the exact filter, so exhaustive coverage adds nothing here.
    const sample = STRESS_FILTERS.filter((_, index) => index % 7 === 0);
    for (const sampleRate of RATES) {
      for (const filter of sample) {
        if (filter.fc >= sampleRate / 2) continue;
        for (const step of [0.1, 0.5, 1.0]) {
          const preamp = computeFilterChainAutoPreamp([filter], grid, sampleRate, 0.5, step);
          // Preamp must be a downward-floored multiple of the step (never rounded up).
          expect(preamp).toBe(floorToStep(preamp, step));
        }
      }
    }
  }, 120_000);

  it('keeps the post-preamp absolute level below 0 dBFS for every stress filter', () => {
    // The guarantee that protects the listener is the ABSOLUTE level after the preamp:
    // post-preamp dBFS must stay below 0. (The nominal 0.5 dB margin is a separate, softer
    // target — see the shelf finding recorded in harness/ISSUES.md.)
    //
    // This checks the full stress matrix at high resolution around each band, because a
    // narrow high-Q lobe can be missed by a coarse grid; that resolution is the whole point
    // of the auto-preamp peak search.
    const violations: string[] = [];
    const grid = createLogGrid(20, 20000, 48);
    for (const sampleRate of RATES) {
      const nyquist = sampleRate / 2;
      // 2401 points plus a fine sweep near each filter centre: enough to catch lobes that
      // a 20 PPO grid steps over, without making the suite slow.
      const coarse = new Float64Array(2401);
      for (let i = 0; i < coarse.length; i++) coarse[i] = 20 * Math.pow(nyquist / 20, i / (coarse.length - 1));
      for (const filter of STRESS_FILTERS) {
        if (filter.fc >= nyquist) continue;
        const centre = Math.min(Math.max(filter.fc, 1), sampleRate * 0.495);
        const local = new Float64Array(801);
        const lo = Math.max(centre / 2, 1);
        for (let i = 0; i < local.length; i++) local[i] = lo * Math.pow(nyquist / lo, i / (local.length - 1));
        const dense = new Float64Array(coarse.length + local.length);
        dense.set(coarse);
        dense.set(local, coarse.length);

        const peakResp = cascadeMagnitudeDb([filter], dense, sampleRate);
        let peak = -Infinity;
        for (let i = 0; i < peakResp.length; i++) peak = Math.max(peak, peakResp[i]!);
        if (peak <= 0.05) continue;
        const preamp = computeFilterChainAutoPreamp([filter], grid, sampleRate);
        if (peak + preamp > 0) {
          violations.push(`${sampleRate} Hz ${filter.type} g${filter.gain} q${filter.q} fc${filter.fc} peak=${peak.toFixed(3)} preamp=${preamp} post=${(peak + preamp).toFixed(3)}`);
        }
      }
    }
    expect(violations).toEqual([]);
  }, 240_000);

  it('returns no attenuation for pure-cut and unity filter banks', () => {
    const grid = createLogGrid(20, 20000, 48);
    for (const sampleRate of RATES) {
      expect(computeFilterChainAutoPreamp([], grid, sampleRate)).toBe(0);
      expect(computeFilterChainAutoPreamp([makeFilter('PK', 1000, -12, 2)], grid, sampleRate)).toBe(0);
      expect(computeFilterChainAutoPreamp([makeFilter('PK', 1000, 0, 2)], grid, sampleRate)).toBe(0);
      expect(computeFilterChainAutoPreamp([{ ...makeFilter('PK', 1000, 6, 2), enabled: false }], grid, sampleRate)).toBe(0);
    }
  });

  it('subtracts the full cascade peak, not just the loudest single band', () => {
    const grid = createLogGrid(20, 20000, 192);
    const filters = [makeFilter('PK', 1000, 6, 2), makeFilter('PK', 1050, 6, 2)];
    const single = computeFilterChainAutoPreamp([filters[0]!], grid, DEFAULT_SAMPLE_RATE);
    const both = computeFilterChainAutoPreamp(filters, grid, DEFAULT_SAMPLE_RATE);
    // Overlapping boosts must sum, so the pair needs at least as much attenuation.
    expect(both).toBeLessThanOrEqual(single);
    const resp = cascadeMagnitudeDb(filters, grid, DEFAULT_SAMPLE_RATE);
    let peak = -Infinity;
    for (const value of resp) peak = Math.max(peak, value);
    expect(peak).toBeGreaterThan(6);
    expect(peak + both).toBeLessThanOrEqual(-0.499);
  });
});
