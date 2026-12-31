import { expect, it, vi } from 'vitest';
import { createIirRack } from '../iirRack.ts';
import { biquadCoeffs } from '../../dsp/biquad.ts';
import { benchmarkFilters } from '../../dsp/accuracy.ts';

it.each([44100,48000,96000])('preserves shelf Q, reuses identical chains and disconnects bypass at %i', sampleRate => {
  const disconnect = vi.fn();
  const node = () => ({ connect: vi.fn(), disconnect, gain: {value:1,
    cancelScheduledValues:vi.fn(),setValueAtTime:vi.fn(),linearRampToValueAtTime:vi.fn()} });
  const createIIRFilter = vi.fn(node);
  const rack = createIirRack({sampleRate,currentTime:0,state:'suspended',
    createGain:node,createIIRFilter} as unknown as BaseAudioContext,16);
  const filters = benchmarkFilters();
  rack.setFilters(filters);
  rack.setFilters(filters);
  const c = biquadCoeffs(filters[6]!,sampleRate);
  expect(createIIRFilter).toHaveBeenCalledTimes(7);
  expect(createIIRFilter).toHaveBeenLastCalledWith([c.b0,c.b1,c.b2],[1,c.a1,c.a2]);
  rack.setFilters([]);
  expect(disconnect).toHaveBeenCalledTimes(4);
  rack.dispose();
});
