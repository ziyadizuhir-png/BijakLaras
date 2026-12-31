import { expect,it } from 'vitest';
import { personalTargets } from '../mysound.ts';
import { getDefaultTargetForRig } from '../targets/registry.ts';
import type { IEMSessionSnapshot } from '../../types/index.ts';

it('reduces only opposing votes for matching IEF starts and preserves realized FR',()=>{
  const base=getDefaultTargetForRig('BK-5128').curve;
  const a:IEMSessionSnapshot={iemId:'a',sessionId:'a',targetChecksum:'same',startingMode:'ief2025',
    rigType:'BK-5128',rawFR:base,layer0Filters:[],layerA:{bass:0,vocal:0,treble:0},
    layerB:[],qualityWeight:1,blindVerified:false,confirmedAt:1};
  const b={...a,iemId:'b',sessionId:'b',layerA:{...a.layerA,bass:-3},
    rawFR:{...base,spl:base.spl.map((v,i)=>v+(base.freqs[i]!<150 ? 3 : 0))}};
  const run=(hash:string)=>personalTargets([a,b],'BK-5128',base,48000,[],hash);
  const old=run('unknown'), next=run('same');
  expect(next.raw.meanDelta[0]).toBeGreaterThan(old.raw.meanDelta[0]!);
  expect(next.realized.meanDelta).toEqual(old.realized.meanDelta);
  expect(next.raw.meanDelta.at(-1)).toBe(old.raw.meanDelta.at(-1));
  expect(next.raw.iemCount).toBe(2);
});

const base = getDefaultTargetForRig('BK-5128').curve;
function seededSession(error: number): IEMSessionSnapshot {
  const resonanceDb = Array.from(base.freqs, f => f > 6000 && f < 7000 ? -3 : 0);
  return {
    iemId: 'seed', sessionId: 's', startingMode: 'mySound', targetChecksum: 'same',
    rigType: 'BK-5128', qualityWeight: 1, blindVerified: false, confirmedAt: 1,
    layer0Filters: [], layerA: { bass: 0, vocal: 1, treble: 0 }, layerB: [],
    rawFR: { ...base, spl: base.spl.map((v,i) => v + (base.freqs[i]! < 150 ? error : 0)) },
    startingTarget: {
      rigType: 'BK-5128', sampleRate: 48000, freqs: Array.from(base.freqs),
      baseDb: Array.from(base.spl), resonanceDb,
      targetDb: Array.from(base.spl, (v,i) => v + resonanceDb[i]! + (base.freqs[i]! < 150 ? 2 : 0)),
    },
  };
}

it.each([44100, 48000, 96000])('isolates actual tonal seed and sliders from residual and inherited cuts at %i Hz', sr => {
  const run = (s: IEMSessionSnapshot) => personalTargets([s], 'BK-5128', base, sr, [], 'same');
  const positive = run(seededSession(4)), negative = run(seededSession(-4));
  expect(positive.realized.meanDelta[0]! - negative.realized.meanDelta[0]!).toBeCloseTo(8, 6);
  expect(positive.smooth.meanDelta).toEqual(negative.smooth.meanDelta);
  const reference = run({ ...seededSession(0), startingMode: 'ief2025', startingTarget: undefined });
  positive.raw.meanDelta.forEach((v, i) => {
    expect(v - reference.raw.meanDelta[i]!).toBeCloseTo(base.freqs[i]! < 150 ? 2 : 0, 6);
  });
});

it('keeps legacy and unchanged starts in Realized only, without inflating tonal or peak evidence', () => {
  const anchor: IEMSessionSnapshot = { ...seededSession(0), iemId: 'anchor', startingMode: 'ief2025' };
  const seed = seededSession(4);
  const skipped: IEMSessionSnapshot[] = [
    { ...seed, startingTarget: undefined },
    { ...seed, startingMode: 'my_sound', startingTarget: undefined },
    { ...seed, startingTarget: { ...seed.startingTarget!, rigType: 'IEC-711' } },
    { ...seed, layerA: { bass: 0, vocal: 0, treble: 0 }, blindVerified: true },
    { ...seed, layerA: { bass: 0, vocal: 0, treble: 0.4 } },
  ].map((s, i) => ({ ...s, iemId: String(i), sessionId: String(i) } as IEMSessionSnapshot));
  const run = (sessions: IEMSessionSnapshot[]) => personalTargets(sessions, 'BK-5128', base, 48000);
  const result = run([anchor, ...skipped]);
  expect(result.realized.iemCount).toBe(6);
  expect(result.smooth.iemCount).toBe(1);
  expect(result.smooth.meanDelta).toEqual(run([anchor]).smooth.meanDelta);
  expect(result.smooth.effectiveSampleSize).toBe(1);
  expect(run(skipped).smooth.iemCount).toBe(0);
  expect(run([{ ...seed, layerA: { bass: -0.5, vocal: 0, treble: 0 } }]).smooth.iemCount).toBe(1);
});
