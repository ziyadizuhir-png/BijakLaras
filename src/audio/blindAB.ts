/**
 * Randomized 5-Trial Unanimous Blind A/B Verification Gate logic (pure TypeScript).
 *
 * Scientific honesty guarantees:
 *  1. Music MUST be loaded and both Slot A & Slot B MUST be auditioned before confirming a trial.
 *  2. Empty / 0-completed-trial evaluation returns `blindVerified: false` and `qualityWeight: 0`.
 *  3. Taste comparison strictly isolates Layer B (`layerBBypassed: true`), comparing
 *     `Layer 0` (or `raw`) against `Layer 0 + Layer A` ONLY.
 *  4. Verification requires unanimous 5/5 agreement (`BLIND_AB_TRIAL_COUNT = 5`, p = 1/32 ≈ 3.1%).
 *     If Baseline wins and the user still insists on saving Tuned, `resolveBlindABSaveMetadata`
 *     forces `blindVerified: false` with low `qualityWeight` (0.25) — never transferring verified status.
 *  5. Supports an explicit `"Tiada Beza" / "No Difference"` (`'tie'`) option so users never guess randomly.
 */

import type { LayerAState } from '../types/index.ts';
import type { AuditionMode } from './math.ts';

export type BlindABExcerptPreset = 'full' | 'bass' | 'vocal' | 'treble';
export type BlindABRole = 'tuned' | 'baseline';
export type BlindABSlot = 'A' | 'B';
export type BlindABChoice = BlindABSlot | 'tie';
export type BlindABChosenRole = BlindABRole | 'tie';
export type BlindABOutcome =
  | 'tuned_preferred'
  | 'baseline_preferred'
  | 'inconclusive'
  | 'skipped';

export interface BlindABTrial {
  index: number;
  baselineMode: 'jm1Base' | 'raw';
  slotA: BlindABRole;
  slotB: BlindABRole;
  chosenSlot: BlindABChoice | null;
  chosenRole: BlindABChosenRole | null;
}

export interface BlindABEvaluation {
  outcome: BlindABOutcome;
  qualityWeight: number;
  blindVerified: boolean;
  tunedWins: number;
  baselineWins: number;
  tieCount: number;
  completedTrials: number;
  totalTrials: number;
}

export interface BlindABSlotRouting {
  auditionMode: AuditionMode;
  /** Strictly true during Blind A/B taste gate so Layer B Peak & Dip never skews tonal preference. */
  layerBBypassed: true;
  preview10Band: false;
}

export interface BlindABConfirmGuardInput {
  hasTrack: boolean;
  auditionedA: boolean;
  auditionedB: boolean;
  selectedChoice: BlindABChoice | null;
}

export const BLIND_AB_TRIAL_COUNT = 5;
export const LOSING_TUNED_SAVE_WEIGHT = 0.25;
export const INCONCLUSIVE_SAVE_WEIGHT = 0.35;
export const SKIPPED_SAVE_WEIGHT = 0.5;

/**
 * Pure guard enforcing that a Blind A/B trial can ONLY be confirmed when:
 *  - a local track is loaded (`hasTrack === true`),
 *  - both Slot A and Slot B have actually been auditioned (`auditionedA && auditionedB`), and
 *  - a choice ('A', 'B', or 'tie') has been selected.
 */
export function canConfirmBlindABTrial(input: BlindABConfirmGuardInput): boolean {
  return (
    input.hasTrack &&
    input.auditionedA &&
    input.auditionedB &&
    input.selectedChoice !== null
  );
}

/**
 * Creates a randomized 5-trial Blind A/B session (`BLIND_AB_TRIAL_COUNT = 5`).
 */
export function createBlindABSession(
  hasLayer0: boolean,
  rng: () => number = Math.random,
  trialCount: number = BLIND_AB_TRIAL_COUNT,
): BlindABTrial[] {
  const safeCount = Math.max(1, Math.min(BLIND_AB_TRIAL_COUNT, Math.round(trialCount)));
  const baselineMode: 'jm1Base' | 'raw' = hasLayer0 ? 'jm1Base' : 'raw';
  const trials: BlindABTrial[] = [];

  for (let i = 0; i < safeCount; i++) {
    const aIsTuned = rng() < 0.5;
    trials.push({
      index: i,
      baselineMode,
      slotA: aIsTuned ? 'tuned' : 'baseline',
      slotB: aIsTuned ? 'baseline' : 'tuned',
      chosenSlot: null,
      chosenRole: null,
    });
  }

  return trials;
}

/**
 * Maps a masked slot ('A' or 'B') in a given trial to the underlying engine AuditionMode.
 */
export function getTrialSlotAuditionMode(trial: BlindABTrial, slot: BlindABSlot): AuditionMode {
  const role = slot === 'A' ? trial.slotA : trial.slotB;
  return role === 'tuned' ? 'tuned' : trial.baselineMode;
}

/**
 * Returns the complete engine routing for a Blind A/B taste-check slot.
 * Strictly forces `layerBBypassed: true` and `preview10Band: false` so Layer B sibilance cuts
 * NEVER contaminate Layer A tonal taste verification.
 */
export function getBlindABSlotRouting(trial: BlindABTrial, slot: BlindABSlot): BlindABSlotRouting {
  return {
    auditionMode: getTrialSlotAuditionMode(trial, slot),
    layerBBypassed: true,
    preview10Band: false,
  };
}

/**
 * Immutably records the user's chosen option ('A', 'B', or 'tie' = No Difference) for a trial index.
 */
export function recordBlindABChoice(
  trials: readonly BlindABTrial[],
  trialIndex: number,
  choice: BlindABChoice,
): BlindABTrial[] {
  return trials.map((trial, idx) => {
    if (idx !== trialIndex) return trial;
    const chosenRole: BlindABChosenRole =
      choice === 'tie' ? 'tie' : choice === 'A' ? trial.slotA : trial.slotB;
    return {
      ...trial,
      chosenSlot: choice,
      chosenRole,
    };
  });
}

/**
 * Evaluates completed (or skipped) Blind A/B trials to determine qualityWeight and verification status.
 *  - Empty / 0 completed trials (when not skipped): `blindVerified: false`, `qualityWeight: 0`.
 *  - Skipped: `blindVerified: false`, `qualityWeight: 0.5`.
 *  - Unanimous win across at least `BLIND_AB_TRIAL_COUNT` (5/5) trials: `tuned_preferred` or `baseline_preferred` (`blindVerified: true`, `1.0`).
 *  - Split decisions, ties, or fewer than `BLIND_AB_TRIAL_COUNT` trials: `inconclusive` (`blindVerified: false`, `0.35`).
 */
export function evaluateBlindAB(
  trials: readonly BlindABTrial[],
  skipped: boolean = false,
): BlindABEvaluation {
  let tunedWins = 0;
  let baselineWins = 0;
  let tieCount = 0;
  let completedTrials = 0;

  for (let i = 0; i < trials.length; i++) {
    const t = trials[i]!;
    if (t.chosenRole === 'tuned') {
      tunedWins++;
      completedTrials++;
    } else if (t.chosenRole === 'baseline') {
      baselineWins++;
      completedTrials++;
    } else if (t.chosenRole === 'tie') {
      tieCount++;
      completedTrials++;
    }
  }

  const totalTrials = trials.length;

  if (skipped) {
    return {
      outcome: 'skipped',
      qualityWeight: SKIPPED_SAVE_WEIGHT,
      blindVerified: false,
      tunedWins,
      baselineWins,
      tieCount,
      completedTrials,
      totalTrials,
    };
  }

  // Bug fix #2: empty / 0 completed trials can NEVER be verified or carry positive weight
  if (totalTrials === 0 || completedTrials === 0) {
    return {
      outcome: 'inconclusive',
      qualityWeight: 0,
      blindVerified: false,
      tunedWins,
      baselineWins,
      tieCount,
      completedTrials: 0,
      totalTrials,
    };
  }

  const enoughTrials = totalTrials >= BLIND_AB_TRIAL_COUNT;

  if (enoughTrials && tunedWins === totalTrials) {
    return {
      outcome: 'tuned_preferred',
      qualityWeight: 1.0,
      blindVerified: true,
      tunedWins,
      baselineWins,
      tieCount,
      completedTrials,
      totalTrials,
    };
  }

  if (enoughTrials && baselineWins === totalTrials) {
    return {
      outcome: 'baseline_preferred',
      qualityWeight: 1.0,
      blindVerified: true,
      tunedWins,
      baselineWins,
      tieCount,
      completedTrials,
      totalTrials,
    };
  }

  return {
    outcome: 'inconclusive',
    qualityWeight: INCONCLUSIVE_SAVE_WEIGHT,
    blindVerified: false,
    tunedWins,
    baselineWins,
    tieCount,
    completedTrials,
    totalTrials,
  };
}

/**
 * Resolves the final persisted `blindVerified` and `qualityWeight` based on whether the user
 * actually saved the winning curve or overrode a losing Blind A/B result.
 *
 * Bug fix #4: If Baseline won (`baseline_preferred`) but the user still chooses to save
 * their Tuned curve (`saveAsNeutral === false`), we allow saving but strictly mark
 * `blindVerified: false` with low `qualityWeight` (0.25) so a losing curve is NEVER verified.
 */
export function resolveBlindABSaveMetadata(
  evaluation: BlindABEvaluation,
  saveAsNeutral: boolean,
): { blindVerified: boolean; qualityWeight: number } {
  if (evaluation.outcome === 'baseline_preferred' && !saveAsNeutral) {
    return {
      blindVerified: false,
      qualityWeight: LOSING_TUNED_SAVE_WEIGHT,
    };
  }

  if (evaluation.outcome === 'tuned_preferred' && saveAsNeutral) {
    return {
      blindVerified: false,
      qualityWeight: LOSING_TUNED_SAVE_WEIGHT,
    };
  }

  return {
    blindVerified: evaluation.blindVerified,
    qualityWeight: evaluation.qualityWeight,
  };
}

const EXCERPT_AXIS_MIN_DB = 0.5;
const EXCERPT_DOMINANT_MIN_DB = 1.0;

/**
 * Selects the most relevant Smart Loop excerpt when Blind A/B opens:
 *  1. If the listener already chose a specific Smart Loop on Laras (`bass`, `vocal`, or `treble`),
 *     preserve that exact excerpt so Blind A/B immediately plays what they were just tuning.
 *  2. If on `full` and broad `tilt` was adjusted (>= 0.5 dB), keep `full`.
 *  3. If on `full` and a single band (`bass`, `vocal`, or `air`) was adjusted — or clearly
 *     dominates (>= 1.0 dB and >= 2x the next largest band) — auto-focus that matching excerpt
 *     (`bass` -> `'bass'`, `vocal` -> `'vocal'`, `air` -> `'treble'`).
 *  4. Otherwise keep `'full'`.
 */
export function resolveRecommendedBlindABLoopPreset(
  currentLoopPreset: BlindABExcerptPreset,
  layerA: LayerAState,
): BlindABExcerptPreset {
  if (currentLoopPreset !== 'full') {
    return currentLoopPreset;
  }

  const absTilt = Number.isFinite(layerA.tilt) ? Math.abs(layerA.tilt) : 0;
  if (absTilt >= EXCERPT_AXIS_MIN_DB) {
    return 'full';
  }

  const candidates: Array<{ preset: BlindABExcerptPreset; mag: number }> = [
    { preset: 'bass', mag: Number.isFinite(layerA.bass) ? Math.abs(layerA.bass) : 0 },
    { preset: 'vocal', mag: Number.isFinite(layerA.vocal) ? Math.abs(layerA.vocal) : 0 },
    { preset: 'treble', mag: Number.isFinite(layerA.air) ? Math.abs(layerA.air) : 0 },
  ];
  candidates.sort((a, b) => b.mag - a.mag);

  const top = candidates[0]!;
  const second = candidates[1]!;

  if (top.mag >= EXCERPT_AXIS_MIN_DB && second.mag < EXCERPT_AXIS_MIN_DB) {
    return top.preset;
  }

  if (top.mag >= EXCERPT_DOMINANT_MIN_DB && top.mag >= 2.0 * second.mag) {
    return top.preset;
  }

  return 'full';
}

