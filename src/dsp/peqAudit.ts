import { computeModeResponseForWavelet, type WaveletModeResponseInput } from './exportHelpers.ts';
import { createLogGrid, interpolateLogLinear } from './grid.ts';
import { cascadeMagnitudeDb, DEFAULT_SAMPLE_RATE } from './biquad.ts';
import { deviation } from './accuracy.ts';
import { buildIntendedTarget, type JointSource } from './intended.ts';
import type { ConsolidationResult, PEQFilter } from '../types/index.ts';

type AuditInput = Omit<WaveletModeResponseInput, 'freqs'>;
type DeviceCorrection = { freqs: Float64Array; db: Float64Array };

export function auditConsolidatedPEQ(
  input: AuditInput & { joint?: JointSource },
  result: Pick<ConsolidationResult, 'filters' | 'allocationStrategy'>,
) {
  // A requested Joint Fit may fall back. A frozen result has no live target.
  if (result.allocationStrategy === 'joint' && input.joint && input.mode !== 'sweepOnly') {
    const local = input.mode === 'full'
      ? input.layerBFilters.filter(f => f.enabled && Math.abs(f.gain) > 1e-9) : [];
    const intent = buildIntendedTarget(input.joint, input.layerA, local,
      input.sampleRate ?? DEFAULT_SAMPLE_RATE);
    if (intent) {
      return auditPEQ({...input, layerBFilters: local}, result.filters,
        {freqs: intent.prepared.freqs, db: intent.correction});
    }
  }
  return auditPEQ(input, result.filters);
}

// Independent verification grid includes narrow local centres missed by 48 PPO.
export function auditPEQ(input: AuditInput, filters: PEQFilter[], correction?: DeviceCorrection) {
  const local = input.mode === 'tasteOnly' ? [] : input.layerBFilters.filter(f=>f.enabled);
  const upperHz = Math.min(20000, (input.sampleRate ?? DEFAULT_SAMPLE_RATE) / 2);
  const centers = local.map(f=>f.fc).filter(fc => fc > 0 && fc <= upperHz);
  const freqs = Float64Array.from(new Set([...createLogGrid(20,upperHz,192),upperHz,...centers])).sort();
  // Interpolate the sampled device correction only; evaluate the manual
  // filters on the audit grid so narrow Peak & Dip targets stay exact at Fc.
  const expected = computeModeResponseForWavelet({...input,freqs,
    layer0Filters: correction ? [] : input.layer0Filters});
  if (correction) {
    const db = interpolateLogLinear(correction.freqs, correction.db, freqs).spl;
    for (let i = 0; i < expected.length; i++) expected[i] = expected[i]! + db[i]!;
  }
  const actual = cascadeMagnitudeDb(filters,freqs,input.sampleRate);
  const error = deviation(freqs,actual,expected);
  const localMax = Math.max(0,...centers.map(fc=>Math.abs(error.delta[freqs.indexOf(fc)]!)));
  return {localMax,hasLocal:centers.length>0,error,freqs,actual,expected,
    reference: correction ? 'joint' as const : 'engine' as const};
}
