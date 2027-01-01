// node scripts/benchmark-joint.mjs /path/to/backup.json
// Only uses FR samples. No names, session preferences or raw curves in the output.
import { readFile } from 'node:fs/promises';
import { createLogger, createServer } from 'vite';

const { data } = JSON.parse(await readFile(process.argv[2], 'utf8'));
if (!data?.iems?.length) throw new Error('No measurements');
// Reserve stdout for JSON Lines even when Vite rebuilds its dependency cache.
const customLogger = createLogger();
customLogger.info = message => console.error(message);
const vite = await createServer({ customLogger, server:{ middlewareMode:true, hmr:false }, appType:'custom' });
try {
  const dsp = await vite.ssrLoadModule('/src/dsp/index.ts');
  const { deserializeFRCurve } = await vite.ssrLoadModule('/src/db/serialization.ts');
  const { referenceDb } = await vite.ssrLoadModule('/src/dsp/reference.ts');
  const { deviation } = await vite.ssrLoadModule('/src/dsp/accuracy.ts');
  const { auditSerialized } = await vite.ssrLoadModule('/src/dsp/exportAudit.ts');
  const hz = Float64Array.from(new Set([...dsp.createLogGrid(20,20000,192),6217])).sort();
  const weights = dsp.buildPerceptualConsolidationWeights(hz);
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
        // A fixed, unsmoothed reference for comparing solver versions even
        // when the intended correction itself changes (smoothing, L/R).
        const {rawError, covMinHz, covMaxHz} = intent.prepared;
        const measured = dsp.interpolateLogLinear(freqs, rawError, hz).spl;
        const shared = (h) => h >= covMinHz && h <= covMaxHz && h < 10000;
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
            if (fit.filters.some(f => f.q < constraints.minQ || f.q > constraints.maxQ ||
              f.gain < constraints.minGain || f.gain > constraints.maxGain))
              throw new Error('Gain or Q outside hardware limits');
            if (source && fit.allocationStrategy === 'joint' && !fit.filters.some(f =>
              f.fc === 6217 && f.gain === -3 && f.q === Math.min(10, constraints.maxQ)))
              throw new Error('Reserved peak lost');
            const {txt,poweramp} = auditSerialized(fit,hz,actual,fit.preampDb,sampleRate);
            const exportMax = Math.max(txt.error.max,poweramp.error.max);
            if (exportMax > 1e-4) throw new Error('Preview/export mismatch');
            const wrms = Math.sqrt(delta.reduce((s,d,i) => s + d*d*weights[i],0) /
              weights.reduce((s,w) => s + w,0));
            const error = actual.map((v,i) => v - manual[i] - measured[i]);
            const offset = dsp.computeBandMedian(hz,error,Math.max(200,covMinHz),Math.min(3000,covMaxHz));
            const physical = low => {
              const values = error.filter((_,i) => hz[i] >= low && shared(hz[i]));
              return values.length ? Math.sqrt(values.reduce((s,d) => s + (d-offset)**2,0)/values.length) : null;
            };
            return {strategy:fit.allocationStrategy,rms,max,peak,local:delta[hz.indexOf(6217)],
              wrms,exportMax,rawRms:physical(20),trebleRms:physical(5000)};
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
