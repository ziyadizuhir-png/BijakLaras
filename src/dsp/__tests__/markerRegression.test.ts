import { describe, expect, it } from 'vitest';
import { evaluateStartTopEndMarkers, peakAudit } from '../layerB.ts';
import { referenceDb } from '../reference.ts';

describe.each([44100, 48000, 88200, 96000])('Peak/Dip markers at %i Hz', (sampleRate) => {
  const fixtures = [1000, 6000, 12000].flatMap(fc =>
    [1, 3, 5, 10, 16].flatMap(q => [6, -18].map(gain => ({ fc, q, gain }))));

  it.each(fixtures)('matches half-gain edges and preserves direction: $fc Hz, Q$q, $gain dB', ({ fc, q, gain }) => {
    const filter = { id: 'fixture', type: 'PK' as const, enabled: true, fc, q, gain };
    const kind = gain > 0 ? 'peak' : 'dip';
    function edge(low: number, high: number, rising: boolean) {
      for (let step = 0; step < 65; step++) {
        const mid = (low + high) / 2;
        const fraction = referenceDb([filter], Float64Array.of(mid), sampleRate)[0]! / gain;
        if ((fraction < 0.5) === rising) low = mid;
        else high = mid;
      }
      return (low + high) / 2;
    }
    const low = edge(1, fc, true);
    const high = edge(fc, sampleRate * 0.49999, false);
    const audit = peakAudit(filter, [filter], sampleRate);
    if (!audit) throw new Error('Expected an audit for an enabled peaking filter');
    expect(Math.abs(audit.low - low)).toBeLessThan(1e-5);
    expect(Math.abs(audit.high - high)).toBeLessThan(1e-5);
    const evaluate = (startHz: number, endHz: number) =>
      evaluateStartTopEndMarkers({ startHz, topHz: fc, endHz, kind, sampleRate });
    const forward = evaluate(low, high);
    const reverse = evaluate(high, low);
    expect(reverse.ok).toBe(forward.ok);
    if (forward.ok && reverse.ok) {
      expect(reverse.estimatedQ).toBe(forward.estimatedQ);
    }
  });
});

describe('Marker Q sensitivity and rejection controls (raw vs limited vs rejected)', () => {
  const workedControls = [
    { startHz: 7600, topHz: 8000, endHz: 8400, rawQ: 8.258, appliedQ: 8.3, clamped: false },
    { startHz: 7500, topHz: 8000, endHz: 8500, rawQ: 6.601, appliedQ: 6.6, clamped: false },
    { startHz: 7700, topHz: 8000, endHz: 8300, rawQ: 11.018, appliedQ: 10.0, clamped: true },
  ];

  it.each(workedControls)(
    'reports raw Q ($rawQ), applied Q ($appliedQ), and clamped ($clamped) for $startHz/$topHz/$endHz Hz at 48 kHz',
    ({ startHz, topHz, endHz, rawQ, appliedQ, clamped }) => {
      const forward = evaluateStartTopEndMarkers({ startHz, topHz, endHz, kind: 'peak', sampleRate: 48000 });
      const reverse = evaluateStartTopEndMarkers({ startHz: endHz, topHz, endHz: startHz, kind: 'peak', sampleRate: 48000 });
      expect(forward.ok).toBe(true);
      expect(reverse.ok).toBe(true);
      if (forward.ok && reverse.ok) {
        expect(forward.rawEstimatedQ).toBeCloseTo(rawQ, 2);
        expect(forward.estimatedQ).toBe(appliedQ);
        expect(forward.wasQClamped).toBe(clamped);
        expect(reverse.rawEstimatedQ).toBe(forward.rawEstimatedQ);
        expect(reverse.estimatedQ).toBe(forward.estimatedQ);
        expect(reverse.wasQClamped).toBe(forward.wasQClamped);
      }
    },
  );

  const rejectedControls = [
    { name: 'coincident start & top', startHz: 8000, topHz: 8000, endHz: 8400 },
    { name: 'coincident top & end', startHz: 7600, topHz: 8000, endHz: 8000 },
    { name: 'coincident start & end', startHz: 8000, topHz: 8000, endHz: 8000 },
    { name: 'top below start/end', startHz: 7800, topHz: 7600, endHz: 8200 },
    { name: 'top above start/end', startHz: 7800, topHz: 8400, endHz: 8200 },
    { name: 'bandwidth too narrow (< 0.03 oct)', startHz: 7950, topHz: 8000, endHz: 8050 },
    { name: 'bandwidth too wide (> 2.0 oct)', startHz: 1000, topHz: 2500, endHz: 5000 },
    { name: 'out-of-range frequency (< 20 Hz)', startHz: 15, topHz: 100, endHz: 200 },
    { name: 'out-of-range frequency (> 16 kHz)', startHz: 14000, topHz: 15000, endHz: 16500 },
    { name: 'non-finite marker', startHz: Number.NaN, topHz: 8000, endHz: 8400 },
  ];

  it.each(rejectedControls)('rejects $name symmetrically in both directions', ({ startHz, topHz, endHz }) => {
    const forward = evaluateStartTopEndMarkers({ startHz, topHz, endHz, kind: 'peak', sampleRate: 48000 });
    const reverse = evaluateStartTopEndMarkers({ startHz: endHz, topHz, endHz: startHz, kind: 'peak', sampleRate: 48000 });
    expect(forward.ok).toBe(false);
    expect(reverse.ok).toBe(false);
  });
});
