/**
 * Rig-isolated Diffuse Field (DF) target reference registry.
 *
 * STRICT RULE: Never fabricate numeric arrays and claim them as genuine
 * JM-1 DF (B&K 5128) or IEC-711 DF measurements. Each rig slot starts as an
 * explicit flat placeholder (`isPlaceholder: true`) until genuine .txt DF files
 * are supplied or imported by the user. Never mix BK-5128 and IEC-711 slots.
 */

import type { FRCurve, RigType, TargetReference } from '../../types/index.ts';
import { createLogGrid, DEFAULT_MAX_HZ, DEFAULT_MIN_HZ, DEFAULT_PPO } from '../grid.ts';

export type TargetRegistry = Record<RigType, TargetReference>;

const PLACEHOLDER_META: Record<RigType, { id: string; name: string }> = {
  'BK-5128': {
    id: 'placeholder-bk-5128-jm1-df',
    name: 'JM-1 DF (B&K 5128) — Placeholder',
  },
  'IEC-711': {
    id: 'placeholder-iec-711-df',
    name: 'Neutral DF (IEC-711) — Placeholder',
  },
  OTHER: {
    id: 'placeholder-other-df',
    name: 'Neutral DF (Lain-lain) — Placeholder',
  },
};

function createFlatPlaceholderCurve(rigType: RigType, sourceName: string): FRCurve {
  const freqs = createLogGrid(DEFAULT_MIN_HZ, DEFAULT_MAX_HZ, DEFAULT_PPO);
  return {
    freqs,
    spl: new Float64Array(freqs.length),
    ppo: 48,
    rigType,
    sourceName,
    normalizedAtHz: 1000,
    extrapolatedLow: false,
    extrapolatedHigh: false,
  };
}

/**
 * Creates a transparent placeholder TargetReference for a given rig type.
 */
export function createPlaceholderTargetReference(rigType: RigType): TargetReference {
  const meta = PLACEHOLDER_META[rigType];
  return {
    id: meta.id,
    name: meta.name,
    rigType,
    curve: createFlatPlaceholderCurve(rigType, meta.name),
    isPlaceholder: true,
    source: 'builtin',
  };
}

/**
 * Returns a fresh rig-isolated registry with placeholder slots for each rig type.
 */
export function createDefaultTargetRegistry(): TargetRegistry {
  return {
    'BK-5128': createPlaceholderTargetReference('BK-5128'),
    'IEC-711': createPlaceholderTargetReference('IEC-711'),
    OTHER: createPlaceholderTargetReference('OTHER'),
  };
}

/**
 * Returns a new registry with a custom target assigned strictly to its matching rigType slot.
 * Throws if the target's curve rigType disagrees with target.rigType.
 */
export function withTargetReference(
  registry: TargetRegistry,
  target: TargetReference,
): TargetRegistry {
  if (target.curve.rigType !== undefined && target.curve.rigType !== target.rigType) {
    throw new Error(
      `Konflik jenis rig: sasaran "${target.rigType}" tidak boleh digabungkan dengan lengkung "${target.curve.rigType}".`,
    );
  }
  return {
    ...registry,
    [target.rigType]: target,
  };
}

/**
 * Retrieves the TargetReference strictly matching the requested rigType.
 * Never cross-applies BK-5128 to IEC-711 or vice versa.
 */
export function getTargetReferenceForRig(
  registry: TargetRegistry,
  rigType: RigType,
): TargetReference {
  return registry[rigType];
}
