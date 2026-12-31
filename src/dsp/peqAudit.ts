import { computeModeResponseForWavelet, type WaveletModeResponseInput } from './exportHelpers.ts';
import { createLogGrid } from './grid.ts';
import { cascadeMagnitudeDb } from './biquad.ts';
import { deviation } from './accuracy.ts';
import type { PEQFilter } from '../types/index.ts';

// Independent verification grid includes narrow local centres missed by 48 PPO.
export function auditPEQ(input: Omit<WaveletModeResponseInput,'freqs'>, filters: PEQFilter[]) {
  const local = input.mode === 'tasteOnly' ? [] : input.layerBFilters.filter(f=>f.enabled);
  const centers = local.map(f=>f.fc);
  const freqs = Float64Array.from(new Set([...createLogGrid(20,20000,192),...centers])).sort();
  const expected = computeModeResponseForWavelet({...input,freqs});
  const actual = cascadeMagnitudeDb(filters,freqs,input.sampleRate);
  const error = deviation(freqs,actual,expected);
  const localMax = Math.max(0,...centers.map(fc=>Math.abs(error.delta[freqs.indexOf(fc)]!)));
  return {localMax,hasLocal:centers.length>0,error,freqs,actual,expected};
}
