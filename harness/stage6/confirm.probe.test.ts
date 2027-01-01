// STAGE 6 PROBE (temporary): confirm the spike is real + test pipeline reachability.
import { describe, expect, it } from 'vitest';
import { biquadMagnitudeDb, cascadeMagnitudeDb, computeFilterChainAutoPreamp } from '../dsp/biquad.ts';
import { createLogGrid } from '../dsp/grid.ts';
import { referenceDb } from '../dsp/reference.ts';
import { consolidatePEQ } from '../dsp/consolidator.ts';
import { createLayerBFilter } from '../dsp/layerB.ts';
import { quantizePEQForHardware } from '../dsp/formatter.ts';
import type { PEQFilter, LayerBFilter } from '../types/index.ts';

function denseGrid(rate: number, n = 400001): Float64Array {
  const nyq = rate / 2;
  const g = new Float64Array(n);
  for (let i = 0; i < n; i++) g[i] = 20 * Math.pow(nyq / 20, i / (n - 1));
  return g;
}

describe('PROBE: confirm + reachability', () => {
  it('the narrow spike is confirmed by the independent analog reference', () => {
    const f: PEQFilter = { id: 'p', enabled: true, type: 'HSC', fc: 20000, gain: 10, q: 10 };
    const probe = Float64Array.of(1000, 12000, 14000, 15000, 15770, 15880, 16000, 18000, 20000);
    const prod = biquadMagnitudeDb(f, probe, 96000);
    const ref = referenceDb([f], probe, 96000);
    for (let i = 0; i < probe.length; i++)
      console.log(`${probe[i]}Hz prod=${prod[i]!.toFixed(3)} ref=${ref[i]!.toFixed(3)} diff=${Math.abs(prod[i]! - ref[i]!).toFixed(4)}`);
    expect(true).toBe(true);
  });

  it('realistic pipeline sweep: exported post-preamp level', () => {
    const grid = createLogGrid(20, 20000, 48);
    let worst = -Infinity, desc = '', violations = 0, tested = 0;
    const rng = (() => { let s = 12345; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
    for (const rate of [32000, 44100, 48000, 96000]) {
      const dense = denseGrid(rate, 40001);
      for (let t = 0; t < 60; t++) {
        const layer0: PEQFilter[] = [];
        const nBands = 1 + Math.floor(rng() * 8);
        for (let b = 0; b < nBands; b++) {
          const type = b === 0 ? 'LSC' : b === nBands - 1 ? 'HSC' : 'PK';
          layer0.push({ id: `l0-${b}`, enabled: true, type: type as PEQFilter['type'],
            fc: Math.min(18000, 30 * Math.pow(600, rng())),
            gain: (rng() * 2 - 1) * 8, q: 0.4 + rng() * 4 });
        }
        const layerA = { bass: (rng() * 2 - 1) * 5, vocal: (rng() * 2 - 1) * 3.5, treble: (rng() * 2 - 1) * 6 };
        const layerB: LayerBFilter[] = [];
        for (let b = 0; b < Math.floor(rng() * 3); b++)
          layerB.push(createLayerBFilter(rng() > 0.5 ? 'peak' : 'dip', Math.min(16000, 2000 * Math.pow(8, rng())), b, { gain: -(rng() * 8), q: 1 + rng() * 8 }));
        const res = consolidatePEQ({ layer0Filters: layer0, layerA, layerBFilters: layerB, freqs: grid, mode: 'full', sampleRate: rate });
        if (!res.filters.length) continue;
        const q2 = quantizePEQForHardware(res, grid, {}, rate);
        const resp = cascadeMagnitudeDb(q2.filters, dense, rate);
        let peak = -Infinity;
        for (let i = 0; i < dense.length; i++) peak = Math.max(peak, resp[i]!);
        tested++;
        const post = peak + q2.preampDb;
        if (post > -0.499) { violations++; if (post > worst) { worst = post; desc = `rate=${rate} post=${post.toFixed(3)} peak=${peak.toFixed(3)} preamp=${q2.preampDb} bands=${q2.filters.map(f => `${f.type}${f.fc.toFixed(0)}/${f.gain.toFixed(1)}/q${f.q.toFixed(2)}`).join(',')}`; } }
      }
    }
    console.log(`PIPELINE tested=${tested} violations=${violations} worstPost=${violations ? worst.toFixed(3) : 'none'}`);
    if (violations) console.log(desc);
    expect(tested).toBeGreaterThan(0);
  }, 600_000);
});
