/**
 * Self-contained stereo Cytomic TPT State Variable Filter (SVF) AudioWorkletProcessor.
 *
 * WHY THIS EXISTS:
 * 1. Native Web Audio `BiquadFilterNode` for `'lowshelf'` and `'highshelf'` ignores `.Q`
 *    and hardcodes shelf slope S = 1.0 (RBJ Q ≈ 0.7071). Bijak Laras requires exact custom
 *    shelf Q (including legacy tilt shelves at Q = 0.5 and consolidated hardware shelves).
 * 2. Andrew Simper's (Cytomic, 2013) Linear Trapezoidal Integrated SVF (`SvfLinearTrapOptimised2`)
 *    has a steady-state magnitude & phase transfer function algebraically IDENTICAL to RBJ
 *    Bilinear Transform biquads (100% 1:1 hardware PEQ export parity with Equalizer APO,
 *    Qudelix 5K, Wavelet, Poweramp), while remaining unconditionally passive and click-free
 *    during rapid real-time `fc`, `Q`, and `gain` modulation (unlike Direct Form II Transposed).
 *
 * All integrator states (`ic1eq`, `ic2eq`) and ramped coefficients use 64-bit `Float64Array`
 * with denormal and NaN/Infinity self-recovery.
 */

import type { PEQFilter } from '../types/index.ts';
import { biquadCoeffs } from '../dsp/biquad.ts';

export const RBJ_WORKLET_PROCESSOR_NAME = 'bijak-laras-rbj-eq';
export const RBJ_WORKLET_MAX_SLOTS = 24;

export interface CytomicSvfCoeffs {
  g: number;
  k: number;
  m0: number;
  m1: number;
  m2: number;
}

export interface WorkletSlotCoeffs extends CytomicSvfCoeffs {
  /** Equivalent RBJ DF2T coefficients kept for diagnostics and parity verification. */
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Computes exact Cytomic TPT SVF coefficients `(g, k, m0, m1, m2)` matching RBJ Bilinear
 * Transform (`PK`, `LSC`, `HSC` with arbitrary custom Q) to machine precision.
 */
export function computeCytomicSvfCoeffs(
  filter: Pick<PEQFilter, 'type' | 'fc' | 'gain' | 'q'>,
  sampleRate: number,
): CytomicSvfCoeffs {
  if (!Number.isFinite(filter.gain) || Math.abs(filter.gain) < 1e-12) {
    return { g: 1, k: 2, m0: 1, m1: 0, m2: 0 };
  }

  const fs = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const fc = Math.min(Math.max(filter.fc, 1), fs * 0.495);
  const q = Math.max(Number.isFinite(filter.q) ? filter.q : 0.70710678, 0.05);

  const A = Math.pow(10, filter.gain / 40);
  const g0 = Math.tan((Math.PI * fc) / fs);

  if (filter.type === 'LSC') {
    const g = g0 / Math.sqrt(A);
    const k = 1 / q;
    return {
      g,
      k,
      m0: 1,
      m1: k * (A - 1),
      m2: A * A - 1,
    };
  }

  if (filter.type === 'HSC') {
    const g = g0 * Math.sqrt(A);
    const k = 1 / q;
    return {
      g,
      k,
      m0: A * A,
      m1: k * (1 - A) * A,
      m2: 1 - A * A,
    };
  }

  // Default: 'PK' (Bell)
  const g = g0;
  const k = 1 / (q * A);
  return {
    g,
    k,
    m0: 1,
    m1: k * (A * A - 1),
    m2: 0,
  };
}

/**
 * Pure TypeScript reference processor for a single Cytomic TPT SVF stage over a sample buffer.
 * Used by unit tests to verify 1:1 steady-state magnitude parity with `biquadMagnitudeDb()`
 * and modulation stability.
 */
export function processCytomicSvfMono(
  input: ArrayLike<number>,
  coeffs: CytomicSvfCoeffs,
): Float64Array {
  const n = input.length;
  const out = new Float64Array(n);
  const { g, k, m0, m1, m2 } = coeffs;
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;

  let ic1eq = 0;
  let ic2eq = 0;
  for (let i = 0; i < n; i++) {
    const v0 = input[i] ?? 0;
    const v3 = v0 - ic2eq;
    const v1 = a1 * ic1eq + a2 * v3;
    const v2 = ic2eq + a2 * ic1eq + a3 * v3;
    ic1eq = 2 * v1 - ic1eq;
    ic2eq = 2 * v2 - ic2eq;
    out[i] = m0 * v0 + m1 * v1 + m2 * v2;
  }
  return out;
}

/**
 * Converts a list of PEQFilters into exact Cytomic TPT SVF + RBJ coefficients at the real device
 * `sampleRate`, ready to post to the AudioWorkletProcessor.
 */
export function buildWorkletSlotCoeffs(
  filters: readonly PEQFilter[],
  sampleRate: number,
  maxSlots: number = RBJ_WORKLET_MAX_SLOTS,
): WorkletSlotCoeffs[] {
  const out: WorkletSlotCoeffs[] = [];
  for (let i = 0; i < filters.length && out.length < maxSlots; i++) {
    const f = filters[i];
    if (!f || !f.enabled || Math.abs(f.gain) < 1e-12) {
      continue;
    }
    const c = biquadCoeffs(f, sampleRate);
    const svf = computeCytomicSvfCoeffs(f, sampleRate);
    out.push({
      g: svf.g,
      k: svf.k,
      m0: svf.m0,
      m1: svf.m1,
      m2: svf.m2,
      b0: c.b0,
      b1: c.b1,
      b2: c.b2,
      a1: c.a1,
      a2: c.a2,
    });
  }
  return out;
}

/**
 * Self-contained AudioWorkletProcessor source string loaded offline via Blob URL
 * (zero external network fetches, fully PWA & Capacitor Android offline compatible).
 */
export const RBJ_EQ_WORKLET_SOURCE = `
class BijakLarasRbjEqProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.maxSlots = Math.min(Math.max(opts.maxSlots || ${RBJ_WORKLET_MAX_SLOTS}, 1), 32);
    this.rampMs = opts.rampMs || 20;

    // Current Cytomic TPT SVF parameters per slot (default: passive identity pass-through)
    this.g = new Float64Array(this.maxSlots).fill(1);
    this.k = new Float64Array(this.maxSlots).fill(2);
    this.m0 = new Float64Array(this.maxSlots).fill(1);
    this.m1 = new Float64Array(this.maxSlots);
    this.m2 = new Float64Array(this.maxSlots);

    // Cached steady-state integrator matrix coefficients
    this.a1 = new Float64Array(this.maxSlots);
    this.a2 = new Float64Array(this.maxSlots);
    this.a3 = new Float64Array(this.maxSlots);
    for (let s = 0; s < this.maxSlots; s++) {
      const a1 = 1 / (1 + 1 * (1 + 2));
      this.a1[s] = a1;
      this.a2[s] = a1;
      this.a3[s] = a1;
    }

    // Target SVF parameters
    this.tg = new Float64Array(this.maxSlots).fill(1);
    this.tk = new Float64Array(this.maxSlots).fill(2);
    this.tm0 = new Float64Array(this.maxSlots).fill(1);
    this.tm1 = new Float64Array(this.maxSlots);
    this.tm2 = new Float64Array(this.maxSlots);

    // Per-sample linear ramp increments
    this.dg = new Float64Array(this.maxSlots);
    this.dk = new Float64Array(this.maxSlots);
    this.dm0 = new Float64Array(this.maxSlots);
    this.dm1 = new Float64Array(this.maxSlots);
    this.dm2 = new Float64Array(this.maxSlots);

    this.rampRemaining = 0;
    this.activeSlots = 0;
    this.targetActiveSlots = 0;

    // Stereo Cytomic TPT SVF trapezoidal integrator states (64-bit Float64)
    this.ic1L = new Float64Array(this.maxSlots);
    this.ic2L = new Float64Array(this.maxSlots);
    this.ic1R = new Float64Array(this.maxSlots);
    this.ic2R = new Float64Array(this.maxSlots);

    this.pending = null;
    this.lastSeq = -1;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.type !== 'setCoeffs' || !Array.isArray(msg.slots)) return;
      if (Number.isFinite(msg.seq)) {
        if (msg.seq <= this.lastSeq) return;
        this.lastSeq = msg.seq;
      }
      if (Number.isFinite(msg.startAt)) {
        this.pending = msg;
      } else {
        this.pending = null;
        this.applyCoeffs(msg);
      }
    };
    // Offline rendering may finish before a posted message is delivered.
    if (opts.initialSlots) this.applyCoeffs({ slots: opts.initialSlots });
  }

  applyCoeffs(msg) {

      const rampSamples = Math.max(1, Math.round((sampleRate * (msg.rampMs || this.rampMs)) / 1000));
      const incoming = msg.slots;
      const incomingCount = Math.min(incoming.length, this.maxSlots);
      const prevActive = this.activeSlots;
      const maxActive = Math.max(prevActive, incomingCount);

      for (let s = 0; s < this.maxSlots; s++) {
        if (s < incomingCount) {
          const c = incoming[s];
          const valid =
            c &&
            Number.isFinite(c.g) && c.g > 0 &&
            Number.isFinite(c.k) && c.k > 0 &&
            Number.isFinite(c.m0) &&
            Number.isFinite(c.m1) &&
            Number.isFinite(c.m2);
          if (valid) {
            // If slot was previously inactive, snap (g, k) immediately while ramping mix (m0, m1, m2)
            // from unity (1, 0, 0) so newly inserted bands never sweep across unrelated frequencies.
            if (s >= prevActive) {
              this.g[s] = c.g;
              this.k[s] = c.k;
              const a1 = 1 / (1 + c.g * (c.g + c.k));
              this.a1[s] = a1;
              this.a2[s] = c.g * a1;
              this.a3[s] = c.g * this.a2[s];
              this.ic1L[s] = 0;
              this.ic2L[s] = 0;
              this.ic1R[s] = 0;
              this.ic2R[s] = 0;
            }
            this.tg[s] = c.g;
            this.tk[s] = c.k;
            this.tm0[s] = c.m0;
            this.tm1[s] = c.m1;
            this.tm2[s] = c.m2;
          } else {
            this.tg[s] = this.g[s];
            this.tk[s] = this.k[s];
            this.tm0[s] = 1;
            this.tm1[s] = 0;
            this.tm2[s] = 0;
          }
        } else {
          // Hold current (g, k) while smoothly fading output mix back to unity (1, 0, 0)
          this.tg[s] = this.g[s];
          this.tk[s] = this.k[s];
          this.tm0[s] = 1;
          this.tm1[s] = 0;
          this.tm2[s] = 0;
        }
        this.dg[s] = (this.tg[s] - this.g[s]) / rampSamples;
        this.dk[s] = (this.tk[s] - this.k[s]) / rampSamples;
        this.dm0[s] = (this.tm0[s] - this.m0[s]) / rampSamples;
        this.dm1[s] = (this.tm1[s] - this.m1[s]) / rampSamples;
        this.dm2[s] = (this.tm2[s] - this.m2[s]) / rampSamples;
      }

      this.activeSlots = maxActive;
      this.targetActiveSlots = incomingCount;
      this.rampRemaining = rampSamples;

  }

  process(inputs, outputs) {
    if (this.pending && currentTime >= this.pending.startAt) {
      const msg = this.pending;
      this.pending = null;
      this.applyCoeffs(msg);
    }
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output.length > 1 ? output[1] : null;
    const blockLen = outL.length;

    if (!input || input.length === 0) {
      outL.fill(0);
      if (outR) outR.fill(0);
      return true;
    }

    const inL = input[0];
    const inR = input.length > 1 ? input[1] : inL;

    const slots = this.activeSlots;
    if (slots === 0 && this.rampRemaining === 0) {
      outL.set(inL);
      if (outR) outR.set(inR);
      return true;
    }

    const gArr = this.g, kArr = this.k;
    const m0Arr = this.m0, m1Arr = this.m1, m2Arr = this.m2;
    const a1Arr = this.a1, a2Arr = this.a2, a3Arr = this.a3;
    const ic1L = this.ic1L, ic2L = this.ic2L;
    const ic1R = this.ic1R, ic2R = this.ic2R;

    for (let i = 0; i < blockLen; i++) {
      if (this.rampRemaining > 0) {
        this.rampRemaining--;
        if (this.rampRemaining === 0) {
          for (let s = 0; s < slots; s++) {
            const gs = this.tg[s];
            const ks = this.tk[s];
            gArr[s] = gs;
            kArr[s] = ks;
            m0Arr[s] = this.tm0[s];
            m1Arr[s] = this.tm1[s];
            m2Arr[s] = this.tm2[s];
            const a1 = 1 / (1 + gs * (gs + ks));
            const a2 = gs * a1;
            a1Arr[s] = a1;
            a2Arr[s] = a2;
            a3Arr[s] = gs * a2;
          }
          if (typeof this.targetActiveSlots === 'number') {
            this.activeSlots = this.targetActiveSlots;
          }
        } else {
          for (let s = 0; s < slots; s++) {
            const gs = gArr[s] + this.dg[s];
            const ks = kArr[s] + this.dk[s];
            gArr[s] = gs;
            kArr[s] = ks;
            m0Arr[s] += this.dm0[s];
            m1Arr[s] += this.dm1[s];
            m2Arr[s] += this.dm2[s];
            const a1 = 1 / (1 + gs * (gs + ks));
            const a2 = gs * a1;
            a1Arr[s] = a1;
            a2Arr[s] = a2;
            a3Arr[s] = gs * a2;
          }
        }
      }

      let xL = Number.isFinite(inL[i]) ? inL[i] : 0;
      let xR = outR && Number.isFinite(inR[i]) ? inR[i] : 0;

      for (let s = 0; s < slots; s++) {
        const sa1 = a1Arr[s];
        const sa2 = a2Arr[s];
        const sa3 = a3Arr[s];
        const sm0 = m0Arr[s];
        const sm1 = m1Arr[s];
        const sm2 = m2Arr[s];

        // Cytomic TPT SVF — Left (unconditionally stable + denormal/NaN guard)
        const v3L = xL - ic2L[s];
        const v1L = sa1 * ic1L[s] + sa2 * v3L;
        const v2L = ic2L[s] + sa2 * ic1L[s] + sa3 * v3L;
        let nic1L = 2 * v1L - ic1L[s];
        let nic2L = 2 * v2L - ic2L[s];
        let yL = sm0 * xL + sm1 * v1L + sm2 * v2L;
        if (!Number.isFinite(yL) || !Number.isFinite(nic1L) || !Number.isFinite(nic2L)) {
          yL = 0;
          nic1L = 0;
          nic2L = 0;
        } else {
          if (Math.abs(nic1L) < 1e-25) nic1L = 0;
          if (Math.abs(nic2L) < 1e-25) nic2L = 0;
        }
        ic1L[s] = nic1L;
        ic2L[s] = nic2L;
        xL = yL;

        // Cytomic TPT SVF — Right
        if (outR) {
          const v3R = xR - ic2R[s];
          const v1R = sa1 * ic1R[s] + sa2 * v3R;
          const v2R = ic2R[s] + sa2 * ic1R[s] + sa3 * v3R;
          let nic1R = 2 * v1R - ic1R[s];
          let nic2R = 2 * v2R - ic2R[s];
          let yR = sm0 * xR + sm1 * v1R + sm2 * v2R;
          if (!Number.isFinite(yR) || !Number.isFinite(nic1R) || !Number.isFinite(nic2R)) {
            yR = 0;
            nic1R = 0;
            nic2R = 0;
          } else {
            if (Math.abs(nic1R) < 1e-25) nic1R = 0;
            if (Math.abs(nic2R) < 1e-25) nic2R = 0;
          }
          ic1R[s] = nic1R;
          ic2R[s] = nic2R;
          xR = yR;
        }
      }

      outL[i] = xL;
      if (outR) outR[i] = xR;
    }

    return true;
  }
}

registerProcessor('${RBJ_WORKLET_PROCESSOR_NAME}', BijakLarasRbjEqProcessor);
`;

/**
 * Registers the Cytomic TPT SVF / RBJ EQ AudioWorkletProcessor onto the given AudioContext via
 * a local Blob URL. Returns the created object URL so the engine can revoke it cleanly on dispose().
 */
export async function registerRbjEqWorklet(ctx: BaseAudioContext): Promise<string> {
  const blob = new Blob([RBJ_EQ_WORKLET_SOURCE], { type: 'application/javascript' });
  const blobUrl = URL.createObjectURL(blob);
  try {
    await ctx.audioWorklet.addModule(blobUrl);
    return blobUrl;
  } catch (err) {
    URL.revokeObjectURL(blobUrl);
    throw err;
  }
}
