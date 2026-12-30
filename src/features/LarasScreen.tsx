import {
  useCallback,
  useMemo,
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

// Precomputed 54-column Nothing OS dot-matrix waveform heights (purely visual scrubber envelope)
const WAVE_COLS = 54;
const WAVE_HEIGHTS = Array.from({ length: WAVE_COLS }, (_, i) =>
  Math.max(1, Math.round(1.4 + 2.8 * Math.sin(i * 0.27) ** 2 + 1.5 * Math.abs(Math.cos(i * 0.63)))),
);

function formatTimeSec(sec: number): string {
  const clamped = Math.max(0, Math.floor(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Main "Laras" tuning screen (Quiet Precision × Blind-by-Default).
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
  const progressRatio = duration > 0 ? Math.max(0, Math.min(1, state.currentTimeSec / duration)) : 0;
  const progressPct = progressRatio * 100;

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

  // Smart Loop highlight window on the dot-matrix waveform when Bass / Vocal / Treble is active
  const activeWin =
    state.activeLoopPreset !== 'full' && state.loopWindows && duration > 0
      ? state.loopWindows[state.activeLoopPreset]
      : null;
  const loopStartCol = activeWin
    ? Math.max(0, Math.floor((activeWin.startSec / duration) * WAVE_COLS))
    : 0;
  const loopEndCol = activeWin
    ? Math.min(WAVE_COLS - 1, Math.ceil((activeWin.endSec / duration) * WAVE_COLS))
    : WAVE_COLS - 1;
  const playCol = state.track ? Math.min(WAVE_COLS - 1, Math.floor(progressRatio * WAVE_COLS)) : -1;

  const waveformDots = useMemo(() => {
    const items: Array<{ cx: number; cy: number; r: number; fill: string }> = [];
    for (let x = 0; x < WAVE_COLS; x++) {
      const h = WAVE_HEIGHTS[x]!;
      const inLoop = x >= loopStartCol && x <= loopEndCol;
      const isHead = x === playCol;
      const isPast = playCol >= 0 && x < playCol;
      const fill = isHead
        ? '#FF4D3D'
        : isPast && inLoop
          ? '#F5F3EC'
          : inLoop
            ? 'rgba(245,243,236,0.34)'
            : 'rgba(245,243,236,0.11)';
      const r = isHead ? 2.1 : 1.5;
      for (let y = -h; y <= h; y++) {
        items.push({
          cx: x * 6 + 4,
          cy: 22 + y * 3.8,
          r,
          fill,
        });
      }
    }
    return items;
  }, [loopStartCol, loopEndCol, playCol]);

  const loopPills: Array<{ id: LoopPreset; label: string }> = LOOP_PRESET_ORDER.map((id) => ({
    id,
    label: t.laras.loopPresets[id],
  }));

  const engineModeLabel = state.engineStatus.usingWorklet ? 'WORKLET' : 'BIQUAD';
  const srKhz = Math.round(state.engineStatus.sampleRate / 1000);

  return (
    <div className="flex-1 min-h-0 flex flex-col justify-between px-4 pb-2.5 gap-2.5">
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

      {/* TOP PLAYER CAPSULE (Nothing OS Dot-Matrix Waveform + Play FAB + Slim Volume + Smart Loop) */}
      <section className="shrink-0 rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] flex flex-col gap-1.5">
        {/* Track Identity & Circular Play/Pause FAB */}
        <div className="flex items-center gap-3">
          <button
            type="button"
            title={state.track ? t.laras.changeTrack : t.laras.loadTrack}
            onClick={() => fileInputRef.current?.click()}
            className="min-w-0 flex-1 text-left py-0.5 rounded-xl hover:opacity-90 active:scale-[0.99] transition"
          >
            <span className="block text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)] truncate">
              {state.track ? state.track.name : t.laras.noTrackTitle}
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] tracking-[0.09em] uppercase text-[var(--color-text-muted)] truncate max-w-full">
              <span
                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                  state.isPlaying
                    ? 'bg-[var(--color-signal)]'
                    : state.track
                      ? 'bg-[var(--color-verified)]'
                      : 'bg-[var(--color-text-dim)]'
                }`}
                aria-hidden="true"
              />
              {state.track ? (
                <>
                  <span className="shrink-0">
                    {srKhz} KHZ <span className="sr-only">· {engineModeLabel}</span>
                  </span>
                  {state.nativeAudioRoute && (
                    <span
                      className={`rounded-full px-1.5 py-[1px] text-[9px] font-semibold tracking-[0.06em] border min-w-0 truncate max-w-[50%] ${
                        state.nativeAudioRoute.isSpeaker || state.nativeAudioRoute.isBluetooth
                          ? 'bg-[var(--color-caution)]/14 border-[var(--color-caution)]/35 text-[var(--color-caution)]'
                          : 'bg-[var(--color-verified)]/14 border-[var(--color-verified)]/30 text-[var(--color-verified)]'
                      }`}
                    >
                      {state.nativeAudioRoute.label}
                    </span>
                  )}
                  <span className="sr-only">{t.laras.changeTrack}</span>
                  <svg aria-hidden="true" className="shrink-0" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                    <path d="M3 19V5h7l2 3h9v11z" />
                  </svg>
                </>
              ) : (
                <>
                  {state.nativeAudioRoute && (
                    <span
                      className={`rounded-full px-1.5 py-[1px] text-[9px] font-semibold tracking-[0.06em] border min-w-0 truncate max-w-[50%] ${
                        state.nativeAudioRoute.isSpeaker || state.nativeAudioRoute.isBluetooth
                          ? 'bg-[var(--color-caution)]/14 border-[var(--color-caution)]/35 text-[var(--color-caution)]'
                          : 'bg-[var(--color-verified)]/14 border-[var(--color-verified)]/30 text-[var(--color-verified)]'
                      }`}
                    >
                      {state.nativeAudioRoute.label}
                    </span>
                  )}
                  <span className="truncate">
                    {t.laras.loadTrack} · {t.laras.noTrackHint}
                  </span>
                </>
              )}
            </span>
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
              state.isPlaying
                ? 'bg-[var(--color-signal)] text-white shadow-[0_4px_16px_rgba(255,77,61,0.38)]'
                : state.track
                  ? 'bg-[var(--color-paper)] text-[var(--color-canvas)]'
                  : 'bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
            }`}
          >
            {state.isPlaying ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <rect x="6.5" y="5" width="3.8" height="14" rx="1.2" fill="currentColor" />
                <rect x="13.7" y="5" width="3.8" height="14" rx="1.2" fill="currentColor" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M7.5 4.8L18.5 12L7.5 19.2V4.8Z" fill="currentColor" />
              </svg>
            )}
          </button>
        </div>

        {/* Dot-Matrix Interactive Waveform Scrubber */}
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
          className={`pt-1 outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-signal)] rounded-lg ${
            state.track ? 'cursor-pointer' : 'opacity-45'
          }`}
        >
          <svg
            width="100%"
            height="40"
            viewBox={`0 0 ${WAVE_COLS * 6 + 2} 44`}
            preserveAspectRatio="none"
            aria-hidden="true"
            className="block w-full h-[40px]"
          >
            {waveformDots.map((d, idx) => (
              <circle key={idx} cx={d.cx} cy={d.cy} r={d.r} fill={d.fill} />
            ))}
          </svg>
        </div>

        {/* Track Timestamps (tabular monospace) */}
        <div className="flex items-center justify-between -mt-0.5">
          <span className="font-mono text-[10px] tracking-[0.06em] tabular-nums text-[var(--color-text-muted)]">
            {formatTimeSec(state.currentTimeSec)}
          </span>
          <span className="font-mono text-[10px] tracking-[0.06em] tabular-nums text-[var(--color-text-muted)]">
            {formatTimeSec(duration)}
          </span>
        </div>

        {/* Visually Subordinate Slim Master Volume Bar (Zero dB Readouts) */}
        <SlimVolumeBar value={state.masterVolumeNorm} onChange={setMasterVolumeNorm} />

        {/* Live Local FFT Smart Loop Segmented Control + Optional 4s Shift Controls */}
        <div className="flex items-center gap-1 pt-0.5">
          {activeWin && (
            <button
              type="button"
              onClick={() => shiftActiveLoopWindow(-LOOP_SHIFT_STEP_SEC)}
              aria-label={t.laras.smartLoopShiftBackAria}
              className="h-9 w-8 shrink-0 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] active:scale-95 transition flex items-center justify-center"
            >
              ‹
            </button>
          )}
          <div className="flex-1 grid grid-cols-4 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
            {loopPills.map((pill) => {
              const isActive = state.activeLoopPreset === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => selectLoopPreset(pill.id)}
                  className={`min-h-[34px] rounded-[11px] text-[11.5px] transition ${
                    isActive
                      ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                      : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>
          {activeWin && (
            <button
              type="button"
              onClick={() => shiftActiveLoopWindow(LOOP_SHIFT_STEP_SEC)}
              aria-label={t.laras.smartLoopShiftForwardAria}
              className="h-9 w-8 shrink-0 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] active:scale-95 transition flex items-center justify-center"
            >
              ›
            </button>
          )}
        </div>
      </section>

      {/* TACTILE 3-SLIDER PRECISION STUDIO CARD (Bass · Vocal · Treble — ZERO NUMBERS) */}
      <section className="flex-1 min-h-0 flex flex-col justify-between gap-2.5">
        <div className="flex-1 rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-4 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] flex flex-col justify-evenly divide-y divide-[var(--color-border-hairline)]">
          {LAYER_A_SLIDER_ORDER.map((axis) => (
            <div key={axis} className="py-1.5 first:pt-1 last:pb-1">
              <ThumbSlider
                label={t.laras.sliders[axis].label}
                lowLabel={t.laras.sliders[axis].low}
                highLabel={t.laras.sliders[axis].high}
                neutralLabel={t.laras.sliderNeutral}
                value={state.layerA[axis]}
                min={LAYER_A_BOUNDS[axis].min}
                max={LAYER_A_BOUNDS[axis].max}
                onChange={(v) => setLayerAField(axis, v)}
              />
            </div>
          ))}
        </div>

        {/* Single-Row Thumb-Zone Bottom Actions: Peak & Dip + Sahkan Bunyi */}
        <div className="shrink-0 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveSheet('peakDip')}
            className="flex-[0.94] min-h-[48px] px-3 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] active:scale-[0.98] transition inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M2.5 12H5.5L8 5.5L12 18.5L15.5 8.5L17.5 12H21.5"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>{t.laras.checkPeakDip}</span>
            {layerBStale && (
              <span
                className="h-1.5 w-1.5 rounded-full bg-[var(--color-signal)] shrink-0"
                title={t.laras.peakDipStaleHint}
                aria-label={t.laras.peakDipStaleHint}
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveSheet('confirm')}
            className="flex-[1.06] min-h-[48px] px-4 rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14.5px] font-semibold tracking-[-0.01em] hover:opacity-95 active:scale-[0.98] transition whitespace-nowrap"
          >
            {t.laras.confirmSound}
          </button>
        </div>
      </section>
    </div>
  );
}
