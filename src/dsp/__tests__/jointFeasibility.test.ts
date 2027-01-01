import { expect, it } from 'vitest';
import { consolidatePEQ, getDefaultTargetForRig, prepareAutoEQ, cascadeMagnitudeDb,
  computeLayerAResponse, AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB, AUTOEQ_HPTF_MAX_GAIN_DB } from '../index.ts';

// Minimized from deterministic sweeps over device Q floors and FR shapes.
it('selects a feasible centre when the treble Q ceiling crosses a custom minimum', () => {
  const target = getDefaultTargetForRig('IEC-711').curve;
  const freqs = target.freqs;
  const raw = {...target, spl:target.spl.map((v,i) =>
    v - 1.286607 * Math.exp(-(Math.log2(freqs[i]! / 5271.769) ** 2) / 0.3531425))};
  const constraints = {maxBands:2, minQ:1.21, allowShelves:false};
  const result = consolidatePEQ({joint:{raw,target}, layerA:{bass:0,treble:0,vocal:0},
    layerBFilters:[], layer0Filters:[], constraints, freqs, mode:'full', sampleRate:48000});
  expect(result.allocationStrategy).toBe('joint');
  expect(result.filters.length).toBeGreaterThan(0);
  const prepared = prepareAutoEQ(raw,target)!;
  for (const f of result.filters) {
    expect(f.q).toBeGreaterThanOrEqual(constraints.minQ);
    expect(f.q).toBeLessThanOrEqual(prepared.boundsForFc(f.fc,f.type).maxQ);
  }
});

it('keeps Joint Fit active when a rounded tonal boost would cross the dip ceiling', () => {
  const target = getDefaultTargetForRig('BK-5128').curve;
  const freqs = target.freqs;
  const raw = {...target, spl:target.spl.map((v,i) =>
    v - 3.868514 * Math.cos(3.705499 * Math.log(freqs[i]!) + 4.95775) - (i===248 ? 20 : 0))};
  const layerA = {bass:-1,treble:0,vocal:1};
  const result = consolidatePEQ({joint:{raw,target}, layerA, layerBFilters:[], layer0Filters:[],
    constraints:{maxBands:3}, freqs, mode:'full', sampleRate:48000});
  expect(result.allocationStrategy).toBe('joint');
  expect(result.filters.length).toBeGreaterThan(0);
  const {rawError,smoothError,weights} = prepareAutoEQ(raw,target)!;
  const manual = computeLayerAResponse(layerA,freqs,48000);
  const actual = cascadeMagnitudeDb(result.filters,freqs,48000);
  for (let i = 0; i < freqs.length; i++) {
    if (weights[i] && rawError[i]! > AUTOEQ_HPTF_MAX_GAIN_DB &&
        rawError[i]! - smoothError[i]! > AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB)
      expect(actual[i]! - manual[i]!).toBeLessThanOrEqual(
        Math.max(0,smoothError[i]!) + AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB);
  }
});
