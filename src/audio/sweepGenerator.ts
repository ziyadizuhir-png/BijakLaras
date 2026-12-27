/**
 * Post-EQ Peak & Dip Tone Generator (`Warble` | `1/3 Oct` | `Sine` + `Banding Jiran`).
 *
 * MANDATORY ROUTING RULE:
 *   Connects EXCLUSIVELY into `audioEngine.getSweepInputNode()` so every test tone
 *   passes through active `Layer 0 + Layer A` (+ `Layer B`, or consolidated 10-band preview),
 *   `Auto-Preamp`, `Master Volume`, and `Hard Safety Limiter`.
 *   NEVER connects directly to `AudioContext.destination`.
 */

import type { BijakLarasAudioEngine } from './audioEngine.ts';
import {
  computeNeighborFreq,
  generatePinkNarrowbandNoise,
  generatePureSine,
  generateWarbleTone,
  type NeighborMode,
  type SweepToneMode,
} from './sweepMath.ts';

export type NeighborPhase = 'target' | 'neighbor';

export interface SweepGeneratorState {
  isPlaying: boolean;
  fcHz: number;
  toneMode: SweepToneMode;
  neighborActive: boolean;
  neighborMode: NeighborMode;
  neighborPhase: NeighborPhase;
  activeHz: number;
}

const FADE_SEC = 0.05; // 50 ms fade-in / fade-out
const NEIGHBOR_ALTERNATE_MS = 1200;
const SCRUB_DEBOUNCE_MS = 55;
const LOOP_BUFFER_DURATION_SEC = 2.0;

/**
 * Applies a short crossfade wrap on the last 40 ms onto the first 40 ms so continuous
 * looping narrowband noise / tones repeat seamlessly without a periodic seam click.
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

export class BijakLarasSweepGenerator {
  private readonly engine: BijakLarasAudioEngine;
  private activeSource: AudioBufferSourceNode | null = null;
  private activeGain: GainNode | null = null;

  private isPlaying = false;
  private fcHz = 7800;
  private toneMode: SweepToneMode = 'warble';
  private neighborActive = false;
  private neighborMode: NeighborMode = 'lowerHalfOct';
  private neighborPhase: NeighborPhase = 'target';

  private neighborTimerId: number | null = null;
  private scrubTimerId: number | null = null;
  private onStateChange: ((s: SweepGeneratorState) => void) | null = null;

  constructor(engine: BijakLarasAudioEngine) {
    this.engine = engine;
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

  public getState(): SweepGeneratorState {
    const activeHz =
      this.neighborActive && this.neighborPhase === 'neighbor'
        ? computeNeighborFreq(this.fcHz, this.neighborMode)
        : this.fcHz;

    return {
      isPlaying: this.isPlaying,
      fcHz: this.fcHz,
      toneMode: this.toneMode,
      neighborActive: this.neighborActive,
      neighborMode: this.neighborMode,
      neighborPhase: this.neighborPhase,
      activeHz,
    };
  }

  private emit(): void {
    this.onStateChange?.(this.getState());
  }

  public async start(fcHz?: number, toneMode?: SweepToneMode): Promise<void> {
    if (fcHz !== undefined) this.fcHz = fcHz;
    if (toneMode !== undefined) this.toneMode = toneMode;

    const ctx = await this.engine.ensureContext();
    this.isPlaying = true;
    this.neighborPhase = 'target';

    this.playToneAtHz(ctx, this.fcHz);
    this.syncNeighborTimer();
    this.emit();
  }

  public stop(): void {
    this.clearTimers();
    this.isPlaying = false;
    this.neighborPhase = 'target';
    this.fadeOutActiveSource();
    this.emit();
  }

  public setFrequency(fcHz: number): void {
    this.fcHz = fcHz;
    this.emit();

    if (!this.isPlaying) return;

    if (this.scrubTimerId !== null) {
      window.clearTimeout(this.scrubTimerId);
    }
    this.scrubTimerId = window.setTimeout(() => {
      this.scrubTimerId = null;
      if (!this.isPlaying) return;
      void this.refreshActiveTone();
    }, SCRUB_DEBOUNCE_MS);
  }

  public setToneMode(mode: SweepToneMode): void {
    if (this.toneMode === mode) return;
    this.toneMode = mode;
    this.emit();
    if (this.isPlaying) {
      void this.refreshActiveTone();
    }
  }

  public setNeighborActive(active: boolean): void {
    if (this.neighborActive === active) return;
    this.neighborActive = active;
    this.neighborPhase = 'target';
    this.syncNeighborTimer();
    this.emit();
    if (this.isPlaying) {
      void this.refreshActiveTone();
    }
  }

  public setNeighborMode(mode: NeighborMode): void {
    if (this.neighborMode === mode) return;
    this.neighborMode = mode;
    this.emit();
    if (this.isPlaying && this.neighborActive && this.neighborPhase === 'neighbor') {
      void this.refreshActiveTone();
    }
  }

  private async refreshActiveTone(): Promise<void> {
    if (!this.isPlaying) return;
    const ctx = await this.engine.ensureContext();
    const targetHz =
      this.neighborActive && this.neighborPhase === 'neighbor'
        ? computeNeighborFreq(this.fcHz, this.neighborMode)
        : this.fcHz;
    this.playToneAtHz(ctx, targetHz);
  }

  private syncNeighborTimer(): void {
    if (this.neighborTimerId !== null) {
      window.clearInterval(this.neighborTimerId);
      this.neighborTimerId = null;
    }
    if (!this.isPlaying || !this.neighborActive) {
      return;
    }
    this.neighborTimerId = window.setInterval(() => {
      if (!this.isPlaying || !this.neighborActive) return;
      this.neighborPhase = this.neighborPhase === 'target' ? 'neighbor' : 'target';
      this.emit();
      void this.refreshActiveTone();
    }, NEIGHBOR_ALTERNATE_MS);
  }

  private buildLoopAudioBuffer(ctx: AudioContext, hz: number): AudioBuffer {
    const sr = ctx.sampleRate;
    // Synthesize slightly longer than LOOP_BUFFER_DURATION_SEC with fadeMs = 0
    // so seamless circular wrap produces zero internal dip while GainNode applies 50 ms start/stop fades
    const rawDuration = LOOP_BUFFER_DURATION_SEC + 0.04;
    let mono: Float32Array;

    if (this.toneMode === 'warble') {
      mono = generateWarbleTone(hz, sr, rawDuration, 0.06, 6, 0);
    } else if (this.toneMode === 'thirdOctNoise') {
      mono = generatePinkNarrowbandNoise(hz, sr, rawDuration, Math.round(hz) + 1337, 0);
    } else {
      mono = generatePureSine(hz, sr, rawDuration, 0);
    }

    const seamless = makeSeamlessLoop(mono, sr);
    const buffer = ctx.createBuffer(2, seamless.length, sr);
    buffer.getChannelData(0).set(seamless);
    buffer.getChannelData(1).set(seamless);
    return buffer;
  }

  private playToneAtHz(ctx: AudioContext, hz: number): void {
    const sweepInput = this.engine.getSweepInputNode();
    const now = ctx.currentTime;

    // Smoothly fade out any previous tone node over 50 ms
    this.fadeOutActiveSource();

    const buffer = this.buildLoopAudioBuffer(ctx, hz);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + FADE_SEC);

    // STRICT: Feed exclusively into shared pre-EQ sweep input node (never destination!)
    source.connect(gain);
    gain.connect(sweepInput);
    source.start(now);

    this.activeSource = source;
    this.activeGain = gain;
  }

  private fadeOutActiveSource(): void {
    const src = this.activeSource;
    const gain = this.activeGain;
    this.activeSource = null;
    this.activeGain = null;

    if (!src || !gain) return;
    const ctx = gain.context;
    const now = ctx.currentTime;

    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.linearRampToValueAtTime(0, now + FADE_SEC);
      src.stop(now + FADE_SEC + 0.015);
      src.onended = () => {
        try {
          src.disconnect();
          gain.disconnect();
        } catch {
          // Ignore already disconnected nodes
        }
      };
    } catch {
      try {
        src.disconnect();
        gain.disconnect();
      } catch {
        // Ignore
      }
    }
  }

  private clearTimers(): void {
    if (this.neighborTimerId !== null) {
      window.clearInterval(this.neighborTimerId);
      this.neighborTimerId = null;
    }
    if (this.scrubTimerId !== null) {
      window.clearTimeout(this.scrubTimerId);
      this.scrubTimerId = null;
    }
  }

  public dispose(): void {
    this.stop();
    this.onStateChange = null;
  }
}
