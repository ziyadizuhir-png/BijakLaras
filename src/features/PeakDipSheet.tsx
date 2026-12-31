import { peakAudit } from '../dsp/layerB.ts';
import { triggerDetentHaptic } from '../native/platform.ts';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { LayerBFilter, LayerBKind } from '../types/index.ts';
import {
  detectLayerBOverlap,
  evaluateStartTopEndMarkers,
  getDoubleBoostHint,
  getLayerBCountNotice,
  isCancellationDipZone,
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
const AUTO_SWEEP_OCTAVES_PER_SEC = 0.1; // Gentle ~10 seconds per octave log sweep

/**
 * Guided Post-EQ Peak & Dip Studio (Fasa 2 — Quiet Precision):
 *  - Calm default flow: Pure Sine -> Mula / Puncak / Tamat (S-T-E) -> Banding Jiran A/B/C
 *    -> Uji Local Sweep (Filter ON/OFF) -> Semak dengan Muzik (0–100% linear strength).
 *  - Quiet progressive disclosure for Warble, 1/3 Oct Pink Noise, L/Stereo/R, Full Range, and Paras Sweep.
 *  - Locks static headroom/preamp (-4 dB reserve) & forces direct Branch A audition during live filter refinement,
 *    recalculating Auto-Preamp and consolidation only upon filter confirmation.
 */
export function PeakDipSheet() {
  const {
    state,
    sweepState,
    dspFreqs,
    layer0Filters,
    effectiveLayerB,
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
    setLayerBStrengthPct,
    markLayerBReviewed,
    markLayerBFilterReviewed,
    setLayerBBypassed,
    setConsolidationMode,
    setExportConstraints,
    setPreview10Band,
    jointControl,
    setAuditionMode,
    applyAuditionRouting,
    ensureMusicPlaying,
  } = useAppStore();
  const { t: ms, locale } = useI18n();

  const [fullRange, setFullRange] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [autoSweeping, setAutoSweeping] = useState(false);
  const [workspaceMode, setWorkspaceMode] = useState<'scan' | 'refine'>('scan');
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

  const [markerStartHz, setMarkerStartHz] = useState<number | null>(null);
  const [markerTopHz, setMarkerTopHz] = useState<number | null>(null);
  const [markerEndHz, setMarkerEndHz] = useState<number | null>(null);

  const scrubRailRef = useRef<HTMLDivElement | null>(null);

  const open = state.activeSheet === 'peakDip';
  const close = () => setActiveSheet('none');

  const activeSampleRate = state.engineStatus.sampleRate;
  const expandedFilter = state.layerB.find((f) => f.id === expandedFilterId) ?? null;

  useEffect(() => {
    if (!open) {
      setAutoSweeping(false);
      setWorkspaceMode('scan');
      setExpandedFilterId(null);
      setLocalSweepBounds(null);
      setPendingOverlap(null);
      setShowDipCaution(false);
      setShowLargePeakAirHint(false);
      setMarkerStartHz(null);
      setMarkerTopHz(null);
      setMarkerEndHz(null);
      return;
    }
    const shouldLock = workspaceMode === 'refine' && expandedFilter !== null;
    setRefinementHeadroomLock(shouldLock);
  }, [open, state.activeIem.id, workspaceMode, expandedFilter, setRefinementHeadroomLock]);

  useEffect(() => {
    setSweepNeighborBounds(markerStartHz, markerEndHz);
  }, [markerStartHz, markerEndHz, setSweepNeighborBounds]);

  const baseMinHz = fullRange ? SWEEP_MIN_FC : SWEEP_DEFAULT_MIN_FC;
  const baseMaxHz = fullRange ? SWEEP_MAX_FC : SWEEP_DEFAULT_MAX_FC;
  const minHz = localSweepBounds ? localSweepBounds.minHz : baseMinHz;
  const maxHz = localSweepBounds ? localSweepBounds.maxHz : baseMaxHz;
  const clampedFc = Math.max(minHz, Math.min(maxHz, sweepState.fcHz));

  const autoSweepFreqRef = useRef<number>(clampedFc);
  autoSweepFreqRef.current = clampedFc;

  useEffect(() => {
    if (!autoSweeping || !open || !sweepState.isPlaying || sweepState.neighborActive) {
      return;
    }
    let rafId = 0;
    let lastTs = performance.now();
    let currentHz = autoSweepFreqRef.current;

    const tick = (now: number) => {
      const dtSec = Math.max(0, Math.min(0.1, (now - lastTs) / 1000));
      lastTs = now;
      currentHz = currentHz * Math.pow(2, dtSec * AUTO_SWEEP_OCTAVES_PER_SEC);
      if (currentHz >= maxHz) {
        setSweepFrequency(Math.round(maxHz));
        setAutoSweeping(false);
        return;
      }
      setSweepFrequency(Math.round(currentHz));
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [autoSweeping, open, sweepState.isPlaying, sweepState.neighborActive, maxHz, setSweepFrequency]);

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
    setAutoSweeping(false);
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
    setAutoSweeping(false);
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
    setAutoSweeping(false);
    const factor = dir === 1 ? NUDGE_RATIO : 1 / NUDGE_RATIO;
    const nextHz = Math.round(Math.max(minHz, Math.min(maxHz, clampedFc * factor)));
    setSweepFrequency(nextHz);
  };

  const handleScrubKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      nudgeFreq(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      nudgeFreq(-1);
    } else if (e.key === 'PageUp') {
      e.preventDefault();
      setAutoSweeping(false);
      const nextHz = Math.round(Math.min(maxHz, clampedFc * Math.pow(NUDGE_RATIO, 5)));
      setSweepFrequency(nextHz);
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setAutoSweeping(false);
      const nextHz = Math.round(Math.max(minHz, clampedFc / Math.pow(NUDGE_RATIO, 5)));
      setSweepFrequency(nextHz);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setAutoSweeping(false);
      setSweepFrequency(minHz);
    } else if (e.key === 'End') {
      e.preventDefault();
      setAutoSweeping(false);
      setSweepFrequency(maxHz);
    }
  };

  const handleTogglePlayTone = () => {
    if (sweepState.isPlaying) {
      setAutoSweeping(false);
      stopSweep();
    } else {
      void startSweep(clampedFc, sweepState.toneMode);
    }
  };

  const handleToggleAutoSweep = () => {
    if (autoSweeping) {
      setAutoSweeping(false);
      return;
    }
    if (sweepState.neighborActive) {
      setSweepNeighborActive(false);
    }
    const startHz = clampedFc >= maxHz - 50 ? minHz : clampedFc;
    setSweepFrequency(Math.round(startHz));
    if (!sweepState.isPlaying) {
      void startSweep(Math.round(startHz), sweepState.toneMode).then(() => {
        setAutoSweeping(true);
      });
    } else {
      setAutoSweeping(true);
    }
  };

  const handleToggleNeighbor = () => {
    setAutoSweeping(false);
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
    setRefinementHeadroomLock(true);

    const created = addLayerBFilter(kind, targetFc, overrides);
    if (created) {
      setExpandedFilterId(created.id);
      setWorkspaceMode('refine');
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
    const low = fLow
      ? Math.max(SWEEP_MIN_FC, Math.round(fLow * 0.88))
      : Math.max(SWEEP_MIN_FC, Math.round(fcHz / Math.SQRT2));
    const high = fHigh
      ? Math.min(SWEEP_MAX_FC, Math.round(fHigh * 1.12))
      : Math.min(SWEEP_MAX_FC, Math.round(fcHz * Math.SQRT2));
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
    setWorkspaceMode('scan');
    setRefinementHeadroomLock(false);
    setShowLargePeakAirHint(shouldShowLargePeakCutAirHint(confirmedFilter));
  };

  const handleMusicCheck = async (bypassLayerB: boolean) => {
    stopSweep();
    setLocalSweepBounds(null);
    setExpandedFilterId(null);
    setRefinementHeadroomLock(false);
    setConsolidationMode('full');
    applyAuditionRouting({
      auditionMode: 'tuned',
      layerBBypassed: bypassLayerB,
      preview10Band: !bypassLayerB,
    });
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

  const step = markerStartHz === null ? 'start' : markerTopHz === null ? 'top' : markerEndHz === null ? 'end' : null;
  const previous = step === 'end' ? markerTopHz : step === 'top' ? markerStartHz : null;
  const needsAdvance = previous !== null && Math.round(clampedFc) <= previous;
  const markNext = () => {
    if (!step || needsAdvance) return;
    const hz = Math.round(clampedFc);
    if (step === 'start') setMarkerStartHz(hz);
    if (step === 'top') setMarkerTopHz(hz);
    if (step === 'end') {
      setMarkerEndHz(hz);
      setAutoSweeping(false);
      if (sweepState.isPlaying) stopSweep();
    }
    triggerDetentHaptic();
  };
  const anyMarkerSet = markerStartHz !== null || markerTopHz !== null || markerEndHz !== null;
  const steErrorMessage = stePeakEval && !stePeakEval.ok ? stePeakEval.error : null;

  return (
    <BottomSheet
      open={open}
      eyebrow={`POST-EQ SWEEP · ${fullRange ? '20 HZ–16 KHZ' : '4–12 KHZ'}`}
      title={ms.peakDipSheet.title}
      closeAriaLabel={ms.peakDipSheet.closeAria}
      onClose={close}
    >
      {/* Top Status & Options Row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-2.5 py-1 font-mono text-[10px] font-medium text-[var(--color-verified)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-verified)]" aria-hidden="true" />
            {state.engineStatus.refinementHeadroomLocked
              ? ms.peakDipSheet.headroomLockedPill
              : state.preview10Band
                ? ms.peqCard.branchPreview(state.exportConstraints.maxBands, !state.exportConstraints.allowShelves)
                : ms.peakDipSheet.postEqPill}
          </div>
          {state.layerBBypassed && sweepState.isPlaying && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--color-caution)]/15 border border-[var(--color-caution)]/40 px-2.5 py-1 font-mono text-[10px] font-semibold text-[var(--color-caution)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-caution)]" aria-hidden="true" />
              {ms.peakDipSheet.sweepLayerBBypassedBadge}
            </span>
          )}
          {nonDefaultBadgeParts.length > 0 && (
            <span className="rounded-full bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-2.5 py-1 font-mono text-[10px] font-medium text-[var(--color-text-muted)] tabular-nums">
              {nonDefaultBadgeParts.join(' · ')}
            </span>
          )}
        </div>

        <button
          type="button"
          aria-expanded={showOptions}
          onClick={() => setShowOptions((v) => !v)}
          className={`rounded-full px-3 py-1 font-mono text-[10.5px] font-medium border transition ${
            showOptions || nonDefaultBadgeParts.length > 0 || fullRange
              ? 'border-[var(--color-paper)] bg-[var(--color-paper)] text-[var(--color-canvas)]'
              : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-1)] text-[var(--color-text-muted)]'
          }`}
        >
          {ms.peakDipSheet.optionsToggle}
        </button>
      </div>

      {/* Prominent Layer B Bypassed Alert */}
      {state.layerBBypassed && (
        <div className="rounded-2xl bg-[var(--color-caution)]/15 border border-[var(--color-caution)]/40 px-3.5 py-2.5 flex items-center justify-between gap-3">
          <p className="text-[12px] font-medium leading-snug text-[var(--color-caution)]">
            {ms.peakDipSheet.layerBBypassedBanner}
          </p>
          <button
            type="button"
            onClick={() => setLayerBBypassed(false)}
            className="shrink-0 rounded-full bg-[var(--color-caution)] text-black px-3 py-1.5 text-[11px] font-semibold active:scale-95 transition"
          >
            {ms.peakDipSheet.layerBReenableButton}
          </button>
        </div>
      )}

      {/* Stale Sweep Banner */}
      {layerBStale && (
        <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 flex items-center justify-between gap-3">
          <p className="text-[12px] leading-snug text-[var(--color-caution)]">
            {ms.peakDipSheet.staleBanner}
          </p>
          <button
            type="button"
            onClick={markLayerBReviewed}
            className="shrink-0 rounded-full bg-[var(--color-caution)]/20 px-3 py-1.5 text-[11px] font-semibold text-[var(--color-caution)] hover:bg-[var(--color-caution)]/30 transition"
          >
            {ms.peakDipSheet.markReviewedButton}
          </button>
        </div>
      )}

      {/* Quiet Progressive-Disclosure Secondary Options */}
      {showOptions && (
        <div className="rounded-[22px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 space-y-3">
          <div className="grid grid-cols-3 gap-0.5 p-[3px] rounded-[14px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
            {toneModes.map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={sweepState.toneMode === m.id}
                onClick={() => setSweepToneMode(m.id)}
                className={`min-h-[34px] rounded-[10px] text-[11px] transition ${
                  sweepState.toneMode === m.id
                    ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                    : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="bl-mono-label">{ms.peakDipSheet.channelLabel}</span>
              <div className="inline-flex items-center gap-0.5 p-[3px] rounded-[12px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
                {channelModes.map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    aria-pressed={sweepState.channelMode === ch.id}
                    onClick={() => setSweepChannelMode(ch.id)}
                    className={`px-2.5 py-1 rounded-[8px] text-[11px] transition ${
                      sweepState.channelMode === ch.id
                        ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                        : 'text-[var(--color-text-muted)] font-medium'
                    }`}
                  >
                    {ch.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              aria-pressed={fullRange}
              onClick={handleToggleFullRange}
              className={`rounded-full px-2.5 py-1 font-mono text-[10.5px] font-medium border transition ${
                fullRange
                  ? 'border-[var(--color-caution)]/45 bg-[var(--color-caution)]/12 text-[var(--color-caution)]'
                  : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-2)] text-[var(--color-text-muted)]'
              }`}
            >
              {fullRange ? '20–16k' : '4–12k'}
            </button>
          </div>

          <div className="pt-2 border-t border-[var(--color-border-hairline)] space-y-1">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <span className="text-[var(--color-text-muted)]">
                {ms.peakDipSheet.sweepOffsetHint}
              </span>
              <span className="font-semibold tabular-nums text-[var(--color-paper)]">
                +{state.sweepOffsetDb} dB
              </span>
            </div>
            <input
              type="range"
              aria-label={ms.peakDipSheet.sweepOffsetHint}
              min={SWEEP_OFFSET_MIN_DB}
              max={SWEEP_OFFSET_MAX_DB}
              step={1}
              value={state.sweepOffsetDb}
              onChange={(e) => setSweepOffsetDb(Number(e.target.value))}
              className="bl-range"
            />
          </div>
        </div>
      )}

      {/* Accessible Slim Master Volume (Engine-Only, Zero dB Numbers) */}
      {/* Sticky Dot-Matrix Frequency Hero Dock */}
      <section className="sticky top-0 z-10 -mx-1 px-4 py-3.5 rounded-[24px] bg-[var(--color-surface-1)]/96 bl-dot-matrix backdrop-blur-md border border-[var(--color-border-strong)] shadow-[0_12px_32px_rgba(0,0,0,0.65)] space-y-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="bl-frequency font-mono text-[clamp(32px,11vw,54px)] font-bold tracking-[-0.04em] tabular-nums text-[var(--color-paper)] leading-none">
              {Math.round(clampedFc).toLocaleString('en-US')}
            </span>
            <span className="font-mono text-[11px] tracking-[0.1em] uppercase text-[var(--color-text-muted)]">
              HZ
            </span>
          </div>
          <span className="rounded-full bg-[var(--color-canvas)]/80 border border-[var(--color-border-hairline)] px-2.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[var(--color-text-muted)] truncate">
            {localSweepBounds
              ? `LOCAL ${Math.round(minHz / 100) / 10}K–${Math.round(maxHz / 100) / 10}K`
              : fullRange
                ? '20–16K'
                : '4K–12K'}
          </span>
        </div>

        {/* Horizontal Log Scrubber with S-T-E Marker Band + Fine Nudge */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => nudgeFreq(-1)}
            aria-label={`${ms.peakDipSheet.fcLabel} −`}
            className="h-11 w-11 shrink-0 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[16px] font-semibold text-[var(--color-paper)] active:scale-95 transition flex items-center justify-center"
          >
            −
          </button>

          <div
            ref={scrubRailRef}
            role="slider"
            tabIndex={0}
            aria-label={ms.peakDipSheet.fcLabel}
            aria-valuemin={minHz}
            aria-valuemax={maxHz}
            aria-valuenow={Math.round(clampedFc)}
            aria-valuetext={formatHz(clampedFc)}
            onPointerDown={handleScrubPointerDown}
            onPointerMove={handleScrubPointerMove}
            onPointerUp={handleScrubPointerUp}
            onPointerCancel={handleScrubPointerUp}
            onKeyDown={handleScrubKeyDown}
            style={{ touchAction: 'none' }}
            className="relative flex-1 h-11 flex items-center cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-signal)] rounded-xl"
          >
            <svg aria-hidden="true" viewBox="0 0 240 42" preserveAspectRatio="none"
              className="absolute w-full h-11 pointer-events-none">
              <path d="M0 21 q15 -24 30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0"
                fill="none" stroke="currentColor" strokeWidth="3" strokeDasharray="0.1 5" strokeLinecap="round" />
            </svg>
            <div className="relative w-full mt-10 h-[3px] rounded-full bg-[var(--color-surface-3)]">
              {markerStartHz !== null && markerEndHz !== null && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 bottom-0 rounded-full bg-[var(--color-signal)]/45"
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
                className="absolute left-0 top-0 bottom-0 rounded-full bg-[var(--color-paper)]/75"
                style={{ width: `${scrubPct}%` }}
              />
              {markerTopHz !== null && (
                <span
                  aria-hidden="true"
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3.5 w-[2px] rounded-full bg-[var(--color-signal)]"
                  style={{ left: `${freqToLogNorm(markerTopHz, minHz, maxHz) * 100}%` }}
                />
              )}
            </div>
            <span
              aria-hidden="true"
              className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-10 w-[3px] rounded-full bg-[var(--color-signal)] pointer-events-none"
              style={{ left: `${scrubPct}%` }}
            />
          </div>

          <button
            type="button"
            onClick={() => nudgeFreq(1)}
            aria-label={`${ms.peakDipSheet.fcLabel} +`}
            className="h-11 w-11 shrink-0 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[16px] font-semibold text-[var(--color-paper)] active:scale-95 transition flex items-center justify-center"
          >
            +
          </button>
        </div>

        <SlimVolumeBar value={state.masterVolumeNorm} onChange={setMasterVolumeNorm} />

        {/* Play Tone · Auto-Sweep · Banding Jiran A·B·C */}
        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            aria-pressed={sweepState.isPlaying}
            onClick={handleTogglePlayTone}
            className={`min-h-[44px] px-2 rounded-full text-[11.5px] font-semibold transition active:scale-[0.97] ${
              sweepState.isPlaying
                ? 'bg-[var(--color-signal)] text-white'
                : 'bg-[var(--color-paper)] text-[var(--color-canvas)]'
            }`}
          >
            {sweepState.isPlaying ? ms.peakDipSheet.stopTone : ms.peakDipSheet.playTone}
          </button>

          <button
            type="button"
            aria-pressed={autoSweeping}
            onClick={handleToggleAutoSweep}
            className={`min-h-[44px] px-2 rounded-full text-[11.5px] font-medium border transition active:scale-[0.97] ${
              autoSweeping
                ? 'bg-[var(--color-signal)]/14 border-[var(--color-signal)] text-[var(--color-signal)] font-semibold'
                : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)]'
            }`}
          >
            {autoSweeping ? ms.peakDipSheet.autoSweepStop : ms.peakDipSheet.autoSweepStart}
          </button>

          <button
            type="button"
            aria-pressed={sweepState.neighborActive}
            onClick={handleToggleNeighbor}
            className={`min-h-[44px] px-2 rounded-full text-[11.5px] font-medium border transition active:scale-[0.97] ${
              sweepState.neighborActive
                ? 'bg-[var(--color-paper)]/14 border-[var(--color-paper)] text-[var(--color-paper)] font-semibold'
                : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)]'
            }`}
          >
            {sweepState.neighborActive
              ? ms.peakDipSheet.neighborStop
              : ms.peakDipSheet.neighborToggle}
          </button>
        </div>

        {/* Compact Range + Live A · B · C Readout Row */}
        <div className="flex items-center justify-between gap-2 font-mono text-[9.5px] tabular-nums text-[var(--color-text-muted)]">
          <span>{formatHz(minHz)}</span>
          <div className="flex items-center gap-1">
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
                <span
                  key={step.id}
                  className={`rounded-md px-1.5 py-0.5 transition ${
                    isLit
                      ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                      : 'text-[var(--color-text-muted)]'
                  }`}
                >
                  {step.id} {Math.round(step.hz)}
                </span>
              );
            })}
            {localSweepBounds && (
              <button
                type="button"
                onClick={() => setLocalSweepBounds(null)}
                className="ml-1 rounded-md px-1.5 py-0.5 bg-[var(--color-signal)]/16 text-[var(--color-signal)] font-semibold"
              >
                ✕
              </button>
            )}
          </div>
          <span>{formatHz(maxHz)}</span>
        </div>

        {inPinnaZone && (
          <p className="text-[11px] leading-snug text-[var(--color-caution)]">
            {ms.peakDipSheet.pinnaCaution}
          </p>
        )}
      </section>

      {/* 2-Mode Smartphone Workspace Switch: 1. Cari & Tanda vs 2. Laras Halus */}
      <div className="grid grid-cols-2 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
        <button
          type="button"
          aria-pressed={workspaceMode === 'scan'}
          onClick={() => setWorkspaceMode('scan')}
          className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
            workspaceMode === 'scan'
              ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
              : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
          }`}
        >
          {ms.peakDipSheet.workspaceScanTab}
        </button>
        <button
          type="button"
          aria-pressed={workspaceMode === 'refine'}
          onClick={() => {
            setWorkspaceMode('refine');
            if (!expandedFilterId && state.layerB.length > 0) {
              setExpandedFilterId(state.layerB[0]!.id);
            }
          }}
          className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
            workspaceMode === 'refine'
              ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
              : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
          }`}
        >
          {ms.peakDipSheet.workspaceRefineTab(state.layerB.length)}
        </button>
      </div>

      {/* PANEL 1: CARI & TANDA */}
      {workspaceMode === 'scan' && (
        <section className="rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="bl-mono-label">START · TOP · END</span>
            {anyMarkerSet && (
              <button
                type="button"
                onClick={resetMarkers}
                className="shrink-0 font-mono text-[10.5px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-paper)]"
              >
                {ms.peakDipSheet.steResetButton}
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {anyMarkerSet && (
              <button type="button" className="min-h-11 px-3 text-sm" onClick={() => {
                if (markerEndHz !== null) setMarkerEndHz(null);
                else if (markerTopHz !== null) setMarkerTopHz(null);
                else setMarkerStartHz(null);
              }}>↶ {ms.laras.undoMarker}</button>
            )}
            {step && (
              <button type="button" onClick={markNext} disabled={needsAdvance || sweepState.neighborActive}
                className="min-h-11 flex-1 rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold text-sm disabled:opacity-50">
                {step === 'start' ? '01' : step === 'top' ? '02' : '03'} · {ms.laras.markSteps[step]}
              </button>
            )}
          </div>
          <p className="text-[11.5px] leading-snug text-[var(--color-text-muted)]">
            {needsAdvance ? ms.laras.moveRight : ms.peakDipSheet.steGuidance}
          </p>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setMarkerStartHz(Math.round(clampedFc))}
              className={`rounded-[14px] px-2 py-2.5 border text-center transition active:scale-[0.98] ${
                markerStartHz !== null
                  ? 'bg-[var(--color-surface-2)] border-[var(--color-border-strong)] text-[var(--color-paper)]'
                  : 'bg-[var(--color-surface-2)]/60 border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
              }`}
            >
              <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em]">
                {ms.peakDipSheet.steStartButton}
              </span>
              <span className="block font-mono text-[12.5px] font-semibold tabular-nums mt-0.5">
                {markerStartHz !== null ? Math.round(markerStartHz) : '—'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMarkerTopHz(Math.round(clampedFc))}
              className={`rounded-[14px] px-2 py-2.5 border text-center transition active:scale-[0.98] ${
                markerTopHz !== null
                  ? 'bg-[var(--color-surface-2)] border-[var(--color-signal)]/65 text-[var(--color-paper)]'
                  : 'bg-[var(--color-surface-2)]/60 border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
              }`}
            >
              <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em]">
                {ms.peakDipSheet.steTopButton}
              </span>
              <span className="block font-mono text-[12.5px] font-semibold tabular-nums mt-0.5">
                {markerTopHz !== null ? Math.round(markerTopHz) : '—'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setMarkerEndHz(Math.round(clampedFc))}
              className={`rounded-[14px] px-2 py-2.5 border text-center transition active:scale-[0.98] ${
                markerEndHz !== null
                  ? 'bg-[var(--color-surface-2)] border-[var(--color-border-strong)] text-[var(--color-paper)]'
                  : 'bg-[var(--color-surface-2)]/60 border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
              }`}
            >
              <span className="block font-mono text-[9.5px] uppercase tracking-[0.08em]">
                {ms.peakDipSheet.steEndButton}
              </span>
              <span className="block font-mono text-[12.5px] font-semibold tabular-nums mt-0.5">
                {markerEndHz !== null ? Math.round(markerEndHz) : '—'}
              </span>
            </button>
          </div>

          {steErrorMessage && (
            <p className="text-[11px] leading-snug text-[var(--color-caution)]">
              {steErrorMessage}
            </p>
          )}

          {stePeakEval && stePeakEval.ok && steDipEval && steDipEval.ok && (
            <div className="rounded-xl bg-[var(--color-canvas)]/70 border border-[var(--color-border-hairline)] px-3 py-2 flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums">
              <span className="text-[var(--color-text-muted)]">
                {ms.peakDipSheet.steWidthLabel}: {formatHz(stePeakEval.fLow)}–{formatHz(stePeakEval.fHigh)}
              </span>
              <span className="font-semibold text-[var(--color-paper)]">
                {ms.peakDipSheet.steEstimatedQLabel}: {stePeakEval.estimatedQ.toFixed(1)}
                {stePeakEval.wasQClamped ? ` ${ms.peakDipSheet.steClampedNote}` : ''}
              </span>
            </div>
          )}

          {/* Peak-First, Dip-Optional Action Row */}
          <div className="grid grid-cols-[1.35fr_1fr] gap-2 pt-0.5">
            <button
              type="button"
              disabled={atHardCap || Boolean(steErrorMessage)}
              onClick={() => handleCreateFilter('peak')}
              className="min-h-[46px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[13.5px] font-semibold disabled:opacity-35 active:scale-[0.98] transition"
            >
              {ms.peakDipSheet.cutPeakButton}
            </button>
            <button
              type="button"
              disabled={atHardCap || Boolean(steErrorMessage)}
              onClick={() => handleCreateFilter('dip')}
              className="min-h-[46px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] disabled:opacity-35 active:scale-[0.98] transition"
            >
              {ms.peakDipSheet.fillDipButton}
            </button>
          </div>

          <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
            {ms.peakDipSheet.peakFirstHint}
          </p>

          {pendingOverlap && (
            <div className="rounded-2xl bg-[var(--color-canvas)]/80 border border-[var(--color-caution)]/40 p-3.5 space-y-2.5">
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
                  className="h-6 w-6 shrink-0 rounded-full text-[var(--color-text-muted)] hover:text-[var(--color-paper)] flex items-center justify-center text-xs"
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
                        setWorkspaceMode('refine');
                        setSweepFrequency(dom.fc);
                        setRefinementHeadroomLock(true);
                      }
                      setPendingOverlap(null);
                    }}
                    className="min-h-[38px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[12px] font-semibold active:scale-[0.98] transition"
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
                  className="min-h-[38px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[var(--color-text-primary)] text-[12px] font-semibold active:scale-[0.98] transition"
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
            <div className="rounded-2xl bg-[var(--color-caution)]/10 border border-[var(--color-caution)]/25 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)]">
              {dipDoubleBoostHint}
            </div>
          )}

          {countNotice.level !== 'none' && countNotice.message && (
            <div
              className={`rounded-2xl border px-3 py-2 text-[11px] leading-snug ${
                countNotice.level === 'full'
                  ? 'bg-[var(--color-caution)]/15 border-[var(--color-caution)]/35 text-[var(--color-caution)]'
                  : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
              }`}
            >
              {countNotice.message}
            </div>
          )}
        </section>
      )}

      {/* PANEL 2: LARAS HALUS */}
      {workspaceMode === 'refine' && (
        <section className="rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-3">
          {state.layerB.length === 0 ? (
            <p className="py-3 text-[12px] text-[var(--color-text-muted)] text-center">
              {ms.peakDipSheet.noFiltersEmpty}
            </p>
          ) : (
            <>
              {/* Horizontal Filter Selector Pills */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {state.layerB.map((filter) => {
                  const isSelected = (expandedFilter?.id ?? state.layerB[0]?.id) === filter.id;
                  const isPeak = filter.kind === 'peak';
                  const filterStale = isLayerBFilterStale(
                    filter,
                    state.layerA,
                    state.tunedAtLayerA ?? undefined,
                    1.0,
                    { layer0Filters, sampleRate: activeSampleRate },
                  );
                  return (
                    <button
                      key={filter.id}
                      type="button"
                      onClick={() => {
                        setExpandedFilterId(filter.id);
                        setSweepFrequency(filter.fc);
                      }}
                      className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full font-mono text-[10.5px] border transition tabular-nums ${
                        isSelected
                          ? 'bg-[var(--color-paper)] border-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                          : filterStale
                            ? 'bg-[var(--color-surface-2)] border-[var(--color-caution)]/45 text-[var(--color-caution)]'
                            : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          !filter.enabled
                            ? 'bg-current opacity-30'
                            : isPeak
                              ? 'bg-[var(--color-signal)]'
                              : isSelected
                                ? 'bg-[var(--color-canvas)]'
                                : 'bg-[var(--color-paper)]'
                        }`}
                      />
                      <span>
                        {isPeak ? ms.peakDipSheet.peakTag : ms.peakDipSheet.dipTag}{' '}
                        {Math.round(filter.fc)} ·{' '}
                        {filter.gain > 0 ? `+${filter.gain.toFixed(1)}` : filter.gain.toFixed(1)} dB
                      </span>
                      {filter.reSeatVerified && (
                        <span
                          className={`text-[9.5px] font-bold ${
                            isSelected ? 'text-[var(--color-canvas)]' : 'text-[var(--color-verified)]'
                          }`}
                          title={ms.peakDipSheet.reSeatVerifiedBadge}
                        >
                          ✓
                        </span>
                      )}
                      {filterStale && (
                        <span className="text-[9px] text-[var(--color-caution)]">●</span>
                      )}
                    </button>
                  );
                })}
              </div>

              {(() => {
                const activeFilter = expandedFilter ?? state.layerB[0]!;
                const effective = effectiveLayerB.find(f => f.id === activeFilter.id);
                const audit = effective && peakAudit(effective, effectiveLayerB, state.engineStatus.sampleRate);
                const bounds = LAYER_B_BOUNDS[activeFilter.kind];
                const needsFullFcRange =
                  fullRange ||
                  activeFilter.fc < SWEEP_DEFAULT_MIN_FC ||
                  activeFilter.fc > SWEEP_DEFAULT_MAX_FC;
                const fcSliderMin = needsFullFcRange ? SWEEP_MIN_FC : SWEEP_DEFAULT_MIN_FC;
                const fcSliderMax = needsFullFcRange ? SWEEP_MAX_FC : SWEEP_DEFAULT_MAX_FC;

                return (
                  <div className="space-y-3">
                    {/* Local Sweep + Filter ON/OFF + Delete */}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          handleStartLocalSweep(
                            activeFilter.fc,
                            stePeakEval?.ok ? stePeakEval.fLow : undefined,
                            stePeakEval?.ok ? stePeakEval.fHigh : undefined,
                          )
                        }
                        className={`flex-1 min-h-[38px] rounded-full text-[12px] font-semibold border transition ${
                          localSweepBounds
                            ? 'bg-[var(--color-paper)] border-[var(--color-paper)] text-[var(--color-canvas)]'
                            : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)]'
                        }`}
                      >
                        {ms.peakDipSheet.localSweepButton}
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleLayerBFilter(activeFilter.id)}
                        className={`flex-1 min-h-[38px] rounded-full text-[12px] font-semibold border transition ${
                          activeFilter.enabled
                            ? 'bg-[var(--color-verified)]/14 border-[var(--color-verified)]/35 text-[var(--color-verified)]'
                            : 'bg-[var(--color-caution)]/14 border-[var(--color-caution)]/35 text-[var(--color-caution)]'
                        }`}
                      >
                        {activeFilter.enabled
                          ? ms.peakDipSheet.filterOnButton
                          : ms.peakDipSheet.filterOffButton}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const remaining = state.layerB.filter((f) => f.id !== activeFilter.id);
                          setLocalSweepBounds(null);
                          setExpandedFilterId(remaining[0]?.id ?? null);
                          if (remaining.length === 0) {
                            setWorkspaceMode('scan');
                          }
                          deleteLayerBFilter(activeFilter.id);
                        }}
                        aria-label={ms.peakDipSheet.deleteFilterAria}
                        className="h-11 w-11 shrink-0 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[var(--color-text-muted)] hover:text-[var(--color-signal)] flex items-center justify-center text-xs"
                      >
                        ✕
                      </button>
                    </div>

                    {/* Real-Time Gain / Q / Fc Sliders */}
                    <div className="rounded-2xl bg-[var(--color-canvas)]/70 border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
                      <div className="space-y-0.5">
                        <div className="flex justify-between font-mono text-[11px] tabular-nums">
                          <span className="text-[var(--color-text-muted)]">
                            {ms.peakDipSheet.gainLabel}
                          </span>
                          <span className="font-semibold text-[var(--color-paper)]">
                            {activeFilter.gain > 0
                              ? `+${activeFilter.gain.toFixed(2)}`
                              : activeFilter.gain.toFixed(2)}{' '}
                            dB
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label={ms.peakDipSheet.gainLabel}
                          min={bounds.minGain}
                          max={bounds.maxGain}
                          step={0.25}
                          value={activeFilter.gain}
                          onChange={(e) =>
                            updateLayerBFilter(activeFilter.id, { gain: Number(e.target.value) })
                          }
                          className="bl-range"
                        />
                      </div>

                      <div className="space-y-0.5">
                        <div className="flex justify-between font-mono text-[11px] tabular-nums">
                          <span className="text-[var(--color-text-muted)]">
                            {ms.peakDipSheet.qLabel}
                          </span>
                          <span className="font-semibold text-[var(--color-paper)]">
                            {activeFilter.q.toFixed(1)}
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label={ms.peakDipSheet.qLabel}
                          min={bounds.minQ}
                          max={bounds.maxQ}
                          step={0.1}
                          value={activeFilter.q}
                          onChange={(e) =>
                            updateLayerBFilter(activeFilter.id, { q: Number(e.target.value) })
                          }
                          className="bl-range"
                        />
                      </div>

                      <div className="space-y-0.5">
                        <div className="flex justify-between font-mono text-[11px] tabular-nums">
                          <span className="text-[var(--color-text-muted)]">
                            {ms.peakDipSheet.fcLabel}
                          </span>
                          <span className="font-semibold text-[var(--color-paper)]">
                            {formatHz(activeFilter.fc)}
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label={ms.peakDipSheet.fcLabel}
                          min={fcSliderMin}
                          max={fcSliderMax}
                          step={10}
                          value={Math.round(activeFilter.fc)}
                          onChange={(e) => {
                            const nextFc = Number(e.target.value);
                            updateLayerBFilter(activeFilter.id, { fc: nextFc });
                            if (!localSweepBounds) {
                              setSweepFrequency(nextFc);
                            }
                          }}
                          className="bl-range"
                        />
                      </div>
                    </div>

                    {audit && <p className="text-xs text-[var(--color-text-muted)] tabular-nums">
                      {locale === "en" ? "Predicted at Fc" : "Ramalan pada Fc"} · {audit.center.toFixed(2)} dB
                      {" · Σ Peak & Dip "}{audit.total.toFixed(2)} dB<br/>
                      {locale === "en" ? "Half gain" : "Separuh gain"} · {Math.round(audit.low)}–{Math.round(audit.high)} Hz
                    </p>}
                    {activeFilter.kind === 'dip' &&
                      isCancellationDipZone(activeFilter.fc, activeFilter.q, activeFilter.gain) && (
                        <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[11px] leading-snug text-[var(--color-caution)]">
                          {ms.peakDipSheet.cancellationDipNotice}
                        </div>
                      )}

                    {/* Optional 1-Tap Re-Seat Verification for Ear-Canal Resonance (especially 6–14 kHz) */}
                    <div className="flex items-center justify-between gap-2.5 rounded-2xl bg-[var(--color-surface-2)]/70 border border-[var(--color-border-hairline)] px-3 py-2">
                      <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
                        {activeFilter.fc >= 6000 && !activeFilter.reSeatVerified
                          ? ms.peakDipSheet.reSeatHint
                          : ms.peakDipSheet.refineLockNote}
                      </p>
                      <button
                        type="button"
                        aria-pressed={Boolean(activeFilter.reSeatVerified)}
                        onClick={() =>
                          updateLayerBFilter(activeFilter.id, {
                            reSeatVerified: !activeFilter.reSeatVerified,
                          })
                        }
                        className={`shrink-0 rounded-full px-3 py-1.5 font-mono text-[10.5px] font-semibold border transition active:scale-95 ${
                          activeFilter.reSeatVerified
                            ? 'bg-[var(--color-verified)]/16 border-[var(--color-verified)]/40 text-[var(--color-verified)]'
                            : 'bg-[var(--color-surface-1)] border-[var(--color-border-strong)] text-[var(--color-text-primary)]'
                        }`}
                      >
                        {activeFilter.reSeatVerified
                          ? ms.peakDipSheet.reSeatVerifiedBadge
                          : ms.peakDipSheet.reSeatButton}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleConfirmFilter(activeFilter)}
                      className="w-full min-h-[46px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[13.5px] font-semibold active:scale-[0.98] transition"
                    >
                      {ms.peakDipSheet.confirmFilterButton}
                    </button>
                  </div>
                );
              })()}
            </>
          )}
        </section>
      )}

      {showLargePeakAirHint && (
        <div className="rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 flex items-center justify-between gap-2 text-[11px] leading-snug text-[var(--color-text-muted)]">
          <span>{ms.peakDipSheet.largePeakCutAirHint}</span>
          <button
            type="button"
            onClick={() => setShowLargePeakAirHint(false)}
            aria-label={ms.peakDipSheet.dismissHintAria}
            className="h-6 w-6 shrink-0 rounded-full text-[var(--color-text-muted)] hover:text-[var(--color-paper)] flex items-center justify-center text-[11px]"
          >
            ✕
          </button>
        </div>
      )}

      {/* Layer B-Only Music Verification (Sebelum vs Selepas + 0–100% Strength) */}
      <section className="rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-3">
        <h2 className="bl-mono-label">{ms.peakDipSheet.musicCheckHeading}</h2>
        {state.layerB.length > 0 && (
          <div className="space-y-1">
            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
              <span className="text-[var(--color-text-muted)]">
                {ms.peakDipSheet.strengthLabel}
              </span>
              <span className="font-semibold text-[var(--color-paper)]">
                {state.layerBStrengthPct}%
              </span>
            </div>
            <input
              type="range"
              aria-label={ms.peakDipSheet.strengthLabel}
              min={0}
              max={100}
              step={5}
              value={state.layerBStrengthPct}
              onChange={(e) => setLayerBStrengthPct(Number(e.target.value))}
              className="bl-range"
            />
          </div>
        )}
        {state.track ? (
          <div className="grid grid-cols-2 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
            <button
              type="button"
              onClick={() => void handleMusicCheck(true)}
              className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
                state.layerBBypassed && !sweepState.isPlaying
                  ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                  : 'text-[var(--color-text-muted)] font-medium'
              }`}
            >
              {ms.peakDipSheet.beforeAfterBefore}
            </button>
            <button
              type="button"
              onClick={() => void handleMusicCheck(false)}
              className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
                !state.layerBBypassed && !sweepState.isPlaying
                  ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                  : 'text-[var(--color-text-muted)] font-medium'
              }`}
            >
              {ms.peakDipSheet.beforeAfterAfter}
            </button>
          </div>
        ) : (
          <p className="text-[11.5px] text-[var(--color-text-muted)]">
            {ms.peakDipSheet.musicCheckNoTrack}
          </p>
        )}
      </section>

      {/* Compact Live Personal PEQ Card */}
      <PersonalPEQCard
        iemId={state.activeIem.id ?? 'active'}
        iemName={state.activeIem.name.trim() || 'IEM Aktif'}
        jointControl={jointControl}
        isActiveIem={true}
        layer0Filters={layer0Filters}
        layerA={state.layerA}
        layerBFilters={effectiveLayerB}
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
