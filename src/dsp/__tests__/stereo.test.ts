import { expect, it } from 'vitest';
import { averageLeftRightFR, buildIntendedTarget, cascadeMagnitudeDb, consolidatePEQ,
  DEFAULT_LAYER_A, fitAutoEQ, getDefaultTargetForRig, prepareAutoEQ } from '../index.ts';
import { deserializeFRCurve, serializeFRCurve } from '../../db/serialization.ts';

const t = getDefaultTargetForRig('BK-5128').curve;
const r = {...t, spl:t.spl.map((v,i) => v + 3 + 6 / (1 + (t.freqs[i]! / 120) ** 4))};
const pair = () => averageLeftRightFR(t, r).curve;

it('retains aligned L/R differences through JSON, without inventing them for one FR', () => {
  const raw = pair();
  expect(raw.lr!.weighting).toBe(false);
  expect(raw.lr!.differenceDb[0]).toBeCloseTo(6, 1);
  expect(raw.lr!.differenceDb.at(-1)).toBeLessThan(.01);
  raw.lr!.weighting = true;
  const saved = serializeFRCurve(raw);
  expect(deserializeFRCurve(JSON.parse(JSON.stringify(saved)))).toEqual(raw);
  expect(deserializeFRCurve(serializeFRCurve(t)).lr).toBeUndefined();
  for (const differenceDb of [[1], Array(t.freqs.length).fill(-1), Array(t.freqs.length).fill(null)]) {
    expect(() => deserializeFRCurve({...saved, lr:{weighting:true,differenceDb}})).toThrow();
  }
  expect(() => averageLeftRightFR(t, {...r, rigType:'IEC-711'})).toThrow();
});

it('dampens an uncertain correction in both paths without attenuating taste or reusing a stale fit', () => {
  const raw = pair();
  const plain = {...raw};
  delete plain.lr;
  const opts = {layerA:{...DEFAULT_LAYER_A,bass:2}, layer0Filters:[], layerBFilters:[],
    freqs:t.freqs, mode:'full' as const, joint:{raw, target:t}};
  const before = consolidatePEQ(opts);
  const base = fitAutoEQ(raw,t);
  expect(base).toEqual(fitAutoEQ(plain,t));
  raw.lr!.weighting = true;
  const after = consolidatePEQ(opts);
  const gain = (filters: typeof base) => cascadeMagnitudeDb(filters,t.freqs,48000)[0]!;
  expect(gain(fitAutoEQ(raw,t))).toBeGreaterThan(gain(base) + 1);
  expect(after.allocationStrategy).toBe('joint');
  expect(gain(after.filters)).toBeGreaterThan(gain(before.filters) + 1);
  const intent = buildIntendedTarget(opts.joint,opts.layerA,[],48000)!;
  expect(intent.taste[0]).toBeGreaterThan(1.9);
  expect(intent.correction[0]).toBeCloseTo(-3 / (1 + (6/2.5)**2), 1);
  expect(intent.prepared.weights[0]).toBeLessThan(0.2);
  expect(intent.prepared.weights.at(-1)).toBe(0);
});

it('ignores constant channel offset and remains symmetric when swapping L/R', () => {
  const equal = averageLeftRightFR(t,{...t,spl:t.spl.map(v=>v+8)}).curve;
  equal.lr!.weighting = true;
  expect(fitAutoEQ(equal,t)).toEqual([]);
  const a = pair(), b = averageLeftRightFR(r,t).curve;
  a.lr!.weighting = b.lr!.weighting = true;
  expect(prepareAutoEQ(a,t)!.weights).toEqual(prepareAutoEQ(b,t)!.weights);
});
