import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { LayerBFilter, LayerBKind } from '../types/index.ts';
import {
  detectLayerBOverlap,
  evaluateStartTopEndMarkers,
  getDoubleBoostHint,
  getLayerBCountNotice,
  isLayerBFilterStale,
  LAYER_B_BOUNDS,
  MAX_LAYER_B_FILTERS,
  type LayerBOverlapResult,
} from '../dsp/index.ts';
import {
  SWEEP_DEFAULT_MAX_FC,
  SWEEP_DEFAULT_MIN_FC,
  SWEEP_MAX_FC,
  SWEEP_MIN_FC,
  SWEEP_OFFSET_MAX_DB,
  SWEEP_OFFSET_MIN_DB,
  type SweepChannelMode,
  type SweepToneMode,
} from '../audio/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { SlimVolumeBar } from '../components/SlimVolumeBar.tsx';
import { PersonalPEQCard } from '../components/PersonalPEQCard.tsx';

export const LARGE_PEAK_CUT_AIR_HINT_THRESHOLD_DB = -4.0;

/**
 * Returns true only when a saved Layer B filter is an enabled Peak cut with gain <= -4.0 dB.
 * Never triggers for smaller cuts (> -4.0 dB), disabled filters, or Dip fills.
 */
export function shouldShowLargePeakCutAirHint(
  filter: Pick<LayerBFilter, 'kind' | 'gain' | 'enabled'> | null | undefined,
): boolean {
  return Boolean(
    filter &&
      filter.enabled &&
      filter.kind === 'peak' &&
      Number.isFinite(filter.gain) &&
      filter.gain <= LARGE_PEAK_CUT_AIR_HINT_THRESHOLD_DB + 1e-9,
  );
}

function logNormToFreq(norm01: number, minHz: number, maxHz: number): number {
  const clamped = Math.max(0, Math.min(1, norm01));
  return minHz * Math.pow(maxHz / minHz, clamped);
}

function freqToLogNorm(fcHz: number, minHz: number, maxHz: number): number {
  const clamped = Math.max(minHz, Math.min(maxHz, fcHz));
  if (maxHz <= minHz) return 0.5;
  return Math.log(clamped / minHz) / Math.log(maxHz / minHz);
}

function formatHz(hz: number): string {
  return `${Math.round(hz).toLocaleString('en-US')} Hz`;
}

const NUDGE_RATIO = Math.pow(2, 1 / 24); // ~1/24 octave fine nudge

/**
 * Guided Post-EQ Peak & Dip Sheet (Fasa 2):
 *  - Calm default flow: Pure Sine -> Mula / Puncak / Tamat (S-T-E) -> Banding Jiran A/B/C
 *    -> Uji Local Sweep (Filter ON/OFF) -> Semak dengan Muzik.
 *  - Quiet progressive disclosure for Warble, 1/3 Oct Pink Noise, L/Stereo/R, Full Range, and Paras Sweep.
 *  - Locks static headroom/preamp & forces direct Branch A audition during live filter refinement,
 *    recalculating Auto-Preamp and 10-band consolidation only upon filter confirmation.
 */
export function PeakDipSheet() {
  const {
    state,
    sweepState,
    dspFreqs,
    layer0Filters,
    layerBStale,
    setActiveSheet,
    setMasterVolumeNorm,
    setSweepOffsetDb,
    startSweep,
    stopSweep,
    setSweepFrequency,
    setSweepToneMode,
    setSweepChannelMode,
    setSweepNeighborActive,
    setSweepNeighborBounds,
    setRefinementHeadroomLock,
    addLayerBFilter,
    updateLayerBFilter,
    toggleLayerBFilter,
    deleteLayerBFilter,
    markLayerBReviewed,
    markLayerBFilterReviewed,
    setLayerBBypassed,
    setConsolidationMode,
    setExportConstraints,
    setPreview10Band,
    setAuditionMode,
    ensureMusicPlaying,
  } = useAppStore();
  const { t: ms } = useI18n();

  const [fullRange, setFullRange] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [expandedFilterId, setExpandedFilterId] = useState<string | null>(null);
  const [showDipCaution, setShowDipCaution] = useState(false);
  const [showLargePeakAirHint, setShowLargePeakAirHint] = useState(false);
  const [localSweepBounds, setLocalSweepBounds] = useState<{ minHz: number; maxHz: number } | null>(
    null,
  );
  const [pendingOverlap, setPendingOverlap] = useState<{
    kind: LayerBKind;
    targetFc: number;
    overrides?: { q: number; gain: number };
    overlap: LayerBOverlapResult;
  } | null>(null);

  // Guided 3-point markers (Start -> Top -> End)
  const [markerStartHz, setMarkerStartHz] = useState<number | null>(null);
  const [markerTopHz, setMarkerTopHz] = useState<number | null>(null);
  const [markerEndHz, setMarkerEndHz] = useState<number | null>(null);

  const scrubRailRef = useRef<HTMLDivElement | null>(null);

  const open = state.activeSheet === 'peakDip';
  const close = () => setActiveSheet('none');

  const activeSampleRate = state.engineStatus.sampleRate;
  const expandedFilter = state.layerB.find((f) => f.id === expandedFilterId) ?? null;

  // Keep refinement headroom lock synchronized with whether a filter is actively being refined
  useEffect(() => {
    if (!open) {
      setExpandedFilterId(null);
      setLocalSweepBounds(null);
      setPendingOverlap(null);
      setShowLargePeakAirHint(false);
      return;
    }
    const shouldLock = expandedFilter !== null;
    setRefinementHeadroomLock(shouldLock);
  }, [open, expandedFilter, setRefinementHeadroomLock]);

  // Synchronize S-T-E boundary markers into Banding Jiran A -> B -> C
  useEffect(() => {
    setSweepNeighborBounds(markerStartHz, markerEndHz);
  }, [markerStartHz, markerEndHz, setSweepNeighborBounds]);

  // Active scrubber range (local sweep zoom overrides default/full range cleanly)
  const baseMinHz = fullRange ? SWEEP_MIN_FC : SWEEP_DEFAULT_MIN_FC;
  const baseMaxHz = fullRange ? SWEEP_MAX_FC : SWEEP_DEFAULT_MAX_FC;
  const minHz = localSweepBounds ? localSweepBounds.minHz : baseMinHz;
  const maxHz = localSweepBounds ? localSweepBounds.maxHz : baseMaxHz;
  const clampedFc = Math.max(minHz, Math.min(maxHz, sweepState.fcHz));

  // Evaluate Start -> Top -> End markers for both Peak and Dip bounds
  const stePeakEval = useMemo(() => {
    if (markerStartHz === null || markerTopHz === null || markerEndHz === null) return null;
    return evaluateStartTopEndMarkers({
      startHz: markerStartHz,
      topHz: markerTopHz,
      endHz: markerEndHz,
      kind: 'peak',
      sampleRate: activeSampleRate,
    });
  }, [markerStartHz, markerTopHz, markerEndHz, activeSampleRate]);

  const steDipEval = useMemo(() => {
    if (markerStartHz === null || markerTopHz === null || markerEndHz === null) return null;
    return evaluateStartTopEndMarkers({
      startHz: markerStartHz,
      topHz: markerTopHz,
      endHz: markerEndHz,
      kind: 'dip',
      sampleRate: activeSampleRate,
    });
  }, [markerStartHz, markerTopHz, markerEndHz, activeSampleRate]);

  const handleToggleFullRange = () => {
    setLocalSweepBounds(null);
    const next = !fullRange;
    setFullRange(next);
    if (!next) {
      const bounded = Math.max(
        SWEEP_DEFAULT_MIN_FC,
        Math.min(SWEEP_DEFAULT_MAX_FC, sweepState.fcHz),
      );
      if (bounded !== sweepState.fcHz) {
        setSweepFrequency(bounded);
      }
    }
  };

  const updateFreqFromClientX = useCallback(
    (clientX: number) => {
      const rail = scrubRailRef.current;
      if (!rail) return;
      const rect = rail.getBoundingClientRect();
      if (rect.width <= 0) return;
      const norm = (clientX - rect.left) / rect.width;
      const nextHz = Math.round(logNormToFreq(norm, minHz, maxHz));
      setSweepFrequency(nextHz);
    },
    [minHz, maxHz, setSweepFrequency],
  );

  const handleScrubPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFreqFromClientX(e.clientX);
  };

  const handleScrubPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    updateFreqFromClientX(e.clientX);
  };

  const handleScrubPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const nudgeFreq = (dir: -1 | 1) => {
    const factor = dir === 1 ? NUDGE_RATIO : 1 / NUDGE_RATIO;
    const nextHz = Math.round(Math.max(minHz, Math.min(maxHz, clampedFc * factor)));
    setSweepFrequency(nextHz);
  };

  const handleTogglePlayTone = () => {
    if (sweepState.isPlaying) {
      stopSweep();
    } else {
      void startSweep(clampedFc, sweepState.toneMode);
    }
  };

  const handleToggleNeighbor = () => {
    const next = !sweepState.neighborActive;
    setLocalSweepBounds(null);
    if (next && markerTopHz !== null) {
      setSweepFrequency(markerTopHz);
    }
    setSweepNeighborActive(next);
    if (next && !sweepState.isPlaying) {
      const centerHz = markerTopHz ?? clampedFc;
      void startSweep(centerHz, sweepState.toneMode);
    }
  };

  const resetMarkers = () => {
    setMarkerStartHz(null);
    setMarkerTopHz(null);
    setMarkerEndHz(null);
    setLocalSweepBounds(null);
  };

  const commitCreateFilter = (
    kind: LayerBKind,
    targetFc: number,
    overrides?: { q: number; gain: number },
  ) => {
    setPendingOverlap(null);
    if (state.layerBBypassed) {
      setLayerBBypassed(false);
    }
    setPreview10Band(false);
    setRefinementHeadroomLock(true);

    const created = addLayerBFilter(kind, targetFc, overrides);
    if (created) {
      setExpandedFilterId(created.id);
      setSweepFrequency(created.fc);
    }
  };

  const handleCreateFilter = (kind: LayerBKind) => {
    setShowDipCaution(kind === 'dip');
    setShowLargePeakAirHint(false);
    const ste = kind === 'peak' ? stePeakEval : steDipEval;
    const targetFc = ste && ste.ok ? ste.fc : (markerTopHz ?? clampedFc);
    const overrides = ste && ste.ok ? { q: ste.estimatedQ, gain: ste.defaultGain } : undefined;

    const overlap = detectLayerBOverlap({
      existingFilters: state.layerB,
      candidateKind: kind,
      candidateFc: targetFc,
      candidateGain: overrides?.gain,
      candidateQ: overrides?.q,
      layer0Filters,
      layerA: state.layerA,
      sampleRate: activeSampleRate,
    });

    if (overlap.shouldWarn) {
      setPendingOverlap({ kind, targetFc, overrides, overlap });
      return;
    }

    commitCreateFilter(kind, targetFc, overrides);
  };

  const handleStartLocalSweep = (fcHz: number, fLow?: number, fHigh?: number) => {
    const low = fLow ? Math.max(SWEEP_MIN_FC, Math.round(fLow * 0.88)) : Math.max(SWEEP_MIN_FC, Math.round(fcHz / Math.SQRT2));
    const high = fHigh ? Math.min(SWEEP_MAX_FC, Math.round(fHigh * 1.12)) : Math.min(SWEEP_MAX_FC, Math.round(fcHz * Math.SQRT2));
    if (localSweepBounds) {
      setLocalSweepBounds(null);
      return;
    }
    setSweepNeighborActive(false);
    setLocalSweepBounds({ minHz: low, maxHz: Math.max(low + 50, high) });
    setSweepFrequency(fcHz);
    if (!sweepState.isPlaying) {
      void startSweep(fcHz, sweepState.toneMode);
    }
  };

  const handleConfirmFilter = (confirmedFilter: LayerBFilter) => {
    markLayerBFilterReviewed(confirmedFilter.id);
    setLocalSweepBounds(null);
    setExpandedFilterId(null);
    setRefinementHeadroomLock(false);
    setShowLargePeakAirHint(shouldShowLargePeakCutAirHint(confirmedFilter));
  };

  const handleMusicCheck = async (bypassLayerB: boolean) => {
    stopSweep();
    setLocalSweepBounds(null);
    setExpandedFilterId(null);
    setRefinementHeadroomLock(false);
    setPreview10Band(false);
    setLayerBBypassed(bypassLayerB);
    if (state.track) {
      await ensureMusicPlaying();
    }
  };

  const scrubPct = freqToLogNorm(clampedFc, minHz, maxHz) * 100;
  const inPinnaZone = fullRange && clampedFc >= 2000 && clampedFc <= 4000;
  const atHardCap = state.layerB.length >= MAX_LAYER_B_FILTERS;
  const countNotice = getLayerBCountNotice(state.layerB.length);

  const dipDoubleBoostHint = getDoubleBoostHint(state.layerA, {
    kind: 'dip',
    fc: expandedFilter?.kind === 'dip' ? expandedFilter.fc : (markerTopHz ?? clampedFc),
  });

  const toneModes: Array<{ id: SweepToneMode; label: string }> = [
    { id: 'sine', label: ms.peakDipSheet.toneModes.sine },
    { id: 'warble', label: ms.peakDipSheet.toneModes.warble },
    { id: 'thirdOctNoise', label: ms.peakDipSheet.toneModes.thirdOctNoise },
  ];

  const channelModes: Array<{ id: SweepChannelMode; label: string }> = [
    { id: 'left', label: ms.peakDipSheet.channelModes.left },
    { id: 'stereo', label: ms.peakDipSheet.channelModes.stereo },
    { id: 'right', label: ms.peakDipSheet.channelModes.right },
  ];

  const nonDefaultBadgeParts: string[] = [];
  if (sweepState.toneMode !== 'sine') {
    nonDefaultBadgeParts.push(ms.peakDipSheet.toneModes[sweepState.toneMode]);
  }
  if (sweepState.channelMode !== 'stereo') {
    nonDefaultBadgeParts.push(ms.peakDipSheet.channelModes[sweepState.channelMode]);
  }
  if (state.sweepOffsetDb > 0) {
    nonDefaultBadgeParts.push(`+${state.sweepOffsetDb} dB`);
  }

  const anyMarkerSet = markerStartHz !== null || markerTopHz !== null || markerEndHz !== null;
  const steErrorMessage = stePeakEval && !stePeakEval.ok ? stePeakEval.error : null;

  return (
    <BottomSheet
      open={open}
      title={ms.peakDipSheet.title}
      closeAriaLabel={ms.peakDipSheet.closeAria}
      onClose={close}
    >
      {/* Top Status Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="inline-flex items-center gap-2 rounded-full bg-[var(--color-verified)]/12 border border-[var(--color-verified)]/25 px-3 py-1 text-[11px] font-medium text-[var(--color-verified)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-verified)]" aria-hidden="true" />
            {state.engineStatus.refinementHeadroomLocked
              ? ms.peakDipSheet.headroomLockedPill
              : state.preview10Band
                ? ms.peakDipSheet.preview10Pill
                : ms.peakDipSheet.postEqPill}
          </div>
          {state.layerBBypassed && sweepState.isPlaying && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-caution)]/15 border border-[var(--color-caution)]/40 px-2.5 py-1 text-[10px] font-semibold text-[var(--color-caution)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-caution)]" aria-hidden="true" />
              {ms.peakDipSheet.sweepLayerBBypassedBadge}
            </span>
          )}
          {nonDefaultBadgeParts.length > 0 && (
            <span className="rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2.5 py-1 text-[10px] font-medium text-[var(--color-text-muted)] tabular-nums">
              {nonDefaultBadgeParts.join(' · ')}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setShowOptions((v) => !v)}
          className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
            showOptions || nonDefaultBadgeParts.length > 0 || fullRange
              ? 'border-[var(--color-accent)]/40 bg-[var(--color-accent)]/12 text-[var(--color-accent)]'
              : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-2)] text-[var(--color-text-muted)]'
          }`}
        >
          {ms.peakDipSheet.optionsToggle}
        </button>
      </div>

      {/* Prominent Layer B Bypassed Alert (prevents accidental sweeps while Layer B is bypassed) */}
      {state.layerBBypassed && (
        <div className="rounded-xl bg-[var(--color-caution)]/15 border border-[var(--color-caution)]/40 px-3.5 py-2.5 flex items-center justify-between gap-3">
          <p className="text-[12px] font-medium leading-snug text-[var(--color-caution)]">
            {ms.peakDipSheet.layerBBypassedBanner}
          </p>
          <button
            type="button"
            onClick={() => setLayerBBypassed(false)}
            className="shrink-0 rounded-lg bg-[var(--color-caution)] text-black px-2.5 py-1.5 text-[11px] font-semibold active:scale-95 transition"
          >
            {ms.peakDipSheet.layerBReenableButton}
          </button>
        </div>
      )}

      {/* Stale Sweep Banner */}
      {layerBStale && (
        <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 flex items-center justify-between gap-3">
          <p className="text-[12px] leading-snug text-[var(--color-caution)]">
            {ms.peakDipSheet.staleBanner}
          </p>
          <button
            type="button"
            onClick={markLayerBReviewed}
            className="shrink-0 rounded-lg bg-[var(--color-caution)]/20 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--color-caution)] hover:bg-[var(--color-caution)]/30 transition"
          >
            {ms.peakDipSheet.markReviewedButton}
          </button>
        </div>
      )}

      {/* Quiet Progressive-Disclosure Secondary Options (Warble, 1/3 Oct, L/Stereo/R, Range, Paras Sweep) */}
      {showOptions && (
        <div className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-3">
          {/* Stimulus Mode: Pure Sine (default) | Warble | 1/3 Oct */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
            {toneModes.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setSweepToneMode(m.id)}
                className={`py-1.5 rounded-lg text-[11px] font-medium transition ${
                  sweepState.toneMode === m.id
                    ? 'bg-[var(--color-surface-2)] text-[var(--color-text-primary)] border border-white/[0.12]'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Channel Routing: L | Stereo | R + Full Range Toggle */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[var(--color-text-muted)]">
                {ms.peakDipSheet.channelLabel}
              </span>
              <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
                {channelModes.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setSweepChannelMode(ch.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                      sweepState.channelMode === ch.id
                        ? 'bg-[var(--color-accent)] text-white'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {ch.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={handleToggleFullRange}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-medium border transition ${
                fullRange
                  ? 'border-[var(--color-caution)]/40 bg-[var(--color-caution)]/12 text-[var(--color-caution)]'
                  : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-1)] text-[var(--color-text-muted)]'
              }`}
            >
              {fullRange ? '20–16k' : '4–12k'}
            </button>
          </div>

          {/* Bounded Safe Paras Sweep Offset (Auto-resets every new session) */}
          <div className="pt-2 border-t border-[var(--color-border-hairline)] space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--color-text-muted)]">
                {ms.peakDipSheet.sweepOffsetHint}
              </span>
              <span className="font-semibold tabular-nums text-[var(--color-text-primary)]">
                +{state.sweepOffsetDb} dB
              </span>
            </div>
            <input
              type="range"
              min={SWEEP_OFFSET_MIN_DB}
              max={SWEEP_OFFSET_MAX_DB}
              step={1}
              value={state.sweepOffsetDb}
              onChange={(e) => setSweepOffsetDb(Number(e.target.value))}
              className="w-full accent-[var(--color-accent)]"
            />
          </div>
        </div>
      )}

      {/* Accessible Slim Master Volume (Engine-Only, Zero dB Numbers) */}
      <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 space-y-2">
        <span className="block text-[11px] font-medium text-[var(--color-text-muted)]">
          {ms.peakDipSheet.volumeCaption}
        </span>
        <SlimVolumeBar value={state.masterVolumeNorm} onChange={setMasterVolumeNorm} />
      </div>

      {/* Primary Pure Sine Continuous Scrubber + Guided S-T-E + Banding Jiran A/B/C */}
      <section className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-4 space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="text-[28px] font-semibold tracking-[-0.02em] tabular-nums text-[var(--color-text-primary)] leading-none">
              {formatHz(clampedFc)}
            </div>
            {localSweepBounds && (
              <p className="mt-1 text-[11px] text-[var(--color-accent)] leading-snug">
                {ms.peakDipSheet.localSweepActiveHint}
              </p>
            )}
          </div>

          {localSweepBounds && (
            <button
              type="button"
              onClick={() => setLocalSweepBounds(null)}
              className="rounded-full px-2.5 py-1 text-[11px] font-medium border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/12 text-[var(--color-accent)]"
            >
              Tamat Local
            </button>
          )}
        </div>

        {/* Horizontal Log Scrubber with S-T-E Marker Ticks + Fine Nudge */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => nudgeFreq(-1)}
            aria-label="Kurangkan frekuensi"
            className="h-9 w-9 shrink-0 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[16px] font-semibold text-[var(--color-text-primary)] active:scale-95 transition"
          >
            −
          </button>

          <div
            ref={scrubRailRef}
            role="slider"
            tabIndex={0}
            aria-label="Frekuensi sweep"
            aria-valuemin={minHz}
            aria-valuemax={maxHz}
            aria-valuenow={Math.round(clampedFc)}
            onPointerDown={handleScrubPointerDown}
            onPointerMove={handleScrubPointerMove}
            onPointerUp={handleScrubPointerUp}
            onPointerCancel={handleScrubPointerUp}
            style={{ touchAction: 'none' }}
            className="relative flex-1 h-11 flex items-center cursor-pointer"
          >
            <div className="relative w-full h-[6px] rounded-full bg-white/[0.12]">
              {/* Highlight span between Start and End markers */}
              {markerStartHz !== null && markerEndHz !== null && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 rounded-full bg-[var(--color-caution)]/45"
                  style={{
                    left: `${freqToLogNorm(Math.min(markerStartHz, markerEndHz), minHz, maxHz) * 100}%`,
                    width: `${Math.max(
                      1,
                      (freqToLogNorm(Math.max(markerStartHz, markerEndHz), minHz, maxHz) -
                        freqToLogNorm(Math.min(markerStartHz, markerEndHz), minHz, maxHz)) *
                        100,
                    )}%`,
                  }}
                />
              )}
              <span
                aria-hidden="true"
                className="absolute left-0 top-0 bottom-0 rounded-full bg-[var(--color-accent)]"
                style={{ width: `${scrubPct}%` }}
              />
              {markerTopHz !== null && (
                <span
                  aria-hidden="true"
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3 w-1 rounded-full bg-[var(--color-caution)]"
                  style={{ left: `${freqToLogNorm(markerTopHz, minHz, maxHz) * 100}%` }}
                />
              )}
            </div>
            <span
              aria-hidden="true"
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-6 w-6 rounded-full bg-[#F5F5F7] shadow-md ring-2 ring-[var(--color-accent)]/60 pointer-events-none"
              style={{ left: `${scrubPct}%` }}
            />
          </div>

          <button
            type="button"
            onClick={() => nudgeFreq(1)}
            aria-label="Naikkan frekuensi"
            className="h-9 w-9 shrink-0 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[16px] font-semibold text-[var(--color-text-primary)] active:scale-95 transition"
          >
            +
          </button>
        </div>

        <div className="flex justify-between text-[10px] tabular-nums text-[var(--color-text-muted)]">
          <span>{formatHz(minHz)}</span>
          <span>{formatHz(Math.sqrt(minHz * maxHz))}</span>
          <span>{formatHz(maxHz)}</span>
        </div>

        {inPinnaZone && (
          <p className="text-[11px] leading-snug text-[var(--color-caution)]">
            {ms.peakDipSheet.pinnaCaution}
          </p>
        )}

        {/* Primary Play/Stop Tone + Banding Jiran A·B·C */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleTogglePlayTone}
            className={`h-11 rounded-xl text-[13px] font-semibold transition active:scale-[0.98] ${
              sweepState.isPlaying
                ? 'bg-[var(--color-caution)] text-black'
                : 'bg-[var(--color-accent)] text-white'
            }`}
          >
            {sweepState.isPlaying ? ms.peakDipSheet.stopTone : ms.peakDipSheet.playTone}
          </button>

          <button
            type="button"
            onClick={handleToggleNeighbor}
            className={`h-11 rounded-xl text-[13px] font-semibold border transition active:scale-[0.98] ${
              sweepState.neighborActive
                ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-accent)]'
                : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)]'
            }`}
          >
            {sweepState.neighborActive
              ? ms.peakDipSheet.neighborStop
              : ms.peakDipSheet.neighborToggle}
          </button>
        </div>

        {/* Banding Jiran A -> B -> C Live Phase Strip */}
        <div className="space-y-1.5">
          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: 'A', hz: sweepState.abcFreqs.aHz },
                { id: 'B', hz: sweepState.abcFreqs.bHz },
                { id: 'C', hz: sweepState.abcFreqs.cHz },
              ] as const
            ).map((step) => {
              const isLit =
                sweepState.isPlaying &&
                sweepState.neighborActive &&
                sweepState.neighborPhase === step.id;
              return (
                <div
                  key={step.id}
                  className={`rounded-lg px-2 py-1.5 text-center border transition tabular-nums ${
                    isLit
                      ? 'bg-[var(--color-accent)]/20 border-[var(--color-accent)] text-[var(--color-text-primary)]'
                      : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                  }`}
                >
                  <span className="text-[10px] font-semibold mr-1">{step.id}</span>
                  <span className="text-[11px]">{formatHz(step.hz)}</span>
                </div>
              );
            })}
          </div>
          <p className="text-[10px] text-[var(--color-text-muted)] text-center">
            {sweepState.abcFreqs.usedMarkers
              ? ms.peakDipSheet.neighborMarkerHint
              : ms.peakDipSheet.neighborFallbackHint}
          </p>
        </div>

        {/* Guided 3-Point Marking: Mula -> Puncak -> Tamat */}
        <div className="pt-2.5 border-t border-[var(--color-border-hairline)] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
              {ms.peakDipSheet.steGuidance}
            </p>
            {anyMarkerSet && (
              <button
                type="button"
                onClick={resetMarkers}
                className="shrink-0 text-[11px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]"
              >
                {ms.peakDipSheet.steResetButton}
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => setMarkerStartHz(Math.round(clampedFc))}
              className={`rounded-xl px-2 py-2 border text-center transition active:scale-[0.98] ${
                markerStartHz !== null
                  ? 'bg-[var(--color-surface-1)] border-[var(--color-accent)]/50 text-[var(--color-text-primary)]'
                  : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
              }`}
            >
              <span className="block text-[11px] font-semibold">
                {ms.peakDipSheet.steStartButton}
              </span>
              <span className="block text-[10px] tabular-nums mt-0.5 text-[var(--color-text-muted)]">
                {markerStartHz !== null ? formatHz(markerStartHz) : '—'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMarkerTopHz(Math.round(clampedFc))}
              className={`rounded-xl px-2 py-2 border text-center transition active:scale-[0.98] ${
                markerTopHz !== null
                  ? 'bg-[var(--color-surface-1)] border-[var(--color-caution)]/60 text-[var(--color-text-primary)]'
                  : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
              }`}
            >
              <span className="block text-[11px] font-semibold">
                {ms.peakDipSheet.steTopButton}
              </span>
              <span className="block text-[10px] tabular-nums mt-0.5 text-[var(--color-text-muted)]">
                {markerTopHz !== null ? formatHz(markerTopHz) : '—'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMarkerEndHz(Math.round(clampedFc))}
              className={`rounded-xl px-2 py-2 border text-center transition active:scale-[0.98] ${
                markerEndHz !== null
                  ? 'bg-[var(--color-surface-1)] border-[var(--color-accent)]/50 text-[var(--color-text-primary)]'
                  : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
              }`}
            >
              <span className="block text-[11px] font-semibold">
                {ms.peakDipSheet.steEndButton}
              </span>
              <span className="block text-[10px] tabular-nums mt-0.5 text-[var(--color-text-muted)]">
                {markerEndHz !== null ? formatHz(markerEndHz) : '—'}
              </span>
            </button>
          </div>

          {steErrorMessage && (
            <p className="text-[11px] leading-snug text-[var(--color-caution)]">
              {steErrorMessage}
            </p>
          )}

          {stePeakEval && stePeakEval.ok && steDipEval && steDipEval.ok && (
            <div className="rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3 py-2 flex items-center justify-between gap-2 text-[11px] tabular-nums">
              <span className="text-[var(--color-text-muted)]">
                {ms.peakDipSheet.steWidthLabel}: {formatHz(stePeakEval.fLow)}–{formatHz(stePeakEval.fHigh)}
              </span>
              <span className="font-semibold text-[var(--color-text-primary)]">
                {ms.peakDipSheet.steEstimatedQLabel}: {stePeakEval.estimatedQ.toFixed(1)}
                {stePeakEval.wasQClamped ? ` ${ms.peakDipSheet.steClampedNote}` : ''}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* Peak-First, Dip-Optional Action Row */}
      <div className="space-y-2">
        <div className="grid grid-cols-[1.4fr_1fr] gap-2.5">
          <button
            type="button"
            disabled={atHardCap || Boolean(steErrorMessage)}
            onClick={() => handleCreateFilter('peak')}
            className="h-11 rounded-xl bg-[var(--color-caution)] text-black text-[13px] font-semibold disabled:opacity-40 active:scale-[0.98] transition"
          >
            {ms.peakDipSheet.cutPeakButton}
          </button>
          <button
            type="button"
            disabled={atHardCap || Boolean(steErrorMessage)}
            onClick={() => handleCreateFilter('dip')}
            className="h-11 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[13px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] disabled:opacity-40 active:scale-[0.98] transition"
          >
            {ms.peakDipSheet.fillDipButton}
          </button>
        </div>

        <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
          {ms.peakDipSheet.peakFirstHint}
        </p>

        {pendingOverlap && (
          <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-caution)]/40 p-3.5 space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-1">
                <p className="text-[12px] font-semibold text-[var(--color-caution)]">
                  {ms.peakDipSheet.overlapTitle}
                </p>
                {pendingOverlap.overlap.dominantFilter && (
                  <p className="text-[11px] leading-snug text-[var(--color-text-primary)] tabular-nums">
                    {ms.peakDipSheet.overlapMessage(
                      pendingOverlap.overlap.dominantFilter.fc,
                      pendingOverlap.overlap.dominantResponseDb,
                    )}
                  </p>
                )}
                {pendingOverlap.overlap.hasCancellation &&
                  pendingOverlap.overlap.cancellingFilters[0] && (
                    <p className="text-[11px] leading-snug text-[var(--color-caution)] tabular-nums">
                      {ms.peakDipSheet.overlapCancellationWarning(
                        pendingOverlap.overlap.cancellingFilters[0].filter.fc,
                        pendingOverlap.overlap.cancellingFilters[0].peakInBandDb,
                      )}
                    </p>
                  )}
                {pendingOverlap.overlap.exceedsPracticalLimit && (
                  <p className="text-[11px] leading-snug text-[var(--color-caution)] tabular-nums">
                    {ms.peakDipSheet.overlapLimitWarning(
                      pendingOverlap.overlap.cumulativeBoostWarning ||
                        pendingOverlap.overlap.excessiveCutWarning
                        ? pendingOverlap.overlap.combinedTotalExtremeDb
                        : pendingOverlap.overlap.combinedLayerBExtremeDb,
                      pendingOverlap.overlap.cumulativeBoostWarning
                        ? 10.0
                        : pendingOverlap.overlap.excessiveCutWarning
                          ? -12.0
                          : pendingOverlap.overlap.practicalLimitDb,
                    )}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setPendingOverlap(null)}
                aria-label={ms.peakDipSheet.overlapCancel}
                className="h-6 w-6 shrink-0 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] flex items-center justify-center text-xs"
              >
                ✕
              </button>
            </div>
            <div
              className={`grid gap-2 ${
                pendingOverlap.overlap.dominantFilter ||
                pendingOverlap.overlap.cancellingFilters[0]
                  ? 'grid-cols-2'
                  : 'grid-cols-1'
              }`}
            >
              {(pendingOverlap.overlap.dominantFilter ||
                pendingOverlap.overlap.cancellingFilters[0]) && (
                <button
                  type="button"
                  onClick={() => {
                    const dom =
                      pendingOverlap.overlap.dominantFilter ??
                      pendingOverlap.overlap.cancellingFilters[0]?.filter;
                    if (dom) {
                      setExpandedFilterId(dom.id);
                      setSweepFrequency(dom.fc);
                      setRefinementHeadroomLock(true);
                    }
                    setPendingOverlap(null);
                  }}
                  className="h-9 rounded-lg bg-[var(--color-accent)] text-white text-[12px] font-semibold active:scale-[0.98] transition"
                >
                  {ms.peakDipSheet.overlapEditExisting}
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  commitCreateFilter(
                    pendingOverlap.kind,
                    pendingOverlap.targetFc,
                    pendingOverlap.overrides,
                  )
                }
                className="h-9 rounded-lg bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[var(--color-text-primary)] text-[12px] font-semibold active:scale-[0.98] transition"
              >
                {ms.peakDipSheet.overlapAddSeparately}
              </button>
            </div>
          </div>
        )}

        {(showDipCaution || expandedFilter?.kind === 'dip') && (
          <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
            {ms.peakDipSheet.dipCaution}
          </p>
        )}

        {dipDoubleBoostHint && (
          <div className="rounded-xl bg-[var(--color-caution)]/10 border border-[var(--color-caution)]/25 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)]">
            {dipDoubleBoostHint}
          </div>
        )}

        {countNotice.level !== 'none' && countNotice.message && (
          <div
            className={`rounded-xl border px-3 py-2 text-[11px] leading-snug ${
              countNotice.level === 'full'
                ? 'bg-[var(--color-caution)]/15 border-[var(--color-caution)]/35 text-[var(--color-caution)]'
                : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
            }`}
          >
            {countNotice.message}
          </div>
        )}
      </div>

      {/* Active Layer B Filter List (<= 10) with Real-Time Fc/Gain/Q Refinement + Local Sweep */}
      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
            {ms.peakDipSheet.activeFiltersHeading}
          </h2>
          <span className="text-[11px] tabular-nums text-[var(--color-text-muted)]">
            {state.layerB.length}/{MAX_LAYER_B_FILTERS}
          </span>
        </div>

        {state.layerB.length === 0 ? (
          <p className="rounded-xl bg-[var(--color-surface-2)]/60 border border-[var(--color-border-hairline)] px-3.5 py-3 text-[12px] text-[var(--color-text-muted)] text-center">
            {ms.peakDipSheet.noFiltersEmpty}
          </p>
        ) : (
          <div className="space-y-2">
            {state.layerB.map((filter) => {
              const isExpanded = expandedFilterId === filter.id;
              const bounds = LAYER_B_BOUNDS[filter.kind];
              const isPeak = filter.kind === 'peak';
              const filterStale = isLayerBFilterStale(
                filter,
                state.layerA,
                state.tunedAtLayerA ?? undefined,
                1.0,
                { layer0Filters, sampleRate: activeSampleRate },
              );
              const needsFullFcRange =
                fullRange ||
                filter.fc < SWEEP_DEFAULT_MIN_FC ||
                filter.fc > SWEEP_DEFAULT_MAX_FC;
              const fcSliderMin = needsFullFcRange ? SWEEP_MIN_FC : SWEEP_DEFAULT_MIN_FC;
              const fcSliderMax = needsFullFcRange ? SWEEP_MAX_FC : SWEEP_DEFAULT_MAX_FC;

              return (
                <div
                  key={filter.id}
                  className={`rounded-xl bg-[var(--color-surface-2)] border overflow-hidden ${
                    isExpanded
                      ? 'border-[var(--color-accent)]/50'
                      : filterStale
                        ? 'border-[var(--color-caution)]/40'
                        : 'border-[var(--color-border-hairline)]'
                  }`}
                >
                  <div className="flex items-center gap-2 px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => toggleLayerBFilter(filter.id)}
                      aria-label={filter.enabled ? 'Matikan penapis' : 'Aktifkan penapis'}
                      className={`h-5 w-5 rounded-md border flex items-center justify-center text-[10px] shrink-0 transition ${
                        filter.enabled
                          ? 'bg-[var(--color-accent)] border-[var(--color-accent)] text-white'
                          : 'border-white/25 text-transparent'
                      }`}
                    >
                      ✓
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setExpandedFilterId((prev) => (prev === filter.id ? null : filter.id))
                      }
                      className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold shrink-0 ${
                            isPeak
                              ? 'bg-[var(--color-caution)]/15 text-[var(--color-caution)]'
                              : 'bg-[var(--color-accent)]/15 text-[var(--color-accent)]'
                          }`}
                        >
                          {isPeak ? ms.peakDipSheet.peakTag : ms.peakDipSheet.dipTag}
                        </span>
                        <span
                          className={`text-[13px] font-medium tabular-nums truncate ${
                            filter.enabled
                              ? 'text-[var(--color-text-primary)]'
                              : 'text-[var(--color-text-muted)] line-through'
                          }`}
                        >
                          {formatHz(filter.fc)}
                        </span>
                        {filterStale && (
                          <span className="rounded-md bg-[var(--color-caution)]/15 px-1.5 py-0.5 text-[9px] font-semibold text-[var(--color-caution)] shrink-0">
                            {ms.peakDipSheet.needsRecheckBadge}
                          </span>
                        )}
                      </div>

                      <span className="text-[12px] tabular-nums text-[var(--color-text-muted)] shrink-0">
                        {filter.gain > 0 ? `+${filter.gain.toFixed(2)}` : filter.gain.toFixed(2)} dB · Q{' '}
                        {filter.q.toFixed(1)}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        if (expandedFilterId === filter.id) {
                          setExpandedFilterId(null);
                          setLocalSweepBounds(null);
                        }
                        deleteLayerBFilter(filter.id);
                      }}
                      aria-label={ms.peakDipSheet.deleteFilterAria}
                      className="h-7 w-7 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-caution)] flex items-center justify-center shrink-0"
                    >
                      ✕
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="px-3.5 pb-3.5 pt-2.5 border-t border-[var(--color-border-hairline)] space-y-3 bg-[var(--color-surface-1)]/70">
                      <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
                        {ms.peakDipSheet.refineLockNote}
                      </p>

                      {/* Real-time Fc slider */}
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] tabular-nums">
                          <span className="text-[var(--color-text-muted)]">
                            {ms.peakDipSheet.fcLabel}
                          </span>
                          <span className="font-medium text-[var(--color-text-primary)]">
                            {formatHz(filter.fc)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={fcSliderMin}
                          max={fcSliderMax}
                          step={10}
                          value={Math.round(filter.fc)}
                          onChange={(e) => {
                            const nextFc = Number(e.target.value);
                            updateLayerBFilter(filter.id, { fc: nextFc });
                            if (!localSweepBounds) {
                              setSweepFrequency(nextFc);
                            }
                          }}
                          className="w-full accent-[var(--color-accent)]"
                        />
                      </div>

                      {/* Real-time Gain slider (0.25 dB step) */}
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] tabular-nums">
                          <span className="text-[var(--color-text-muted)]">
                            {ms.peakDipSheet.gainLabel}
                          </span>
                          <span className="font-medium text-[var(--color-text-primary)]">
                            {filter.gain > 0
                              ? `+${filter.gain.toFixed(2)}`
                              : filter.gain.toFixed(2)}{' '}
                            dB
                          </span>
                        </div>
                        <input
                          type="range"
                          min={bounds.minGain}
                          max={bounds.maxGain}
                          step={0.25}
                          value={filter.gain}
                          onChange={(e) =>
                            updateLayerBFilter(filter.id, { gain: Number(e.target.value) })
                          }
                          className="w-full accent-[var(--color-accent)]"
                        />
                      </div>

                      {/* Real-time Q slider (0.1 step) */}
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] tabular-nums">
                          <span className="text-[var(--color-text-muted)]">
                            {ms.peakDipSheet.qLabel}
                          </span>
                          <span className="font-medium text-[var(--color-text-primary)]">
                            {filter.q.toFixed(1)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={bounds.minQ}
                          max={bounds.maxQ}
                          step={0.1}
                          value={filter.q}
                          onChange={(e) =>
                            updateLayerBFilter(filter.id, { q: Number(e.target.value) })
                          }
                          className="w-full accent-[var(--color-accent)]"
                        />
                      </div>

                      {/* Local Sweep Test (Filter ON / OFF) + Confirm Filter */}
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            handleStartLocalSweep(
                              filter.fc,
                              stePeakEval?.ok ? stePeakEval.fLow : undefined,
                              stePeakEval?.ok ? stePeakEval.fHigh : undefined,
                            )
                          }
                          className={`h-9 rounded-xl text-[12px] font-semibold border transition ${
                            localSweepBounds
                              ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-accent)]'
                              : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)]'
                          }`}
                        >
                          {ms.peakDipSheet.localSweepButton}
                        </button>

                        <button
                          type="button"
                          onClick={() => toggleLayerBFilter(filter.id)}
                          className={`h-9 rounded-xl text-[12px] font-semibold border transition ${
                            filter.enabled
                              ? 'bg-[var(--color-verified)]/15 border-[var(--color-verified)]/40 text-[var(--color-verified)]'
                              : 'bg-[var(--color-caution)]/15 border-[var(--color-caution)]/40 text-[var(--color-caution)]'
                          }`}
                        >
                          {filter.enabled
                            ? ms.peakDipSheet.filterOnButton
                            : ms.peakDipSheet.filterOffButton}
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleConfirmFilter(filter)}
                        className="w-full h-10 rounded-xl bg-[var(--color-accent)] text-white text-[13px] font-semibold active:scale-[0.98] transition"
                      >
                        {ms.peakDipSheet.confirmFilterButton}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {showLargePeakAirHint && (
          <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3 py-2 flex items-center justify-between gap-2 text-[11px] leading-snug text-[var(--color-text-muted)]">
            <span>{ms.peakDipSheet.largePeakCutAirHint}</span>
            <button
              type="button"
              onClick={() => setShowLargePeakAirHint(false)}
              aria-label={ms.peakDipSheet.dismissHintAria}
              className="h-5 w-5 shrink-0 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] flex items-center justify-center text-[11px]"
            >
              ✕
            </button>
          </div>
        )}
      </section>

      {/* Layer B-Only Music Verification (Sebelum vs Selepas) */}
      <section className="space-y-2 pt-1">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          {ms.peakDipSheet.musicCheckHeading}
        </h2>
        {state.track ? (
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
            <button
              type="button"
              onClick={() => void handleMusicCheck(true)}
              className={`py-2 rounded-lg text-[12px] font-medium transition ${
                state.layerBBypassed && !sweepState.isPlaying
                  ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                  : 'text-[var(--color-text-muted)]'
              }`}
            >
              {ms.peakDipSheet.beforeAfterBefore}
            </button>
            <button
              type="button"
              onClick={() => void handleMusicCheck(false)}
              className={`py-2 rounded-lg text-[12px] font-medium transition ${
                !state.layerBBypassed && !sweepState.isPlaying
                  ? 'bg-[var(--color-accent)] text-white'
                  : 'text-[var(--color-text-muted)]'
              }`}
            >
              {ms.peakDipSheet.beforeAfterAfter}
            </button>
          </div>
        ) : (
          <p className="text-[11px] text-[var(--color-text-muted)]">
            {ms.peakDipSheet.musicCheckNoTrack}
          </p>
        )}
      </section>

      {/* Compact Live <=10-Band Personal PEQ Card */}
      <PersonalPEQCard
        iemId={state.activeIem.id ?? 'active'}
        iemName={state.activeIem.name.trim() || 'IEM Aktif'}
        isActiveIem={true}
        layer0Filters={layer0Filters}
        layerA={state.layerA}
        layerBFilters={state.layerB}
        freqs={dspFreqs}
        sampleRate={state.engineStatus.sampleRate}
        mode={state.consolidationMode}
        onModeChange={setConsolidationMode}
        constraints={state.exportConstraints}
        onConstraintsChange={setExportConstraints}
        preview10Band={state.preview10Band}
        onPreview10BandChange={
          state.engineStatus.refinementHeadroomLocked
            ? undefined
            : (enabled) => {
                setAuditionMode('tuned');
                setPreview10Band(enabled);
              }
        }
        compact={true}
      />
    </BottomSheet>
  );
}
