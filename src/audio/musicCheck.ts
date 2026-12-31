import { createOutputProtection, createWorkletRack, type BijakLarasAudioEngine } from './audioEngine.ts';
import { createIirRack } from './iirRack.ts';
import { registerRbjEqWorklet } from './rbjEqWorklet.ts';
import { inspectImpulse, probeSize } from './impulse.ts';
import type { PEQFilter } from '../types/index.ts';

type Snapshot = NonNullable<ReturnType<BijakLarasAudioEngine['captureMusicPath']>>;

// Two isolated taps. A quiet impulse measures linear gain, then a full-scale
// burst exercises the nonlinear output stage without driving the live context.
export async function checkMusicPath(path: Snapshot) {
  const {rate, worklet, tonal, local, gains, expectedGain, branch} = path;
  const size = probeSize(rate,[...tonal,...local]);
  const start = Math.ceil(rate / 2);
  const burst = start + size;
  const ctx = new OfflineAudioContext(2, burst + rate, rate);
  const url = worklet ? await registerRbjEqWorklet(ctx) : null;
  try {
    const rack = (n:number, filters:PEQFilter[]) => {
      if (worklet) return createWorkletRack(ctx,n,filters);
      const r = createIirRack(ctx,n);
      r.setFilters(filters);
      return r;
    };
    const a = rack(branch === 'preview10Band' ? 10 : 16, tonal);
    const b = rack(10,local);
    const source = ctx.createBufferSource();
    source.buffer = ctx.createBuffer(1,ctx.length,rate);
    const signal = source.buffer.getChannelData(0);
    signal[start] = .125;
    for (let i=burst; i<burst+rate*.75; i++) signal[i] = Math.sin(2*Math.PI*1000*(i-burst)/rate);
    const stages = gains.map(v => new GainNode(ctx,{gain:v}));
    source.connect(stages[0]!).connect(stages[1]!).connect(stages[2]!).connect(a.input);
    a.output.connect(b.input);
    b.output.connect(stages[3]!).connect(stages[4]!);
    const {limiter,guard} = createOutputProtection(ctx);
    const taps = ctx.createChannelMerger(2);
    stages[4]!.connect(taps,0,0);
    stages[4]!.connect(limiter).connect(guard).connect(taps,0,1);
    taps.connect(ctx.destination);
    source.start();
    const out = await ctx.startRendering();
    const before = out.getChannelData(0), after = out.getChannelData(1);
    const error = inspectImpulse(before.subarray(start,burst),rate,[...tonal,...local],
      .125 * 10 ** (expectedGain/20));
    const peak = (samples:Float32Array) => {
      const value = samples.subarray(burst).reduce((v,x)=>Math.max(v,Math.abs(x)),0);
      if (!Number.isFinite(value) || !value) throw new Error('Invalid output');
      return 20*Math.log10(value);
    };
    return {branch, expectedGain, max:error.max, before:peak(before), after:peak(after), ceilingExceeded:peak(after) > -.499};
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
