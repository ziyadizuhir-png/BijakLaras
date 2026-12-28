import { describe, expect, it } from 'vitest';
import {
  canConfirmBlindABTrial,
  createBlindABSession,
  evaluateBlindAB,
  getBlindABSlotRouting,
  getTrialSlotAuditionMode,
  LOSING_TUNED_SAVE_WEIGHT,
  recordBlindABChoice,
  resolveBlindABSaveMetadata,
} from '../index.ts';

describe('Randomized 3-Trial Blind A/B Verification Gate (v1.0.1 Honesty Guards)', () => {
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

  it('blocks Confirm without music loaded or without auditioning both A and B, and scores empty trials as unverified weight 0', () => {
    // No music loaded -> Confirm MUST be blocked even if user clicks
    expect(
      canConfirmBlindABTrial({
        hasTrack: false,
        auditionedA: true,
        auditionedB: true,
        selectedChoice: 'A',
      }),
    ).toBe(false);

    // Music loaded, only A heard -> Confirm MUST be blocked
    expect(
      canConfirmBlindABTrial({
        hasTrack: true,
        auditionedA: true,
        auditionedB: false,
        selectedChoice: 'A',
      }),
    ).toBe(false);

    // Music loaded, both A and B heard, choice selected ('A', 'B', or 'tie') -> Confirm allowed
    expect(
      canConfirmBlindABTrial({
        hasTrack: true,
        auditionedA: true,
        auditionedB: true,
        selectedChoice: 'tie',
      }),
    ).toBe(true);

    // Empty trials list -> NEVER verified, qualityWeight === 0
    const emptyEval = evaluateBlindAB([], false);
    expect(emptyEval.blindVerified).toBe(false);
    expect(emptyEval.qualityWeight).toBe(0);
    expect(emptyEval.completedTrials).toBe(0);

    // Unanswered trials -> NEVER verified, qualityWeight === 0
    const unplayed = createBlindABSession(true, () => 0.2, 3);
    const unplayedEval = evaluateBlindAB(unplayed, false);
    expect(unplayedEval.blindVerified).toBe(false);
    expect(unplayedEval.qualityWeight).toBe(0);
  });

  it('strictly excludes Layer B from both Blind A/B taste-check slots (Layer 0 vs Layer 0 + Layer A only)', () => {
    const trials = createBlindABSession(true, () => 0.2, 3);
    const routeA = getBlindABSlotRouting(trials[0]!, 'A');
    const routeB = getBlindABSlotRouting(trials[0]!, 'B');

    expect(routeA.layerBBypassed).toBe(true);
    expect(routeB.layerBBypassed).toBe(true);
    expect(routeA.preview10Band).toBe(false);
    expect(routeB.preview10Band).toBe(false);
    expect(routeA.auditionMode).toBe('tuned');
    expect(routeB.auditionMode).toBe('jm1Base');
  });

  it('scores >= 2/3 tuned picks as tuned_preferred (weight 1.0, verified) and does not mutate input trials', () => {
    const initial = createBlindABSession(true, () => 0.2, 3); // slotA = tuned, slotB = baseline
    const t1 = recordBlindABChoice(initial, 0, 'A'); // tuned
    const t2 = recordBlindABChoice(t1, 1, 'B'); // baseline
    const t3 = recordBlindABChoice(t2, 2, 'A'); // tuned

    expect(initial[0]!.chosenSlot).toBeNull();

    const result = evaluateBlindAB(t3, false);
    expect(result).toEqual({
      outcome: 'tuned_preferred',
      qualityWeight: 1.0,
      blindVerified: true,
      tunedWins: 2,
      baselineWins: 1,
      tieCount: 0,
      completedTrials: 3,
      totalTrials: 3,
    });
  });

  it('never marks a losing Tuned profile as blindVerified when Baseline wins', () => {
    const initial = createBlindABSession(true, () => 0.9, 3); // slotA = baseline, slotB = tuned
    const done = recordBlindABChoice(
      recordBlindABChoice(recordBlindABChoice(initial, 0, 'A'), 1, 'A'),
      2,
      'B',
    );

    const evalRes = evaluateBlindAB(done, false);
    expect(evalRes.outcome).toBe('baseline_preferred');
    expect(evalRes.blindVerified).toBe(true);

    // Accepting winning baseline (saveAsNeutral = true) stays verified
    const acceptedBaseline = resolveBlindABSaveMetadata(evalRes, true);
    expect(acceptedBaseline).toEqual({ blindVerified: true, qualityWeight: 1.0 });

    // Overriding to save losing Tuned (saveAsNeutral = false) MUST be unverified with low weight
    const forcedTuned = resolveBlindABSaveMetadata(evalRes, false);
    expect(forcedTuned.blindVerified).toBe(false);
    expect(forcedTuned.qualityWeight).toBe(LOSING_TUNED_SAVE_WEIGHT);
    expect(forcedTuned.qualityWeight).toBeLessThan(0.5);
  });

  it('supports No Difference (tie) picks cleanly without false verification', () => {
    const initial = createBlindABSession(true, () => 0.2, 3);
    const tied = recordBlindABChoice(
      recordBlindABChoice(recordBlindABChoice(initial, 0, 'tie'), 1, 'tie'),
      2,
      'A',
    );

    const result = evaluateBlindAB(tied, false);
    expect(result.outcome).toBe('inconclusive');
    expect(result.blindVerified).toBe(false);
    expect(result.tieCount).toBe(2);
    expect(result.completedTrials).toBe(3);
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
