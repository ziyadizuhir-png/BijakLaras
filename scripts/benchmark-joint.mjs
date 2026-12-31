// node scripts/benchmark-joint.mjs /path/to/backup.json
// Only uses FR samples. No names, session preferences or raw curves in the output.
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';

const { data } = JSON.parse(await readFile(process.argv[2], 'utf8'));
if (!data?.iems?.length) throw new Error('No measurements');
const vite = await createServer({ server:{ middlewareMode:true, hmr:false }, appType:'custom' });
try {
  const dsp = await vite.ssrLoadModule('/src/dsp/index.ts');
  const { deserializeFRCurve } = await vite.ssrLoadModule('/src/db/serialization.ts');
  const { referenceDb } = await vite.ssrLoadModule('/src/dsp/reference.ts');
  const { deviation } = await vite.ssrLoadModule('/src/dsp/accuracy.ts');
  const hz = Float64Array.from(new Set([...dsp.createLogGrid(20,20000,192),6217])).sort();
  for (const [index, iem] of data.iems.entries()) {
    const raw = deserializeFRCurve(iem.rawFR);
    if (raw.rigType !== iem.rigType || !['BK-5128','IEC-711'].includes(raw.rigType))
      throw new Error('Expected a bundled IEF rig for measurement '+index);
    const target = dsp.getDefaultTargetForRig(raw.rigType).curve;
    const joint = { raw, target };
    const freqs = raw.freqs;
    for (const sampleRate of [44100,48000,96000]) {
      const layer0Filters = dsp.fitAutoEQ(raw,target,{sampleRate});
      for (const layerA of [dsp.DEFAULT_LAYER_A, {bass:3,vocal:2,treble:-2}]) {
        const layerBFilters = [dsp.createLayerBFilter('peak',6217,0,{gain:-3,q:10})];
        const intent = dsp.buildIntendedTarget(joint,layerA,layerBFilters,sampleRate);
        if (!intent) throw new Error('Insufficient coverage for measurement '+index);
        const correction = dsp.interpolateLogLinear(freqs,intent.correction,hz).spl;
        const manual = referenceDb([...dsp.layerAToFilters(layerA),...layerBFilters],hz,sampleRate);
        const desired = correction.map((v,i) => v + manual[i]);
        for (const constraints of Object.values(dsp.EXPORT_HARDWARE_PRESETS)) {
          const input = {layerA,layer0Filters,layerBFilters,freqs,mode:'full',sampleRate,constraints};
          const evaluate = source => {
            const fit = dsp.consolidatePEQ({...input,joint:source});
            const actual = referenceDb(fit.filters,hz,sampleRate);
            const {rms,max,delta} = deviation(hz,actual,desired);
            const peak = Math.max(...actual) + fit.preampDb;
            if (peak > 1e-6 || fit.bandCount > constraints.maxBands ||
              (!constraints.allowShelves && fit.filters.some(f=>f.type!=='PK')))
              throw new Error('Hardware limit exceeded');
            return {strategy:fit.allocationStrategy,rms,max,peak,local:delta[hz.indexOf(6217)]};
          };
          console.log(JSON.stringify({index,sampleRate,bass:layerA.bass,bands:constraints.maxBands,
            original:evaluate(undefined),direct:evaluate(joint)}));
        }
      }
    }
  }
} finally {
  await vite.close();
}
