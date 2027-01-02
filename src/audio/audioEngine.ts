import { deviceProbe } from './deviceProbe.ts';
import { benchmarkFilters } from '../dsp/accuracy.ts';
import { createIirRack } from './iirRack.ts';
import type { PreparedTrack } from './preparedTrack.ts';
import { recordDiagnostic } from '../diagnostics/log.ts';
/**
 * Bijak Laras Shared-Bus Web Audio API Engine.
 *
 * Signal Topology (Single Shared Chain for Music AND Post-EQ Sweep/Peak-Dip):
 *   Input Bus:
 *     - Music Player (AudioBufferSourceNode) -> trackTrimGain (-14 dBFS RMS norm) -> musicMakeupGain (recovers EQ preamp/floor loss, music-only)
 *     - Sweep/Peak-Dip Input Bus (hook for Phase 3) -> sweepTrimGain (-28 dBFS + bounded offset)
 *     -> preEqSum
 *     -> Dual Parallel EQ Branches (smooth ~22ms crossfade):
 *        - Branch A (Enjin Penuh / Asas IEF 2025 / Asal):
 *            branchAPreamp -> tonalRack (Layer 0 + Layer A) -> layerBRack (Layer B, independent bypass)
 *            -> branchACrossfade
 *        - Branch B (Pratonton PEQ 10-Band):
 *            branchBPreamp -> preview10BandRack (<=10-band consolidated PEQ)
 *            -> branchBCrossfade
 *     -> postEqSum
 *     -> abLoudnessMatchGain (ITU-R BS.1770-4 K-weighted A/B loudness match)
 *     -> masterVolumeGain (log -40 dB..0 dB, mute at left — ENGINE ONLY)
 *     -> safetyLimiter (DynamicsCompressorNode ~ -0.5 dBFS)
 *     -> clipGuard (WaveShaperNode ceiling at -0.5 dBFS)
 *     -> AudioContext.destination
 */

import type {
  ConsolidationMode,
  ConsolidationResult,
  ExportHardwareConstraints,
  LayerAState,
  LayerBFilter,
  PEQFilter,
} from '../types/index.ts';
import {
  buildConsolidationSignature,
  consolidatePEQ,
  type JointSource,
  createLogGrid,
  DEFAULT_EXPORT_CONSTRAINTS,
  DEFAULT_LAYER_A,
  DEFAULT_MAX_HZ,
  DEFAULT_MIN_HZ,
  DEFAULT_PPO,
  layerAToFilters,
  sanitizeExportConstraints,
} from '../dsp/index.ts';
import {
  alignPlaybackStart,
  analyzeTrackLoudness,
  buildRoutingSnapshot,
  computeAudioSpectrumWeights,
  computeMusicMakeupDb,
  dbToLinear,
  DEFAULT_TRACK_TARGET_RMS_DB,
  MANUAL_MATCH_MAX_DB,
  MANUAL_MATCH_MIN_DB,
  masterDbToLinear,
  sliderToMasterDb,
  type ActiveBranchKey,
  type AuditionMode,
  type LoudnessMatchMode,
  type RoutingSnapshot,
  type TuningAudioContext,
} from './math.ts';
import { MediaSessionBridge } from './mediaSession.ts';
import { clampSweepOffsetDb } from './sweepMath.ts';
import { buildCrossfadedStereoLoop } from './smartLoopMath.ts';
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
  joint?: JointSource;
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
  exportConstraints?: ExportHardwareConstraints;
  tuningContext?: TuningAudioContext;
  loudnessMatchMode?: LoudnessMatchMode;
  manualMatchDb?: number;
}

export interface AudioEngineStatus {
  initialized: boolean;
  sampleRate: number;
  usingWorklet: boolean;
  activeBranch: ActiveBranchKey;
  auditionMode: AuditionMode;
  layerBBypassed: boolean;
  preview10Band: boolean;
  tuningContext: TuningAudioContext;
  loudnessMatchMode: LoudnessMatchMode;
  manualMatchDb: number;
  refinementHeadroomLocked: boolean;
  preampFullDb: number;
  preamp10BandDb: number;
  abMatchDb: number;
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  trackTrimDb: number;
  trackNormalizeEnabled: boolean;
  musicMakeupDb?: number;
  limiterReductionDb?: number;
  activePreampDb?: number;
  blindDeltaDb?: number;
}

interface FilterRackHandle {
  input: AudioNode;
  output: AudioNode;
  setFilters: (filters: readonly PEQFilter[], sampleRate: number, startAt?: number) => void;
  dispose: () => void;
}

/** Extra headroom (dB) reserved while Peak & Dip headroom lock is active so +4 dB Isi Dip never clips. */
export const REFINEMENT_DIP_HEADROOM_RESERVE_DB = 4.0;

// Round toward more attenuation if subtracting the reserve rounded upward.
function reserveHardwareHeadroom(base: number) {
  const reserved = base - REFINEMENT_DIP_HEADROOM_RESERVE_DB;
  return reserved + REFINEMENT_DIP_HEADROOM_RESERVE_DB > base
    ? reserved - Math.abs(reserved) * Number.EPSILON : reserved;
}

const PARAM_TAU_SEC = 0.02;
const CROSSFADE_SEC = 0.022;
const PREAMP_ATTACK_SEC = 0.01;

function stageBranchPreamp(ctx: AudioContext, gain: AudioParam, db: number): number {
  const now = ctx.currentTime;
  const target = dbToLinear(db);
  const level = gain.value;
  gain.cancelScheduledValues(now);
  gain.setValueAtTime(level, now);
  if (target < level) {
    const ready = now + PREAMP_ATTACK_SEC;
    gain.linearRampToValueAtTime(target, ready);
    return ready;
  }
  if (target > level) {
    // Also cover render-quantum alignment and a late message under normal delivery.
    gain.setTargetAtTime(target, now + CROSSFADE_SEC + 256 / ctx.sampleRate, PARAM_TAU_SEC);
  }
  return now;
}
const SWEEP_FADE_SEC = 0.025;
const CEILING_LINEAR = Math.pow(10, -0.5 / 20); // ~0.944 (-0.5 dBFS music clip guard)
const SWEEP_CEILING_LINEAR = Math.pow(10, -3.0 / 20); // ~0.708 (-3.0 dBFS dedicated test-tone ceiling)

function createClipGuardCurve(ceilingLinear: number = CEILING_LINEAR): Float32Array<ArrayBuffer> {
  const samples = 4096;
  const curve = new Float32Array(new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT));
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    // Bit-transparent linear below ceiling, hard clamp above ceiling
    curve[i] = Math.max(-ceilingLinear, Math.min(ceilingLinear, x));
  }
  return curve;
}

export function createOutputProtection(ctx: BaseAudioContext) {
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -0.5;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.06;

  const guard = ctx.createWaveShaper();
  guard.curve = createClipGuardCurve();
  guard.oversample = 'none';

  return { limiter, guard };
}

export function createWorkletRack(ctx: BaseAudioContext, maxSlots: number, initial?: PEQFilter[]): FilterRackHandle {
  const node = new AudioWorkletNode(ctx, RBJ_WORKLET_PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: {
      maxSlots,
      initialSlots: initial ? buildWorkletSlotCoeffs(initial, ctx.sampleRate, maxSlots) : undefined,
      rampMs: 20,
    },
  });

  let updateSeq = 0;

  return {
    input: node,
    output: node,
    setFilters: (filters, sampleRate, startAt) => {
      const slots = buildWorkletSlotCoeffs(filters, sampleRate, maxSlots);
      node.port.postMessage({ type: 'setCoeffs', seq: ++updateSeq, slots, rampMs: 20, startAt });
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

export class BijakLarasAudioEngine {
  private ctx: AudioContext | null = null;
  private workletBlobUrl: string | null = null;
  private usingWorklet = false;
  private initPromise: Promise<AudioContext> | null = null;

  // Shared bus nodes
  private trackTrimGain: GainNode | null = null;
  private musicMakeupGain: GainNode | null = null;
  private sweepInputGain: GainNode | null = null;
  private sweepTrimGain: GainNode | null = null;
  private sweepGateGain: GainNode | null = null;
  private sweepSafetyCeiling: WaveShaperNode | null = null;
  private preEqSum: GainNode | null = null;

  // Branch A: Enjin Penuh (Layer 0 + Layer A -> Layer B)
  private branchAPreamp: GainNode | null = null;
  private branchATonalRack: FilterRackHandle | null = null;
  private branchALayerBRack: FilterRackHandle | null = null;
  private branchACrossfade: GainNode | null = null;

  // Branch B: Pratonton PEQ 10-Band
  private branchBPreamp: GainNode | null = null;
  private branchB10BandRack: FilterRackHandle | null = null;
  private sentPEQ: PEQFilter[] = [];
  private branchBCrossfade: GainNode | null = null;

  // Shared post-EQ monitoring chain
  private postEqSum: GainNode | null = null;
  private abLoudnessMatchGain: GainNode | null = null;
  private masterVolumeGain: GainNode | null = null;
  private safetyLimiter: DynamicsCompressorNode | null = null;
  private clipGuard: WaveShaperNode | null = null;

  // Playback state
  // Prepared loops use song-relative offsets for the UI and clip-relative offsets for playback.
  private prepared: PreparedTrack | null = null;
  private get songDuration(): number {
    return this.prepared?.durationSec ?? this.audioBuffer?.duration ?? 0;
  }

  private audioBuffer: AudioBuffer | null = null;
  private fadingSource: AudioBufferSourceNode | null = null;
  private envelope: GainNode | null = null;
  private playbackSpan = 0;
  private playRequest = 0;
  private spectra = new Map<string, Float64Array | null>();
  private sourceNode: AudioBufferSourceNode | null = null;
  private isPlaying = false;
  private playOffsetSec = 0;
  private playStartedAtCtxTime = 0;
  private loopStartSec = 0;
  private loopEndSec: number | null = null;
  private trackTrimDb = 0;
  private trackPeakDb = 0;
  private hasTrackPeak = false;
  private trackNormalizeEnabled = true;
  /** Monotonic cancellation token preventing late-resolving decodeAudioData from overwriting newer tracks. */
  private loadSessionId = 0;

  // Engine monitoring controls (never in DSP math)
  private masterVolumeDb = sliderToMasterDb(0.9);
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
  private exportConstraints: ExportHardwareConstraints = DEFAULT_EXPORT_CONSTRAINTS;
  private tuningContext: TuningAudioContext = 'compareAB';
  private loudnessMatchMode: LoudnessMatchMode = 'auto';
  private manualMatchDb = 0;
  private refinementHeadroomLocked = false;
  private hardwareRefinement = false;
  private tunedSweepLockSnapshot: { preview10Band: boolean; layerBBypassed: boolean } | null = null;
  private lockedBranchAPreampDb: number | null = null;
  private lockedAbMatchDb: number | null = null;
  private lockedMusicMakeupDb: number | null = null;
  private lastSnapshot: RoutingSnapshot | null = null;
  private lastConsolidationSig: string | null = null;
  private lastConsolidationRate: number | null = null;
  private lastConsolidationResult: ConsolidationResult | null = null;
  private routingApplyCount = 0;
  private consolidationComputeCount = 0;
  private activeSpectrumWeights: Float64Array | null = null;
  private trackTitle = '';
  private mediaArtist = 'Bijak Laras';
  private externalPlaybackListener: ((isPlaying: boolean, currentTimeSec: number) => void) | null =
    null;
  private readonly mediaSession: MediaSessionBridge;
  public externalPlayRequest: (() => void) | null = null;

  constructor() {
    this.mediaSession = new MediaSessionBridge({
      currentPosition: () => this.getCurrentTimeSec(),
      play: () => {
        recordDiagnostic('audio.media_action', { action: 'play' });
        if (!this.audioBuffer || this.isPlaying) return;
        if (this.externalPlayRequest) return this.externalPlayRequest();
        void this.play().then(() => {
          this.externalPlaybackListener?.(this.isPlaying, this.getCurrentTimeSec());
        });
      },
      pause: () => {
        recordDiagnostic('audio.media_action', { action: 'pause' });
        if (!this.isPlaying) return;
        this.pause();
        this.externalPlaybackListener?.(false, this.getCurrentTimeSec());
      },
      stop: () => {
        recordDiagnostic('audio.media_action', { action: 'stop' });
        if (!this.isPlaying) return;
        this.pause();
        this.externalPlaybackListener?.(false, this.getCurrentTimeSec());
      },
      seekTo: (timeSec) => {
        if (!this.audioBuffer) return;
        this.seek(timeSec);
        this.externalPlaybackListener?.(this.isPlaying, this.getCurrentTimeSec());
      },
    });
  }

  public setExternalPlaybackListener(
    listener: ((isPlaying: boolean, currentTimeSec: number) => void) | null,
  ): void {
    this.externalPlaybackListener = listener;
  }

  public setMediaArtist(artist: string): void {
    this.mediaArtist = artist.trim() || 'Bijak Laras';
    if (this.trackTitle) {
      this.mediaSession.setMetadata(this.trackTitle, this.mediaArtist);
    }
  }

  public getActiveSpectrumWeights(): Float64Array | null {
    return this.activeSpectrumWeights;
  }

  private spectrumFor(start: number, end: number | null) {
    if (!this.audioBuffer) return null;
    const audio = this.audioBuffer;
    const key = start + '/' + end;
    const hit = this.spectra.has(key);
    if (!hit) {
      const channels = Array.from({length:audio.numberOfChannels}, (_,i)=>audio.getChannelData(i));
      if (this.spectra.size >= 32) this.spectra.delete(this.spectra.keys().next().value!);
      this.spectra.set(key, computeAudioSpectrumWeights(channels,audio.sampleRate,this.eqState.freqs,start,end));
    }
    recordDiagnostic('loop.cache',{hit});
    return this.spectra.get(key) ?? null;
  }

  public prepareSpectra(windows: Record<'bass'|'vocal'|'treble', {startSec:number;endSec:number}>) {
    for (const key of ['bass','vocal','treble'] as const) {
      this.spectrumFor(windows[key].startSec, windows[key].endSec);
    }
  }

  private recomputeActiveSpectrumWeights(): void {
    this.activeSpectrumWeights = this.spectrumFor(this.loopStartSec,this.loopEndSec);
  }

  /**
   * Lazily constructs the AudioContext + shared EQ audio graph and resumes it
   * inside a user gesture (satisfying browser autoplay policies).
   */
  public async ensureContext(): Promise<AudioContext> {
    const needsResume = (state: string) => state === 'suspended' || state === 'interrupted';

    // An in-flight initialization must finish before the context is usable.
    // initializeGraph() assigns `this.ctx` before the worklet and graph are wired, so a
    // concurrent caller arriving mid-init would otherwise short-circuit on a half-built
    // context and a follow-up play() could silently no-op.
    if (this.initPromise) {
      const ctx = await this.initPromise;
      if (ctx.state !== 'closed') {
        if (needsResume(ctx.state)) {
          await ctx.resume();
        }
        return ctx;
      }
      if (this.ctx === ctx) {
        this.teardownGraphForRecreation();
      }
    }

    if (this.ctx) {
      if (this.ctx.state === 'closed') {
        this.teardownGraphForRecreation();
      } else {
        if (needsResume(this.ctx.state)) {
          await this.ctx.resume();
        }
        return this.ctx;
      }
    }

    const init = this.initializeGraph().catch((err) => {
      this.teardownGraphForRecreation();
      throw err;
    });
    this.initPromise = init;
    try {
      const ctx = await init;
      if (needsResume(ctx.state)) {
        await ctx.resume();
      }
      return ctx;
    } finally {
      if (this.initPromise === init) {
        this.initPromise = null;
      }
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
    recordDiagnostic('audio.context', { state: ctx.state, sampleRate: ctx.sampleRate });
    ctx.addEventListener('statechange', () => {
      recordDiagnostic('audio.context', { state: ctx.state, sampleRate: ctx.sampleRate, playing: this.isPlaying });
    });

    // Attempt to load exact RBJ AudioWorkletProcessor via local Blob URL
    let workletReady = false;
    if (typeof AudioWorkletNode !== 'undefined' && ctx.audioWorklet) {
      try {
        this.workletBlobUrl = await registerRbjEqWorklet(ctx);
        workletReady = true;
      } catch (err) {
        if (import.meta.env.DEV) {
          console.warn(
            '[Bijak Laras] AudioWorklet RBJ tidak tersedia, bertukar ke IIR RBJ.',
            err,
          );
        }
      }
    } else if (import.meta.env.DEV) {
      console.warn(
        '[Bijak Laras] AudioWorklet tidak disokong pelayar ini, menggunakan IIR RBJ.',
      );
    }
    this.usingWorklet = workletReady;
    recordDiagnostic('audio.engine', { worklet: workletReady, sampleRate: ctx.sampleRate });

    // Input bus nodes
    this.trackTrimGain = ctx.createGain();
    this.trackTrimGain.gain.value = this.trackNormalizeEnabled ? dbToLinear(this.trackTrimDb) : 1;

    this.musicMakeupGain = ctx.createGain();
    this.musicMakeupGain.gain.value = 1;

    this.sweepInputGain = ctx.createGain();
    this.sweepInputGain.gain.value = 1;

    this.sweepTrimGain = ctx.createGain();
    // Sweep buffers synthesized by sweepMath.ts are already calibrated to -28 dBFS RMS;
    // sweepTrimGain applies only the safe bounded Paras Sweep offset (0..+12 dB).
    this.sweepTrimGain.gain.value = dbToLinear(this.sweepOffsetDb);

    this.sweepGateGain = ctx.createGain();
    this.sweepGateGain.gain.value = 1;

    // Dedicated test-tone safety ceiling (-3.0 dBFS), independent of the downstream music limiter
    this.sweepSafetyCeiling = ctx.createWaveShaper();
    this.sweepSafetyCeiling.curve = createClipGuardCurve(SWEEP_CEILING_LINEAR);
    this.sweepSafetyCeiling.oversample = 'none';

    this.preEqSum = ctx.createGain();
    this.preEqSum.gain.value = 1;

    // Wire both music & sweep inputs into the single shared pre-EQ sum node
    // (musicMakeupGain sits ONLY on the music bus so sweep calibration stays untouched)
    this.trackTrimGain.connect(this.musicMakeupGain);
    this.musicMakeupGain.connect(this.preEqSum);
    this.sweepInputGain.connect(this.sweepTrimGain);
    this.sweepTrimGain.connect(this.sweepGateGain);
    this.sweepGateGain.connect(this.sweepSafetyCeiling);
    this.sweepSafetyCeiling.connect(this.preEqSum);

    // Branch A: Enjin Penuh (Layer 0 + Layer A -> Layer B)
    this.branchAPreamp = ctx.createGain();
    this.branchATonalRack = workletReady
      ? createWorkletRack(ctx, 16)
      : createIirRack(ctx, 16);
    this.branchALayerBRack = workletReady
      ? createWorkletRack(ctx, 10)
      : createIirRack(ctx, 10);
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
      : createIirRack(ctx, 10);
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
    const { limiter, guard } = createOutputProtection(ctx);
    this.safetyLimiter = limiter;
    this.clipGuard = guard;

    this.postEqSum.connect(this.abLoudnessMatchGain);
    this.abLoudnessMatchGain.connect(this.masterVolumeGain);
    this.masterVolumeGain.connect(this.safetyLimiter);
    this.safetyLimiter.connect(this.clipGuard);
    this.clipGuard.connect(ctx.destination);

    this.applyRoutingToGraph();
    return ctx;
  }

  /**
   * Switch to a precomputed window without reading the file or running another FFT.
   */
  public async activateClip(name: string, track: PreparedTrack, key: keyof PreparedTrack['clips']) {
    const id = ++this.loadSessionId;
    const clip = track.clips[key];
    const { durationSec, sampleRate, trimDb, peakDb } = track;
    const playing = this.isPlaying;
    this.spectra.clear();
    this.prepared = track;
    this.audioBuffer = clip.buffer;
    this.playOffsetSec = this.loopStartSec = clip.startSec;
    this.loopEndSec = clip.endSec;
    this.trackTitle = name;
    this.trackTrimDb = trimDb;
    this.trackPeakDb = peakDb;
    this.hasTrackPeak = true;
    this.updateTrackTrimNode();
    this.activeSpectrumWeights = clip.weights;
    this.applyRoutingToGraph();
    this.mediaSession.setMetadata(name, this.mediaArtist);
    this.mediaSession.setPosition({ duration: durationSec, position: clip.startSec });
    if (playing) await this.play();
    return id === this.loadSessionId ? { name, durationSec, sampleRate, trimDb, peakDb } : null;
  }

  public getAudioBuffer(): AudioBuffer | null {
    return this.audioBuffer;
  }

  /**
   * Decodes a local audio file completely in device memory (FLAC/WAV/MP3/M4A/OGG
   * according to browser decoder support) and calculates safe track RMS loudness trim.
   * Returns `null` if a newer `loadAudioFile()` call superseded this decode before completion.
   */
  public async loadAudioFile(
    file: File,
    initialWindow?: { startSec: number; endSec: number },
    canCommit: () => boolean = () => true,
  ): Promise<LoadedTrackMeta | null> {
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
      const started = performance.now();
      decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      recordDiagnostic('audio.decode', {ms:performance.now()-started});
    } catch {
      if (sessionId !== this.loadSessionId) {
        return null;
      }
      throw new Error(
        `Format fail "${file.name}" tidak disokong atau rosak pada pelayar ini. Cuba fail FLAC, WAV, MP3, M4A, atau OGG.`,
      );
    }
    if (sessionId !== this.loadSessionId || !canCommit()) {
      return null;
    }

    const wasPlaying = this.isPlaying;
    this.stopSourceNode();

    this.prepared = null;
    this.audioBuffer = decoded;
    this.playOffsetSec = this.loopStartSec = initialWindow?.startSec ?? 0;
    this.loopEndSec = initialWindow?.endSec ?? null;

    const channels: Float32Array[] = [];
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      channels.push(decoded.getChannelData(ch));
    }
    const analysis = analyzeTrackLoudness(channels, DEFAULT_TRACK_TARGET_RMS_DB);
    this.trackTrimDb = analysis.trimDb;
    this.trackPeakDb = analysis.peakDb;
    this.hasTrackPeak = true;
    this.trackTitle = file.name;
    this.updateTrackTrimNode();

    // Compute real musical K-weighted spectrum for accurate A/B loudness matching
    this.spectra.clear();
    this.recomputeActiveSpectrumWeights();
    this.applyRoutingToGraph();

    this.mediaSession.setMetadata(this.trackTitle, this.mediaArtist);
    this.mediaSession.setPosition({ duration: decoded.duration, position: this.playOffsetSec });

    if (wasPlaying) {
      await this.play();
      if (sessionId !== this.loadSessionId) {
        return null;
      }
    }

    return {
      name: file.name,
      durationSec: decoded.duration,
      sampleRate: decoded.sampleRate || ctx.sampleRate,
      trimDb: analysis.trimDb,
      peakDb: analysis.peakDb,
    };
  }

  public async play(fadeInSec: number = 0.018): Promise<void> {
    const request = ++this.playRequest;
    const ctx = await this.ensureContext();
    if (request !== this.playRequest || !this.audioBuffer || !this.trackTrimGain) {
      return;
    }

    const duration = this.songDuration;
    let startAt = this.playOffsetSec;
    const isSubWindowLoop =
      this.loopEndSec !== null &&
      this.loopEndSec > this.loopStartSec &&
      (this.loopStartSec > 0.01 || this.loopEndSec < duration - 0.01);

    if (isSubWindowLoop && this.loopEndSec !== null) {
      if (startAt < this.loopStartSec || startAt >= this.loopEndSec) {
        startAt = this.loopStartSec;
      }
    } else if (startAt >= duration || startAt < 0) {
      startAt = 0;
    }

    const source = ctx.createBufferSource();
    source.loop = true;

    let bufferStartOffset = startAt;
    if (this.prepared) {
      source.buffer = this.audioBuffer;
      source.loopStart = 0;
      source.loopEnd = this.audioBuffer.duration;
      bufferStartOffset = Math.max(0, Math.min(source.loopEnd - 0.001, startAt - this.loopStartSec));
    } else if (isSubWindowLoop && this.loopEndSec !== null && typeof ctx.createBuffer === 'function') {
      const channels: Float32Array[] = [];
      for (let ch = 0; ch < this.audioBuffer.numberOfChannels; ch++) {
        channels.push(this.audioBuffer.getChannelData(ch));
      }
      const xfadeChannels = buildCrossfadedStereoLoop(
        channels,
        this.audioBuffer.sampleRate,
        this.loopStartSec,
        Math.min(this.loopEndSec, duration),
        18,
      );
      if (xfadeChannels.length > 0 && xfadeChannels[0]!.length > 0) {
        const loopBuf = ctx.createBuffer(
          xfadeChannels.length,
          xfadeChannels[0]!.length,
          this.audioBuffer.sampleRate,
        );
        for (let ch = 0; ch < xfadeChannels.length; ch++) {
          loopBuf.getChannelData(ch).set(xfadeChannels[ch]!);
        }
        source.buffer = loopBuf;
        source.loopStart = 0;
        source.loopEnd = loopBuf.duration;
        bufferStartOffset = Math.max(
          0,
          Math.min(loopBuf.duration - 0.001, startAt - this.loopStartSec),
        );
      } else {
        source.buffer = this.audioBuffer;
        source.loopStart = this.loopStartSec;
        source.loopEnd = Math.min(this.loopEndSec, duration);
      }
    } else {
      source.buffer = this.audioBuffer;
      if (this.loopEndSec !== null && this.loopEndSec > this.loopStartSec) {
        source.loopStart = this.loopStartSec;
        source.loopEnd = Math.min(this.loopEndSec, duration);
      } else {
        source.loopStart = 0;
        source.loopEnd = duration;
      }
    }

    // Align start time to an integer audio sample frame to avoid fractional-sample resampling
    // attenuation at high frequencies on 44.1 kHz / 48 kHz tracks.
    const startAtCtx = alignPlaybackStart(ctx.currentTime, ctx.sampleRate, 0.004);
    const env = ctx.createGain();
    if (fadeInSec > 0) {
      env.gain.setValueAtTime(0, startAtCtx);
      env.gain.linearRampToValueAtTime(1, startAtCtx + fadeInSec);
    } else {
      env.gain.setValueAtTime(1, startAtCtx);
    }

    source.connect(env);
    env.connect(this.trackTrimGain);
    source.onended = () => {
      if (this.fadingSource === source) this.fadingSource = null;
      try {
        env.disconnect();
      } catch {
        // Ignore already disconnected node
      }
    };
    this.stopSourceNode(startAtCtx + fadeInSec);
    source.start(startAtCtx, bufferStartOffset);
    this.envelope = env;
    this.playbackSpan = source.loopEnd - source.loopStart;
    if (source.buffer !== this.audioBuffer || this.prepared) startAt = this.loopStartSec + bufferStartOffset;

    this.sourceNode = source;
    this.playOffsetSec = startAt;
    this.playStartedAtCtxTime = startAtCtx;
    this.isPlaying = true;
    recordDiagnostic('audio.play', { position: startAt, sampleRate: ctx.sampleRate, worklet: this.usingWorklet });
    this.mediaSession.playing();
    this.mediaSession.setPosition({ duration, position: startAt });
  }

  public pause(): void {
    this.playRequest++;
    if (!this.isPlaying) return;
    this.playOffsetSec = this.getCurrentTimeSec();
    this.stopSourceNode();
    this.isPlaying = false;
    recordDiagnostic('audio.pause', { position: this.playOffsetSec });
    this.mediaSession.paused();
    if (this.audioBuffer) {
      this.mediaSession.setPosition({
        duration: this.songDuration,
        position: this.playOffsetSec,
      });
    }
  }

  public seek(sec: number): void {
    if (!this.audioBuffer) return;
    if (!Number.isFinite(sec)) return;
    const start = this.loopStartSec;
    const end = this.prepared ? start + this.audioBuffer.duration : (this.loopEndSec ?? this.songDuration);
    const clamped = Math.max(start, Math.min(sec, end - .001));
    recordDiagnostic('audio.seek',{position:clamped, clamped:sec!==clamped, playing:this.isPlaying});
    if (Math.abs(this.getCurrentTimeSec()-clamped)<.0001) return;
    this.playStartedAtCtxTime = this.ctx?.currentTime ?? 0;
    this.playOffsetSec = clamped;
    this.mediaSession.setPosition({
      duration: this.songDuration,
      position: clamped,
    });
    if (this.isPlaying) {
      void this.play(0.015);
    }
  }

  /**
   * Configures a seamless stereo-crossfaded loop window (Smart Loop; null = full track loop).
   * Always rebuilds the crossfaded loop slice cleanly with a short 18 ms fade-in while playing.
   * When `restartFromWindowStart` is true, jumps to `loopStartSec` even if current playback
   * position already falls within the window.
   */
  public setLoopWindow(
    startSec: number,
    endSec: number | null,
    restartFromWindowStart: boolean = false,
  ): boolean {
    // Prepared clips contain no whole-song PCM. The caller must load the file
    // before requesting a whole track. Reject atomically to keep UI in sync.
    if (!this.audioBuffer || (this.prepared && endSec === null)) return false;
    const currentPos = this.getCurrentTimeSec();
    const duration = this.songDuration;
    if (this.prepared) {
      const clip = Object.values(this.prepared.clips).find(c => c.startSec === startSec && c.endSec === endSec);
      if (!clip) return false;
      this.audioBuffer = clip.buffer;
      this.activeSpectrumWeights = clip.weights;
    }
    this.loopStartSec = Math.max(0, startSec);
    this.loopEndSec =
      endSec !== null && endSec > this.loopStartSec
        ? Math.min(endSec, duration > 0 ? duration : endSec)
        : null;

    if (!this.prepared) this.recomputeActiveSpectrumWeights();
    if (!this.refinementHeadroomLocked) {
      this.applyRoutingToGraph();
    }

    const effectiveEnd = this.loopEndSec ?? duration;
    const insideWindow =
      !restartFromWindowStart && currentPos >= this.loopStartSec && currentPos < effectiveEnd;

    if (this.isPlaying) {
      this.playOffsetSec = insideWindow ? currentPos : this.loopStartSec;
      void this.play(0.018);
    } else if (!insideWindow) {
      this.playOffsetSec = this.loopStartSec;
      this.mediaSession.setPosition({ duration, position: this.playOffsetSec });
    }
    return true;
  }

  public setTrackNormalizeEnabled(enabled: boolean): void {
    this.trackNormalizeEnabled = enabled;
    this.updateTrackTrimNode();
    this.updateMusicMakeupNode();
  }

  private updateTrackTrimNode(): void {
    if (!this.ctx || !this.trackTrimGain) return;
    const target = this.trackNormalizeEnabled ? dbToLinear(this.trackTrimDb) : 1;
    this.trackTrimGain.gain.setTargetAtTime(target, this.ctx.currentTime, PARAM_TAU_SEC);
  }

  private computePeakSafeMakeupDb(): number {
    const refFloor = this.lastSnapshot?.refFloorMidbandDb ?? 0;
    if (!this.hasTrackPeak) {
      return computeMusicMakeupDb(refFloor, this.trackNormalizeEnabled);
    }
    const effectiveTrimDb = this.trackNormalizeEnabled ? this.trackTrimDb : 0;
    const maxPostPreampPeakDb = this.lastSnapshot?.maxCandidatePeakDb ?? 0;
    return computeMusicMakeupDb(refFloor, this.trackNormalizeEnabled, {
      trackPeakDb: this.trackPeakDb,
      effectiveTrimDb,
      maxPostPreampPeakDb,
    });
  }

  private updateMusicMakeupNode(): void {
    if (!this.ctx || !this.musicMakeupGain) return;
    const makeupDb =
      this.refinementHeadroomLocked && this.lockedMusicMakeupDb !== null
        ? this.lockedMusicMakeupDb
        : this.computePeakSafeMakeupDb();
    this.musicMakeupGain.gain.setTargetAtTime(
      dbToLinear(makeupDb),
      this.ctx.currentTime,
      PARAM_TAU_SEC,
    );
  }

  /**
   * Atomically updates EQ filters, audition mode, Layer B bypass, 10-band preview,
   * loudness matching options, and consolidation mode in a single graph pass.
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
    if (input.exportConstraints !== undefined) {
      this.exportConstraints = sanitizeExportConstraints(input.exportConstraints);
    }
    if (input.tuningContext !== undefined) {
      this.tuningContext = input.tuningContext;
    }
    if (input.loudnessMatchMode !== undefined) {
      this.loudnessMatchMode = input.loudnessMatchMode;
    }
    if (input.manualMatchDb !== undefined && Number.isFinite(input.manualMatchDb)) {
      this.manualMatchDb = Math.min(
        Math.max(input.manualMatchDb, MANUAL_MATCH_MIN_DB),
        MANUAL_MATCH_MAX_DB,
      );
    }
    this.applyRoutingToGraph();
  }

  /**
   * Updates context-aware loudness matching options (`liveLaras` vs `compareAB`, `auto`/`off`/`manual`).
   */
  public setLoudnessMatchOptions(options: {
    tuningContext?: TuningAudioContext;
    loudnessMatchMode?: LoudnessMatchMode;
    manualMatchDb?: number;
  }): void {
    this.updateRouting(options);
  }

  /**
   * Schedules a brief, symmetrical 36 ms midpoint fade (`1.0 -> 0.5 -> 1.0`) on `postEqSum`
   * during Blind Pick / ABX slot switches so identical slots (catch trials / X===A) sound
   * acoustically indistinguishable in switching behavior from different slots.
   */
  public pulseBlindSwitchTransition(): void {
    if (!this.ctx || !this.postEqSum) return;
    const now = this.ctx.currentTime;
    const halfSec = 0.018;
    const g = this.postEqSum.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0.5, now + halfSec);
    g.linearRampToValueAtTime(1.0, now + halfSec * 2);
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

  public getConsolidationComputeCount(): number {
    return this.consolidationComputeCount;
  }

  public isRefinementHeadroomLocked(): boolean {
    return this.refinementHeadroomLocked;
  }

  public isTunedSweepLocked(): boolean {
    return this.tunedSweepLockSnapshot !== null;
  }

  public getRoutingFlags(): {
    auditionMode: AuditionMode;
    preview10Band: boolean;
    layerBBypassed: boolean;
  } {
    return {
      auditionMode: this.auditionMode,
      preview10Band: this.preview10Band,
      layerBBypassed: this.layerBBypassed,
    };
  }

  /**
   * Engages Tuned Sweep Lock (v1.0.2) when starting a resonance sweep or recheck:
   *  - Saves the previous `preview10Band` and `layerBBypassed` flags once per sweep session.
   *  - Use the selected hardware fit when requested, or the direct reference for diagnostics.
   */
  public engageTunedSweepLock(hardware = false): { preview10Band: boolean; layerBBypassed: boolean } {
    if (this.tunedSweepLockSnapshot === null) {
      this.tunedSweepLockSnapshot = {
        preview10Band: this.preview10Band,
        layerBBypassed: this.layerBBypassed,
      };
    }
    this.updateRouting({
      auditionMode: 'tuned',
      preview10Band: hardware,
      layerBBypassed: false,
    });
    return { ...this.tunedSweepLockSnapshot };
  }

  /**
   * Releases Tuned Sweep Lock (e.g. when leaving Peak & Dip mode) and optionally restores
   * the previously saved `preview10Band` and `layerBBypassed` flags.
   */
  public releaseTunedSweepLock(
    restorePrevious: boolean = true,
  ): { preview10Band: boolean; layerBBypassed: boolean } | null {
    const prev = this.tunedSweepLockSnapshot;
    this.tunedSweepLockSnapshot = null;
    if (prev !== null && restorePrevious) {
      this.updateRouting({
        preview10Band: prev.preview10Band,
        layerBBypassed: prev.layerBBypassed,
      });
    }
    return prev;
  }

  /**
   * Locks a static temporary headroom/preamp & A/B match reference during Peak/Dip refinement:
   *  - Reserves an extra `-4.0 dB` (`REFINEMENT_DIP_HEADROOM_RESERVE_DB`) so live +4 dB Isi Dip
   *    auditions never clip or trigger the safety limiter even near maximum volume.
   *  - Hardware edits keep fitting, with frozen match and attenuation-only safety adjustments.
   *  - Direct reference edits defer fitting until unlock.
   */
  public setRefinementHeadroomLock(locked: boolean, hardware = false): void {
    if (this.refinementHeadroomLocked === locked) return;
    this.hardwareRefinement = locked && hardware;

    if (locked) {
      if (!this.lastSnapshot) {
        this.applyRoutingToGraph();
      }
      const basePreampDb = this.lastSnapshot?.branches[hardware ? "preview10Band" : "fullEngine"].preampDb ?? 0;
      this.lockedBranchAPreampDb = hardware ? reserveHardwareHeadroom(basePreampDb) : basePreampDb - REFINEMENT_DIP_HEADROOM_RESERVE_DB;
      this.lockedAbMatchDb = this.lastSnapshot?.active.abMatchDb ?? 0;
      this.lockedMusicMakeupDb = this.computePeakSafeMakeupDb();
      this.refinementHeadroomLocked = true;
      this.applyRoutingToGraph();
    } else {
      this.refinementHeadroomLocked = false;
      this.lockedBranchAPreampDb = null;
      this.lockedAbMatchDb = null;
      this.lockedMusicMakeupDb = null;
      this.applyRoutingToGraph();
    }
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
   * Returns the post-EQ shared input bus node for Peak & Dip sweep/warble/noise generators.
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
   * Resets sweep level offset safely back to 0 dB whenever a new Peak & Dip session starts.
   */
  public resetSweepTrimOffset(): void {
    this.setSweepTrimOffsetDb(0);
  }

  /**
   * Smooth 25ms fade-in/out helper on the sweep bus gate for tone starts/stops.
   */
  public setSweepGateOpen(open: boolean, fadeSec: number = SWEEP_FADE_SEC): void {
    if (!this.ctx || !this.sweepGateGain) return;
    const now = this.ctx.currentTime;
    const dur = Math.max(0.005, fadeSec);
    this.sweepGateGain.gain.cancelScheduledValues(now);
    this.sweepGateGain.gain.setValueAtTime(this.sweepGateGain.gain.value, now);
    this.sweepGateGain.gain.linearRampToValueAtTime(open ? 1 : 0, now + dur);
  }

  private applyRoutingToGraph(): void {
    this.routingApplyCount++;
    const sampleRate = this.ctx?.sampleRate ?? 48000;

    // Direct headroom-locked refinement path:
    //  - Keep static preamp & A/B loudness match frozen so ear comparisons are not fooled
    //  - Audition Layer B directly on Branch A (never 10-band consolidated preview)
    //  - Defer heavy consolidation & auto-preamp recalculation until confirmation/unlock
    if (this.refinementHeadroomLocked && !this.hardwareRefinement) {
      if (
        !this.ctx ||
        !this.branchAPreamp ||
        !this.branchATonalRack ||
        !this.branchALayerBRack ||
        !this.branchACrossfade ||
        !this.branchBCrossfade ||
        !this.abLoudnessMatchGain
      ) {
        return;
      }

      const now = this.ctx.currentTime;
      const activeLayer0 = this.eqState.layer0Filters.filter(
        (f) => f.enabled && Math.abs(f.gain) > 1e-9,
      );
      const activeLayerA = layerAToFilters(this.eqState.layerA);
      const activeLayerB = this.eqState.layerBFilters.filter(
        (f) => f.enabled && Math.abs(f.gain) > 1e-9,
      );

      let branchATonalFilters: PEQFilter[];
      let branchALayerBFilters: PEQFilter[];

      if (this.auditionMode === 'raw') {
        branchATonalFilters = [];
        branchALayerBFilters = [];
      } else if (this.auditionMode === 'ief2025Base') {
        branchATonalFilters = activeLayer0;
        branchALayerBFilters = [];
      } else if (this.layerBBypassed) {
        branchATonalFilters = [...activeLayer0, ...activeLayerA];
        branchALayerBFilters = [];
      } else {
        branchATonalFilters = [...activeLayer0, ...activeLayerA];
        branchALayerBFilters = activeLayerB;
      }

      const lockedPreampDb = this.lockedBranchAPreampDb ?? 0;
      const lockedMatchDb = this.lockedAbMatchDb ?? 0;

      const startAt = stageBranchPreamp(this.ctx, this.branchAPreamp.gain, lockedPreampDb);
      this.branchATonalRack.setFilters(branchATonalFilters, sampleRate, startAt);
      this.branchALayerBRack.setFilters(branchALayerBFilters, sampleRate, startAt);

      // Force Branch A live rack while refining
      this.branchACrossfade.gain.cancelScheduledValues(now);
      this.branchACrossfade.gain.setValueAtTime(this.branchACrossfade.gain.value, now);
      this.branchACrossfade.gain.linearRampToValueAtTime(1, now + CROSSFADE_SEC);

      this.branchBCrossfade.gain.cancelScheduledValues(now);
      this.branchBCrossfade.gain.setValueAtTime(this.branchBCrossfade.gain.value, now);
      this.branchBCrossfade.gain.linearRampToValueAtTime(0, now + CROSSFADE_SEC);

      this.abLoudnessMatchGain.gain.setTargetAtTime(dbToLinear(lockedMatchDb), now, PARAM_TAU_SEC);
      this.updateMusicMakeupNode();
      return;
    }

    const consolidationInput = {
      joint: this.eqState.joint,
      layer0Filters: this.eqState.layer0Filters,
      layerA: this.eqState.layerA,
      layerBFilters: this.eqState.layerBFilters,
      freqs: this.eqState.freqs,
      mode: this.consolidationMode,
      constraints: this.exportConstraints,
      sampleRate,
    };
    const sig = buildConsolidationSignature(consolidationInput);
    let cachedConsolidation = this.lastConsolidationResult;
    const needsConsolidation =
      !cachedConsolidation ||
      this.lastConsolidationRate !== sampleRate ||
      (this.preview10Band && this.lastConsolidationSig !== sig);
    if (needsConsolidation) {
      cachedConsolidation = consolidatePEQ(consolidationInput);
      this.consolidationComputeCount++;
      this.lastConsolidationSig = sig;
      this.lastConsolidationRate = sampleRate;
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
      constraints: this.exportConstraints,
      sampleRate,
      precomputedConsolidation: cachedConsolidation ?? undefined,
      spectrumWeights: this.activeSpectrumWeights,
      tuningContext: this.tuningContext,
      loudnessMatchMode: this.loudnessMatchMode,
      manualMatchDb: this.manualMatchDb,
    });
    this.lastSnapshot = snapshot;
    if (this.hardwareRefinement) {
      this.lockedBranchAPreampDb = Math.min(this.lockedBranchAPreampDb ?? 0,
        reserveHardwareHeadroom(snapshot.branches.preview10Band.preampDb));
    }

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

    // Configure Branch A (Enjin Penuh / Asas IEF 2025 / Asal / Layer B bypass)
    const activeLayer0 = this.eqState.layer0Filters.filter(
      (f) => f.enabled && Math.abs(f.gain) > 1e-9,
    );
    const activeLayerB = this.eqState.layerBFilters.filter(
      (f) => f.enabled && Math.abs(f.gain) > 1e-9,
    );

    let branchATonalFilters: PEQFilter[];
    let branchALayerBFilters: PEQFilter[];
    let branchAPreampDb: number;

    if (this.auditionMode === 'raw') {
      branchATonalFilters = [];
      branchALayerBFilters = [];
      branchAPreampDb = snapshot.branches.raw.preampDb;
    } else if (this.auditionMode === 'ief2025Base') {
      branchATonalFilters = activeLayer0;
      branchALayerBFilters = [];
      branchAPreampDb = snapshot.branches.ief2025Base.preampDb;
    } else if (this.layerBBypassed) {
      branchATonalFilters = snapshot.branches.layerBBypass.filters;
      branchALayerBFilters = [];
      branchAPreampDb = snapshot.branches.layerBBypass.preampDb;
    } else {
      branchATonalFilters = snapshot.branches.layerBBypass.filters;
      branchALayerBFilters = activeLayerB;
      branchAPreampDb = snapshot.branches.fullEngine.preampDb;
    }

    const startA = stageBranchPreamp(this.ctx, this.branchAPreamp.gain, branchAPreampDb);
    this.branchATonalRack.setFilters(branchATonalFilters, sampleRate, startA);
    this.branchALayerBRack.setFilters(branchALayerBFilters, sampleRate, startA);

    // Configure Branch B (Pratonton PEQ 10-Band)
    const startB = stageBranchPreamp(this.ctx, this.branchBPreamp.gain,
      this.lockedBranchAPreampDb ?? snapshot.branches.preview10Band.preampDb);
    this.branchB10BandRack.setFilters(snapshot.branches.preview10Band.filters, sampleRate, startB);
    this.sentPEQ = snapshot.branches.preview10Band.filters.map(f => ({...f}));

    // Smooth ~22ms crossfade between Branch A and Branch B
    const useBranchB = snapshot.activeBranch === 'preview10Band';
    this.branchACrossfade.gain.cancelScheduledValues(now);
    this.branchACrossfade.gain.setValueAtTime(this.branchACrossfade.gain.value, now);
    this.branchACrossfade.gain.linearRampToValueAtTime(useBranchB ? 0 : 1, now + CROSSFADE_SEC);

    this.branchBCrossfade.gain.cancelScheduledValues(now);
    this.branchBCrossfade.gain.setValueAtTime(this.branchBCrossfade.gain.value, now);
    this.branchBCrossfade.gain.linearRampToValueAtTime(useBranchB ? 1 : 0, now + CROSSFADE_SEC);

    // Apply A/B Loudness Match gain and music-only EQ floor makeup gain
    this.abLoudnessMatchGain.gain.setTargetAtTime(
      dbToLinear(this.lockedAbMatchDb ?? snapshot.active.abMatchDb),
      now,
      PARAM_TAU_SEC,
    );
    this.updateMusicMakeupNode();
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
        ? Math.min(this.loopEndSec, this.songDuration)
        : this.songDuration;
    const span = this.playbackSpan > 0 ? this.playbackSpan : Math.max(loopEnd - loopStart, 0.001);
    const pos = this.playOffsetSec + elapsed;

    if (pos < loopStart + span) {
      return pos;
    }
    return loopStart + ((pos - loopStart) % span);
  }

  public async checkDevice() {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') throw new Error('Start playback first');
    const worklet = this.usingWorklet;
    const filters = benchmarkFilters();
    const rack = worklet ? createWorkletRack(ctx,16,filters) : createIirRack(ctx,16);
    try {
      if (!worklet) rack.setFilters(filters,ctx.sampleRate);
      return {worklet,...await deviceProbe(ctx,rack)};
    } finally {
      rack.dispose();
    }
  }

  public captureActivePEQ() {
    if (this.ctx?.state !== "running" || this.refinementHeadroomLocked ||
        this.lastSnapshot?.activeBranch !== "preview10Band" ||
        this.branchBCrossfade?.gain.value !== 1 || this.branchACrossfade?.gain.value !== 0 ||
        !this.branchBPreamp) return null;
    return { filters: this.sentPEQ, rate: this.ctx.sampleRate, worklet: this.usingWorklet,
      preampDb: 20 * Math.log10(this.branchBPreamp.gain.value) };
  }

  public captureMusicPath() {
    const snap = this.lastSnapshot;
    if (!this.ctx || !snap || this.refinementHeadroomLocked) return null;
    const preview = snap.activeBranch === 'preview10Band';
    const preamp = preview ? this.branchBPreamp : this.branchAPreamp;
    const gains = [this.trackTrimGain, this.musicMakeupGain, preamp,
      this.abLoudnessMatchGain, this.masterVolumeGain].map(node => node?.gain.value ?? 0);
    if (gains.some(v => !(v > 0))) return null;
    const full = snap.activeBranch === 'fullEngine';
    return {
      branch: snap.activeBranch, rate: this.ctx.sampleRate, worklet: this.usingWorklet,
      settled: this.ctx.state === 'running' && this.isPlaying &&
        this.branchACrossfade?.gain.value === (preview ? 0 : 1) &&
        this.branchBCrossfade?.gain.value === (preview ? 1 : 0),
      tonal: full ? snap.branches.layerBBypass.filters : snap.active.filters,
      local: full ? snap.active.filters.slice(snap.branches.layerBBypass.filters.length) : [],
      gains, expectedGain: (this.trackNormalizeEnabled ? this.trackTrimDb : 0) +
        this.computePeakSafeMakeupDb() + snap.active.preampDb + snap.active.abMatchDb + this.masterVolumeDb,
    };
  }

  public getStatus(): AudioEngineStatus {
    const snap = this.lastSnapshot;
    const activeBranch: ActiveBranchKey = this.refinementHeadroomLocked && !this.hardwareRefinement
      ? this.layerBBypassed
        ? 'layerBBypass'
        : 'fullEngine'
      : (snap?.activeBranch ?? 'fullEngine');

    return {
      initialized: this.ctx !== null,
      musicMakeupDb: 20 * Math.log10(Math.max(1e-12, this.musicMakeupGain?.gain.value ?? 1)),
      limiterReductionDb: this.safetyLimiter?.reduction ?? 0,
      activePreampDb: this.lockedBranchAPreampDb ?? snap?.active.preampDb ?? 0,
      blindDeltaDb: snap ? snap.branches[this.preview10Band ? "preview10Band" : "layerBBypass"].midbandLoudnessDb -
        snap.branches.ief2025Base.midbandLoudnessDb : undefined,
      sampleRate: this.ctx?.sampleRate ?? 48000,
      usingWorklet: this.usingWorklet,
      activeBranch,
      auditionMode: this.auditionMode,
      layerBBypassed: this.layerBBypassed,
      preview10Band: this.refinementHeadroomLocked && !this.hardwareRefinement ? false : this.preview10Band,
      tuningContext: this.tuningContext,
      loudnessMatchMode: this.loudnessMatchMode,
      manualMatchDb: this.manualMatchDb,
      refinementHeadroomLocked: this.refinementHeadroomLocked,
      preampFullDb:
        this.refinementHeadroomLocked && this.lockedBranchAPreampDb !== null
          ? this.lockedBranchAPreampDb
          : (snap?.branches.fullEngine.preampDb ?? 0),
      preamp10BandDb: snap?.branches.preview10Band.preampDb ?? 0,
      abMatchDb:
        this.refinementHeadroomLocked && this.lockedAbMatchDb !== null
          ? this.lockedAbMatchDb
          : (snap?.active.abMatchDb ?? 0),
      isPlaying: this.isPlaying,
      currentTimeSec: this.getCurrentTimeSec(),
      durationSec: this.songDuration,
      trackTrimDb: this.trackTrimDb,
      trackNormalizeEnabled: this.trackNormalizeEnabled,
    };
  }

  private stopSourceNode(fadeEnd?: number): void {
    this.fadingSource?.disconnect();
    this.fadingSource = null;
    if (!this.sourceNode) return;
    try {
      if (fadeEnd && this.envelope && this.ctx) {
        const gain = this.envelope.gain;
        const now = this.ctx.currentTime;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(gain.value, now);
        gain.linearRampToValueAtTime(0, fadeEnd);
        this.sourceNode.stop(fadeEnd);
        this.fadingSource = this.sourceNode;
      } else {
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      }
    } catch {
      // Ignore already stopped source
    }
    this.envelope = null;
    this.sourceNode = null;
  }

  private teardownGraphForRecreation(): void {
    // Snapshot playback offset before stopping so closed-context recreation resumes at the same point.
    if (this.isPlaying) {
      this.playOffsetSec = this.getCurrentTimeSec();
    }
    this.stopSourceNode();
    this.isPlaying = false;

    this.branchATonalRack?.dispose();
    this.branchALayerBRack?.dispose();
    this.branchB10BandRack?.dispose();

    this.trackTrimGain = null;
    this.musicMakeupGain = null;
    this.sweepInputGain = null;
    this.sweepTrimGain = null;
    this.sweepGateGain = null;
    this.sweepSafetyCeiling = null;
    this.preEqSum = null;

    this.branchAPreamp = null;
    this.branchATonalRack = null;
    this.branchALayerBRack = null;
    this.branchACrossfade = null;

    this.branchBPreamp = null;
    this.branchB10BandRack = null;
    this.branchBCrossfade = null;

    this.postEqSum = null;
    this.abLoudnessMatchGain = null;
    this.masterVolumeGain = null;
    this.safetyLimiter = null;
    this.clipGuard = null;

    if (this.workletBlobUrl) {
      URL.revokeObjectURL(this.workletBlobUrl);
      this.workletBlobUrl = null;
    }
    this.usingWorklet = false;
    this.lastConsolidationSig = null;
    this.lastConsolidationRate = null;
    this.lastConsolidationResult = null;
    this.sentPEQ = [];
    this.ctx = null;
  }

  public async dispose(): Promise<void> {
    this.playRequest++;
    this.loadSessionId++;
    this.activeSpectrumWeights = null;
    this.externalPlaybackListener = null;
    this.mediaSession.dispose();

    const ctx = this.ctx;
    this.teardownGraphForRecreation();
    if (ctx) {
      try {
        await ctx.close();
      } catch {
        // Ignore close error
      }
    }
  }
}
