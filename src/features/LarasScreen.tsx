import {
  useCallback,
  useRef,
  type ChangeEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { LAYER_A_BOUNDS } from '../dsp/index.ts';
import { useAppStore, type LoopPreset } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { SlimVolumeBar } from '../components/SlimVolumeBar.tsx';
import { ThumbSlider } from '../components/ThumbSlider.tsx';

export const LOOP_PRESET_ORDER: readonly LoopPreset[] = ['full', 'bass', 'vocal', 'treble'];

export const LAYER_A_SLIDER_ORDER = ['bass', 'vocal', 'treble'] as const;

const LOOP_SHIFT_STEP_SEC = 4;

/**
 * Main "Laras" tuning screen.
 * STRICT BLIND-BY-DEFAULT RULE:
 *   - ZERO FR graphs
 *   - ZERO dB readouts (including on the SlimVolumeBar)
 *   - ZERO Hz / Q / PEQ tables or technical Layer 0/A/B switches
 */
export function LarasScreen() {
  const {
    state,
    layerBStale,
    setLayerAField,
    setMasterVolumeNorm,
    setActiveSheet,
    selectLoopPreset,
    shiftActiveLoopWindow,
    loadAudioFile,
    togglePlayPause,
    seekTrack,
  } = useAppStore();
  const { t } = useI18n();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const seekRailRef = useRef<HTMLDivElement | null>(null);

  const handleTrackFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await loadAudioFile(file);
  };

  const seekFromClientX = useCallback(
    (clientX: number) => {
      const rail = seekRailRef.current;
      if (!rail || !state.track || state.track.durationSec <= 0) return;
      const rect = rail.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      seekTrack(ratio * state.track.durationSec);
    },
    [state.track, seekTrack],
  );

  const handleSeekPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!state.track) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekFromClientX(e.clientX);
  };

  const handleSeekPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    seekFromClientX(e.clientX);
  };

  const handleSeekPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const duration = state.track?.durationSec ?? 0;
  const progressPct = duration > 0 ? Math.min(100, (state.currentTimeSec / duration) * 100) : 0;

  const formatTimeSec = (sec: number): string => {
    const clamped = Math.max(0, Math.floor(sec));
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const handleSeekKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!state.track || duration <= 0) return;
    let nextSec: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      nextSec = Math.min(duration, state.currentTimeSec + 5);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      nextSec = Math.max(0, state.currentTimeSec - 5);
    } else if (e.key === 'PageUp') {
      nextSec = Math.min(duration, state.currentTimeSec + 15);
    } else if (e.key === 'PageDown') {
      nextSec = Math.max(0, state.currentTimeSec - 15);
    } else if (e.key === 'Home') {
      nextSec = 0;
    } else if (e.key === 'End') {
      nextSec = duration;
    }
    if (nextSec !== null) {
      e.preventDefault();
      seekTrack(nextSec);
    }
  };

  // Subtle loop-window highlight on the progress bar when Bass / Vokal / Treble Smart Loop is active
  const activeWin =
    state.activeLoopPreset !== 'full' && state.loopWindows && duration > 0
      ? state.loopWindows[state.activeLoopPreset]
      : null;
  const loopLeftPct = activeWin ? Math.max(0, Math.min(100, (activeWin.startSec / duration) * 100)) : 0;
  const loopWidthPct = activeWin
    ? Math.max(0, Math.min(100 - loopLeftPct, ((activeWin.endSec - activeWin.startSec) / duration) * 100))
    : 0;

  const loopPills: Array<{ id: LoopPreset; label: string }> = LOOP_PRESET_ORDER.map((id) => ({
    id,
    label: t.laras.loopPresets[id],
  }));

  return (
    <div className="flex-1 min-h-0 flex flex-col px-5 pb-3">
      <h1 className="sr-only">
        {t.appName} — {t.tabs.laras}
      </h1>

      {/* Hidden local audio input */}
      <input
        ref={fileInputRef}
        type="file"
        aria-label={t.laras.loadTrack}
        accept="audio/*,.flac,.wav,.mp3,.m4a,.ogg"
        onChange={handleTrackFileChange}
        className="hidden"
      />

      {/* TOP ~35% PASSIVE MONITORING ZONE */}
      <section className="shrink-0 flex flex-col justify-center gap-2.5 py-2 border-b border-[var(--color-border-hairline)]">
        {/* Compact Track Info + Play/Pause */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-w-0 flex-1 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 text-left active:scale-[0.99] transition"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-[var(--color-text-primary)] truncate">
                {state.track ? state.track.name : t.laras.noTrackTitle}
              </span>
              <span className="shrink-0 text-[11px] font-medium text-[var(--color-accent)]">
                {state.track ? t.laras.changeTrack : t.laras.loadTrack}
              </span>
            </div>
            {!state.track && (
              <p className="mt-0.5 text-[11px] text-[var(--color-text-muted)] truncate">
                {t.laras.noTrackHint}
              </p>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              if (!state.track) {
                fileInputRef.current?.click();
                return;
              }
              void togglePlayPause();
            }}
            aria-label={state.isPlaying ? t.laras.pauseAria : t.laras.playAria}
            className={`h-11 w-11 shrink-0 rounded-full flex items-center justify-center transition active:scale-95 ${
              state.track
                ? 'bg-[var(--color-text-primary)] text-[var(--color-canvas)]'
                : 'bg-[var(--color-surface-2)] text-[var(--color-text-muted)]'
            }`}
          >
            {state.isPlaying ? (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="3" y="2.5" width="3.5" height="11" rx="1" fill="currentColor" />
                <rect x="9.5" y="2.5" width="3.5" height="11" rx="1" fill="currentColor" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4.2 2.6L13.2 8L4.2 13.4V2.6Z" fill="currentColor" />
              </svg>
            )}
          </button>
        </div>

        {/* Ultra-slim Track Seek Bar (2.5px) with Subtle Smart Loop Highlight */}
        <div
          ref={seekRailRef}
          role="slider"
          tabIndex={state.track ? 0 : -1}
          aria-label={t.laras.seekAria}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progressPct)}
          aria-valuetext={
            duration > 0
              ? `${formatTimeSec(state.currentTimeSec)} / ${formatTimeSec(duration)}`
              : '0:00 / 0:00'
          }
          onPointerDown={handleSeekPointerDown}
          onPointerMove={handleSeekPointerMove}
          onPointerUp={handleSeekPointerUp}
          onPointerCancel={handleSeekPointerUp}
          onKeyDown={handleSeekKeyDown}
          style={{ touchAction: 'none' }}
          className={`h-7 flex items-center outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] rounded-md ${state.track ? 'cursor-pointer' : 'opacity-40'}`}
        >
          <div className="relative w-full h-[2.5px] rounded-full bg-white/[0.12] overflow-hidden">
            {activeWin && loopWidthPct > 0 && (
              <div
                aria-hidden="true"
                className="absolute top-0 bottom-0 rounded-full bg-[var(--color-accent)]/55"
                style={{ left: `${loopLeftPct}%`, width: `${loopWidthPct}%` }}
              />
            )}
            <div
              className="relative h-full rounded-full bg-[var(--color-text-primary)]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>

        {/* Visually Subordinate Slim Master Volume Bar (Zero dB Readouts) */}
        <SlimVolumeBar value={state.masterVolumeNorm} onChange={setMasterVolumeNorm} />

        {/* Live Local FFT Smart Loop Pill Row + Subtle Manual Shift Controls when sub-window active */}
        <div className="flex items-center gap-1.5 pt-0.5">
          {activeWin && (
            <button
              type="button"
              onClick={() => shiftActiveLoopWindow(-LOOP_SHIFT_STEP_SEC)}
              aria-label={t.laras.smartLoopShiftBackAria}
              className="h-8 w-8 shrink-0 rounded-full bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] active:scale-95 transition flex items-center justify-center"
            >
              ‹
            </button>
          )}
          {loopPills.map((pill) => {
            const isActive = state.activeLoopPreset === pill.id;
            const ready = state.track !== null && (!state.loopAnalyzing || pill.id === 'full');
            return (
              <button
                key={pill.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => selectLoopPreset(pill.id)}
                className={`flex-1 rounded-full py-1.5 text-[11px] font-medium transition ${
                  isActive
                    ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)] border border-[var(--color-accent)]/35'
                    : ready
                      ? 'bg-[var(--color-surface-1)] text-[var(--color-text-muted)] border border-transparent hover:text-[var(--color-text-primary)]'
                      : 'text-[var(--color-text-muted)] border border-transparent'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
          {activeWin && (
            <button
              type="button"
              onClick={() => shiftActiveLoopWindow(LOOP_SHIFT_STEP_SEC)}
              aria-label={t.laras.smartLoopShiftForwardAria}
              className="h-8 w-8 shrink-0 rounded-full bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] active:scale-95 transition flex items-center justify-center"
            >
              ›
            </button>
          )}
        </div>
      </section>

      {/* BOTTOM ~65% ACTIVE THUMB ZONE: 3 FIXED ORTHOGONAL MACRO CONTROLS (Bass -> Vocal -> Treble) */}
      <section className="flex-1 min-h-0 flex flex-col justify-between pt-3">
        <div className="flex-1 flex flex-col justify-evenly gap-1">
          {LAYER_A_SLIDER_ORDER.map((axis) => (
            <ThumbSlider
              key={axis}
              label={t.laras.sliders[axis].label}
              lowLabel={t.laras.sliders[axis].low}
              highLabel={t.laras.sliders[axis].high}
              neutralLabel={t.laras.sliderNeutral}
              value={state.layerA[axis]}
              min={LAYER_A_BOUNDS[axis].min}
              max={LAYER_A_BOUNDS[axis].max}
              onChange={(v) => setLayerAField(axis, v)}
            />
          ))}
        </div>

        {/* Thumb-Zone Bottom Actions */}
        <div className="shrink-0 pt-2 space-y-2.5">
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setActiveSheet('peakDip')}
              className="inline-flex items-center gap-1.5 py-1.5 px-3 text-[13px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
            >
              <span>{t.laras.checkPeakDip}</span>
              {layerBStale && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[var(--color-caution)]">
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-[var(--color-caution)]"
                    aria-hidden="true"
                  />
                  {t.laras.peakDipStaleHint}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setActiveSheet('confirm')}
            className="w-full h-12 rounded-2xl bg-[var(--color-accent-solid)] text-white text-[15px] font-semibold tracking-[-0.01em] active:scale-[0.99] transition shadow-[0_4px_20px_rgba(10,132,255,0.28)]"
          >
            {t.laras.confirmSound}
          </button>
        </div>
      </section>
    </div>
  );
}
