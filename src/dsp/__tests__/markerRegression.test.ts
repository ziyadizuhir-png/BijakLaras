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
