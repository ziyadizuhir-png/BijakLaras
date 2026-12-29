/**
 * New IEM AutoEQ toward My Sound (Anti-Drift Baseline Design).
 * Connects `computeDampenedTarget` (mysound.ts) with `fitAutoEQ` (autoeq.ts),
 * enforcing strict `rigType` isolation and > 5.5 kHz HpTF safety caps.
 *
 * ANTI-DRIFT GUARANTEE:
 *   When starting from `My Sound`, `Layer 0` fits `RawFR -> dampenedMySound`.
 *   Future `computeMySound` aggregations continue subtracting `baseTarget` (`IEF Preference 2025`)
 *   from `EffectiveFR = normalize1kHz(RawFR + H_Layer0 + H_LayerA)`, so
 *   `PersonalDelta = EffectiveFR - BaseTarget` preserves the true realized preference
 *   without resetting or double-counting.
 *
 * Pure TypeScript — zero React, DOM, window, or Web Audio dependencies.
 */

import type { FRCurve, MySoundResult, PEQFilter } from '../types/index.ts';
import { fitAutoEQ, type AutoEQOptions } from './autoeq.ts';
import { computeDampenedTarget } from './mysound.ts';

export type StartingBaseMode = 'ief2025' | 'mySound';

export interface BuildStartingLayer0Input {
  rawFR: FRCurve;
  baseTarget: FRCurve;
  mySoundResult?: MySoundResult | null;
  startingMode: StartingBaseMode;
  autoEqOptions?: AutoEQOptions;
}

export interface StartingLayer0Result {
  targetUsed: FRCurve;
  layer0Filters: PEQFilter[];
  effectiveStartMode: StartingBaseMode;
  usedMySoundIemCount: number;
}

/**
 * Builds the initial Layer 0 AutoEQ filter chain for a new (or re-imported) IEM.
 * Strictly isolates `rigType` — if `mySoundResult.rigType` disagrees with `rawFR.rigType`
 * or `baseTarget.rigType`, safely falls back to `'ief2025'`.
 */
export function buildStartingLayer0(input: BuildStartingLayer0Input): StartingLayer0Result {
  const { rawFR, baseTarget, mySoundResult, startingMode, autoEqOptions } = input;

  const canUseMySound =
    startingMode === 'mySound' &&
    mySoundResult !== null &&
    mySoundResult !== undefined &&
    mySoundResult.iemCount >= 1 &&
    (rawFR.rigType === undefined || mySoundResult.rigType === rawFR.rigType) &&
    (baseTarget.rigType === undefined || mySoundResult.rigType === baseTarget.rigType);

  if (!canUseMySound) {
    return {
      targetUsed: baseTarget,
      layer0Filters: fitAutoEQ(rawFR, baseTarget, autoEqOptions),
      effectiveStartMode: 'ief2025',
      usedMySoundIemCount: 0,
    };
  }

  const dampenedTarget = computeDampenedTarget(mySoundResult);
  const layer0Filters = fitAutoEQ(rawFR, dampenedTarget, autoEqOptions);

  return {
    targetUsed: dampenedTarget,
    layer0Filters,
    effectiveStartMode: 'mySound',
    usedMySoundIemCount: mySoundResult.iemCount,
  };
}
