// node scripts/benchmark-lbfgsb.mjs [backup.json]  (Python 3, NumPy + SciPy)
// Host timing only. Measure additional refinement, not a cold-start replacement.
// Keep the CD topology and manual Peak/Dip fixed. Report even rejected candidates.
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createLogger, createServer } from 'vite';

const customLogger = createLogger();
customLogger.info = message => console.error(message);
const vite = await createServer({ customLogger, server:{middlewareMode:true,hmr:false}, appType:'custom' });
try {
  const dsp = await vite.ssrLoadModule('/src/dsp/index.ts');
  const {referenceDb} = await vite.ssrLoadModule('/src/dsp/reference.ts');
  const {deserializeFRCurve} = await vite.ssrLoadModule('/src/db/serialization.ts');
  const base = dsp.getDefaultTargetForRig('BK-5128').curve;
  const raws = process.argv[2]
    ? JSON.parse(await readFile(process.argv[2],'utf8')).data.iems.map(i=>deserializeFRCurve(i.rawFR))
    : [{...base,spl:base.spl.map((v,i)=>v+2*Math.sin(3*Math.log(base.freqs[i])))}];
  const cases = [], report = [];
  for (const [index,raw] of raws.entries()) {
    if (!['BK-5128','IEC-711'].includes(raw.rigType)) throw new Error('Unsupported rig');
    const joint = {raw,target:dsp.getDefaultTargetForRig(raw.rigType).curve};
    const freqs = raw.freqs;
    const weights = dsp.buildPerceptualConsolidationWeights(freqs);
    const local = dsp.createLayerBFilter('peak',6217,0,{gain:-3,q:10});
    for (const rate of [44100,48000,96000]) {
      const layer0Filters = dsp.fitAutoEQ(raw,joint.target,{sampleRate:rate});
      for (const constraints of Object.values(dsp.EXPORT_HARDWARE_PRESETS)) {
        const layerA = {bass:3,vocal:2,treble:-2};
        const {tonal,taste,prepared} = dsp.buildIntendedTarget(joint,layerA,[local],rate);
        const {rawError,smoothError,boundsForFc} = prepared;
        const input = {layer0Filters,layerA,layerBFilters:[local],freqs,joint,constraints,mode:'full',sampleRate:rate};
        dsp.clearConsolidationCache();
        const start = performance.now();
        const fit = dsp.consolidatePEQ(input);
        const cdMs = performance.now()-start;
        const meta = {index,rate,budget:constraints.maxBands,cdMs};
        const bands = fit.filters.filter(f=>f.id!==local.id);
        if (fit.allocationStrategy!=='joint' || !bands.length) {
          console.log(JSON.stringify({...meta,skipped:fit.allocationStrategy}));
          continue;
        }
        if (fit.filters.length!==bands.length+1) throw new Error('Lost manual band');
        // L-BFGS-B uses box bounds. Recheck frequency-dependent limits after relocation.
        const bounds = bands.map(f=>{
          const b = boundsForFc(f.fc,f.type);
          return [[f.type==='HSC'?1200:20,f.type==='LSC'?900:16000],
            [Math.max(b.minGain,constraints.minGain),Math.min(b.maxGain,constraints.maxGain)],
            [constraints.minQ,Math.min(b.maxQ,constraints.maxQ,5)]];
        });
        const seed = referenceDb(bands,freqs,rate);
        cases.push({rate,hz:[...freqs],bands,bounds,seed:[...seed],target:[...tonal],weights:[...weights]});
        const score = curve => {
          const error = curve.map((v,i)=>v-tonal[i]);
          return {rms:Math.sqrt(error.reduce((s,v)=>s+v*v,0)/error.length),
            wrms:Math.sqrt(error.reduce((s,v,i)=>s+weights[i]*v*v,0)/weights.reduce((s,v)=>s+v,0)),
            max:Math.max(...error.map(Math.abs))};
        };
        report.push(({values,...stats})=>{
          const next = values.map(([fc,gain,q],i)=>({...bands[i],fc:Math.round(fc),
            gain:dsp.roundTo1Decimal(gain),q:Math.round(q*100)/100}));
          const curve = referenceDb(next,freqs,rate);
          const cap = dsp.AUTOEQ_HPTF_MAX_GAIN_DB, dip = dsp.AUTOEQ_DIP_PROMINENCE_THRESHOLD_DB;
          const invalidBand = next.some(f=>{
            const b = boundsForFc(f.fc,f.type);
            return f.q>b.maxQ || f.gain<b.minGain || f.gain>b.maxGain;
          });
          const unsafe = curve.some((v,i)=> {
            const correction = v-taste[i];
            return (freqs[i]>=dsp.AUTOEQ_TRANSITION_END_HZ && Math.abs(correction)>cap+1e-4) ||
              (prepared.weights[i] && rawError[i]>cap && rawError[i]-smoothError[i]>dip &&
               correction>Math.max(0,smoothError[i])+dip);
          });
          return {...meta,cd:score(seed),refined:score(curve),invalidBand,unsafe,...stats};
        });
      }
    }
  }
  if (!cases.length) throw new Error('No comparable Joint Fit cases');
  const fit = spawnSync('python3',['scripts/fit_lbfgsb.py'],{encoding:'utf8',input:JSON.stringify(cases),
    env:{...process.env,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1'}});
  if (fit.stderr) process.stderr.write(fit.stderr);
  if (fit.status!==0) throw fit.error ?? new Error('L-BFGS-B failed');
  const results = JSON.parse(fit.stdout);
  report.forEach((row,i)=>console.log(JSON.stringify(row(results[i]))));
} finally {
  await vite.close();
}
