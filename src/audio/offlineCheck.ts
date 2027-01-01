import { createWorkletRack } from './audioEngine.ts';
import { registerRbjEqWorklet } from './rbjEqWorklet.ts';
import { createIirRack } from './iirRack.ts';
import { inspectImpulse, probeSize } from './impulse.ts';
import type { PEQFilter } from '../types/index.ts';

// Render without touching the playback context. A full-length source keeps
// Chromium from cutting short the IIR tail after the impulse.
export async function checkRender(rate:number, worklet:boolean, tonal:PEQFilter[], local:PEQFilter[],
  inspect?: (hz:Float64Array, actual:Float64Array)=>void, preampDb=0) {
  const size = probeSize(rate,[...tonal,...local]);
  const offset = Math.ceil(rate / 128) * 128;
  const ctx = new OfflineAudioContext(2,size + offset,rate);
  const url = worklet ? await registerRbjEqWorklet(ctx) : null;
  try {
    function rack(slots:number,filters:PEQFilter[]) {
      if (worklet) return createWorkletRack(ctx,slots,filters);
      const native = createIirRack(ctx,slots);
      native.setFilters(filters);
      return native;
    }
    const a = rack(16,tonal), b = rack(10,local);
    const source = ctx.createBufferSource();
    source.buffer = ctx.createBuffer(2,size + offset,rate);
    for (const ch of [0,1]) source.buffer.getChannelData(ch)[offset] = .125;
    if (preampDb === 0) source.connect(a.input);
    else source.connect(new GainNode(ctx,{gain:10**(preampDb/20)})).connect(a.input);
    a.output.connect(b.input);
    b.output.connect(ctx.destination);
    source.start();
    const rendered = await ctx.startRendering();
    const results = [0,1].map(ch=>inspectImpulse(rendered.getChannelData(ch).subarray(offset),
      rate,[...tonal,...local],.125,preampDb));
    for (const result of results) inspect?.(result.hz, result.actual);
    return results[0]!.max >= results[1]!.max ? results[0]! : results[1]!;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
