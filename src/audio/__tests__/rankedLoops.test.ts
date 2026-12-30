import { describe, it, expect } from 'vitest';
import { analyzeSmartLoopsFromMono } from '../smartLoopMath.ts';
import { rankTracks, scanTracks } from '../rankedLoops.ts';

const rate = 32000;
function track(...tones: number[]) {
  const pcm = Float32Array.from({length: rate * 15}, (_, i) =>
    tones.reduce((s, hz) => s + .15 * Math.sin(2 * Math.PI * i * hz / rate), 0));
  return analyzeSmartLoopsFromMono(pcm, rate);
}

describe('ranked Smart Loop', () => {
  it('selects one winner per song, independently for each category', () => {
    const a = track(90), b = track(1500), c = track(8000), mix = track(90,1500,8000);
    const list = [b,c,a].map(analysis => ({analysis}));
    expect(rankTracks(list,'bass')[0]?.analysis).toBe(a);
    expect(rankTracks(list,'vocal')[0]?.analysis).toBe(b);
    expect(rankTracks(list,'treble')[0]?.analysis).toBe(c);
    expect(rankTracks([...list.slice(0,2), {analysis:mix}],'full')[0]?.analysis).toBe(mix);
    expect(mix.balanced.endSec - mix.balanced.startSec).toBeCloseTo(12,0);
    expect(mix.windows.full).toEqual({startSec:0,endSec:15});
    expect(list[0]?.analysis).toBe(b);
    expect(rankTracks([list[1]!,{analysis:c}], 'full')[0]).toBe(list[1]);
  });
  it('scans serially, skips corrupt and silent files and rejects oversized sets', async () => {
    const files = ['a','bad','silent'].map(name=>new File([], name));
    let busy = 0, peak = 0;
    const scan = async (f: File) => {
      peak = Math.max(peak, ++busy);
      await Promise.resolve();
      busy--;
      if (f.name === 'bad') throw Error();
      return f.name === 'silent' ? track() : track(90);
    };
    expect((await scanTracks(files, scan, () => true)).map(x=>x.file.name)).toEqual(['a']);
    expect(peak).toBe(1);
    expect(await scanTracks(files,scan,()=>false)).toEqual([]);
    await expect(scanTracks([...files,files[0]!],scan,()=>true)).rejects.toThrow();
  });
});
