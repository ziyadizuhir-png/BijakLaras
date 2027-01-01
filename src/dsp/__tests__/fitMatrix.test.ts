import { expect, it } from 'vitest';
import { auditSerialized } from '../exportAudit.ts';
import { referenceDb } from '../reference.ts';
import { buildIntendedTarget, consolidatePEQ, createLayerBFilter, createLogGrid,
  EXPORT_HARDWARE_PRESETS, fitAutoEQ, getDefaultTargetForRig } from '../index.ts';

const hz = Float64Array.from(new Set([...createLogGrid(20, 20000, 192), 6217, 3300])).sort();
const layerBFilters = [createLayerBFilter('peak', 6217, 0, {gain:-3,q:10}),
  createLayerBFilter('dip', 3300, 0, {gain:1,q:2})];

it.each([44100, 48000, 96000, 192000])('checks a constrained cascade against independent RBJ at %i Hz', sampleRate => {
  const target = getDefaultTargetForRig(sampleRate < 96000 ? 'BK-5128' : 'IEC-711').curve;
  const freqs = target.freqs;
  const raw = {...target, minMeasuredHz: 50, maxMeasuredHz: 9500,
    spl:target.spl.map((v,i) => v + 2 * Math.sin(2 * Math.log(freqs[i]!)))};
  const layer0Filters = fitAutoEQ(raw,target,{sampleRate});
  const layerA = {bass:1.5,vocal:1,treble:-1};
  const joint = {raw,target};
  const intent = buildIntendedTarget(joint,layerA,layerBFilters,sampleRate)!;
  expect(intent.correction.filter((_,i) => freqs[i]! < 50 || freqs[i]! > 9500).every(x => x === 0)).toBe(true);
  for (const constraints of Object.values(EXPORT_HARDWARE_PRESETS)) {
    const fit = consolidatePEQ({layerA,layerBFilters,layer0Filters,freqs,joint,sampleRate,constraints,mode:'full'});
    expect(fit.allocationStrategy).toBe('joint');
    expect(fit.bandCount).toBeLessThanOrEqual(constraints.maxBands);
    for (const f of layerBFilters) expect(fit.filters).toContainEqual(expect.objectContaining({
      fc:f.fc, q:Math.min(f.q,constraints.maxQ), gain:f.gain, enabled:true, type:'PK',
    }));
    const actual = referenceDb(fit.filters,hz,sampleRate);
    expect(Math.max(...actual) + fit.preampDb).toBeLessThanOrEqual(0);
    const exported = auditSerialized(fit,hz,actual,fit.preampDb,sampleRate);
    expect(exported.txt.error.max).toBeLessThan(1e-4);
    expect(exported.poweramp.error.max).toBeLessThan(1e-4);
    expect(Number.isFinite(fit.erb!.rmseDb)).toBe(true);
  }
});
