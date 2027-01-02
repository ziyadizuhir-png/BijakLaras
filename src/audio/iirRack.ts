import type { PEQFilter } from '../types/index.ts';
import { biquadCoeffs } from '../dsp/biquad.ts';

// Native shelf Biquads ignore Q. IIR coefficients are immutable, so swap
// complete cascades with complementary linear ramps, including bypass.
export function createIirRack(ctx: BaseAudioContext, maxSlots: number) {
  const input = ctx.createGain(), output = ctx.createGain();
  const paths = new Set<{ first: AudioNode; end: GainNode; retireAt: number }>();
  let key = '';
  let cleanup: ReturnType<typeof setTimeout> | undefined;
  function collect() {
    cleanup = undefined;
    let pending = false;
    for (const path of paths) {
      if (path.retireAt <= ctx.currentTime) {
        input.disconnect(path.first);
        path.end.disconnect();
        paths.delete(path);
      } else if (Number.isFinite(path.retireAt)) pending = true;
    }
    if (pending && ctx.state === 'running') cleanup = setTimeout(collect, 40);
  }

  function setFilters(filters: readonly PEQFilter[], _sampleRate?: number, startAt = ctx.currentTime) {
    const active = filters.filter(f => f.enabled && Math.abs(f.gain) > 1e-9).slice(0,maxSlots);
    const next = JSON.stringify(active.map(f => [f.type,f.fc,f.gain,f.q]));
    if (key === next) return;
    const chain = active.map(f => {
      const c = biquadCoeffs(f,ctx.sampleRate);
      return ctx.createIIRFilter([c.b0,c.b1,c.b2],[1,c.a1,c.a2]);
    });
    const end = ctx.createGain();
    const first = chain[0] ?? end;
    chain.forEach((node,i) => node.connect(chain[i+1] ?? end));
    const now = ctx.currentTime;
    const start = Math.max(startAt, now);
    const until = start + (ctx.state === 'running' || start > now ? .022 : 0);
    for (const path of paths) {
      if (path.retireAt <= now) continue;
      const gain = path.end.gain;
      const level = gain.value;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(level,now);
      if (start > now) gain.setValueAtTime(level,start);
      gain.linearRampToValueAtTime(0,until);
      path.retireAt = until;
    }
    end.gain.setValueAtTime(paths.size && until > now ? 0 : 1,now);
    if (start > now) end.gain.setValueAtTime(0,start);
    end.gain.linearRampToValueAtTime(1,until);
    input.connect(first);
    end.connect(output);
    paths.add({first,end,retireAt:Infinity});
    key = next;
    if (cleanup !== undefined) clearTimeout(cleanup);
    collect();
  }
  setFilters([]);
  return {input,output,setFilters,dispose() {
    if (cleanup !== undefined) clearTimeout(cleanup);
    input.disconnect();
    for (const path of paths) path.end.disconnect();
    paths.clear();
    output.disconnect();
  }};
}
