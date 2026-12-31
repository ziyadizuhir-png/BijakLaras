import {
  useState,
  useMemo,
  useRef,
  type ChangeEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { rankTracks } from '../audio/rankedLoops.ts';
import { EXPORT_HARDWARE_PRESETS, LAYER_A_BOUNDS } from '../dsp/index.ts';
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
    consolidationResult,
    setLayerAField,
    setExportConstraints,
    setMasterVolumeNorm,
    setActiveSheet,
    selectLoopPreset,
    shiftActiveLoopWindow,
    loadAudioFile,
    listeningSet,
    rankedBusy,
    scanProgress,
    selectRankedLoop,
    togglePlayPause,
    seekTrack,
  } = useAppStore();
  const { t, locale } = useI18n();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const seekRailRef = useRef<HTMLDivElement | null>(null);

  const handleTrackFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 1) await loadAudioFile(files[0]!);
    else if (files.length) await selectRankedLoop('full', 0, false, files);
  };

  const duration = state.track?.durationSec ?? 0;
  const activeWin =
    (state.activeLoopPreset !== 'full' || (listeningSet && !listeningSet.whole)) && state.loopWindows && duration > 0
      ? state.loopWindows[state.activeLoopPreset]
      : null;
  const [preview, setPreview] = useState<number | null>(null);
  const start = activeWin?.startSec ?? 0;
  const end = activeWin?.endSec ?? duration;
  const position = preview ?? state.currentTimeSec;
  const progressRatio = end > start ? Math.max(0,Math.min(1,(position-start)/(end-start))) : 0;
  const progressPct = progressRatio*100;
  const timeAt = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const fraction = Math.max(0,Math.min(1,(e.clientX-rect.left)/Math.max(1,rect.width)));
    return start + fraction*(end-start);
  };
  const handleSeekPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!state.track || !e.isPrimary || rankedBusy || e.button!==0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setPreview(timeAt(e));
  };
  const handleSeekPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) setPreview(timeAt(e));
  };
  const handleSeekPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    setPreview(null);
    if (!rankedBusy) seekTrack(timeAt(e));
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
      nextSec = start;
    } else if (e.key === 'End') {
      nextSec = end;
    }
    if (nextSec !== null) {
      e.preventDefault();
      seekTrack(nextSec);
    }
  };

  const playCol = state.track ? Math.min(WAVE_COLS - 1, Math.floor(progressRatio * WAVE_COLS)) : -1;

  const waveformDots = useMemo(() => {
    const items: Array<{ cx: number; cy: number; r: number; fill: string }> = [];
    for (let x = 0; x < WAVE_COLS; x++) {
      const h = WAVE_HEIGHTS[x]!;

      const isHead = x === playCol;
      const isPast = playCol >= 0 && x < playCol;
      const fill = isHead
        ? '#FF4D3D'
        : isPast
          ? '#121216'
          : 'rgba(15,16,20,0.48)';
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
  }, [playCol]);

  const loopPills: Array<{ id: LoopPreset; label: string }> = LOOP_PRESET_ORDER.map((id) => ({
    id,
    label: listeningSet && id === 'full' ? 'Full' : t.laras.loopPresets[id],
  }));

  const engineModeLabel = state.engineStatus.usingWorklet ? 'WORKLET' : 'BIQUAD';
  const srKhz = Math.round(state.engineStatus.sampleRate / 1000);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col justify-between px-4 pb-2.5 gap-2.5">
      <h1 className="sr-only">
        {t.appName} — {t.tabs.laras}
      </h1>

      {/* Hidden local audio input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        disabled={rankedBusy || state.loopAnalyzing}
        aria-label={t.laras.pickSet}
        accept="audio/*,.flac,.wav,.mp3,.m4a,.ogg"
        onChange={handleTrackFileChange}
        className="hidden"
      />

      {/* TOP PLAYER CAPSULE (Nothing OS Dot-Matrix Waveform + Play FAB + Slim Volume + Smart Loop) */}
      <section className="shrink-0 flex flex-col gap-1.5">
        <div className="bl-player rounded-[26px] px-4 pt-3 pb-2">
          {/* Track Identity & Circular Play/Pause FAB */}
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={rankedBusy || state.loopAnalyzing}
              title={t.laras.pickSet}
              onClick={() => fileInputRef.current?.click()}
              className="min-w-0 flex-1 text-left py-0.5 rounded-xl hover:opacity-90 active:scale-[0.99] transition"
            >
              <span aria-live="polite" className="block text-[17px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)] truncate">
                {rankedBusy && scanProgress ? `${t.laras.preparing} · ${scanProgress}` : state.track ? state.track.name : t.laras.pickSet}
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
                      {rankedBusy || state.loopAnalyzing ? t.laras.preparing : state.isPlaying ? (locale==='ms' ? 'Dimainkan' : 'Playing') : (locale==='ms' ? 'Sedia' : 'Ready')}{' · '}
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
              disabled={rankedBusy && !state.track}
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
                ? `${formatTimeSec(position)} / ${formatTimeSec(end)}`
                : '0:00 / 0:00'
            }
            onPointerDown={handleSeekPointerDown}
            onPointerMove={handleSeekPointerMove}
            onPointerUp={handleSeekPointerUp}
            onPointerCancel={() => setPreview(null)}
            onLostPointerCapture={() => setPreview(null)}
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
              {formatTimeSec(position)}
            </span>
            {activeWin && <span className="font-mono text-xs">
              ↻ {formatTimeSec(activeWin.startSec)} – {formatTimeSec(activeWin.endSec)}
            </span>}
            <span className="font-mono text-[10px] tracking-[0.06em] tabular-nums text-[var(--color-text-muted)]">
              {formatTimeSec(end)}
            </span>
          </div>

        </div>

        {listeningSet && (
          <details className="rounded-2xl bg-[var(--color-surface-1)] px-3">
            <summary className="cursor-pointer py-3 text-sm min-h-11">
              {t.laras.trackSet} · <b>{listeningSet.tracks.length}/3</b>
              <span className="float-right font-mono">{!listeningSet.whole && <>#{listeningSet.ranks[listeningSet.category]+1} · </>}{listeningSet.whole ? t.laras.wholeTrack : loopPills.find(p => p.id === listeningSet.category)?.label}</span>
            </summary>
            {listeningSet.tracks.map((track, index) => {
              const rank = rankTracks(listeningSet.tracks, listeningSet.category).indexOf(track);
              return (
                <button type="button" key={index} disabled={rankedBusy}
                  aria-pressed={track === listeningSet.current}
                  className="flex w-full items-center gap-3 min-h-11 text-left text-sm aria-pressed:text-[var(--color-signal)]"
                  onClick={() => void selectRankedLoop(listeningSet.category, rank)}>
                  <span>{track===listeningSet.current ? (state.isPlaying ? '▶' : '●') : '0'+(index+1)}</span>
                  <span className="flex-1 break-all">{track.file.name}</span>
                  <span>#{rank + 1}</span>
                </button>
              );
            })}
          </details>
        )}

        {/* Visually Subordinate Slim Master Volume Bar (Zero dB Readouts) */}
        <SlimVolumeBar value={state.masterVolumeNorm} onChange={setMasterVolumeNorm} />

        {/* Live Local FFT Smart Loop Segmented Control + Optional 4s Shift Controls */}
        <div className="flex items-center gap-1 pt-0.5 max-[360px]:flex-wrap">
          {activeWin && (
            <button
              type="button"
              disabled={rankedBusy}
              onClick={() => shiftActiveLoopWindow(-LOOP_SHIFT_STEP_SEC)}
              aria-label={t.laras.smartLoopShiftBackAria}
              className="h-11 w-11 max-[360px]:grow shrink-0 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] active:scale-95 transition flex items-center justify-center"
            >
              ‹
            </button>
          )}
          <div className="max-[360px]:order-first max-[360px]:basis-full flex-1 grid grid-cols-4 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
            {loopPills.map((pill) => {
              const isActive = !listeningSet?.whole && state.activeLoopPreset === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  aria-pressed={isActive}
                  disabled={rankedBusy}
                  onClick={() => listeningSet ? void selectRankedLoop(pill.id) : selectLoopPreset(pill.id)}
                  className={`min-h-[44px] rounded-[11px] text-[11.5px] transition ${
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
              disabled={rankedBusy}
              onClick={() => shiftActiveLoopWindow(LOOP_SHIFT_STEP_SEC)}
              aria-label={t.laras.smartLoopShiftForwardAria}
              className="h-11 w-11 max-[360px]:grow shrink-0 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] active:scale-95 transition flex items-center justify-center"
            >
              ›
            </button>
          )}
        </div>
        {listeningSet && (
          <div className="flex items-center gap-1.5" aria-busy={rankedBusy}>
            {rankTracks(listeningSet.tracks, listeningSet.category).map((song, i) => {
              const selected = song === listeningSet.current;
              return (
                <button key={i} type="button" disabled={rankedBusy} aria-pressed={selected}
                  title={song.file.name}
                  aria-label={`${t.laras.rankLabel} ${i + 1} · ${song.file.name}`}
                  onClick={() => void selectRankedLoop(listeningSet.category, i)}
                  className={`min-h-11 min-w-11 rounded-full font-mono text-sm flex-1 ${selected
                    ? 'bg-[var(--color-signal)] text-[var(--color-canvas)] font-bold'
                    : 'bg-[var(--color-surface-2)]'}`}>
                  #{i + 1}
                </button>
              );
            })}
            <button type="button" disabled={rankedBusy} aria-pressed={listeningSet.whole}
              onClick={() => void selectRankedLoop(listeningSet.category, undefined, !listeningSet.whole)}
              className="min-h-11 px-3 rounded-full text-xs border border-[var(--color-border-strong)]">
              {listeningSet.whole ? '↩ ' + t.laras.excerpt : t.laras.wholeTrack}
            </button>
          </div>
        )}
      </section>

      {/* TACTILE 3-SLIDER PRECISION STUDIO CARD (Bass · Vocal · Treble — ZERO NUMBERS) */}
      <section className="flex-1 shrink-0 min-h-fit flex flex-col justify-between gap-2.5">
        <label className="flex items-center justify-between gap-2 px-2 text-xs text-[var(--color-text-muted)]">
          <span>{t.peqCard.hardwareProfileLabel}<br />
            {state.engineStatus.activeBranch === 'preview10Band'
              ? (consolidationResult.allocationStrategy === 'joint' ? 'PEQ · Joint Fit' : 'PEQ')
              : state.engineStatus.activeBranch}</span>
          <select className="min-h-11 rounded-xl px-2 bg-[var(--color-surface-1)] text-[var(--color-paper)]"
            value={state.exportConstraints.presetId}
            onChange={e => {
              const preset = e.target.value;
              if (preset === 'standard10' || preset === 'protocolMicro8' || preset === 'tws5pk') {
                setExportConstraints(EXPORT_HARDWARE_PRESETS[preset]);
              }
            }}>
            <option value="standard10">{t.peqCard.presetStandard10}</option>
            <option value="protocolMicro8">{t.peqCard.presetProtocolMicro8}</option>
            <option value="tws5pk">{t.peqCard.presetTws5Pk}</option>
            {state.exportConstraints.presetId === 'custom' &&
              <option value="custom">{t.peqCard.presetCustom} · {state.exportConstraints.maxBands}</option>}
          </select>
        </label>
        <div className="grow px-2 py-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] flex flex-col justify-evenly divide-y divide-[var(--color-border-hairline)]">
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
            className="flex-[0.94] min-h-[48px] px-3 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] active:scale-[0.98] transition inline-flex items-center justify-center gap-1.5 text-center"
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
            className="flex-[1.06] min-h-[48px] px-4 rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14.5px] font-semibold tracking-[-0.01em] hover:opacity-95 active:scale-[0.98] transition text-center"
          >
            {t.laras.confirmSound}
          </button>
        </div>
      </section>
    </div>
  );
}
