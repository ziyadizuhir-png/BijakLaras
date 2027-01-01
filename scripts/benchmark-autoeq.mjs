// Run from repository root with node scripts/benchmark-autoeq.mjs /path/to/backup.json
// Uses only the local FR inputs. No profile identifiers or curves in the output.
import { readFile } from 'node:fs/promises';
import { createLogger, createServer } from 'vite';

const { data } = JSON.parse(await readFile(process.argv[2], 'utf8'));
if (!Array.isArray(data?.iems) || !data.iems.length) throw new Error('Missing IEM profiles');
// Reserve stdout for JSON Lines even when Vite rebuilds its dependency cache.
const customLogger = createLogger();
customLogger.info = message => console.error(message);
const vite = await createServer({ customLogger, server: { middlewareMode:true, hmr:false }, appType:'custom' });
try {
  const { deserializeFRCurve } = await vite.ssrLoadModule('/src/db/serialization.ts');
  const { fitAutoEQ, getDefaultTargetForRig, resolveBaseTarget } = await vite.ssrLoadModule('/src/dsp/index.ts');
  const { fitResidual } = await vite.ssrLoadModule('/src/dsp/residual.ts');
  for (const [index,iem] of data.iems.entries()) {
    const raw = deserializeFRCurve(iem.rawFR);
    if (raw.rigType !== iem.rigType || !['BK-5128','IEC-711'].includes(raw.rigType))
      throw new Error('Expected a matching bundled IEF rig for input '+index);
    for (const sampleRate of [44100,48000,96000,192000]) {
      const target = resolveBaseTarget(getDefaultTargetForRig(raw.rigType),undefined,sampleRate);
      const run = baselineOnly => {
        const filters = fitAutoEQ(raw,target,{sampleRate,baselineOnly});
        const rows = fitResidual(raw,target,filters,sampleRate);
        if (!rows?.length) throw new Error('No comparable coverage');
        const bins = rows.filter(r=>r.low<10000).flatMap(r=>Array.from(r.delta));
        const rms = Math.sqrt(bins.reduce((sum,v)=>sum+v*v,0)/bins.length);
        if (!Number.isFinite(rms)) throw new Error('Invalid RMS');
        return {bands:filters.length,rms,regions:rows.map(r=>[r.low,r.rms,r.signedWorst,r.worstHz]),
          spill:rows.find(r=>r.leakage)?.leakage.max ?? null};
      };
      const baseline=run(true), refined=run(false);
      console.log(JSON.stringify({index,sampleRate,baseline,refined}));
      if (refined.rms>baseline.rms+1e-7 || refined.bands>baseline.bands)
        throw new Error('Regression in input '+index+' at '+sampleRate+' Hz');
    }
  }
} finally {
  await vite.close();
}
