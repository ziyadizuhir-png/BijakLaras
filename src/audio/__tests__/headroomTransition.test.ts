import { expect, it, vi } from 'vitest';
import { DEFAULT_LAYER_A, createLogGrid } from '../../dsp/index.ts';
import { BijakLarasAudioEngine, createOutputProtection } from '../audioEngine.ts';
import { buildWorkletSlotCoeffs, RBJ_EQ_WORKLET_SOURCE } from '../rbjEqWorklet.ts';

it('discards a pending boost when bypass arrives before its worklet render time', () => {
  const clock = { currentTime: 0 };
  const Processor = new Function('AudioWorkletProcessor', 'sampleRate', 'registerProcessor', 'clock',
    'with (clock) {' + RBJ_EQ_WORKLET_SOURCE + '\nreturn BijakLarasRbjEqProcessor;}')(
    class { port = {}; }, 48000, () => {}, clock);
  const rack = new Processor({});
  const slots = buildWorkletSlotCoeffs([{ id: 'boost', type: 'HSC', fc: 1000, gain: 12, q: 1, enabled: true }], 48000);
  const render = (time: number) => {
    clock.currentTime = time;
    const input = new Float32Array(128);
    input[0] = 0.9;
    const output = new Float32Array(128);
    rack.process([[input]], [[output]]);
    return { input, output };
  };
  const post = (next: typeof slots, startAt: number) => rack.port.onmessage({ data: { type: 'setCoeffs', slots: next, startAt } });
  post(slots, 0.01);
  const before = render(0);
  expect(before.output).toEqual(before.input);
  post([], 0.005);
  const after = render(0.012);
  expect(after.output).toEqual(after.input);
  post(slots, 0.02);
  const due = render(0.021);
  expect(due.output[0]).toBeGreaterThan(due.input[0]!);
  expect(due.output.every(Number.isFinite)).toBe(true);
});

it('keeps the sample clip-guard curve within the existing configured ceiling', () => {
  const guard = { curve: new Float32Array(), oversample: '' };
  const ctx = { createWaveShaper: () => guard, createDynamicsCompressor: () => ({
    threshold: {}, knee: {}, ratio: {}, attack: {}, release: {},
  }) } as unknown as BaseAudioContext;
  createOutputProtection(ctx);
  expect(guard.oversample).toBe('none');
  const peak = Math.max(...guard.curve.map(Math.abs));
  const ceiling = 10 ** (-0.5 / 20);
  expect(peak).toBeCloseTo(ceiling, 6);
  expect(peak).toBeLessThanOrEqual(ceiling + 1e-5);
});

it('stages attenuation before an EQ boost and holds it through a rapid reversal', () => {
  const engine = new BijakLarasAudioEngine();
  const ctx = { currentTime: 1, sampleRate: 48000, state: 'running' };
  const gain = () => ({ value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn() });
  const preamp = gain();
  const rack = { setFilters: vi.fn() };
  Object.assign(engine, { ctx, branchAPreamp: { gain: preamp }, branchATonalRack: rack,
    branchALayerBRack: { setFilters: vi.fn() }, branchB10BandRack: { setFilters: vi.fn() },
    branchACrossfade: { gain: gain() }, branchBCrossfade: { gain: gain() },
    branchBPreamp: { gain: gain() }, abLoudnessMatchGain: { gain: gain() } });
  engine.updateRouting({ auditionMode: 'tuned', eqState: {
    layer0Filters: [{ id: 'boost', type: 'PK', fc: 1000, q: 1, gain: 10, enabled: true }],
    layerA: DEFAULT_LAYER_A, layerBFilters: [], freqs: createLogGrid(),
  } });
  const [, attenuatedAt] = preamp.linearRampToValueAtTime.mock.lastCall ?? [];
  expect(attenuatedAt).toBeGreaterThan(ctx.currentTime);
  expect(rack.setFilters.mock.lastCall?.[2]).toBeGreaterThanOrEqual(attenuatedAt);

  ctx.currentTime += 0.005;
  preamp.value = 0.8; // instantaneous level partway through the attenuation ramp
  engine.updateRouting({ auditionMode: 'raw' });
  expect(preamp.cancelScheduledValues).toHaveBeenLastCalledWith(ctx.currentTime);
  expect(preamp.setValueAtTime).toHaveBeenLastCalledWith(0.8, ctx.currentTime);
  expect(preamp.setTargetAtTime.mock.lastCall?.[1]).toBeGreaterThanOrEqual(ctx.currentTime + 0.022);
  expect(rack.setFilters.mock.lastCall?.[2]).toBe(ctx.currentTime);
  expect(rack.setFilters.mock.lastCall?.[0]).toEqual([]);
});
