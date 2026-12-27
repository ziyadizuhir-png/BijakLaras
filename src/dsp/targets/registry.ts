/**
 * Rig-isolated target reference registry loaded 100% offline via Vite `?raw` imports.
 *
 * STRICT RULES:
 *  - Never fabricate numeric arrays and claim them as genuine JM-1 DF measurements.
 *  - Bundled `BK-5128` and `IEC-711` targets come strictly from the user-provided
 *    final base target files (`tilt -1 dB/oct`, `+2 dB bass shelf @ 105 Hz`), marked
 *    `isPlaceholder: false`, `source: 'user_provided'`, `targetKind: 'final_base_target'`.
 *  - Never cross-apply `BK-5128` data to `IEC-711` or vice versa.
 *  - Rigs without a genuine reference file (`OTHER`) stay explicit placeholders
 *    (`isPlaceholder: true`).
 */

import type { FRCurve, RigType, TargetReference } from '../../types/index.ts';
import { createLogGrid, DEFAULT_MAX_HZ, DEFAULT_MIN_HZ, DEFAULT_PPO } from '../grid.ts';
import { parseFRText } from '../parser.ts';
import jm15128FinalRaw from './jm1-df-5128-tilt-n1-b105-p2.txt?raw';
import jm1711FinalRaw from './jm1-df-711-tilt-n1-b105-p2.txt?raw';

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

let cached5128Target: TargetReference | null = null;
let cached711Target: TargetReference | null = null;

function getBundled5128Target(): TargetReference {
  if (!cached5128Target) {
    const name = 'JM-1 (-1 Tilt, +2 dB Bass · B&K 5128)';
    cached5128Target = {
      id: 'user-provided-bk-5128-jm1-tilt-n1-b105-p2',
      name,
      rigType: 'BK-5128',
      curve: parseFRText(jm15128FinalRaw, { rigType: 'BK-5128', sourceName: name }),
      isPlaceholder: false,
      source: 'user_provided',
      targetKind: 'final_base_target',
    };
  }
  return cached5128Target;
}

function getBundled711Target(): TargetReference {
  if (!cached711Target) {
    const name = 'JM-1 (-1 Tilt, +2 dB Bass · IEC-711)';
    cached711Target = {
      id: 'user-provided-iec-711-jm1-tilt-n1-b105-p2',
      name,
      rigType: 'IEC-711',
      curve: parseFRText(jm1711FinalRaw, { rigType: 'IEC-711', sourceName: name }),
      isPlaceholder: false,
      source: 'user_provided',
      targetKind: 'final_base_target',
    };
  }
  return cached711Target;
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
    targetKind: 'raw_df',
  };
}

/**
 * Returns the default rig-isolated registry:
 *  - `BK-5128`: user-provided offline JM-1 final base target (`isPlaceholder: false`)
 *  - `IEC-711`: user-provided offline JM-1 final base target (`isPlaceholder: false`)
 *  - `OTHER`  : transparent placeholder (`isPlaceholder: true`)
 */
export function createDefaultTargetRegistry(): TargetRegistry {
  return {
    'BK-5128': getBundled5128Target(),
    'IEC-711': getBundled711Target(),
    OTHER: createPlaceholderTargetReference('OTHER'),
  };
}

/**
 * Returns the default target reference for a single rigType (used when resetting a custom override).
 */
export function getDefaultTargetForRig(rigType: RigType): TargetReference {
  if (rigType === 'BK-5128') return getBundled5128Target();
  if (rigType === 'IEC-711') return getBundled711Target();
  return createPlaceholderTargetReference('OTHER');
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
