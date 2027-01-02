import { selectPreview } from '../audio/previewSelection.ts';
import { useDeferredValue, useMemo, useState } from 'react';
import type { ConsolidationResult, FRCurve } from '../types/index.ts';
import {
  type JointSource,
  consolidatePEQ,
  DEFAULT_DF_MODIFIER,
  getTargetReferenceForRig,
  hasAnyStaleLayerBFilter,
  resolveBaseTarget,
  scaleLayerBFilters,
} from '../dsp/index.ts';
import { type TuningAudioContext } from '../audio/index.ts';
import { computeTargetChecksum } from '../db/index.ts';
import type { AppState } from './appTypes.ts';
import { DSP_FREQS } from './appState.ts';

export function useTuningPreview({
  state,
}: {
  state: AppState;
}) {

  const activeTargetRef = useMemo(
    () => getTargetReferenceForRig(state.targetRegistry, state.activeIem.rigType),
    [state.targetRegistry, state.activeIem.rigType],
  );
  const activeTargetChecksum = useMemo(
    () =>
      activeTargetRef.isPlaceholder
        ? null
        : computeTargetChecksum(activeTargetRef.curve, activeTargetRef.targetKind),
    [activeTargetRef],
  );
  const hasRealDfForActiveRig = !activeTargetRef.isPlaceholder;
  const isBaseTargetActive = state.activeIem.rawFR !== null && !activeTargetRef.isPlaceholder;
  const layer0Filters = state.layer0Filters;
  const hasLayer0Active = layer0Filters.length > 0;

  const layerBStale = useMemo(
    () =>
      hasAnyStaleLayerBFilter(
        state.layerB,
        state.layerA,
        state.tunedAtLayerA ?? undefined,
        1.0,
        {
          layer0Filters,
          sampleRate: state.engineStatus.sampleRate,
        },
      ),
    [state.layerB, state.tunedAtLayerA, state.layerA, layer0Filters, state.engineStatus.sampleRate],
  );

  const effectiveLayerB = useMemo(
    () => scaleLayerBFilters(state.layerB, state.layerBStrengthPct),
    [state.layerB, state.layerBStrengthPct],
  );

  // Context-aware loudness matching:
  //  - 'compareAB' when Confirm/Blind sheet is open (engages Auto/Off/Manual A/B matching)
  //  - 'liveLaras' on Laras/Peak&Dip (keeps vocals rock-steady while dragging sliders)
  const tuningContext: TuningAudioContext =
    state.activeSheet === 'confirm' ? 'compareAB' : 'liveLaras';

  // A Joint Fit belongs to this particular measurement and starting reference.
  // Never guess a missing historical My Sound target from the current profile.
  const { rawFR, startingTarget, startingMode } = state.activeIem;
  const jointSource = useMemo<JointSource | undefined>(() => {
    if (!rawFR || activeTargetRef.isPlaceholder || rawFR.rigType !== activeTargetRef.rigType ||
        (startingMode === 'mySound' && !startingTarget)) return undefined;
    const reference = resolveBaseTarget(activeTargetRef, DEFAULT_DF_MODIFIER, state.engineStatus.sampleRate);
    if (startingTarget && (startingTarget.rigType !== rawFR.rigType ||
        startingTarget.freqs.length !== rawFR.freqs.length ||
        !startingTarget.freqs.every((f, i) => f === rawFR.freqs[i]))) return undefined;
    const target = startingTarget
      ? { ...reference, freqs: rawFR.freqs, spl: Float64Array.from(startingTarget.targetDb) }
      : reference;
    return { raw: rawFR, target };
  }, [rawFR, startingTarget, startingMode, activeTargetRef, state.engineStatus.sampleRate]);
  const [matchedMeasurement, setMatchedMeasurement] = useState<FRCurve>();
  const joint = matchedMeasurement === rawFR ? undefined : jointSource;
  const jointControl = useMemo(() => jointSource ? {
    source: joint,
    select: (enabled: boolean) => setMatchedMeasurement(enabled ? undefined : jointSource.raw),
  } : undefined, [jointSource, joint]);

  const [saveAsNeutralChoice,setSaveAsNeutralChoice] = useState(false);
  // Deferred EQ inputs for reactive PEQ consolidation so slider drags stay smooth
  const deferredLayerA = useDeferredValue(state.layerA);
  const deferredLayerB = useDeferredValue(effectiveLayerB);

  // Reactive hardware-aware Personal PEQ consolidation (NEVER depends on masterVolumeNorm or listeningTrimDb!)
  const consolidationResult = useMemo<ConsolidationResult>(() => {
    const selected = selectPreview(deferredLayerA, deferredLayerB, state.consolidationMode,
      state.activeSheet === 'confirm' && saveAsNeutralChoice);
    return consolidatePEQ({
      joint,
      layer0Filters,
      layerA: selected.layerA,
      layerBFilters: deferredLayerB,
      freqs: DSP_FREQS,
      mode: selected.mode,
      constraints: state.exportConstraints,
      sampleRate: state.engineStatus.sampleRate,
    });
  }, [
    joint,
    layer0Filters,
    deferredLayerA,
    deferredLayerB,
    state.activeSheet,
    saveAsNeutralChoice,
    state.consolidationMode,
    state.exportConstraints,
    state.engineStatus.sampleRate,
  ]);

  const neutralPreview = state.activeSheet === 'confirm' && saveAsNeutralChoice && state.preview10Band;

  return {
    activeTargetRef,
    activeTargetChecksum,
    hasRealDfForActiveRig,
    isBaseTargetActive,
    layer0Filters,
    hasLayer0Active,
    layerBStale,
    effectiveLayerB,
    tuningContext,
    joint,
    jointControl,
    saveAsNeutralChoice,
    setSaveAsNeutralChoice,
    consolidationResult,
    neutralPreview,
  };
}
