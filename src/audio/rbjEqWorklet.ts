/**
 * Self-contained stereo RBJ Biquad Bank AudioWorkletProcessor (Direct Form II Transposed).
 *
 * WHY THIS EXISTS:
 * Native Web Audio `BiquadFilterNode` for `'lowshelf'` and `'highshelf'` ignores `.Q` and
 * hardcodes shelf slope S = 1.0 (RBJ Q ≈ 0.7071). Bijak Laras requires exact custom shelf Q
 * (notably Layer A's dual-shelf `tilt` at 400 Hz / 2500 Hz with Q = 0.5, and consolidated
 * shelf bands with arbitrary Q).
 *
 * Coefficients (b0, b1, b2, a1, a2) are computed on the main thread directly via
 * `biquadCoeffs(filter, audioContext.sampleRate)` from `src/dsp/biquad.ts` (single source of
 * truth) and smoothly interpolated inside the AudioWorklet over ~20 ms to prevent clicks and
 * zipper noise. Because the 2nd-order Schur-Cohn stability triangle in (a1, a2) is convex,
 * linear interpolation between any two stable biquads remains strictly stable at every sample.
 */

import type { PEQFilter } from '../types/index.ts';
import { biquadCoeffs } from '../dsp/biquad.ts';

export const RBJ_WORKLET_PROCESSOR_NAME = 'bijak-laras-rbj-eq';
export const RBJ_WORKLET_MAX_SLOTS = 24;

export interface WorkletSlotCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Converts a list of PEQFilters into normalized exact RBJ coefficients at the real device
 * `sampleRate`, ready to post to the RBJ AudioWorkletProcessor.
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
    out.push({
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
 * (zero external network fetches, fully PWA/local-first compatible).
 */
export const RBJ_EQ_WORKLET_SOURCE = `
class BijakLarasRbjEqProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.maxSlots = Math.min(Math.max(opts.maxSlots || ${RBJ_WORKLET_MAX_SLOTS}, 1), 32);
    this.rampMs = opts.rampMs || 20;

    // Current & target coefficients per slot (default: identity pass-through)
    this.b0 = new Float64Array(this.maxSlots).fill(1);
    this.b1 = new Float64Array(this.maxSlots);
    this.b2 = new Float64Array(this.maxSlots);
    this.a1 = new Float64Array(this.maxSlots);
    this.a2 = new Float64Array(this.maxSlots);

    this.tb0 = new Float64Array(this.maxSlots).fill(1);
    this.tb1 = new Float64Array(this.maxSlots);
    this.tb2 = new Float64Array(this.maxSlots);
    this.ta1 = new Float64Array(this.maxSlots);
    this.ta2 = new Float64Array(this.maxSlots);

    // Per-sample linear ramp step increments
    this.db0 = new Float64Array(this.maxSlots);
    this.db1 = new Float64Array(this.maxSlots);
    this.db2 = new Float64Array(this.maxSlots);
    this.da1 = new Float64Array(this.maxSlots);
    this.da2 = new Float64Array(this.maxSlots);

    this.rampRemaining = 0;
    this.activeSlots = 0;

    // Stereo Direct Form II Transposed delay states (up to 2 channels)
    this.z1L = new Float64Array(this.maxSlots);
    this.z2L = new Float64Array(this.maxSlots);
    this.z1R = new Float64Array(this.maxSlots);
    this.z2R = new Float64Array(this.maxSlots);

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.type !== 'setCoeffs' || !Array.isArray(msg.slots)) return;

      const rampSamples = Math.max(1, Math.round((sampleRate * (msg.rampMs || this.rampMs)) / 1000));
      const incoming = msg.slots;
      const incomingCount = Math.min(incoming.length, this.maxSlots);

      let maxActive = Math.max(this.activeSlots, incomingCount);

      for (let s = 0; s < this.maxSlots; s++) {
        if (s < incomingCount) {
          const c = incoming[s];
          const valid =
            c &&
            Number.isFinite(c.b0) &&
            Number.isFinite(c.b1) &&
            Number.isFinite(c.b2) &&
            Number.isFinite(c.a1) &&
            Number.isFinite(c.a2);
          if (valid) {
            this.tb0[s] = c.b0;
            this.tb1[s] = c.b1;
            this.tb2[s] = c.b2;
            this.ta1[s] = c.a1;
            this.ta2[s] = c.a2;
          } else {
            this.tb0[s] = 1;
            this.tb1[s] = 0;
            this.tb2[s] = 0;
            this.ta1[s] = 0;
            this.ta2[s] = 0;
          }
        } else {
          // Smoothly return unused slots to identity
          this.tb0[s] = 1;
          this.tb1[s] = 0;
          this.tb2[s] = 0;
          this.ta1[s] = 0;
          this.ta2[s] = 0;
        }
        this.db0[s] = (this.tb0[s] - this.b0[s]) / rampSamples;
        this.db1[s] = (this.tb1[s] - this.b1[s]) / rampSamples;
        this.db2[s] = (this.tb2[s] - this.b2[s]) / rampSamples;
        this.da1[s] = (this.ta1[s] - this.a1[s]) / rampSamples;
        this.da2[s] = (this.ta2[s] - this.a2[s]) / rampSamples;
      }

      this.activeSlots = maxActive;
      this.targetActiveSlots = incomingCount;
      this.rampRemaining = rampSamples;
    };
  }

  process(inputs, outputs) {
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

    const b0 = this.b0, b1 = this.b1, b2 = this.b2, a1 = this.a1, a2 = this.a2;
    const z1L = this.z1L, z2L = this.z2L, z1R = this.z1R, z2R = this.z2R;

    for (let i = 0; i < blockLen; i++) {
      if (this.rampRemaining > 0) {
        this.rampRemaining--;
        if (this.rampRemaining === 0) {
          for (let s = 0; s < slots; s++) {
            b0[s] = this.tb0[s];
            b1[s] = this.tb1[s];
            b2[s] = this.tb2[s];
            a1[s] = this.ta1[s];
            a2[s] = this.ta2[s];
          }
          if (typeof this.targetActiveSlots === 'number') {
            this.activeSlots = this.targetActiveSlots;
          }
        } else {
          for (let s = 0; s < slots; s++) {
            b0[s] += this.db0[s];
            b1[s] += this.db1[s];
            b2[s] += this.db2[s];
            a1[s] += this.da1[s];
            a2[s] += this.da2[s];
          }
        }
      }

      let xL = Number.isFinite(inL[i]) ? inL[i] : 0;
      let xR = outR && Number.isFinite(inR[i]) ? inR[i] : 0;

      for (let s = 0; s < slots; s++) {
        const sb0 = b0[s];
        const sb1 = b1[s];
        const sb2 = b2[s];
        const sa1 = a1[s];
        const sa2 = a2[s];

        // Direct Form II Transposed — Left (with denormal & NaN/Infinity self-recovery)
        let yL = sb0 * xL + z1L[s];
        if (!Number.isFinite(yL)) {
          yL = 0;
          z1L[s] = 0;
          z2L[s] = 0;
        } else {
          let nz1L = sb1 * xL - sa1 * yL + z2L[s];
          let nz2L = sb2 * xL - sa2 * yL;
          if (!Number.isFinite(nz1L) || Math.abs(nz1L) < 1e-25) nz1L = 0;
          if (!Number.isFinite(nz2L) || Math.abs(nz2L) < 1e-25) nz2L = 0;
          z1L[s] = nz1L;
          z2L[s] = nz2L;
        }
        xL = yL;

        // Direct Form II Transposed — Right
        if (outR) {
          let yR = sb0 * xR + z1R[s];
          if (!Number.isFinite(yR)) {
            yR = 0;
            z1R[s] = 0;
            z2R[s] = 0;
          } else {
            let nz1R = sb1 * xR - sa1 * yR + z2R[s];
            let nz2R = sb2 * xR - sa2 * yR;
            if (!Number.isFinite(nz1R) || Math.abs(nz1R) < 1e-25) nz1R = 0;
            if (!Number.isFinite(nz2R) || Math.abs(nz2R) < 1e-25) nz2R = 0;
            z1R[s] = nz1R;
            z2R[s] = nz2R;
          }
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
 * Registers the RBJ EQ AudioWorkletProcessor onto the given AudioContext via a local Blob URL.
 * Returns the created object URL so the engine can revoke it cleanly on dispose().
 */
export async function registerRbjEqWorklet(ctx: AudioContext): Promise<string> {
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
