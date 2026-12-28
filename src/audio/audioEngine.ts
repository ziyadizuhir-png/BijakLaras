/**
 * Bijak Laras Shared-Bus Web Audio API Engine.
 *
 * Signal Topology (Single Shared Chain for Music AND Post-EQ Sweep/Peak-Dip):
 *   Input Bus:
 *     - Music Player (AudioBufferSourceNode) -> trackTrimGain (-19 dBFS RMS norm)
 *     - Sweep/Peak-Dip Input Bus (hook for Phase 3) -> sweepTrimGain (-28 dBFS + bounded offset)
 *     -> preEqSum
 *     -> Dual Parallel EQ Branches (smooth ~22ms crossfade):
 *        - Branch A (Enjin Penuh / Asas JM-1 / Asal):
 *            branchAPreamp -> tonalRack (Layer 0 + Layer A) -> layerBRack (Layer B, independent bypass)
 *            -> branchACrossfade
 *        - Branch B (Pratonton PEQ 10-Band):
 *            branchBPreamp -> preview10BandRack (<=10-band consolidated PEQ)
 *            -> branchBCrossfade
 *     -> postEqSum
 *     -> abLoudnessMatchGain (200 Hz–4 kHz midband RMS match)
 *     -> masterVolumeGain (log -40 dB..0 dB, mute at left — ENGINE ONLY)
 *     -> safetyLimiter (DynamicsCompressorNode ~ -0.5 dBFS)
 *     -> clipGuard (WaveShaperNode ceiling at -0.5 dBFS)
 *     -> AudioContext.destination
 */

import type {
  ConsolidationMode,
  ConsolidationResult,
  LayerAState,
  LayerBFilter,
  PEQFilter,
} from '../types/index.ts';
import {
  buildConsolidationSignature,
  consolidatePEQ,
  createLogGrid,
  DEFAULT_LAYER_A,
  DEFAULT_MAX_HZ,
  DEFAULT_MIN_HZ,
  DEFAULT_PPO,
} from '../dsp/index.ts';
import {
  analyzeTrackLoudness,
  buildRoutingSnapshot,
  dbToLinear,
  DEFAULT_TRACK_TARGET_RMS_DB,
  masterDbToLinear,
  sliderToMasterDb,
  type ActiveBranchKey,
  type AuditionMode,
  type RoutingSnapshot,
} from './math.ts';
import { clampSweepOffsetDb } from './sweepMath.ts';
import {
  buildWorkletSlotCoeffs,
  RBJ_WORKLET_MAX_SLOTS,
  RBJ_WORKLET_PROCESSOR_NAME,
  registerRbjEqWorklet,
} from './rbjEqWorklet.ts';

export interface LoadedTrackMeta {
  name: string;
  durationSec: number;
  sampleRate: number;
  trimDb: number;
  peakDb: number;
}

export interface EqEngineInput {
  layer0Filters: readonly PEQFilter[];
  layerA: LayerAState;
  layerBFilters: readonly LayerBFilter[];
  freqs: Float64Array;
}

export interface RoutingUpdateInput {
  eqState?: EqEngineInput;
  auditionMode?: AuditionMode;
  layerBBypassed?: boolean;
  preview10Band?: boolean;
  consolidationMode?: ConsolidationMode;
}

export interface AudioEngineStatus {
  initialized: boolean;
  sampleRate: number;
  usingWorklet: boolean;
  activeBranch: ActiveBranchKey;
  auditionMode: AuditionMode;
  layerBBypassed: boolean;
  preview10Band: boolean;
  preampFullDb: number;
  preamp10BandDb: number;
  abMatchDb: number;
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  trackTrimDb: number;
  trackNormalizeEnabled: boolean;
}

interface FilterRackHandle {
  input: AudioNode;
  output: AudioNode;
  setFilters: (filters: readonly PEQFilter[], sampleRate: number) => void;
  dispose: () => void;
}

const PARAM_TAU_SEC = 0.02;
const CROSSFADE_SEC = 0.022;
const SWEEP_FADE_SEC = 0.05;
const CEILING_LINEAR = Math.pow(10, -0.5 / 20); // ~0.944 (-0.5 dBFS)

function createClipGuardCurve(): Float32Array<ArrayBuffer> {
  const samples = 4096;
  const curve = new Float32Array(new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Bit-transparent linear below -0.5 dBFS, hard ceiling clamp above -0.5 dBFS
    curve[i] = Math.max(-CEILING_LINEAR, Math.min(CEILING_LINEAR, x));
  }
  return curve;
}

function createWorkletRack(ctx: AudioContext, maxSlots: number): FilterRackHandle {
  const node = new AudioWorkletNode(ctx, RBJ_WORKLET_PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: {
      maxSlots,
      rampMs: 20,
    },
  });

  return {
    input: node,
    output: node,
    setFilters: (filters, sampleRate) => {
      const slots = buildWorkletSlotCoeffs(filters, sampleRate, maxSlots);
      node.port.postMessage({ type: 'setCoeffs', slots, rampMs: 20 });
    },
    dispose: () => {
      try {
        node.disconnect();
      } catch {
        // Ignore already disconnected node
      }
    },
  };
}

function createFallbackBiquadRack(ctx: AudioContext, maxSlots: number): FilterRackHandle {
  const nodes: BiquadFilterNode[] = [];
  for (let i = 0; i < maxSlots; i++) {
    const b = ctx.createBiquadFilter();
    b.type = 'peaking';
    b.frequency.value = 1000;
    b.Q.value = 1;
    b.gain.value = 0;
    if (i > 0) {
      nodes[i - 1]!.connect(b);
    }
    nodes.push(b);
  }

  return {
    input: nodes[0]!,
    output: nodes[nodes.length - 1]!,
    setFilters: (filters) => {
      const now = ctx.currentTime;
      const active = filters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-9);
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]!;
        const f = active[i];
        if (!f) {
          node.gain.setTargetAtTime(0, now, PARAM_TAU_SEC);
          continue;
        }
        node.type = f.type === 'LSC' ? 'lowshelf' : f.type === 'HSC' ? 'highshelf' : 'peaking';
        const safeFc = Math.min(Math.max(f.fc, 20), ctx.sampleRate * 0.48);
        node.frequency.setTargetAtTime(safeFc, now, PARAM_TAU_SEC);
        node.Q.setTargetAtTime(Math.max(f.q, 0.1), now, PARAM_TAU_SEC);
        node.gain.setTargetAtTime(f.gain, now, PARAM_TAU_SEC);
      }
    },
    dispose: () => {
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {
          // Ignore
        }
      }
    },
  };
}

export class BijakLarasAudioEngine {
  private ctx: AudioContext | null = null;
  private workletBlobUrl: string | null = null;
  private usingWorklet = false;
  private initPromise: Promise<AudioContext> | null = null;

  // Shared bus nodes
  private trackTrimGain: GainNode | null = null;
  private sweepInputGain: GainNode | null = null;
  private sweepTrimGain: GainNode | null = null;
  private sweepGateGain: GainNode | null = null;
  private preEqSum: GainNode | null = null;

  // Branch A: Enjin Penuh (Layer 0 + Layer A -> Layer B)
  private branchAPreamp: GainNode | null = null;
  private branchATonalRack: FilterRackHandle | null = null;
  private branchALayerBRack: FilterRackHandle | null = null;
  private branchACrossfade: GainNode | null = null;

  // Branch B: Pratonton PEQ 10-Band
  private branchBPreamp: GainNode | null = null;
  private branchB10BandRack: FilterRackHandle | null = null;
  private branchBCrossfade: GainNode | null = null;

  // Shared post-EQ monitoring chain
  private postEqSum: GainNode | null = null;
  private abLoudnessMatchGain: GainNode | null = null;
  private masterVolumeGain: GainNode | null = null;
  private safetyLimiter: DynamicsCompressorNode | null = null;
  private clipGuard: WaveShaperNode | null = null;

  // Playback state
  private audioBuffer: AudioBuffer | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private isPlaying = false;
  private playOffsetSec = 0;
  private playStartedAtCtxTime = 0;
  private loopStartSec = 0;
  private loopEndSec: number | null = null;
  private trackTrimDb = 0;
  private trackNormalizeEnabled = true;
  /** Monotonic cancellation token preventing late-resolving decodeAudioData from overwriting newer tracks. */
  private loadSessionId = 0;

  // Engine monitoring controls (never in DSP math)
  private masterVolumeDb = sliderToMasterDb(0.8);
  private sweepOffsetDb = 0;

  // Active EQ state
  private eqState: EqEngineInput = {
    layer0Filters: [],
    layerA: DEFAULT_LAYER_A,
    layerBFilters: [],
    freqs: createLogGrid(DEFAULT_MIN_HZ, DEFAULT_MAX_HZ, DEFAULT_PPO),
  };
  private auditionMode: AuditionMode = 'tuned';
  private layerBBypassed = false;
  private preview10Band = false;
  private consolidationMode: ConsolidationMode = 'full';
  private lastSnapshot: RoutingSnapshot | null = null;
  private lastConsolidationSig: string | null = null;
  private lastConsolidationResult: ConsolidationResult | null = null;
  private routingApplyCount = 0;

  /**
   * Lazily constructs the AudioContext + shared EQ audio graph and resumes it
   * inside a user gesture (satisfying browser autoplay policies).
   */
  public async ensureContext(): Promise<AudioContext> {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return this.ctx;
    }

    if (this.initPromise) {
      const ctx = await this.initPromise;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      return ctx;
    }

    this.initPromise = this.initializeGraph();
    try {
      const ctx = await this.initPromise;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      return ctx;
    } finally {
      this.initPromise = null;
    }
  }

  public async unlock(): Promise<void> {
    await this.ensureContext();
  }

  private async initializeGraph(): Promise<AudioContext> {
    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

    if (!AudioCtxCtor) {
      throw new Error('Pelayar ini tidak menyokong Web Audio API.');
    }

    const ctx = new AudioCtxCtor();
    this.ctx = ctx;

    // Attempt to load exact RBJ AudioWorkletProcessor via local Blob URL
    let workletReady = false;
    if (typeof AudioWorkletNode !== 'undefined' && ctx.audioWorklet) {
      try {
        this.workletBlobUrl = await registerRbjEqWorklet(ctx);
        workletReady = true;
      } catch (err) {
        if (import.meta.env.DEV) {
          console.warn(
            '[Bijak Laras] AudioWorklet RBJ tidak tersedia, bertukar ke BiquadFilterNode native (kecerunan shelf S = 1.0).',
            err,
          );
        }
      }
    } else if (import.meta.env.DEV) {
      console.warn(
        '[Bijak Laras] AudioWorklet tidak disokong pelayar ini, menggunakan BiquadFilterNode native.',
      );
    }
    this.usingWorklet = workletReady;

    // Input bus nodes
    this.trackTrimGain = ctx.createGain();
    this.trackTrimGain.gain.value = this.trackNormalizeEnabled ? dbToLinear(this.trackTrimDb) : 1;

    this.sweepInputGain = ctx.createGain();
    this.sweepInputGain.gain.value = 1;

    this.sweepTrimGain = ctx.createGain();
    // Sweep buffers synthesized by sweepMath.ts are already calibrated to -28 dBFS RMS;
    // sweepTrimGain applies only the safe bounded Paras Sweep offset (0..+12 dB).
    this.sweepTrimGain.gain.value = dbToLinear(this.sweepOffsetDb);

    this.sweepGateGain = ctx.createGain();
    this.sweepGateGain.gain.value = 1;

    this.preEqSum = ctx.createGain();
    this.preEqSum.gain.value = 1;

    // Wire both music & sweep inputs into the single shared pre-EQ sum node
    this.trackTrimGain.connect(this.preEqSum);
    this.sweepInputGain.connect(this.sweepTrimGain);
    this.sweepTrimGain.connect(this.sweepGateGain);
    this.sweepGateGain.connect(this.preEqSum);

    // Branch A: Enjin Penuh (Layer 0 + Layer A -> Layer B)
    this.branchAPreamp = ctx.createGain();
    this.branchATonalRack = workletReady
      ? createWorkletRack(ctx, 14)
      : createFallbackBiquadRack(ctx, 14);
    this.branchALayerBRack = workletReady
      ? createWorkletRack(ctx, 10)
      : createFallbackBiquadRack(ctx, 10);
    this.branchACrossfade = ctx.createGain();
    this.branchACrossfade.gain.value = 1;

    this.preEqSum.connect(this.branchAPreamp);
    this.branchAPreamp.connect(this.branchATonalRack.input);
    this.branchATonalRack.output.connect(this.branchALayerBRack.input);
    this.branchALayerBRack.output.connect(this.branchACrossfade);

    // Branch B: Pratonton PEQ 10-Band
    this.branchBPreamp = ctx.createGain();
    this.branchB10BandRack = workletReady
      ? createWorkletRack(ctx, Math.min(10, RBJ_WORKLET_MAX_SLOTS))
      : createFallbackBiquadRack(ctx, 10);
    this.branchBCrossfade = ctx.createGain();
    this.branchBCrossfade.gain.value = 0;

    this.preEqSum.connect(this.branchBPreamp);
    this.branchBPreamp.connect(this.branchB10BandRack.input);
    this.branchB10BandRack.output.connect(this.branchBCrossfade);

    // Post-EQ sum -> A/B Loudness Match -> Master Volume (engine only) -> Safety Limiter -> Clip Guard -> Destination
    this.postEqSum = ctx.createGain();
    this.postEqSum.gain.value = 1;
    this.branchACrossfade.connect(this.postEqSum);
    this.branchBCrossfade.connect(this.postEqSum);

    this.abLoudnessMatchGain = ctx.createGain();
    this.abLoudnessMatchGain.gain.value = 1;

    this.masterVolumeGain = ctx.createGain();
    this.masterVolumeGain.gain.value = masterDbToLinear(this.masterVolumeDb);

    // Realistic near-brickwall safety limiter (~ -0.5 dBFS); Auto-Preamp (-0.5 dB margin) remains primary defense
    this.safetyLimiter = ctx.createDynamicsCompressor();
    this.safetyLimiter.threshold.value = -0.5;
    this.safetyLimiter.knee.value = 0;
    this.safetyLimiter.ratio.value = 20;
    this.safetyLimiter.attack.value = 0.002;
    this.safetyLimiter.release.value = 0.06;

    this.clipGuard = ctx.createWaveShaper();
    this.clipGuard.curve = createClipGuardCurve();
    this.clipGuard.oversample = 'none';

    this.postEqSum.connect(this.abLoudnessMatchGain);
    this.abLoudnessMatchGain.connect(this.masterVolumeGain);
    this.masterVolumeGain.connect(this.safetyLimiter);
    this.safetyLimiter.connect(this.clipGuard);
    this.clipGuard.connect(ctx.destination);

    this.applyRoutingToGraph();
    return ctx;
  }

  /**
   * Returns the currently decoded AudioBuffer (in device memory) for local FFT Smart Loop analysis.
   */
  public getAudioBuffer(): AudioBuffer | null {
    return this.audioBuffer;
  }

  /**
   * Decodes a local audio file completely in device memory (FLAC/WAV/MP3/M4A/OGG
   * according to browser decoder support) and calculates safe track RMS loudness trim.
   * Returns `null` if a newer `loadAudioFile()` call superseded this decode before completion.
   */
  public async loadAudioFile(file: File): Promise<LoadedTrackMeta | null> {
    const sessionId = ++this.loadSessionId;
    const ctx = await this.ensureContext();
    if (sessionId !== this.loadSessionId) {
      return null;
    }

    let arrayBuf: ArrayBuffer;
    try {
      arrayBuf = await file.arrayBuffer();
    } catch {
      if (sessionId !== this.loadSessionId) {
        return null;
      }
      throw new Error('Gagal membaca fail audio lokal dari peranti anda.');
    }
    if (sessionId !== this.loadSessionId) {
      return null;
    }

    let decoded: AudioBuffer;
    try {
      decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    } catch {
      if (sessionId !== this.loadSessionId) {
        return null;
      }
      throw new Error(
        `Format fail "${file.name}" tidak disokong atau rosak pada pelayar ini. Cuba fail FLAC, WAV, MP3, M4A, atau OGG.`,
      );
    }
    if (sessionId !== this.loadSessionId) {
      return null;
    }

    const wasPlaying = this.isPlaying;
    this.stopSourceNode();

    this.audioBuffer = decoded;
    this.playOffsetSec = 0;
    this.loopStartSec = 0;
    this.loopEndSec = null;

    const channels: Float32Array[] = [];
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      channels.push(decoded.getChannelData(ch));
    }
    const analysis = analyzeTrackLoudness(channels, DEFAULT_TRACK_TARGET_RMS_DB);
    this.trackTrimDb = analysis.trimDb;
    this.updateTrackTrimNode();

    if (wasPlaying) {
      await this.play();
      if (sessionId !== this.loadSessionId) {
        return null;
      }
    }

    return {
      name: file.name,
      durationSec: decoded.duration,
      sampleRate: ctx.sampleRate,
      trimDb: analysis.trimDb,
      peakDb: analysis.peakDb,
    };
  }

  public async play(fadeInSec: number = 0.018): Promise<void> {
    const ctx = await this.ensureContext();
    if (!this.audioBuffer || !this.trackTrimGain) {
      return;
    }

    this.stopSourceNode();

    const duration = this.audioBuffer.duration;
    let startAt = this.playOffsetSec;
    if (this.loopEndSec !== null && this.loopEndSec > this.loopStartSec) {
      if (startAt < this.loopStartSec || startAt >= this.loopEndSec) {
        startAt = this.loopStartSec;
      }
    } else if (startAt >= duration || startAt < 0) {
      startAt = 0;
    }

    const source = ctx.createBufferSource();
    source.buffer = this.audioBuffer;
    source.loop = true;

    if (this.loopEndSec !== null && this.loopEndSec > this.loopStartSec) {
      source.loopStart = this.loopStartSec;
      source.loopEnd = Math.min(this.loopEndSec, duration);
    } else {
      source.loopStart = 0;
      source.loopEnd = duration;
    }

    // Short ~18ms fade-in prevents clicks when jumping into a Smart Loop window or seeking
    const env = ctx.createGain();
    const now = ctx.currentTime;
    if (fadeInSec > 0) {
      env.gain.setValueAtTime(0, now);
      env.gain.linearRampToValueAtTime(1, now + fadeInSec);
    } else {
      env.gain.setValueAtTime(1, now);
    }

    source.connect(env);
    env.connect(this.trackTrimGain);
    source.onended = () => {
      try {
        env.disconnect();
      } catch {
        // Ignore already disconnected node
      }
    };
    source.start(now, startAt);

    this.sourceNode = source;
    this.playOffsetSec = startAt;
    this.playStartedAtCtxTime = now;
    this.isPlaying = true;
  }

  public pause(): void {
    if (!this.isPlaying) return;
    this.playOffsetSec = this.getCurrentTimeSec();
    this.stopSourceNode();
    this.isPlaying = false;
  }

  public seek(sec: number): void {
    if (!this.audioBuffer) return;
    const clamped = Math.max(0, Math.min(sec, this.audioBuffer.duration));
    this.playOffsetSec = clamped;
    if (this.isPlaying) {
      void this.play(0.015);
    }
  }

  /**
   * Configures a seamless loop window (Smart Loop; null = full track loop).
   * If playhead is already inside the new window, updates bounds in-place;
   * otherwise jumps cleanly to `startSec` with a short 18 ms fade-in to avoid clicks.
   */
  public setLoopWindow(startSec: number, endSec: number | null): void {
    const duration = this.audioBuffer?.duration ?? 0;
    this.loopStartSec = Math.max(0, startSec);
    this.loopEndSec =
      endSec !== null && endSec > this.loopStartSec
        ? Math.min(endSec, duration > 0 ? duration : endSec)
        : null;

    if (!this.audioBuffer) return;

    const currentPos = this.getCurrentTimeSec();
    const effectiveEnd = this.loopEndSec ?? duration;
    const insideWindow = currentPos >= this.loopStartSec && currentPos < effectiveEnd;

    if (this.isPlaying) {
      if (insideWindow && this.sourceNode) {
        this.sourceNode.loopStart = this.loopStartSec;
        this.sourceNode.loopEnd = effectiveEnd;
      } else {
        this.playOffsetSec = this.loopStartSec;
        void this.play(0.018);
      }
    } else if (!insideWindow) {
      this.playOffsetSec = this.loopStartSec;
    }
  }

  public setTrackNormalizeEnabled(enabled: boolean): void {
    this.trackNormalizeEnabled = enabled;
    this.updateTrackTrimNode();
  }

  private updateTrackTrimNode(): void {
    if (!this.ctx || !this.trackTrimGain) return;
    const target = this.trackNormalizeEnabled ? dbToLinear(this.trackTrimDb) : 1;
    this.trackTrimGain.gain.setTargetAtTime(target, this.ctx.currentTime, PARAM_TAU_SEC);
  }

  /**
   * Atomically updates EQ filters, audition mode, Layer B bypass, 10-band preview,
   * and consolidation mode in a single graph pass (calls `applyRoutingToGraph()` once).
   */
  public updateRouting(input: RoutingUpdateInput): void {
    if (input.eqState !== undefined) {
      this.eqState = input.eqState;
    }
    if (input.auditionMode !== undefined) {
      this.auditionMode = input.auditionMode;
    }
    if (input.layerBBypassed !== undefined) {
      this.layerBBypassed = input.layerBBypassed;
    }
    if (input.preview10Band !== undefined) {
      this.preview10Band = input.preview10Band;
    }
    if (input.consolidationMode !== undefined) {
      this.consolidationMode = input.consolidationMode;
    }
    this.applyRoutingToGraph();
  }

  /**
   * Updates active Layer 0 / Layer A / Layer B filters smoothly without interrupting playback.
   */
  public setEqState(state: EqEngineInput): void {
    this.updateRouting({ eqState: state });
  }

  public setAuditionMode(mode: AuditionMode): void {
    this.updateRouting({ auditionMode: mode });
  }

  /**
   * Toggles Layer B Peak & Dip bypass independently while keeping Layer 0 + Layer A active.
   */
  public setLayerBBypassed(bypass: boolean): void {
    this.updateRouting({ layerBBypassed: bypass });
  }

  /**
   * Switches between Full Engine (Branch A) and Consolidated <=10-Band Preview (Branch B)
   * with a smooth ~22ms crossfade and midband A/B loudness match.
   */
  public setPreview10Band(enabled: boolean, mode?: ConsolidationMode): void {
    this.updateRouting({
      preview10Band: enabled,
      ...(mode !== undefined ? { consolidationMode: mode } : {}),
    });
  }

  public getRoutingApplyCount(): number {
    return this.routingApplyCount;
  }

  /**
   * Sets Master Volume from a normalized [0, 1] slider (0 = mute, 1 = 0 dB).
   * Strictly controls only `masterVolumeGain` after A/B match and before the limiter.
   */
  public setMasterVolumeNormalized(norm01: number): void {
    this.setMasterVolumeDb(sliderToMasterDb(norm01));
  }

  public setMasterVolumeDb(db: number): void {
    this.masterVolumeDb = db;
    if (!this.ctx || !this.masterVolumeGain) return;
    const linear = masterDbToLinear(db);
    this.masterVolumeGain.gain.setTargetAtTime(linear, this.ctx.currentTime, PARAM_TAU_SEC);
  }

  /**
   * Returns the post-EQ shared input bus node for Phase 3 Peak & Dip sweep/warble/noise generators.
   * Ensures ensureContext() has been called first.
   */
  public getSweepInputNode(): GainNode {
    if (!this.sweepInputGain) {
      throw new Error('Enjin audio belum diinisialisasi. Panggil unlock() / ensureContext() dahulu.');
    }
    return this.sweepInputGain;
  }

  /**
   * Adjusts bounded safe sweep level offset (0 to +12 dB) above the -28 dBFS RMS sweep base.
   */
  public setSweepTrimOffsetDb(offsetDb: number): void {
    this.sweepOffsetDb = clampSweepOffsetDb(offsetDb);
    if (!this.ctx || !this.sweepTrimGain) return;
    const linear = dbToLinear(this.sweepOffsetDb);
    this.sweepTrimGain.gain.setTargetAtTime(linear, this.ctx.currentTime, PARAM_TAU_SEC);
  }

  /**
   * Smooth 50ms fade-in/out helper on the sweep bus gate for Phase 3 tone starts/stops.
   */
  public setSweepGateOpen(open: boolean): void {
    if (!this.ctx || !this.sweepGateGain) return;
    const now = this.ctx.currentTime;
    this.sweepGateGain.gain.cancelScheduledValues(now);
    this.sweepGateGain.gain.setValueAtTime(this.sweepGateGain.gain.value, now);
    this.sweepGateGain.gain.linearRampToValueAtTime(open ? 1 : 0, now + SWEEP_FADE_SEC);
  }

  private applyRoutingToGraph(): void {
    this.routingApplyCount++;
    const sampleRate = this.ctx?.sampleRate ?? 48000;
    const consolidationInput = {
      layer0Filters: this.eqState.layer0Filters,
      layerA: this.eqState.layerA,
      layerBFilters: this.eqState.layerBFilters,
      freqs: this.eqState.freqs,
      mode: this.consolidationMode,
      sampleRate,
    };
    const sig = buildConsolidationSignature(consolidationInput);
    let cachedConsolidation = this.lastConsolidationResult;
    if (!cachedConsolidation || this.lastConsolidationSig !== sig) {
      cachedConsolidation = consolidatePEQ(consolidationInput);
      this.lastConsolidationSig = sig;
      this.lastConsolidationResult = cachedConsolidation;
    }

    const snapshot = buildRoutingSnapshot({
      layer0Filters: this.eqState.layer0Filters,
      layerA: this.eqState.layerA,
      layerBFilters: this.eqState.layerBFilters,
      freqs: this.eqState.freqs,
      auditionMode: this.auditionMode,
      layerBBypassed: this.layerBBypassed,
      preview10Band: this.preview10Band,
      consolidationMode: this.consolidationMode,
      sampleRate,
      precomputedConsolidation: cachedConsolidation,
    });
    this.lastSnapshot = snapshot;

    if (
      !this.ctx ||
      !this.branchAPreamp ||
      !this.branchATonalRack ||
      !this.branchALayerBRack ||
      !this.branchACrossfade ||
      !this.branchBPreamp ||
      !this.branchB10BandRack ||
      !this.branchBCrossfade ||
      !this.abLoudnessMatchGain
    ) {
      return;
    }

    const now = this.ctx.currentTime;

    // Configure Branch A (Enjin Penuh / Asas JM-1 / Asal / Layer B bypass)
    const activeLayer0 = this.eqState.layer0Filters.filter(
      (f) => f.enabled && Math.abs(f.gain) > 1e-9,
    );
    const activeLayerB = this.eqState.layerBFilters.filter(
      (f) => f.enabled && Math.abs(f.gain) > 1e-9,
    );

    let branchATonalFilters: PEQFilter[] = [];
    let branchALayerBFilters: PEQFilter[] = [];
    let branchAPreampDb = 0;

    if (this.auditionMode === 'raw') {
      branchATonalFilters = [];
      branchALayerBFilters = [];
      branchAPreampDb = snapshot.branches.raw.preampDb;
    } else if (this.auditionMode === 'jm1Base') {
      branchATonalFilters = activeLayer0;
      branchALayerBFilters = [];
      branchAPreampDb = snapshot.branches.jm1Base.preampDb;
    } else if (this.layerBBypassed) {
      branchATonalFilters = snapshot.branches.layerBBypass.filters;
      branchALayerBFilters = [];
      branchAPreampDb = snapshot.branches.layerBBypass.preampDb;
    } else {
      branchATonalFilters = snapshot.branches.layerBBypass.filters;
      branchALayerBFilters = activeLayerB;
      branchAPreampDb = snapshot.branches.fullEngine.preampDb;
    }

    this.branchAPreamp.gain.setTargetAtTime(dbToLinear(branchAPreampDb), now, PARAM_TAU_SEC);
    this.branchATonalRack.setFilters(branchATonalFilters, sampleRate);
    this.branchALayerBRack.setFilters(branchALayerBFilters, sampleRate);

    // Configure Branch B (Pratonton PEQ 10-Band)
    this.branchBPreamp.gain.setTargetAtTime(
      dbToLinear(snapshot.branches.preview10Band.preampDb),
      now,
      PARAM_TAU_SEC,
    );
    this.branchB10BandRack.setFilters(snapshot.branches.preview10Band.filters, sampleRate);

    // Smooth ~22ms crossfade between Branch A and Branch B
    const useBranchB = snapshot.activeBranch === 'preview10Band';
    this.branchACrossfade.gain.cancelScheduledValues(now);
    this.branchACrossfade.gain.setValueAtTime(this.branchACrossfade.gain.value, now);
    this.branchACrossfade.gain.linearRampToValueAtTime(useBranchB ? 0 : 1, now + CROSSFADE_SEC);

    this.branchBCrossfade.gain.cancelScheduledValues(now);
    this.branchBCrossfade.gain.setValueAtTime(this.branchBCrossfade.gain.value, now);
    this.branchBCrossfade.gain.linearRampToValueAtTime(useBranchB ? 1 : 0, now + CROSSFADE_SEC);

    // Apply A/B Loudness Match gain
    this.abLoudnessMatchGain.gain.setTargetAtTime(
      dbToLinear(snapshot.active.abMatchDb),
      now,
      PARAM_TAU_SEC,
    );
  }

  public getCurrentTimeSec(): number {
    if (!this.audioBuffer) return 0;
    if (!this.isPlaying || !this.ctx) {
      return this.playOffsetSec;
    }

    const elapsed = Math.max(0, this.ctx.currentTime - this.playStartedAtCtxTime);
    const loopStart = this.loopStartSec;
    const loopEnd =
      this.loopEndSec !== null && this.loopEndSec > loopStart
        ? Math.min(this.loopEndSec, this.audioBuffer.duration)
        : this.audioBuffer.duration;
    const span = Math.max(loopEnd - loopStart, 0.001);
    const pos = this.playOffsetSec + elapsed;

    if (pos < loopEnd) {
      return pos;
    }
    return loopStart + ((pos - loopStart) % span);
  }

  public getStatus(): AudioEngineStatus {
    const snap = this.lastSnapshot;
    return {
      initialized: this.ctx !== null,
      sampleRate: this.ctx?.sampleRate ?? 48000,
      usingWorklet: this.usingWorklet,
      activeBranch: snap?.activeBranch ?? 'fullEngine',
      auditionMode: this.auditionMode,
      layerBBypassed: this.layerBBypassed,
      preview10Band: this.preview10Band,
      preampFullDb: snap?.branches.fullEngine.preampDb ?? 0,
      preamp10BandDb: snap?.branches.preview10Band.preampDb ?? 0,
      abMatchDb: snap?.active.abMatchDb ?? 0,
      isPlaying: this.isPlaying,
      currentTimeSec: this.getCurrentTimeSec(),
      durationSec: this.audioBuffer?.duration ?? 0,
      trackTrimDb: this.trackTrimDb,
      trackNormalizeEnabled: this.trackNormalizeEnabled,
    };
  }

  private stopSourceNode(): void {
    if (!this.sourceNode) return;
    try {
      this.sourceNode.stop();
      this.sourceNode.disconnect();
    } catch {
      // Ignore already stopped source
    }
    this.sourceNode = null;
  }

  public async dispose(): Promise<void> {
    this.loadSessionId++;
    this.stopSourceNode();
    this.isPlaying = false;
    this.branchATonalRack?.dispose();
    this.branchALayerBRack?.dispose();
    this.branchB10BandRack?.dispose();

    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }

    if (this.ctx) {
      try {
        await this.ctx.close();
      } catch {
        // Ignore close error
      }
      this.ctx = null;
    }
  }
}
