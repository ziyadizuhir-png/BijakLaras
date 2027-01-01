// STAGE 6 PROBE (temporary): honest reachability of the headroom shortfall.
import { describe, expect, it } from 'vitest';
import { cascadeMagnitudeDb, computeFilterChainAutoPreamp } from '../dsp/biquad.ts';
import { createLogGrid } from '../dsp/grid.ts';
import { consolidatePEQ } from '../dsp/consolidator.ts';
import { createLayerBFilter } from '../dsp/layerB.ts';
import { quantizePEQForHardware } from '../dsp/formatter.ts';
import type { PEQFilter, LayerBFilter } from '../types/index.ts';

function dense(rate: number, n = 200001): Float64Array {
  const nyq = rate / 2;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = 20 * Math.pow(nyq / 20, i / (n - 1));
  return g;
}

function truePeak(filters: readonly PEQFilter[], rate: number): number {
  const r = cascadeMagnitudeDb(filters, dense(rate), rate);
  let m = -Infinity;
  for (let i = 0; i < r.length; i++) m = Math.max(m, r[i]!);
  return m;
}

describe('PROBE: reachability', () => {
  it('what Q do shelves actually get from the consolidator?', () => {
    const grid = createLogGrid(20, 20000, 48);
    const rng = (() => { let s = 7; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
    const shelfQs = new Set<number>();
    let shelfCount = 0, totalFilters = 0;
    for (let t = 0; t < 120; t++) {
      const layer0: PEQFilter[] = [];
      const n = 1 + Math.floor(rng() * 8);
      for (let b = 0; b < n; b++) {
        const type = b === 0 ? 'LSC' : b === n - 1 ? 'HSC' : 'PK';
        layer0.push({ id: `l0-${b}`, enabled: true, type: type as PEQFilter['type'],
          fc: Math.min(18000, 30 * Math.pow(600, rng())), gain: (rng() * 2 - 1) * 8, q: 0.4 + rng() * 4 });
      }
      const layerB: LayerBFilter[] = [];
      for (let b = 0; b < Math.floor(rng() * 4); b++)
        layerB.push(createLayerBFilter(rng() > 0.5 ? 'peak' : 'dip', Math.min(16000, 2000 * Math.pow(8, rng())), b, { gain: -(rng() * 8), q: 1 + rng() * 8 }));
      const res = consolidatePEQ({ layer0Filters: layer0, layerA: { bass: (rng() * 2 - 1) * 5, vocal: (rng() * 2 - 1) * 3.5, treble: (rng() * 2 - 1) * 6 },
        layerBFilters: layerB, freqs: grid, mode: 'full', sampleRate: 48000 });
      for (const f of res.filters) { totalFilters++; if (f.type !== 'PK') { shelfCount++; shelfQs.add(Number(f.q.toFixed(3))); } }
    }
    const qs = [...shelfQs].sort((a, b) => a - b);
    console.log(`SHELF count=${shelfCount}/${totalFilters} Q range=${qs[0]}..${qs[qs.length - 1]} distinct=${qs.length}`);
    expect(totalFilters).toBeGreaterThan(0);
  }, 300_000);

  it('does the real pipeline ever ship a cascade that overshoots after preamp?', () => {
    const grid = createLogGrid(20, 20000, 48);
    const rng = (() => { let s = 99; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
    let tested = 0, real = 0;
    const examples: string[] = [];
    for (const rate of [32000, 44100, 48000, 96000]) {
      for (let t = 0; t < 80; t++) {
        const layer0: PEQFilter[] = [];
        const n = 1 + Math.floor(rng() * 8);
        for (let b = 0; b < n; b++) {
          const type = b === 0 ? 'LSC' : b === n - 1 ? 'HSC' : 'PK';
          layer0.push({ id: `l0-${b}`, enabled: true, type: type as PEQFilter['type'],
            fc: Math.min(18000, 30 * Math.pow(600, rng())), gain: (rng() * 2 - 1) * 8, q: 0.4 + rng() * 4 });
        }
        const layerB: LayerBFilter[] = [];
        for (let b = 0; b < Math.floor(rng() * 4); b++)
          layerB.push(createLayerBFilter(rng() > 0.5 ? 'peak' : 'dip', Math.min(16000, 2000 * Math.pow(8, rng())), b, { gain: -(rng() * 8), q: 1 + rng() * 8 }));
        const res = consolidatePEQ({ layer0Filters: layer0, layerA: { bass: (rng() * 2 - 1) * 5, vocal: (rng() * 2 - 1) * 3.5, treble: (rng() * 2 - 1) * 6 },
          layerBFilters: layerB, freqs: grid, mode: 'full', sampleRate: rate });
        if (!res.filters.length) continue;
        const q2 = quantizePEQForHardware(res, grid, {}, rate);
        const peak = truePeak(q2.filters, rate);
        tested++;
        const post = peak + q2.preampDb;
        // Genuine overshoot: the cascade boosts, and post-preamp still exceeds 0 dB.
        if (peak > 0.05 && post > 0) {
          real++;
          if (examples.length < 8) examples.push(`rate=${rate} peak=${peak.toFixed(3)} preamp=${q2.preampDb.toFixed(1)} post=${post.toFixed(3)} | ${q2.filters.map(f => `${f.type}${f.fc.toFixed(0)}/${f.gain.toFixed(1)}/q${f.q.toFixed(2)}`).join(' ')}`);
        }
      }
    }
    console.log(`PIPELINE tested=${tested} REAL_OVERSHOOT=${real}`);
    console.log(examples.join('\n'));
    expect(tested).toBeGreaterThan(0);
  }, 300_000);
});
