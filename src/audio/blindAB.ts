/**
 * Optional Blind Pick & ABX Ear-Check Logic (pure TypeScript).
 *
 * Design principles (P1 — Decoupled from My Sound):
 *  1. Blind Pick & ABX are voluntary personal ear-verification tools — they NEVER penalize
 *     `My Sound` quality weights or gate session saving (`resolveBlindABSaveMetadata` always
 *     assigns `qualityWeight: 1.0` for confirmed sessions).
 *  2. Music MUST be loaded and slots auditioned for `minAuditionMs` before confirming a trial.
 *  3. Taste comparison strictly isolates Layer B (`layerBBypassed: true`), comparing
 *     `Layer 0` (or `raw`) against `Layer 0 + Layer A` ONLY.
 *  4. Reports honest trial counts + exact 1-sided binomial p-value (`p = Σ C(n,i) 0.5^n`)
 *     for both Blind Pick (preference) and ABX (audibility).
 *  5. Supports an explicit `"Tiada Beza" / "No Difference"` (`'tie'`) option in Blind Pick.
 */

import type { LayerAState } from '../types/index.ts';
import type { AuditionMode, LoudnessMatchMode } from './math.ts';

export type BlindTestMode = 'pick' | 'abx';
export type BlindABExcerptPreset = 'full' | 'bass' | 'vocal' | 'treble';
export type BlindABRole = 'tuned' | 'baseline';
export type BlindABSlot = 'A' | 'B';
export type ABXSlot = 'A' | 'B' | 'X';
export type BlindABChoice = BlindABSlot | 'tie';
export type BlindABChosenRole = BlindABRole | 'tie';
export type BlindABOutcome =
  | 'tuned_preferred'
  | 'baseline_preferred'
  | 'inconclusive'
  | 'skipped';

export interface BlindABTrial {
  index: number;
  baselineMode: 'ief2025Base' | 'raw';
  slotA: BlindABRole;
  slotB: BlindABRole;
  /** True for identical-EQ catch trials (slotA === slotB) verifying listener doesn't hallucinate differences. */
  isCatchTrial?: boolean;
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
  /** Exact 1-sided binomial p-value for the leading non-tie preference (1.0 when inconclusive/no picks). */
  pValue?: number;
  /** Number of catch trials included in this session (0 if none). */
  catchTrialCount?: number;
  /** True if all completed catch trials were honestly marked 'tie', false if failed, null if none. */
  catchTrialPassed?: boolean | null;
}

export interface BlindABXTrial {
  index: number;
  baselineMode: 'ief2025Base' | 'raw';
  /** Fixed open references for the trial: A is always one role, B is the opposite role. */
  slotA: BlindABRole;
  slotB: BlindABRole;
  /** Hidden ground truth: which reference ('A' or 'B') X actually plays. */
  xMatches: 'A' | 'B';
  chosenMatch: 'A' | 'B' | null;
}

export interface BlindABXEvaluation {
  correctCount: number;
  completedTrials: number;
  totalTrials: number;
  /** Exact 1-sided binomial probability of >= correctCount hits by pure chance (p = 0.5). */
  pValue: number;
  /** True when completedTrials >= 5 and pValue <= 0.05 (e.g. 5/5 -> p = 0.031). */
  statisticallyAudible: boolean;
}

export interface BlindABSlotRouting {
  auditionMode: AuditionMode;
  /** Hardware comparisons include the fitted local corrections. */
  layerBBypassed: boolean;
  preview10Band: boolean;
  /** Never let an unmatched level reveal which slot is playing. */
  loudnessMatchMode: 'auto';
}

type BlindAuditionRestoreRouting = {
  auditionMode: 'tuned';
  layerBBypassed: boolean;
  preview10Band: boolean;
  loudnessMatchMode: LoudnessMatchMode;
};

/**
 * One temporary audition scope, shared by Blind Pick and ABX. Snapshot only the
 * settings we override; manualMatchDb is never changed. Restore is idempotent
 * and start can re-arm after React StrictMode's setup/cleanup replay.
 */
export function createBlindAuditionScope(
  initial: Pick<BlindAuditionRestoreRouting, 'layerBBypassed' | 'preview10Band' | 'loudnessMatchMode'>,
  apply: (routing: BlindABSlotRouting | BlindAuditionRestoreRouting) => void,
  hardware = false,
) {
  const restoreRouting: BlindAuditionRestoreRouting = {
    auditionMode: 'tuned',
    layerBBypassed: initial.layerBBypassed,
    preview10Band: initial.preview10Band,
    loudnessMatchMode: initial.loudnessMatchMode,
  };
  let active = false;
  return {
    start() { active = true; },
    audition(routing: BlindABSlotRouting) {
      if (active) apply(hardware ? { ...routing, preview10Band: true, layerBBypassed: false } : routing);
    },
    restore(): boolean {
      if (!active) return false;
      active = false;
      apply(restoreRouting);
      return true;
    },
  };
}

export interface BlindABConfirmGuardInput {
  hasTrack: boolean;
  auditionedA: boolean;
  auditionedB: boolean;
  /** Optional active playback duration (ms) accumulated on Slot A (must be >= minAuditionMs when provided). */
  auditionMsA?: number;
  /** Optional active playback duration (ms) accumulated on Slot B (must be >= minAuditionMs when provided). */
  auditionMsB?: number;
  minAuditionMs?: number;
  selectedChoice: BlindABChoice | null;
}

export interface CreateBlindABSessionOptions {
  /** Insert 1 identical-EQ catch trial at a randomized position (default: false for legacy callers, true in BlindABGate). */
  includeCatchTrial?: boolean;
}

export const BLIND_AB_TRIAL_COUNT = 5;
export const BLIND_ABX_TRIAL_COUNT = 5;
export const BLIND_AB_MIN_AUDITION_MS = 3000;
/** All confirmed sessions contribute equally to My Sound — Blind Test never penalizes My Sound. */
export const CONFIRMED_SESSION_WEIGHT = 1.0;
export const LOSING_TUNED_SAVE_WEIGHT = CONFIRMED_SESSION_WEIGHT;
export const INCONCLUSIVE_SAVE_WEIGHT = CONFIRMED_SESSION_WEIGHT;
export const CATCH_FAIL_SAVE_WEIGHT = CONFIRMED_SESSION_WEIGHT;
export const SKIPPED_SAVE_WEIGHT = CONFIRMED_SESSION_WEIGHT;

function binomialCoeff(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  const r = Math.min(k, n - k);
  let num = 1;
  for (let i = 1; i <= r; i++) {
    num = (num * (n - r + i)) / i;
  }
  return num;
}

/**
 * Exact 1-sided binomial p-value P(X >= k) for X ~ Binomial(n, 0.5).
 */
export function computeBinomialOneSidedPValue(successes: number, trials: number): number {
  const n = Math.max(0, Math.floor(trials));
  const k = Math.max(0, Math.floor(successes));
  if (n === 0 || k <= 0) return 1;
  if (k > n) return 0;
  let sum = 0;
  for (let i = k; i <= n; i++) {
    sum += binomialCoeff(n, i);
  }
  return Math.min(1, sum * Math.pow(0.5, n));
}

/**
 * Returns true once active (unpaused, unmuted) listening duration meets the minimum audition threshold.
 */
export function isSlotAuditionComplete(
  durationMs: number,
  minAuditionMs: number = BLIND_AB_MIN_AUDITION_MS,
): boolean {
  return Number.isFinite(durationMs) && durationMs >= minAuditionMs;
}

/**
 * Pure guard enforcing that a Blind A/B trial can ONLY be confirmed when:
 *  - a local track is loaded (`hasTrack === true`),
 *  - both Slot A and Slot B have actually been auditioned (and met `minAuditionMs` when durations are tracked), and
 *  - a tentative choice ('A', 'B', or 'tie') has been explicitly selected.
 */
export function canConfirmBlindABTrial(input: BlindABConfirmGuardInput): boolean {
  const minMs = input.minAuditionMs ?? BLIND_AB_MIN_AUDITION_MS;
  const okA =
    input.auditionMsA !== undefined
      ? isSlotAuditionComplete(input.auditionMsA, minMs)
      : input.auditionedA;
  const okB =
    input.auditionMsB !== undefined
      ? isSlotAuditionComplete(input.auditionMsB, minMs)
      : input.auditionedB;
  return input.hasTrack && okA && okB && input.selectedChoice !== null;
}

/**
 * Creates a balanced, randomized Blind A/B session (`BLIND_AB_TRIAL_COUNT = 5` real trials,
 * plus an optional identical-EQ catch trial when `options.includeCatchTrial` is true).
 *
 * Balancing ensures Slot A and Slot B each receive ~50% tuned / ~50% baseline across the
 * real trials (e.g. 2/3 or 3/2 for 5 trials) shuffled via Fisher-Yates.
 */
export function createBlindABSession(
  hasLayer0: boolean,
  rng: () => number = Math.random,
  trialCount: number = BLIND_AB_TRIAL_COUNT,
  options: CreateBlindABSessionOptions = {},
): BlindABTrial[] {
  const safeCount = Math.max(1, Math.min(BLIND_AB_TRIAL_COUNT, Math.round(trialCount)));
  const baselineMode: 'ief2025Base' | 'raw' = hasLayer0 ? 'ief2025Base' : 'raw';

  // Balanced slot assignment: floor(N/2) vs ceil(N/2)
  const tunedOnACount =
    safeCount % 2 === 0
      ? safeCount / 2
      : rng() < 0.5
        ? Math.ceil(safeCount / 2)
        : Math.floor(safeCount / 2);

  const aIsTunedFlags: boolean[] = [];
  for (let i = 0; i < safeCount; i++) {
    aIsTunedFlags.push(i < tunedOnACount);
  }
  // Fisher-Yates shuffle
  for (let i = aIsTunedFlags.length - 1; i > 0; i--) {
    const j = Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (i + 1));
    const tmp = aIsTunedFlags[i]!;
    aIsTunedFlags[i] = aIsTunedFlags[j]!;
    aIsTunedFlags[j] = tmp;
  }

  const trials: BlindABTrial[] = aIsTunedFlags.map((aIsTuned, idx) => ({
    index: idx,
    baselineMode,
    slotA: aIsTuned ? 'tuned' : 'baseline',
    slotB: aIsTuned ? 'baseline' : 'tuned',
    isCatchTrial: false,
    chosenSlot: null,
    chosenRole: null,
  }));

  if (options.includeCatchTrial) {
    const catchRole: BlindABRole = rng() < 0.5 ? 'tuned' : 'baseline';
    const insertPos = Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (trials.length + 1));
    trials.splice(insertPos, 0, {
      index: insertPos,
      baselineMode,
      slotA: catchRole,
      slotB: catchRole,
      isCatchTrial: true,
      chosenSlot: null,
      chosenRole: null,
    });
    // Re-index sequentially
    for (let i = 0; i < trials.length; i++) {
      trials[i] = { ...trials[i]!, index: i };
    }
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
    loudnessMatchMode: 'auto',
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
 *  - Unanimous win across at least `BLIND_AB_TRIAL_COUNT` (5/5) real trials AND no failed catch trial:
 *    `tuned_preferred` or `baseline_preferred` (`blindVerified: true`, `1.0`).
 *  - Failed catch trial (claiming A != B when both slots have identical EQ) blocks verification
 *    and downgrades `qualityWeight` to `CATCH_FAIL_SAVE_WEIGHT` (0.25).
 *  - Split decisions or ties scale `qualityWeight` by actual consistency while staying unverified.
 */
export function evaluateBlindAB(
  trials: readonly BlindABTrial[],
  skipped: boolean = false,
): BlindABEvaluation {
  let tunedWins = 0;
  let baselineWins = 0;
  let tieCount = 0;
  let completedTrials = 0;
  let realTotalTrials = 0;
  let catchTrialCount = 0;
  let catchCompleted = 0;
  let catchPassedCount = 0;

  for (let i = 0; i < trials.length; i++) {
    const t = trials[i]!;
    if (t.isCatchTrial) {
      catchTrialCount++;
      if (t.chosenSlot !== null) {
        catchCompleted++;
        if (t.chosenSlot === 'tie') {
          catchPassedCount++;
        }
      }
      continue;
    }

    realTotalTrials++;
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

  const catchTrialPassed: boolean | null =
    catchTrialCount === 0
      ? null
      : catchCompleted === 0
        ? null
        : catchPassedCount === catchCompleted;

  if (skipped) {
    return {
      outcome: 'skipped',
      qualityWeight: CONFIRMED_SESSION_WEIGHT,
      blindVerified: false,
      tunedWins,
      baselineWins,
      tieCount,
      completedTrials,
      totalTrials: realTotalTrials,
      pValue: 1,
      ...(catchTrialCount > 0 ? { catchTrialCount, catchTrialPassed } : {}),
    };
  }

  // Empty / 0 completed real trials can NEVER be verified or carry positive weight
  if (realTotalTrials === 0 || completedTrials === 0) {
    return {
      outcome: 'inconclusive',
      qualityWeight: 0,
      blindVerified: false,
      tunedWins,
      baselineWins,
      tieCount,
      completedTrials: 0,
      totalTrials: realTotalTrials,
      pValue: 1,
      ...(catchTrialCount > 0 ? { catchTrialCount, catchTrialPassed } : {}),
    };
  }

  const enoughTrials = realTotalTrials >= BLIND_AB_TRIAL_COUNT;
  const catchFailed = catchTrialPassed === false;
  const nonTieTrials = tunedWins + baselineWins;
  const dominantWins = Math.max(tunedWins, baselineWins);
  const pValue =
    nonTieTrials > 0 ? computeBinomialOneSidedPValue(dominantWins, nonTieTrials) : 1;

  if (enoughTrials && tunedWins === realTotalTrials && !catchFailed) {
    return {
      outcome: 'tuned_preferred',
      qualityWeight: CONFIRMED_SESSION_WEIGHT,
      blindVerified: true,
      tunedWins,
      baselineWins,
      tieCount,
      completedTrials,
      totalTrials: realTotalTrials,
      pValue,
      ...(catchTrialCount > 0 ? { catchTrialCount, catchTrialPassed } : {}),
    };
  }

  if (enoughTrials && baselineWins === realTotalTrials && !catchFailed) {
    return {
      outcome: 'baseline_preferred',
      qualityWeight: CONFIRMED_SESSION_WEIGHT,
      blindVerified: true,
      tunedWins,
      baselineWins,
      tieCount,
      completedTrials,
      totalTrials: realTotalTrials,
      pValue,
      ...(catchTrialCount > 0 ? { catchTrialCount, catchTrialPassed } : {}),
    };
  }

  // Decoupled from My Sound (P1): Blind Pick reports an honest informational result
  // without penalizing My Sound weights (`CONFIRMED_SESSION_WEIGHT = 1.0`).
  return {
    outcome: 'inconclusive',
    qualityWeight: CONFIRMED_SESSION_WEIGHT,
    blindVerified: false,
    tunedWins,
    baselineWins,
    tieCount,
    completedTrials,
    totalTrials: realTotalTrials,
    pValue,
    ...(catchTrialCount > 0 ? { catchTrialCount, catchTrialPassed } : {}),
  };
}

/**
 * Resolves the final persisted `blindVerified` and `qualityWeight` when saving a session.
 *
 * P1 Policy: Blind Pick / ABX is strictly an optional personal ear-check and NEVER penalizes
 * My Sound (`qualityWeight` is always `CONFIRMED_SESSION_WEIGHT = 1.0` for confirmed saves).
 * `blindVerified` stays honest: true only when the user actually saved the unanimous winner.
 */
export function resolveBlindABSaveMetadata(
  evaluation: BlindABEvaluation,
  saveAsNeutral: boolean,
): { blindVerified: boolean; qualityWeight: number } {
  if (evaluation.outcome === 'baseline_preferred' && !saveAsNeutral) {
    return {
      blindVerified: false,
      qualityWeight: CONFIRMED_SESSION_WEIGHT,
    };
  }

  if (evaluation.outcome === 'tuned_preferred' && saveAsNeutral) {
    return {
      blindVerified: false,
      qualityWeight: CONFIRMED_SESSION_WEIGHT,
    };
  }

  return {
    blindVerified: evaluation.blindVerified,
    qualityWeight: CONFIRMED_SESSION_WEIGHT,
  };
}

/**
 * Creates a balanced, randomized ABX audibility session (`BLIND_ABX_TRIAL_COUNT = 5` by default).
 *  - Reference `A` = Tuned (`Layer 0 + Layer A`), Reference `B` = Baseline (`Layer 0` or `raw`).
 *  - `X` is hidden and matches `A` or `B` with balanced 50/50 randomization.
 */
export function createBlindABXSession(
  hasLayer0: boolean,
  rng: () => number = Math.random,
  trialCount: number = BLIND_ABX_TRIAL_COUNT,
): BlindABXTrial[] {
  const safeCount = Math.max(1, Math.min(10, Math.round(trialCount)));
  const baselineMode: 'ief2025Base' | 'raw' = hasLayer0 ? 'ief2025Base' : 'raw';

  const xIsACount =
    safeCount % 2 === 0
      ? safeCount / 2
      : rng() < 0.5
        ? Math.ceil(safeCount / 2)
        : Math.floor(safeCount / 2);

  const flags: Array<'A' | 'B'> = [];
  for (let i = 0; i < safeCount; i++) {
    flags.push(i < xIsACount ? 'A' : 'B');
  }
  for (let i = flags.length - 1; i > 0; i--) {
    const j = Math.floor(Math.max(0, Math.min(0.9999999, rng())) * (i + 1));
    const tmp = flags[i]!;
    flags[i] = flags[j]!;
    flags[j] = tmp;
  }

  return flags.map((xMatches, index) => ({
    index,
    baselineMode,
    slotA: 'tuned',
    slotB: 'baseline',
    xMatches,
    chosenMatch: null,
  }));
}

/**
 * Maps an ABX slot (`'A'`, `'B'`, or hidden `'X'`) to engine routing (strictly bypassing Layer B).
 */
export function getABXSlotRouting(trial: BlindABXTrial, slot: ABXSlot): BlindABSlotRouting {
  const resolvedSlot: 'A' | 'B' = slot === 'X' ? trial.xMatches : slot;
  const role = resolvedSlot === 'A' ? trial.slotA : trial.slotB;
  return {
    auditionMode: role === 'tuned' ? 'tuned' : trial.baselineMode,
    layerBBypassed: true,
    preview10Band: false,
    loudnessMatchMode: 'auto',
  };
}

/**
 * Immutably records the listener's guess for whether hidden `X` matches `A` or `B`.
 */
export function recordBlindABXChoice(
  trials: readonly BlindABXTrial[],
  trialIndex: number,
  guess: 'A' | 'B',
): BlindABXTrial[] {
  return trials.map((trial, idx) =>
    idx === trialIndex ? { ...trial, chosenMatch: guess } : trial,
  );
}

/**
 * Evaluates completed ABX trials with exact 1-sided binomial p-value.
 */
export function evaluateBlindABX(trials: readonly BlindABXTrial[]): BlindABXEvaluation {
  let correctCount = 0;
  let completedTrials = 0;
  for (let i = 0; i < trials.length; i++) {
    const t = trials[i]!;
    if (t.chosenMatch !== null) {
      completedTrials++;
      if (t.chosenMatch === t.xMatches) {
        correctCount++;
      }
    }
  }
  const pValue =
    completedTrials > 0 ? computeBinomialOneSidedPValue(correctCount, completedTrials) : 1;
  return {
    correctCount,
    completedTrials,
    totalTrials: trials.length,
    pValue,
    statisticallyAudible: completedTrials >= 5 && pValue <= 0.05,
  };
}

const EXCERPT_AXIS_MIN_DB = 0.5;
const EXCERPT_DOMINANT_MIN_DB = 1.0;

/**
 * Selects the most relevant Smart Loop excerpt when Blind A/B opens:
 *  1. If the listener already chose a specific Smart Loop on Laras (`bass`, `vocal`, or `treble`),
 *     preserve that exact excerpt so Blind A/B immediately plays what they were just tuning.
 *  2. If on `full` and a single band (`bass`, `vocal`, or `treble`) was adjusted — or clearly
 *     dominates (>= 1.0 dB and >= 2x the next largest band) — auto-focus that matching excerpt
 *     (`bass` -> `'bass'`, `vocal` -> `'vocal'`, `treble` -> `'treble'`).
 *  3. Otherwise keep `'full'`.
 */
export function resolveRecommendedBlindABLoopPreset(
  currentLoopPreset: BlindABExcerptPreset,
  layerA: LayerAState,
): BlindABExcerptPreset {
  if (currentLoopPreset !== 'full') {
    return currentLoopPreset;
  }

  if (layerA.schema === 'v1_4slider') {
    const absTilt = Number.isFinite(layerA.legacyTilt) ? Math.abs(layerA.legacyTilt ?? 0) : 0;
    if (absTilt >= EXCERPT_AXIS_MIN_DB) {
      return 'full';
    }
  }

  const trebleVal = layerA.schema === 'v1_4slider' ? (layerA.legacyAir ?? 0) : layerA.treble;
  const candidates: Array<{ preset: BlindABExcerptPreset; mag: number }> = [
    { preset: 'bass', mag: Number.isFinite(layerA.bass) ? Math.abs(layerA.bass) : 0 },
    { preset: 'vocal', mag: Number.isFinite(layerA.vocal) ? Math.abs(layerA.vocal) : 0 },
    { preset: 'treble', mag: Number.isFinite(trebleVal) ? Math.abs(trebleVal) : 0 },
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


// Do not count time on a stale branch, a hardware preview, or an unmatched
// comparison. The tolerance refers to estimated programme levels, not SPL.
export function blindRouteReady(status: Pick<import('./audioEngine.ts').AudioEngineStatus,
  'activeBranch'|'tuningContext'|'loudnessMatchMode'|'layerBBypassed'|'preview10Band'|'blindDeltaDb'>,
  expected: AuditionMode, hardware = false) {
  return status.activeBranch === (expected === 'tuned' ? (hardware ? 'preview10Band' : 'layerBBypass') : expected)
    && status.tuningContext === 'compareAB' && status.loudnessMatchMode === 'auto'
    && status.layerBBypassed === !hardware && status.preview10Band === hardware && Math.abs(status.blindDeltaDb ?? Infinity) <= .5;
}
