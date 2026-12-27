import { describe, expect, it } from 'vitest';
import {
  createBlindABSession,
  evaluateBlindAB,
  getTrialSlotAuditionMode,
  recordBlindABChoice,
} from '../index.ts';

describe('Randomized 3-Trial Blind A/B Verification Gate', () => {
  it('shuffles slotA / slotB across both orientations deterministically and masks baseline mode', () => {
    const seq = [0.2, 0.8, 0.1]; // A=tuned, B=tuned, A=tuned
    let idx = 0;
    const rng = () => seq[idx++] ?? 0.5;

    const withLayer0 = createBlindABSession(true, rng, 3);
    expect(withLayer0).toHaveLength(3);
    expect(withLayer0[0]!.slotA).toBe('tuned');
    expect(withLayer0[0]!.slotB).toBe('baseline');
    expect(withLayer0[1]!.slotA).toBe('baseline');
    expect(withLayer0[1]!.slotB).toBe('tuned');
    expect(getTrialSlotAuditionMode(withLayer0[0]!, 'A')).toBe('tuned');
    expect(getTrialSlotAuditionMode(withLayer0[0]!, 'B')).toBe('jm1Base');

    // Without Layer 0, baseline falls back to 'raw'
    const noLayer0 = createBlindABSession(false, () => 0.1, 3);
    expect(getTrialSlotAuditionMode(noLayer0[0]!, 'B')).toBe('raw');
  });

  it('scores >= 2/3 tuned picks as tuned_preferred (weight 1.0, verified) and does not mutate input trials', () => {
    const initial = createBlindABSession(true, () => 0.2, 3); // slotA = tuned, slotB = baseline
    const t1 = recordBlindABChoice(initial, 0, 'A'); // tuned
    const t2 = recordBlindABChoice(t1, 1, 'B'); // baseline
    const t3 = recordBlindABChoice(t2, 2, 'A'); // tuned

    // Pure immutability check
    expect(initial[0]!.chosenSlot).toBeNull();

    const result = evaluateBlindAB(t3, false);
    expect(result).toEqual({
      outcome: 'tuned_preferred',
      qualityWeight: 1.0,
      blindVerified: true,
      tunedWins: 2,
      baselineWins: 1,
      completedTrials: 3,
    });
  });

  it('scores >= 2/3 baseline picks as baseline_preferred (weight 1.0, verified)', () => {
    const initial = createBlindABSession(true, () => 0.9, 3); // slotA = baseline, slotB = tuned
    const done = recordBlindABChoice(
      recordBlindABChoice(recordBlindABChoice(initial, 0, 'A'), 1, 'A'),
      2,
      'B',
    );

    const result = evaluateBlindAB(done, false);
    expect(result).toEqual({
      outcome: 'baseline_preferred',
      qualityWeight: 1.0,
      blindVerified: true,
      tunedWins: 1,
      baselineWins: 2,
      completedTrials: 3,
    });
  });

  it('scores skipped sessions as skipped with qualityWeight = 0.5 and blindVerified = false', () => {
    const initial = createBlindABSession(false, () => 0.2, 3);
    const partial = recordBlindABChoice(initial, 0, 'A');

    const result = evaluateBlindAB(partial, true);
    expect(result.outcome).toBe('skipped');
    expect(result.qualityWeight).toBe(0.5);
    expect(result.blindVerified).toBe(false);
    expect(result.completedTrials).toBe(1);
  });
});
