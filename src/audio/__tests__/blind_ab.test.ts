import { describe, expect, it } from 'vitest';
import {
  BLIND_AB_MIN_AUDITION_MS,
  BLIND_AB_TRIAL_COUNT,
  canConfirmBlindABTrial,
  CATCH_FAIL_SAVE_WEIGHT,
  createBlindABSession,
  evaluateBlindAB,
  getBlindABSlotRouting,
  getTrialSlotAuditionMode,
  INCONCLUSIVE_SAVE_WEIGHT,
  LOSING_TUNED_SAVE_WEIGHT,
  recordBlindABChoice,
  resolveBlindABSaveMetadata,
  resolveRecommendedBlindABLoopPreset,
} from '../index.ts';

describe('Randomized 5-Trial Blind A/B Verification Gate (Unanimous 5/5 Guard)', () => {
  it('defaults to BLIND_AB_TRIAL_COUNT (5), balances & shuffles slotA/slotB, and masks baseline mode', () => {
    const seq = [0.2, 0.8, 0.1, 0.9, 0.3, 0.6];
    let idx = 0;
    const rng = () => seq[idx++ % seq.length] ?? 0.5;

    const withLayer0 = createBlindABSession(true, rng);
    expect(withLayer0).toHaveLength(BLIND_AB_TRIAL_COUNT);
    expect(BLIND_AB_TRIAL_COUNT).toBe(5);
    const tunedOnA = withLayer0.filter((t) => t.slotA === 'tuned').length;
    expect(tunedOnA).toBeGreaterThanOrEqual(2);
    expect(tunedOnA).toBeLessThanOrEqual(3);
    for (const tr of withLayer0) {
      expect(tr.slotA).not.toBe(tr.slotB);
      expect(getTrialSlotAuditionMode(tr, tr.slotA === 'tuned' ? 'A' : 'B')).toBe('tuned');
      expect(getTrialSlotAuditionMode(tr, tr.slotA === 'baseline' ? 'A' : 'B')).toBe('jm1Base');
    }

    // Without Layer 0, baseline falls back to 'raw'
    const noLayer0 = createBlindABSession(false, () => 0.1);
    expect(noLayer0).toHaveLength(BLIND_AB_TRIAL_COUNT);
    const baseSlot = noLayer0[0]!.slotA === 'baseline' ? 'A' : 'B';
    expect(getTrialSlotAuditionMode(noLayer0[0]!, baseSlot)).toBe('raw');
  });

  it('blocks Confirm without music loaded, without auditioning both A and B for >= 3s, and scores empty trials as unverified weight 0', () => {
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

    // Duration guard: < 3000 ms on either slot blocks confirm
    expect(
      canConfirmBlindABTrial({
        hasTrack: true,
        auditionedA: true,
        auditionedB: true,
        auditionMsA: BLIND_AB_MIN_AUDITION_MS,
        auditionMsB: 1500,
        selectedChoice: 'A',
      }),
    ).toBe(false);

    // Duration guard: >= 3000 ms on both slots + explicit choice allows confirm
    expect(
      canConfirmBlindABTrial({
        hasTrack: true,
        auditionedA: true,
        auditionedB: true,
        auditionMsA: BLIND_AB_MIN_AUDITION_MS,
        auditionMsB: BLIND_AB_MIN_AUDITION_MS,
        selectedChoice: 'tie',
      }),
    ).toBe(true);

    // Empty trials list -> NEVER verified, qualityWeight === 0
    const emptyEval = evaluateBlindAB([], false);
    expect(emptyEval.blindVerified).toBe(false);
    expect(emptyEval.qualityWeight).toBe(0);
    expect(emptyEval.completedTrials).toBe(0);

    // Unanswered trials -> NEVER verified, qualityWeight === 0
    const unplayed = createBlindABSession(true, () => 0.2);
    const unplayedEval = evaluateBlindAB(unplayed, false);
    expect(unplayedEval.blindVerified).toBe(false);
    expect(unplayedEval.qualityWeight).toBe(0);
  });

  it('strictly excludes Layer B from both Blind A/B taste-check slots (Layer 0 vs Layer 0 + Layer A only)', () => {
    const trials = createBlindABSession(true, () => 0.2);
    const t0 = trials[0]!;
    const tunedSlot = t0.slotA === 'tuned' ? 'A' : 'B';
    const baseSlot = tunedSlot === 'A' ? 'B' : 'A';
    const routeTuned = getBlindABSlotRouting(t0, tunedSlot);
    const routeBase = getBlindABSlotRouting(t0, baseSlot);

    expect(routeTuned.layerBBypassed).toBe(true);
    expect(routeBase.layerBBypassed).toBe(true);
    expect(routeTuned.preview10Band).toBe(false);
    expect(routeBase.preview10Band).toBe(false);
    expect(routeTuned.auditionMode).toBe('tuned');
    expect(routeBase.auditionMode).toBe('jm1Base');
  });

  it('requires unanimous 5/5 tuned picks for tuned_preferred (weight 1.0, verified) and does not mutate input trials', () => {
    const initial = createBlindABSession(true, () => 0.2);
    let current = initial;
    for (let i = 0; i < BLIND_AB_TRIAL_COUNT; i++) {
      const slot = current[i]!.slotA === 'tuned' ? 'A' : 'B';
      current = recordBlindABChoice(current, i, slot);
    }

    expect(initial[0]!.chosenSlot).toBeNull();

    const result = evaluateBlindAB(current, false);
    expect(result).toEqual({
      outcome: 'tuned_preferred',
      qualityWeight: 1.0,
      blindVerified: true,
      tunedWins: 5,
      baselineWins: 0,
      tieCount: 0,
      completedTrials: 5,
      totalTrials: 5,
    });
  });

  it('marks 4/5 split (0 ties) and fewer-than-5 unanimous runs as inconclusive (unverified)', () => {
    const initial = createBlindABSession(true, () => 0.2);
    let fourOfFive = initial;
    for (let i = 0; i < BLIND_AB_TRIAL_COUNT; i++) {
      const pickTuned = i !== 2;
      const slot =
        fourOfFive[i]!.slotA === (pickTuned ? 'tuned' : 'baseline') ? 'A' : 'B';
      fourOfFive = recordBlindABChoice(fourOfFive, i, slot);
    }

    const splitEval = evaluateBlindAB(fourOfFive, false);
    expect(splitEval).toEqual({
      outcome: 'inconclusive',
      qualityWeight: INCONCLUSIVE_SAVE_WEIGHT,
      blindVerified: false,
      tunedWins: 4,
      baselineWins: 1,
      tieCount: 0,
      completedTrials: 5,
      totalTrials: 5,
    });

    // 3/3 unanimous is still < BLIND_AB_TRIAL_COUNT -> inconclusive
    const shortSession = createBlindABSession(true, () => 0.2, 3);
    let threeOfThree = shortSession;
    for (let i = 0; i < 3; i++) {
      const slot = threeOfThree[i]!.slotA === 'tuned' ? 'A' : 'B';
      threeOfThree = recordBlindABChoice(threeOfThree, i, slot);
    }
    const shortEval = evaluateBlindAB(threeOfThree, false);
    expect(shortEval.outcome).toBe('inconclusive');
    expect(shortEval.blindVerified).toBe(false);
    expect(shortEval.qualityWeight).toBeLessThanOrEqual(0.4);
  });

  it('never marks a losing Tuned profile as blindVerified when Baseline wins 5/5', () => {
    const initial = createBlindABSession(true, () => 0.9);
    let done = initial;
    for (let i = 0; i < BLIND_AB_TRIAL_COUNT; i++) {
      const slot = done[i]!.slotA === 'baseline' ? 'A' : 'B';
      done = recordBlindABChoice(done, i, slot);
    }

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

  it('inserts an identical-EQ catch trial and blocks verification if listener fails catch trial', () => {
    const session = createBlindABSession(true, () => 0.4, BLIND_AB_TRIAL_COUNT, {
      includeCatchTrial: true,
    });
    expect(session).toHaveLength(BLIND_AB_TRIAL_COUNT + 1);
    const catchTrials = session.filter((t) => t.isCatchTrial);
    expect(catchTrials).toHaveLength(1);
    expect(catchTrials[0]!.slotA).toBe(catchTrials[0]!.slotB);

    // Case 1: 5/5 tuned + honest 'tie' on catch trial -> verified (weight 1.0)
    let passed = session;
    for (let i = 0; i < passed.length; i++) {
      const tr = passed[i]!;
      const pick = tr.isCatchTrial ? 'tie' : tr.slotA === 'tuned' ? 'A' : 'B';
      passed = recordBlindABChoice(passed, i, pick);
    }
    const passedEval = evaluateBlindAB(passed, false);
    expect(passedEval.outcome).toBe('tuned_preferred');
    expect(passedEval.blindVerified).toBe(true);
    expect(passedEval.qualityWeight).toBe(1.0);
    expect(passedEval.catchTrialPassed).toBe(true);

    // Case 2: 5/5 tuned + failed catch trial (picked 'A' on identical EQ) -> NOT verified
    let failed = session;
    for (let i = 0; i < failed.length; i++) {
      const tr = failed[i]!;
      const pick = tr.isCatchTrial ? 'A' : tr.slotA === 'tuned' ? 'A' : 'B';
      failed = recordBlindABChoice(failed, i, pick);
    }
    const failedEval = evaluateBlindAB(failed, false);
    expect(failedEval.outcome).toBe('inconclusive');
    expect(failedEval.blindVerified).toBe(false);
    expect(failedEval.qualityWeight).toBe(CATCH_FAIL_SAVE_WEIGHT);
    expect(failedEval.catchTrialPassed).toBe(false);
  });

  it('supports No Difference (tie) picks cleanly without false verification', () => {
    const initial = createBlindABSession(true, () => 0.2);
    let tied = initial;
    tied = recordBlindABChoice(tied, 0, 'tie');
    tied = recordBlindABChoice(tied, 1, 'tie');
    tied = recordBlindABChoice(tied, 2, 'A');
    tied = recordBlindABChoice(tied, 3, 'A');
    tied = recordBlindABChoice(tied, 4, 'A');

    const result = evaluateBlindAB(tied, false);
    expect(result.outcome).toBe('inconclusive');
    expect(result.blindVerified).toBe(false);
    expect(result.tieCount).toBe(2);
    expect(result.completedTrials).toBe(5);
  });

  it('scores skipped sessions as skipped with qualityWeight = 0.5 and blindVerified = false', () => {
    const initial = createBlindABSession(false, () => 0.2);
    const partial = recordBlindABChoice(initial, 0, 'A');

    const result = evaluateBlindAB(partial, true);
    expect(result.outcome).toBe('skipped');
    expect(result.qualityWeight).toBe(0.5);
    expect(result.blindVerified).toBe(false);
    expect(result.completedTrials).toBe(1);
  });

  it('auto-selects the relevant Smart Loop excerpt for Blind A/B while preserving explicit user Smart Loops', () => {
    // 1. Always preserve an explicitly active Smart Loop from Laras
    expect(
      resolveRecommendedBlindABLoopPreset('bass', { bass: 0, tilt: 2.0, vocal: 2.0, air: 2.0 }),
    ).toBe('bass');
    expect(
      resolveRecommendedBlindABLoopPreset('vocal', { bass: 4.0, tilt: 0, vocal: 0, air: 0 }),
    ).toBe('vocal');
    expect(
      resolveRecommendedBlindABLoopPreset('treble', { bass: 0, tilt: 0, vocal: 0, air: 0 }),
    ).toBe('treble');

    // 2. From 'full', auto-focus a single adjusted axis
    expect(
      resolveRecommendedBlindABLoopPreset('full', { bass: 3.0, tilt: 0, vocal: 0, air: 0 }),
    ).toBe('bass');
    expect(
      resolveRecommendedBlindABLoopPreset('full', { bass: 0, tilt: 0, vocal: -1.5, air: 0 }),
    ).toBe('vocal');
    expect(
      resolveRecommendedBlindABLoopPreset('full', { bass: 0, tilt: 0, vocal: 0, air: 2.0 }),
    ).toBe('treble');

    // 3. Dominant single axis (>= 1.0 dB and >= 2x runner-up) auto-focuses that axis
    expect(
      resolveRecommendedBlindABLoopPreset('full', { bass: 3.0, tilt: 0, vocal: 0.5, air: 0 }),
    ).toBe('bass');

    // 4. Broad tilt, balanced multi-band adjustments, or flat Layer A keep 'full'
    expect(
      resolveRecommendedBlindABLoopPreset('full', { bass: 2.5, tilt: -1.0, vocal: 0, air: 0 }),
    ).toBe('full');
    expect(
      resolveRecommendedBlindABLoopPreset('full', { bass: 2.0, tilt: 0, vocal: 1.5, air: 0 }),
    ).toBe('full');
    expect(
      resolveRecommendedBlindABLoopPreset('full', { bass: 0, tilt: 0, vocal: 0, air: 0 }),
    ).toBe('full');
  });
});
