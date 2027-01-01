import { computeModeResponseForWavelet, type WaveletModeResponseInput } from './exportHelpers.ts';
import { createLogGrid } from './grid.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { deviation } from './accuracy.ts';
import type { PEQFilter } from '../types/index.ts';

// Independent verification grid includes narrow local centres missed by 48 PPO.
export function auditPEQ(input: Omit<WaveletModeResponseInput,'freqs'>, filters: PEQFilter[]) {
  const local = input.mode === 'tasteOnly' ? [] : input.layerBFilters.filter(f=>f.enabled);
  const upperHz = Math.min(20000, (input.sampleRate ?? DEFAULT_SAMPLE_RATE) / 2);
  const centers = local.map(f=>f.fc).filter(fc => fc > 0 && fc <= upperHz);
  const freqs = Float64Array.from(new Set([...createLogGrid(20,upperHz,192),upperHz,...centers])).sort();
  const expected = computeModeResponseForWavelet({...input,freqs});
  const actual = cascadeMagnitudeDb(filters,freqs,input.sampleRate);
  const error = deviation(freqs,actual,expected);
  const localMax = Math.max(0,...centers.map(fc=>Math.abs(error.delta[freqs.indexOf(fc)]!)));
  return {localMax,hasLocal:centers.length>0,error,freqs,actual,expected};
}
