/**
 * Randomized 3-Trial Blind A/B Verification Gate logic (pure TypeScript).
 *
 * Rules from AGENT.md:
 *  - Each trial randomly maps Pilihan A and Pilihan B to `tuned` vs `baseline` (`jm1Base` if Layer 0 active, else `raw`).
 *  - Consistently choosing `tuned` (>= 2/3) -> `tuned_preferred` (`qualityWeight = 1.0`, `blindVerified = true`).
 *  - Consistently choosing `baseline` (>= 2/3) -> `baseline_preferred` (`qualityWeight = 1.0`, `blindVerified = true`),
 *    offering the user a choice to save pure neutral (`Layer A = 0`) without mutating Layer A unless accepted.
 *  - Skipping -> `skipped` (`qualityWeight = 0.5`, `blindVerified = false`).
 */

import type { AuditionMode } from './math.ts';

export type BlindABRole = 'tuned' | 'baseline';
export type BlindABSlot = 'A' | 'B';
export type BlindABOutcome = 'tuned_preferred' | 'baseline_preferred' | 'skipped';

export interface BlindABTrial {
  index: number;
  baselineMode: 'jm1Base' | 'raw';
  slotA: BlindABRole;
  slotB: BlindABRole;
  chosenSlot: BlindABSlot | null;
  chosenRole: BlindABRole | null;
}

export interface BlindABEvaluation {
  outcome: BlindABOutcome;
  qualityWeight: number;
  blindVerified: boolean;
  tunedWins: number;
  baselineWins: number;
  completedTrials: number;
}

/**
 * Creates a randomized 3-trial Blind A/B session.
 */
export function createBlindABSession(
  hasLayer0: boolean,
  rng: () => number = Math.random,
  trialCount: number = 3,
): BlindABTrial[] {
  const baselineMode: 'jm1Base' | 'raw' = hasLayer0 ? 'jm1Base' : 'raw';
  const trials: BlindABTrial[] = [];

  for (let i = 0; i < trialCount; i++) {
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
 * Immutably records the user's chosen slot ('A' or 'B') for a trial index.
 */
export function recordBlindABChoice(
  trials: readonly BlindABTrial[],
  trialIndex: number,
  slot: BlindABSlot,
): BlindABTrial[] {
  return trials.map((trial, idx) => {
    if (idx !== trialIndex) return trial;
    const chosenRole = slot === 'A' ? trial.slotA : trial.slotB;
    return {
      ...trial,
      chosenSlot: slot,
      chosenRole,
    };
  });
}

/**
 * Evaluates completed (or skipped) Blind A/B trials to determine qualityWeight and verification status.
 */
export function evaluateBlindAB(
  trials: readonly BlindABTrial[],
  skipped: boolean,
): BlindABEvaluation {
  let tunedWins = 0;
  let baselineWins = 0;
  let completedTrials = 0;

  for (let i = 0; i < trials.length; i++) {
    const t = trials[i]!;
    if (t.chosenRole === 'tuned') {
      tunedWins++;
      completedTrials++;
    } else if (t.chosenRole === 'baseline') {
      baselineWins++;
      completedTrials++;
    }
  }

  if (skipped) {
    return {
      outcome: 'skipped',
      qualityWeight: 0.5,
      blindVerified: false,
      tunedWins,
      baselineWins,
      completedTrials,
    };
  }

  const majority = Math.ceil(trials.length / 2);
  if (tunedWins >= majority) {
    return {
      outcome: 'tuned_preferred',
      qualityWeight: 1.0,
      blindVerified: true,
      tunedWins,
      baselineWins,
      completedTrials,
    };
  }

  return {
    outcome: 'baseline_preferred',
    qualityWeight: 1.0,
    blindVerified: true,
    tunedWins,
    baselineWins,
    completedTrials,
  };
}
