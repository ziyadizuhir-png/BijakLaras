import type { FRCurve, LayerAState, MySoundResult, PEQFilter, RigType, TargetReference } from '../types/index.ts';
import { buildStartingLayer0, personalTargets, createDefaultTargetRegistry, DEFAULT_DF_MODIFIER, getTargetReferenceForRig, quantizeLayerA, resolveBaseTarget, withTargetReference, type StartingBaseMode, type TargetRegistry } from '../dsp/index.ts';
import { computeTargetChecksum, customTargetRecordToReference, serializeStartingTarget, toIEMSessionSnapshot, type CustomTargetRecord, type IEMRecord, type SessionRecord } from '../db/index.ts';
import type { RigMySoundInfo } from './appTypes.ts';

export function normalizeActiveDraftLayerA(raw: LayerAState): LayerAState {
  if (raw.schema === 'v1_4slider') {
    const approxTreble = (raw.legacyTilt ?? 0) + (raw.legacyAir ?? 0) * 0.5;
    return quantizeLayerA({
      bass: raw.bass,
      vocal: raw.vocal,
      treble: approxTreble,
    });
  }
  return quantizeLayerA({
    bass: raw.bass,
    vocal: raw.vocal,
    treble: raw.treble,
  });
}

export function buildRegistryFromCustomTargets(records: readonly CustomTargetRecord[]): TargetRegistry {
  let reg = createDefaultTargetRegistry();
  // Apply oldest first so the most recently imported custom target per rig wins
  const sortedAsc = [...records].sort((a, b) => a.importedAt - b.importedAt);
  for (const rec of sortedAsc) {
    try {
      reg = withTargetReference(reg, customTargetRecordToReference(rec));
    } catch {
      // Skip corrupted custom record gracefully
    }
  }
  return reg;
}

export function computeRigMySoundInfo(
  sessions: readonly SessionRecord[],
  targetRegistry: TargetRegistry,
  rigType: RigType,
  sampleRate: number,
  localFilters: readonly PEQFilter[] = [],
): RigMySoundInfo {
  const targetRef = getTargetReferenceForRig(targetRegistry, rigType);
  if (targetRef.isPlaceholder) {
    return { result: null, targetRef, checksum: null };
  }
  const baseTarget = resolveBaseTarget(targetRef, DEFAULT_DF_MODIFIER, sampleRate);
  const checksum = computeTargetChecksum(targetRef.curve, targetRef.targetKind);
  const rigSessions = sessions
    .filter((s) => s.rigType === rigType)
    .map(toIEMSessionSnapshot);
  const result = personalTargets(rigSessions, rigType, baseTarget, sampleRate, localFilters, checksum).smooth;
  return { result, targetRef, checksum };
}

export function computeLayer0ForFR(
  rawFR: FRCurve,
  targetRef: TargetReference,
  sampleRate: number,
  options?: {
    startingMode?: StartingBaseMode;
    mySoundResult?: MySoundResult | null;
  },
): {
  filters: PEQFilter[];
  targetId: string | null;
  startingTarget?: IEMRecord['startingTarget'];
  targetChecksum: string | null;
  effectiveStartMode: StartingBaseMode;
  usedMySoundIemCount: number;
} {
  if (targetRef.isPlaceholder) {
    return {
      filters: [],
      targetId: null,
      targetChecksum: null,
      effectiveStartMode: 'ief2025',
      usedMySoundIemCount: 0,
    };
  }
  const baseTarget = resolveBaseTarget(targetRef, DEFAULT_DF_MODIFIER, sampleRate);
  const starting = buildStartingLayer0({
    rawFR,
    baseTarget,
    mySoundResult: options?.mySoundResult ?? null,
    startingMode: options?.startingMode ?? 'ief2025',
    autoEqOptions: { sampleRate },
  });
  const checksum = computeTargetChecksum(targetRef.curve, targetRef.targetKind);
  return {
    filters: starting.layer0Filters,
    targetId: targetRef.id,
    startingTarget: serializeStartingTarget(
      targetRef.rigType, sampleRate, baseTarget, starting.targetUsed,
      starting.effectiveStartMode === 'mySound' ? options?.mySoundResult?.autoEq?.resonance : undefined,
    ),
    targetChecksum: checksum,
    effectiveStartMode: starting.effectiveStartMode,
    usedMySoundIemCount: starting.usedMySoundIemCount,
  };
}
