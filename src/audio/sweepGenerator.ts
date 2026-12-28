/**
 * Post-EQ Peak & Dip Continuous Tone Generator (`Pure Sine` default | `Warble` | `1/3 Oct`
 * + `L / Stereo / R` channel routing + `Banding Jiran A -> B -> C`).
 *
 * MANDATORY ROUTING RULE:
 *   Connects EXCLUSIVELY into `audioEngine.getSweepInputNode()` so every test tone
 *   passes through the dedicated test-tone safety ceiling, active `Layer 0 + Layer A + Layer B`,
 *   `Auto-Preamp` (or static refinement headroom lock), `Master Volume`, and `Hard Safety Limiter`.
 *   NEVER connects directly to `AudioContext.destination`.
 *
 * SAFETY & LATENCY GUARANTEES:
 *   - `playSessionId` generation token checked after EVERY `await` (`ensureContext()`).
 *   - Pure Sine uses a continuous `OscillatorNode` with 8 ms `setTargetAtTime` glide (0 buffer rebuilds).
 *   - Warble (±6%, 6 Hz) uses real-time Web Audio FM (`LFO -> depthGain -> mainOsc.frequency`, 0 buffer rebuilds).
 *   - 25 ms smooth gate ramp on Stop + automatic stop on `document.hidden` (`visibilitychange`) and `pagehide`.
 */

import type { BijakLarasAudioEngine } from './audioEngine.ts';
import {
  computeAbcNeighborFreqs,
  dbfsToLinear,
  DEFAULT_SWEEP_BASE_DBFS,
  generatePinkNarrowbandNoise,
  SWEEP_MAX_FC,
  SWEEP_MIN_FC,
  type NeighborAbcFreqs,
  type NeighborAbcPhase,
  type SweepChannelMode,
  type SweepToneMode,
} from './sweepMath.ts';

export interface SweepGeneratorState {
  isPlaying: boolean;
  fcHz: number;
  toneMode: SweepToneMode;
  channelMode: SweepChannelMode;
  neighborActive: boolean;
  neighborPhase: NeighborAbcPhase;
  abcFreqs: NeighborAbcFreqs;
  activeHz: number;
}

const START_FADE_SEC = 0.025; // 25 ms fade-in
const STOP_FADE_SEC = 0.025; // 25 ms smooth stop ramp (within 20-30 ms target)
const FREQ_GLIDE_TAU_SEC = 0.008; // 8 ms real-time glide (8-12 ms target)
const PAN_GLIDE_TAU_SEC = 0.015;
const WARBLE_RATE_HZ = 6;
const WARBLE_DEPTH_RATIO = 0.06;

// Banding Jiran A -> B -> C crisp alternation timing
const NEIGHBOR_TONE_MS = 700;
const NEIGHBOR_FADE_SEC = 0.025; // 25 ms fade-in / fade-out
const NEIGHBOR_GAP_MS = 50; // 50 ms silent gap between A, B, C

// Narrowband noise buffer loop parameters (noise mode only; Sine & Warble NEVER build buffers)
const NOISE_SCRUB_DEBOUNCE_MS = 40;
const NOISE_LOOP_DURATION_SEC = 2.0;

// Unit sine peak amplitude corresponding to exact -28 dBFS RMS (RMS = peak / sqrt(2))
const OSC_RMS_CALIBRATION_GAIN = dbfsToLinear(DEFAULT_SWEEP_BASE_DBFS) * Math.SQRT2;

interface ChannelRouterHandle {
  input: AudioNode;
  output: AudioNode;
  setMode: (mode: SweepChannelMode, now: number) => void;
  dispose: () => void;
}

function clampFreqForContext(hz: number, sampleRate: number): number {
  const maxAllowed = Math.min(SWEEP_MAX_FC, sampleRate * 0.46);
  return Math.min(Math.max(hz, SWEEP_MIN_FC), maxAllowed);
}

function channelModeToPan(mode: SweepChannelMode): number {
  if (mode === 'left') return -1;
  if (mode === 'right') return 1;
  return 0;
}

function createChannelRouter(ctx: AudioContext, initialMode: SweepChannelMode): ChannelRouterHandle {
  if (typeof ctx.createStereoPanner === 'function') {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(channelModeToPan(initialMode), ctx.currentTime);
    return {
      input: panner,
      output: panner,
      setMode: (mode, now) => {
        panner.pan.cancelScheduledValues(now);
        panner.pan.setTargetAtTime(channelModeToPan(mode), now, PAN_GLIDE_TAU_SEC);
      },
      dispose: () => {
        try {
          panner.disconnect();
        } catch {
          // Ignore already disconnected node
        }
      },
    };
  }

  // Fallback for environments without StereoPannerNode (e.g. minimal Web Audio mocks)
  const splitterGain = ctx.createGain();
  splitterGain.gain.setValueAtTime(1, ctx.currentTime);
  if (typeof ctx.createChannelMerger === 'function') {
    const leftGain = ctx.createGain();
    const rightGain = ctx.createGain();
    const merger = ctx.createChannelMerger(2);

    const applyGains = (mode: SweepChannelMode, now: number, immediate: boolean) => {
      const l = mode === 'right' ? 0 : 1;
      const r = mode === 'left' ? 0 : 1;
      if (immediate) {
        leftGain.gain.setValueAtTime(l, now);
        rightGain.gain.setValueAtTime(r, now);
      } else {
        leftGain.gain.cancelScheduledValues(now);
        rightGain.gain.cancelScheduledValues(now);
        leftGain.gain.setTargetAtTime(l, now, PAN_GLIDE_TAU_SEC);
        rightGain.gain.setTargetAtTime(r, now, PAN_GLIDE_TAU_SEC);
      }
    };

    applyGains(initialMode, ctx.currentTime, true);
    splitterGain.connect(leftGain);
    splitterGain.connect(rightGain);
    leftGain.connect(merger, 0, 0);
    rightGain.connect(merger, 0, 1);

    return {
      input: splitterGain,
      output: merger,
      setMode: (mode, now) => applyGains(mode, now, false),
      dispose: () => {
        for (const n of [splitterGain, leftGain, rightGain, merger]) {
          try {
            n.disconnect();
          } catch {
            // Ignore
          }
        }
      },
    };
  }

  return {
    input: splitterGain,
    output: splitterGain,
    setMode: () => {},
    dispose: () => {
      try {
        splitterGain.disconnect();
      } catch {
        // Ignore
      }
    },
  };
}

/**
 * Applies a short crossfade wrap on the last 40 ms onto the first 40 ms so continuous
 * looping narrowband pink noise repeats seamlessly without a periodic seam click.
 */
function makeSeamlessLoop(samples: Float32Array, sampleRate: number): Float32Array {
  const n = samples.length;
  const xfade = Math.min(Math.floor(n / 4), Math.round(sampleRate * 0.04));
  if (xfade <= 2) return samples;

  const outLen = n - xfade;
  const out = new Float32Array(outLen);
  for (let i = 0; i < xfade; i++) {
    const t = i / (xfade - 1);
    const wIn = 0.5 * (1 - Math.cos(Math.PI * t));
    const wOut = 1 - wIn;
    out[i] = (samples[i] ?? 0) * wIn + (samples[outLen + i] ?? 0) * wOut;
  }
  for (let i = xfade; i < outLen; i++) {
    out[i] = samples[i] ?? 0;
  }
  return out;
}

interface ActiveRig {
  mode: SweepToneMode;
  ctx: AudioContext;
  envelopeGain: GainNode;
  channelRouter: ChannelRouterHandle;
  mainOsc?: OscillatorNode;
  lfoOsc?: OscillatorNode;
  lfoDepthGain?: GainNode;
  calibGain?: GainNode;
  bufferSource?: AudioBufferSourceNode;
  stopped: boolean;
}

export class BijakLarasSweepGenerator {
  private readonly engine: BijakLarasAudioEngine;

  private activeRig: ActiveRig | null = null;
  private liveSourceCount = 0;

  /** Monotonic generation token closing all async Start/Refresh vs Stop race windows. */
  private playSessionId = 0;

  private isPlaying = false;
  private fcHz = 7800;
  private toneMode: SweepToneMode = 'sine'; // Pure Sine default
  private channelMode: SweepChannelMode = 'stereo';
  private neighborActive = false;
  private neighborPhase: NeighborAbcPhase = 'B';
  private markerStartHz: number | null = null;
  private markerEndHz: number | null = null;

  private neighborStepTimerId: ReturnType<typeof setTimeout> | null = null;
  private noiseScrubTimerId: ReturnType<typeof setTimeout> | null = null;
  private onStateChange: ((s: SweepGeneratorState) => void) | null = null;

  private readonly handleVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.hidden && this.isPlaying) {
      this.stop();
    }
  };

  private readonly handlePageHide = (): void => {
    if (this.isPlaying) {
      this.stop();
    }
  };

  constructor(engine: BijakLarasAudioEngine) {
    this.engine = engine;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', this.handlePageHide);
    }
  }

  public subscribe(listener: (state: SweepGeneratorState) => void): () => void {
    this.onStateChange = listener;
    listener(this.getState());
    return () => {
      if (this.onStateChange === listener) {
        this.onStateChange = null;
      }
    };
  }

  /**
   * Diagnostic getter used by unit tests to confirm 0 active Web Audio sources remain after Stop.
   */
  public getActiveSourceCount(): number {
    return this.liveSourceCount;
  }

  public getState(): SweepGeneratorState {
    const abcFreqs = computeAbcNeighborFreqs(this.fcHz, this.markerStartHz, this.markerEndHz);
    let activeHz = this.fcHz;
    if (this.neighborActive) {
      if (this.neighborPhase === 'A') activeHz = abcFreqs.aHz;
      else if (this.neighborPhase === 'C') activeHz = abcFreqs.cHz;
      else activeHz = abcFreqs.bHz;
    }

    return {
      isPlaying: this.isPlaying,
      fcHz: this.fcHz,
      toneMode: this.toneMode,
      channelMode: this.channelMode,
      neighborActive: this.neighborActive,
      neighborPhase: this.neighborPhase,
      abcFreqs,
      activeHz,
    };
  }

  private emit(): void {
    this.onStateChange?.(this.getState());
  }

  public async start(fcHz?: number, toneMode?: SweepToneMode): Promise<void> {
    if (fcHz !== undefined && Number.isFinite(fcHz)) {
      this.fcHz = Math.min(Math.max(fcHz, SWEEP_MIN_FC), SWEEP_MAX_FC);
    }
    if (toneMode !== undefined) {
      this.toneMode = toneMode;
    }

    const token = ++this.playSessionId;
    this.clearTimers();
    this.isPlaying = true;
    this.neighborPhase = this.neighborActive ? 'A' : 'B';
    this.emit();

    try {
      const ctx = await this.engine.ensureContext();
      // Race guard: Stop(), another Start(), or dispose() happened while awaiting AudioContext
      if (token !== this.playSessionId || !this.isPlaying) {
        return;
      }

      this.engine.setSweepGateOpen(true, START_FADE_SEC);

      if (this.neighborActive) {
        this.runNeighborCycle(ctx, token, 'A');
      } else {
        this.startContinuousRig(ctx, this.fcHz, START_FADE_SEC);
      }
      this.emit();
    } catch (err) {
      if (token === this.playSessionId) {
        this.stop();
      }
      throw err;
    }
  }

  public stop(): void {
    this.playSessionId++;
    this.clearTimers();
    this.isPlaying = false;
    this.neighborPhase = 'B';
    this.engine.setSweepGateOpen(false, STOP_FADE_SEC);
    this.fadeOutAndReleaseRig(STOP_FADE_SEC);
    this.emit();
  }

  /**
   * Real-time frequency update:
   *  - Pure Sine & Warble: updates running OscillatorNode (and Warble depth GainNode) immediately
   *    via `cancelScheduledValues` + `setTargetAtTime(..., 0.008)` with ZERO buffer regeneration and ZERO debounce.
   *  - 1/3 Oct Pink Noise: throttled buffer rebuild only when noise mode is active.
   */
  public setFrequency(fcHz: number): void {
    if (!Number.isFinite(fcHz)) return;
    this.fcHz = Math.min(Math.max(fcHz, SWEEP_MIN_FC), SWEEP_MAX_FC);
    this.emit();

    if (!this.isPlaying) return;

    // During Banding Jiran A/B/C, update live if currently playing phase B on continuous osc
    if (this.neighborActive) {
      if (
        this.neighborPhase === 'B' &&
        this.activeRig &&
        (this.activeRig.mode === 'sine' || this.activeRig.mode === 'warble')
      ) {
        this.glideContinuousOscFrequency(this.activeRig, this.fcHz);
      }
      return;
    }

    if (
      this.activeRig &&
      (this.toneMode === 'sine' || this.toneMode === 'warble') &&
      this.activeRig.mode === this.toneMode
    ) {
      this.glideContinuousOscFrequency(this.activeRig, this.fcHz);
      return;
    }

    // Only narrowband pink noise requires buffer synthesis
    if (this.toneMode === 'thirdOctNoise') {
      if (this.noiseScrubTimerId !== null) {
        clearTimeout(this.noiseScrubTimerId);
      }
      this.noiseScrubTimerId = setTimeout(() => {
        this.noiseScrubTimerId = null;
        if (!this.isPlaying || this.toneMode !== 'thirdOctNoise') return;
        void this.refreshActiveTone();
      }, NOISE_SCRUB_DEBOUNCE_MS);
    }
  }

  public setToneMode(mode: SweepToneMode): void {
    if (this.toneMode === mode) return;
    this.toneMode = mode;
    this.emit();
    if (this.isPlaying) {
      void this.refreshActiveTone();
    }
  }

  public setChannelMode(mode: SweepChannelMode): void {
    if (this.channelMode === mode) return;
    this.channelMode = mode;
    if (this.activeRig) {
      this.activeRig.channelRouter.setMode(mode, this.activeRig.ctx.currentTime);
    }
    this.emit();
  }

  public setNeighborBounds(startHz: number | null, endHz: number | null): void {
    this.markerStartHz = startHz !== null && Number.isFinite(startHz) ? startHz : null;
    this.markerEndHz = endHz !== null && Number.isFinite(endHz) ? endHz : null;
    this.emit();
  }

  public setNeighborActive(active: boolean): void {
    if (this.neighborActive === active) return;
    this.neighborActive = active;
    this.neighborPhase = active ? 'A' : 'B';
    this.emit();
    if (this.isPlaying) {
      void this.refreshActiveTone();
    }
  }

  public async refreshActiveTone(): Promise<void> {
    if (!this.isPlaying) return;
    const token = ++this.playSessionId;
    this.clearTimers();

    const ctx = await this.engine.ensureContext();
    // Race guard: Stop() or newer Refresh/Start happened while awaiting AudioContext
    if (token !== this.playSessionId || !this.isPlaying) {
      return;
    }

    this.engine.setSweepGateOpen(true, START_FADE_SEC);

    if (this.neighborActive) {
      this.runNeighborCycle(ctx, token, 'A');
    } else {
      this.neighborPhase = 'B';
      this.startContinuousRig(ctx, this.fcHz, START_FADE_SEC);
      this.emit();
    }
  }

  private glideContinuousOscFrequency(rig: ActiveRig, hz: number): void {
    if (!rig.mainOsc) return;
    const now = rig.ctx.currentTime;
    const safeHz = clampFreqForContext(hz, rig.ctx.sampleRate);

    rig.mainOsc.frequency.cancelScheduledValues(now);
    rig.mainOsc.frequency.setTargetAtTime(safeHz, now, FREQ_GLIDE_TAU_SEC);

    if (rig.mode === 'warble' && rig.lfoDepthGain) {
      rig.lfoDepthGain.gain.cancelScheduledValues(now);
      rig.lfoDepthGain.gain.setTargetAtTime(safeHz * WARBLE_DEPTH_RATIO, now, FREQ_GLIDE_TAU_SEC);
    }
  }

  private snapContinuousOscFrequency(rig: ActiveRig, hz: number): void {
    if (!rig.mainOsc) return;
    const now = rig.ctx.currentTime;
    const safeHz = clampFreqForContext(hz, rig.ctx.sampleRate);

    rig.mainOsc.frequency.cancelScheduledValues(now);
    rig.mainOsc.frequency.setValueAtTime(safeHz, now);

    if (rig.mode === 'warble' && rig.lfoDepthGain) {
      rig.lfoDepthGain.gain.cancelScheduledValues(now);
      rig.lfoDepthGain.gain.setValueAtTime(safeHz * WARBLE_DEPTH_RATIO, now);
    }
  }

  /**
   * Executes crisp Banding Jiran `A -> gap -> B -> gap -> C -> gap` cycle:
   *  - 700 ms tone burst (25 ms fade-in + 650 ms sustain + 25 ms fade-out)
   *  - 50 ms silent gap between bursts
   *  - For Sine & Warble: reuses continuous OscillatorNode(s) cleanly without rebuilding buffers.
   */
  private runNeighborCycle(ctx: AudioContext, token: number, phase: 'A' | 'B' | 'C'): void {
    if (token !== this.playSessionId || !this.isPlaying || !this.neighborActive) {
      return;
    }

    const abc = computeAbcNeighborFreqs(this.fcHz, this.markerStartHz, this.markerEndHz);
    const phaseHz = phase === 'A' ? abc.aHz : phase === 'C' ? abc.cHz : abc.bHz;

    this.neighborPhase = phase;
    this.emit();

    const now = ctx.currentTime;
    const toneDurSec = NEIGHBOR_TONE_MS / 1000;

    if (this.toneMode === 'sine' || this.toneMode === 'warble') {
      // Reuse existing continuous rig if matching toneMode, otherwise create once
      if (!this.activeRig || this.activeRig.mode !== this.toneMode || this.activeRig.stopped) {
        this.startContinuousRig(ctx, phaseHz, 0);
      } else {
        this.snapContinuousOscFrequency(this.activeRig, phaseHz);
      }

      const rig = this.activeRig;
      if (rig) {
        const env = rig.envelopeGain.gain;
        env.cancelScheduledValues(now);
        env.setValueAtTime(0, now);
        env.linearRampToValueAtTime(1, now + NEIGHBOR_FADE_SEC);
        env.setValueAtTime(1, now + Math.max(NEIGHBOR_FADE_SEC, toneDurSec - NEIGHBOR_FADE_SEC));
        env.linearRampToValueAtTime(0, now + toneDurSec);
      }
    } else {
      // Narrowband pink noise: play 700 ms burst with 25 ms fades
      this.startNoiseRig(ctx, phaseHz, NEIGHBOR_FADE_SEC, toneDurSec);
    }

    // Schedule 50 ms silent gap after the 700 ms burst
    this.neighborStepTimerId = setTimeout(() => {
      if (token !== this.playSessionId || !this.isPlaying || !this.neighborActive) {
        return;
      }
      this.neighborPhase = 'gap';
      this.emit();

      const nextPhase: 'A' | 'B' | 'C' = phase === 'A' ? 'B' : phase === 'B' ? 'C' : 'A';
      this.neighborStepTimerId = setTimeout(() => {
        this.runNeighborCycle(ctx, token, nextPhase);
      }, NEIGHBOR_GAP_MS);
    }, NEIGHBOR_TONE_MS);
  }

  private startContinuousRig(ctx: AudioContext, hz: number, fadeInSec: number): void {
    if (this.toneMode === 'thirdOctNoise') {
      this.startNoiseRig(ctx, hz, fadeInSec, null);
      return;
    }

    // Release any previous rig cleanly
    this.fadeOutAndReleaseRig(STOP_FADE_SEC);

    const sweepInput = this.engine.getSweepInputNode();
    const now = ctx.currentTime;
    const safeHz = clampFreqForContext(hz, ctx.sampleRate);

    const mainOsc = ctx.createOscillator();
    mainOsc.type = 'sine';
    mainOsc.frequency.setValueAtTime(safeHz, now);

    const calibGain = ctx.createGain();
    calibGain.gain.setValueAtTime(OSC_RMS_CALIBRATION_GAIN, now);

    const envelopeGain = ctx.createGain();
    if (fadeInSec > 0) {
      envelopeGain.gain.setValueAtTime(0, now);
      envelopeGain.gain.linearRampToValueAtTime(1, now + fadeInSec);
    } else {
      envelopeGain.gain.setValueAtTime(0, now);
    }

    const channelRouter = createChannelRouter(ctx, this.channelMode);

    let lfoOsc: OscillatorNode | undefined;
    let lfoDepthGain: GainNode | undefined;

    if (this.toneMode === 'warble') {
      lfoOsc = ctx.createOscillator();
      lfoOsc.type = 'sine';
      lfoOsc.frequency.setValueAtTime(WARBLE_RATE_HZ, now);

      lfoDepthGain = ctx.createGain();
      lfoDepthGain.gain.setValueAtTime(safeHz * WARBLE_DEPTH_RATIO, now);

      // Real-time Web Audio FM: LFO 6 Hz -> depthGain (0.06 * fc) -> mainOsc.frequency
      lfoOsc.connect(lfoDepthGain);
      lfoDepthGain.connect(mainOsc.frequency);
    }

    // STRICT: Feed exclusively into shared pre-EQ sweep input node (never destination!)
    mainOsc.connect(calibGain);
    calibGain.connect(envelopeGain);
    envelopeGain.connect(channelRouter.input);
    channelRouter.output.connect(sweepInput);

    mainOsc.start(now);
    this.liveSourceCount++;
    if (lfoOsc) {
      lfoOsc.start(now);
      this.liveSourceCount++;
    }

    this.activeRig = {
      mode: this.toneMode,
      ctx,
      envelopeGain,
      channelRouter,
      mainOsc,
      lfoOsc,
      lfoDepthGain,
      calibGain,
      stopped: false,
    };
  }

  private buildNoiseLoopAudioBuffer(ctx: AudioContext, hz: number): AudioBuffer {
    const sr = ctx.sampleRate;
    const rawDuration = NOISE_LOOP_DURATION_SEC + 0.04;
    const mono = generatePinkNarrowbandNoise(hz, sr, rawDuration, Math.round(hz) + 1337, 0);
    const seamless = makeSeamlessLoop(mono, sr);
    const buffer = ctx.createBuffer(2, seamless.length, sr);
    buffer.getChannelData(0).set(seamless);
    buffer.getChannelData(1).set(seamless);
    return buffer;
  }

  private startNoiseRig(
    ctx: AudioContext,
    hz: number,
    fadeSec: number,
    burstDurationSec: number | null,
  ): void {
    this.fadeOutAndReleaseRig(STOP_FADE_SEC);

    const sweepInput = this.engine.getSweepInputNode();
    const now = ctx.currentTime;
    const buffer = this.buildNoiseLoopAudioBuffer(ctx, hz);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const envelopeGain = ctx.createGain();
    envelopeGain.gain.setValueAtTime(0, now);
    envelopeGain.gain.linearRampToValueAtTime(1, now + Math.max(0.005, fadeSec));

    if (burstDurationSec !== null) {
      const fadeOutStart = now + Math.max(fadeSec, burstDurationSec - fadeSec);
      envelopeGain.gain.setValueAtTime(1, fadeOutStart);
      envelopeGain.gain.linearRampToValueAtTime(0, now + burstDurationSec);
    }

    const channelRouter = createChannelRouter(ctx, this.channelMode);

    // STRICT: Feed exclusively into shared pre-EQ sweep input node (never destination!)
    source.connect(envelopeGain);
    envelopeGain.connect(channelRouter.input);
    channelRouter.output.connect(sweepInput);

    source.start(now);
    this.liveSourceCount++;

    this.activeRig = {
      mode: 'thirdOctNoise',
      ctx,
      envelopeGain,
      channelRouter,
      bufferSource: source,
      stopped: false,
    };
  }

  private fadeOutAndReleaseRig(fadeSec: number): void {
    const rig = this.activeRig;
    this.activeRig = null;
    if (!rig || rig.stopped) return;
    rig.stopped = true;

    const now = rig.ctx.currentTime;
    const stopAt = now + fadeSec + 0.008;

    try {
      rig.envelopeGain.gain.cancelScheduledValues(now);
      rig.envelopeGain.gain.setValueAtTime(rig.envelopeGain.gain.value, now);
      rig.envelopeGain.gain.linearRampToValueAtTime(0, now + fadeSec);
    } catch {
      // Ignore audio param scheduling errors on closed context
    }

    const cleanupNodes = () => {
      for (const n of [rig.mainOsc, rig.lfoOsc, rig.lfoDepthGain, rig.calibGain, rig.bufferSource, rig.envelopeGain]) {
        if (!n) continue;
        try {
          n.disconnect();
        } catch {
          // Ignore already disconnected nodes
        }
      }
      rig.channelRouter.dispose();
    };

    const stopSource = (src: AudioScheduledSourceNode | undefined, attachCleanup: boolean) => {
      if (!src) return;
      this.liveSourceCount = Math.max(0, this.liveSourceCount - 1);
      if (attachCleanup) {
        src.onended = cleanupNodes;
      }
      try {
        src.stop(stopAt);
      } catch {
        cleanupNodes();
      }
    };

    stopSource(rig.mainOsc, true);
    stopSource(rig.lfoOsc, false);
    stopSource(rig.bufferSource, true);
  }

  private clearTimers(): void {
    if (this.neighborStepTimerId !== null) {
      clearTimeout(this.neighborStepTimerId);
      this.neighborStepTimerId = null;
    }
    if (this.noiseScrubTimerId !== null) {
      clearTimeout(this.noiseScrubTimerId);
      this.noiseScrubTimerId = null;
    }
  }

  public dispose(): void {
    this.stop();
    this.onStateChange = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.handlePageHide);
    }
  }
}
