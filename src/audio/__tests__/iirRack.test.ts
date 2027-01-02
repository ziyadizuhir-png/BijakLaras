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

it('replaces a scheduled fallback boost before it can fade in', () => {
  vi.useFakeTimers();
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1,
    cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() } });
  const createGain = vi.fn(node);
  const ctx = { sampleRate: 48000, currentTime: 1, state: 'running', createGain, createIIRFilter: node };
  const rack = createIirRack(ctx as unknown as BaseAudioContext, 16);
  try {
    rack.setFilters(benchmarkFilters(), ctx.sampleRate, 1.010);
    const boost = createGain.mock.results[3]!.value.gain;
    expect(boost.setValueAtTime).toHaveBeenLastCalledWith(0, 1.010);
    expect(boost.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, 1.032);
    ctx.currentTime = 1.005;
    boost.value = 0;
    rack.setFilters([], ctx.sampleRate, ctx.currentTime);
    expect(boost.cancelScheduledValues).toHaveBeenLastCalledWith(ctx.currentTime);
    expect(boost.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, ctx.currentTime + 0.022);
  } finally {
    rack.dispose();
    vi.useRealTimers();
  }
});
