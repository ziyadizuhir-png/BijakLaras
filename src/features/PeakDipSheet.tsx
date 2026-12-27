import { useCallback, useRef, useState, type PointerEvent } from 'react';
import {
  getDoubleBoostHint,
  getLayerBCountNotice,
  LAYER_B_BOUNDS,
  MAX_LAYER_B_FILTERS,
} from '../dsp/index.ts';
import {
  computeNeighborFreq,
  SWEEP_DEFAULT_MAX_FC,
  SWEEP_DEFAULT_MIN_FC,
  SWEEP_MAX_FC,
  SWEEP_MIN_FC,
  SWEEP_OFFSET_MAX_DB,
  SWEEP_OFFSET_MIN_DB,
  type NeighborMode,
  type SweepToneMode,
} from '../audio/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { SlimVolumeBar } from '../components/SlimVolumeBar.tsx';

function logNormToFreq(norm01: number, minHz: number, maxHz: number): number {
  const clamped = Math.max(0, Math.min(1, norm01));
  return minHz * Math.pow(maxHz / minHz, clamped);
}

function freqToLogNorm(fcHz: number, minHz: number, maxHz: number): number {
  const clamped = Math.max(minHz, Math.min(maxHz, fcHz));
  return Math.log(clamped / minHz) / Math.log(maxHz / minHz);
}

function formatHz(hz: number): string {
  return `${Math.round(hz).toLocaleString('en-US')} Hz`;
}

const NUDGE_RATIO = Math.pow(2, 1 / 24); // ~1/24 octave fine nudge

/**
 * Complete Post-EQ Peak & Dip Sheet (Phase 3):
 *  - Routes Warble / 1/3 Oct / Sine + Banding Jiran strictly through audioEngine.getSweepInputNode()
 *    (so active Layer 0 + Layer A + Layer B or 10-band preview is always heard in-chain).
 *  - Asymmetric Peak (Potong) vs Dip (Isi Konservatif) validation via src/dsp/layerB.ts.
 *  - Layer B-only Sebelum vs Selepas music check, stale indicator, double-boost guidance,
 *    safe Paras Sweep offset (0..+12 dB), and live <=10-band PEQ slot summary.
 */
export function PeakDipSheet() {
  const {
    state,
    sweepState,
    layerBStale,
    consolidationResult,
    setActiveSheet,
    setMasterVolumeNorm,
    setSweepOffsetDb,
    startSweep,
    stopSweep,
    setSweepFrequency,
    setSweepToneMode,
    setSweepNeighborActive,
    setSweepNeighborMode,
    addLayerBFilter,
    updateLayerBFilter,
    toggleLayerBFilter,
    deleteLayerBFilter,
    markLayerBReviewed,
    setLayerBBypassed,
    ensureMusicPlaying,
  } = useAppStore();

  const [fullRange, setFullRange] = useState(false);
  const [showSweepOffset, setShowSweepOffset] = useState(false);
  const [expandedFilterId, setExpandedFilterId] = useState<string | null>(null);
  const [showDipCaution, setShowDipCaution] = useState(false);

  const scrubRailRef = useRef<HTMLDivElement | null>(null);

  const open = state.activeSheet === 'peakDip';
  const close = () => setActiveSheet('none');

  const minHz = fullRange ? SWEEP_MIN_FC : SWEEP_DEFAULT_MIN_FC;
  const maxHz = fullRange ? SWEEP_MAX_FC : SWEEP_DEFAULT_MAX_FC;
  const clampedFc = Math.max(minHz, Math.min(maxHz, sweepState.fcHz));

  const handleToggleFullRange = () => {
    const next = !fullRange;
    setFullRange(next);
    if (!next) {
      const bounded = Math.max(SWEEP_DEFAULT_MIN_FC, Math.min(SWEEP_DEFAULT_MAX_FC, sweepState.fcHz));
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

  const handleAddPeak = () => {
    setShowDipCaution(false);
    const created = addLayerBFilter('peak', clampedFc);
    if (created) {
      setExpandedFilterId(created.id);
    }
  };

  const handleAddDip = () => {
    setShowDipCaution(true);
    const created = addLayerBFilter('dip', clampedFc);
    if (created) {
      setExpandedFilterId(created.id);
    }
  };

  const handleMusicCheck = async (bypassLayerB: boolean) => {
    stopSweep();
    setLayerBBypassed(bypassLayerB);
    if (state.track) {
      await ensureMusicPlaying();
    }
  };

  const scrubPct = freqToLogNorm(clampedFc, minHz, maxHz) * 100;
  const inPinnaZone = fullRange && clampedFc >= 2000 && clampedFc <= 4000;
  const atHardCap = state.layerB.length >= MAX_LAYER_B_FILTERS;
  const countNotice = getLayerBCountNotice(state.layerB.length);

  const expandedFilter = state.layerB.find((f) => f.id === expandedFilterId) ?? null;
  const dipDoubleBoostHint = getDoubleBoostHint(state.layerA, {
    kind: 'dip',
    fc: expandedFilter?.kind === 'dip' ? expandedFilter.fc : clampedFc,
  });

  const neighborHz = computeNeighborFreq(clampedFc, sweepState.neighborMode);
  const toneModes: Array<{ id: SweepToneMode; label: string }> = [
    { id: 'warble', label: ms.peakDipSheet.toneModes.warble },
    { id: 'thirdOctNoise', label: ms.peakDipSheet.toneModes.thirdOctNoise },
    { id: 'sine', label: ms.peakDipSheet.toneModes.sine },
  ];
  const neighborModes: Array<{ id: NeighborMode; label: string }> = [
    { id: 'lowerHalfOct', label: ms.peakDipSheet.neighborModes.lowerHalfOct },
    { id: 'upperHalfOct', label: ms.peakDipSheet.neighborModes.upperHalfOct },
    { id: 'ref1k', label: ms.peakDipSheet.neighborModes.ref1k },
  ];

  return (
    <BottomSheet
      open={open}
      title={ms.peakDipSheet.title}
      closeAriaLabel={ms.peakDipSheet.closeAria}
      onClose={close}
    >
      {/* Top Status Pill: Post-EQ Bus Confirmation */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 rounded-full bg-[var(--color-verified)]/12 border border-[var(--color-verified)]/25 px-3 py-1 text-[11px] font-medium text-[var(--color-verified)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-verified)]" aria-hidden="true" />
          {state.preview10Band ? ms.peakDipSheet.preview10Pill : ms.peakDipSheet.postEqPill}
        </div>

        <button
          type="button"
          onClick={() => setShowSweepOffset((v) => !v)}
          className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition tabular-nums ${
            state.sweepOffsetDb > 0 || showSweepOffset
              ? 'border-[var(--color-accent)]/40 bg-[var(--color-accent)]/12 text-[var(--color-accent)]'
              : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-2)] text-[var(--color-text-muted)]'
          }`}
        >
          {ms.peakDipSheet.sweepOffsetToggle}
          {state.sweepOffsetDb > 0 ? ` +${state.sweepOffsetDb} dB` : ''}
        </button>
      </div>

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

      {/* Accessible Slim Master Volume (Engine-Only, Zero dB Numbers) + Optional Safe Sweep Offset */}
      <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 space-y-2">
        <span className="block text-[11px] font-medium text-[var(--color-text-muted)]">
          {ms.peakDipSheet.volumeCaption}
        </span>
        <SlimVolumeBar value={state.masterVolumeNorm} onChange={setMasterVolumeNorm} />

        {showSweepOffset && (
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
        )}
      </div>

      {/* Logarithmic Frequency Scrubber */}
      <section className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[26px] font-semibold tracking-[-0.02em] tabular-nums text-[var(--color-text-primary)] leading-none">
              {formatHz(clampedFc)}
            </div>
            {sweepState.isPlaying && sweepState.neighborActive && (
              <div className="mt-1 text-[11px] font-medium tabular-nums text-[var(--color-accent)]">
                {sweepState.neighborPhase === 'target'
                  ? `${ms.peakDipSheet.playingTargetTag}: ${formatHz(clampedFc)}`
                  : `${ms.peakDipSheet.playingNeighborTag}: ${formatHz(neighborHz)}`}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleToggleFullRange}
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
              fullRange
                ? 'border-[var(--color-caution)]/40 bg-[var(--color-caution)]/12 text-[var(--color-caution)]'
                : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-1)] text-[var(--color-text-muted)]'
            }`}
          >
            {fullRange ? ms.peakDipSheet.fullRangeToggle : ms.peakDipSheet.defaultRangeLabel}
          </button>
        </div>

        {/* Horizontal Log Scrubber + Fine Nudge */}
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
              <span
                aria-hidden="true"
                className="absolute left-0 top-0 bottom-0 rounded-full bg-[var(--color-accent)]"
                style={{ width: `${scrubPct}%` }}
              />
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

        {/* 3-Pill Tone Selector */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
          {toneModes.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setSweepToneMode(m.id)}
              className={`py-1.5 rounded-lg text-[12px] font-medium transition ${
                sweepState.toneMode === m.id
                  ? 'bg-[var(--color-surface-2)] text-[var(--color-text-primary)] border border-white/[0.12]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* Main Play/Stop Tone + Banding Jiran Controls */}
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
            onClick={() => setSweepNeighborActive(!sweepState.neighborActive)}
            className={`h-11 rounded-xl text-[13px] font-semibold border transition active:scale-[0.98] ${
              sweepState.neighborActive
                ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-accent)]'
                : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)]'
            }`}
          >
            {ms.peakDipSheet.neighborToggle}
          </button>
        </div>

        {/* Neighbor Reference Selector */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] tabular-nums text-[var(--color-text-muted)]">
            {ms.peakDipSheet.playingNeighborTag}: {formatHz(neighborHz)}
          </span>
          <div className="flex items-center gap-1">
            {neighborModes.map((nm) => (
              <button
                key={nm.id}
                type="button"
                onClick={() => setSweepNeighborMode(nm.id)}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition ${
                  sweepState.neighborMode === nm.id
                    ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.14]'
                    : 'text-[var(--color-text-muted)]'
                }`}
              >
                {nm.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Dual Asymmetric Action Buttons: Potong Peak & Isi Dip */}
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={atHardCap}
            onClick={handleAddPeak}
            className="h-11 rounded-xl bg-[var(--color-caution)]/15 border border-[var(--color-caution)]/35 text-[13px] font-semibold text-[var(--color-caution)] disabled:opacity-40 active:scale-[0.98] transition"
          >
            {ms.peakDipSheet.cutPeakButton}
          </button>
          <button
            type="button"
            disabled={atHardCap}
            onClick={handleAddDip}
            className="h-11 rounded-xl bg-[var(--color-accent)]/15 border border-[var(--color-accent)]/35 text-[13px] font-semibold text-[var(--color-accent)] disabled:opacity-40 active:scale-[0.98] transition"
          >
            {ms.peakDipSheet.fillDipButton}
          </button>
        </div>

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

      {/* Active Layer B Filter List (<= 10) */}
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

              return (
                <div
                  key={filter.id}
                  className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] overflow-hidden"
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
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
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
                      </div>

                      <span className="text-[12px] tabular-nums text-[var(--color-text-muted)] shrink-0">
                        {filter.gain > 0 ? `+${filter.gain.toFixed(1)}` : filter.gain.toFixed(1)} dB · Q{' '}
                        {filter.q.toFixed(1)}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => deleteLayerBFilter(filter.id)}
                      aria-label={ms.peakDipSheet.deleteFilterAria}
                      className="h-7 w-7 rounded-lg text-[var(--color-text-muted)] hover:text-[var(--color-caution)] flex items-center justify-center shrink-0"
                    >
                      ✕
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="px-3 pb-3 pt-2 border-t border-[var(--color-border-hairline)] space-y-2.5 bg-[var(--color-surface-1)]/60">
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] tabular-nums">
                          <span className="text-[var(--color-text-muted)]">
                            {ms.peakDipSheet.gainLabel}
                          </span>
                          <span className="font-medium text-[var(--color-text-primary)]">
                            {filter.gain > 0 ? `+${filter.gain.toFixed(1)}` : filter.gain.toFixed(1)} dB
                          </span>
                        </div>
                        <input
                          type="range"
                          min={bounds.minGain}
                          max={bounds.maxGain}
                          step={0.5}
                          value={filter.gain}
                          onChange={(e) =>
                            updateLayerBFilter(filter.id, { gain: Number(e.target.value) })
                          }
                          className="w-full accent-[var(--color-accent)]"
                        />
                      </div>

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
                          step={0.5}
                          value={filter.q}
                          onChange={(e) =>
                            updateLayerBFilter(filter.id, { q: Number(e.target.value) })
                          }
                          className="w-full accent-[var(--color-accent)]"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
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

      {/* Live <=10-Band Personal PEQ Slot Summary */}
      <section className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-2">
        <div className="flex items-center justify-between text-[12px]">
          <span className="text-[var(--color-text-muted)]">
            {ms.peakDipSheet.slotSummaryHeading}
          </span>
          <div className="flex items-center gap-2.5 tabular-nums">
            <span className="font-semibold text-[var(--color-text-primary)]">
              {ms.confirmSheet.bandsValue(
                consolidationResult.bandCount,
                consolidationResult.maxBands,
              )}
            </span>
            <span className="text-white/20">·</span>
            <span
              className={`font-semibold ${
                consolidationResult.headroomWarning
                  ? 'text-[var(--color-caution)]'
                  : 'text-[var(--color-text-primary)]'
              }`}
            >
              Preamp {consolidationResult.preampDb.toFixed(1)} dB
            </span>
          </div>
        </div>

        {consolidationResult.tonalSlotsExhausted && (
          <p className="text-[11px] leading-snug text-[var(--color-caution)]">
            {ms.peakDipSheet.tonalSlotsExhaustedNote}
          </p>
        )}

        {consolidationResult.headroomWarning && (
          <p className="text-[11px] leading-snug text-[var(--color-caution)]">
            {ms.confirmSheet.headroomWarning}
          </p>
        )}
      </section>
    </BottomSheet>
  );
}
