/**
 * Local FFT Smart Loop analyzer (pure TypeScript — zero DOM or Web Audio dependencies).
 * Uses a real radix-2 Cooley-Tukey FFT with Hann windowing on mono-downmixed PCM samples
 * to locate the best ~12-second seamless loop window for Bass, Vokal, and Treble.
 */

export type SmartLoopBand = 'bass' | 'vocal' | 'treble';

export interface LoopWindow {
  startSec: number;
  endSec: number;
}

export interface SmartLoopSegment extends LoopWindow {
  mode: SmartLoopBand;
  score: number;
  peakBandRatio: number;
}

export type SmartLoopWindows = Record<'full' | SmartLoopBand, LoopWindow>;

export interface SmartLoopAnalysisResult {
  balanced: LoopWindow & { score: number };
  windows: SmartLoopWindows;
  segments: Record<SmartLoopBand, SmartLoopSegment>;
}

export interface SmartLoopOptions {
  targetDurationSec?: number;
  fftSize?: number;
  hopSec?: number;
  silenceGateDb?: number;
  snapSearchSec?: number;
}

export const DEFAULT_SMART_LOOP_DURATION_SEC = 12;
export const DEFAULT_SMART_LOOP_FFT_SIZE = 2048;
export const DEFAULT_SMART_LOOP_HOP_SEC = 0.5;
export const DEFAULT_SMART_LOOP_SILENCE_GATE_DB = -45;
export const DEFAULT_SNAP_SEARCH_SEC = 0.05;

export const SMART_LOOP_BANDS: Record<SmartLoopBand, { minHz: number; maxHz: number }> = {
  bass: { minHz: 40, maxHz: 180 },
  vocal: { minHz: 400, maxHz: 3500 },
  treble: { minHz: 4500, maxHz: 14000 },
};

/**
 * In-place iterative radix-2 Cooley-Tukey FFT.
 * `re.length` and `im.length` must be equal and a power of 2.
 */
export function fftRadix2(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  if (n <= 1 || (n & (n - 1)) !== 0 || im.length !== n) {
    throw new Error('Saiz FFT mestilah kuasa 2 yang sah.');
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while ((j & bit) !== 0) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;

    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
      const ti = im[i]!;
      im[i] = im[j]!;
      im[j] = ti;
    }
  }

  // Butterfly stages
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angleStep = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(angleStep);
    const wStepIm = Math.sin(angleStep);

    for (let start = 0; start < n; start += len) {
      let wRe = 1;
      let wIm = 0;

      for (let k = 0; k < half; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + half;

        const oddRe = re[oddIdx]!;
        const oddIm = im[oddIdx]!;

        const tRe = wRe * oddRe - wIm * oddIm;
        const tIm = wRe * oddIm + wIm * oddRe;

        const evenRe = re[evenIdx]!;
        const evenIm = im[evenIdx]!;

        re[evenIdx] = evenRe + tRe;
        im[evenIdx] = evenIm + tIm;
        re[oddIdx] = evenRe - tRe;
        im[oddIdx] = evenIm - tIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
}

/**
 * Downmixes multi-channel PCM audio to mono by averaging channels.
 */
export function downmixToMono(channels: readonly Float32Array[]): Float32Array {
  const valid = channels.filter((c) => c.length > 0);
  if (valid.length === 0) {
    return new Float32Array(0);
  }
  if (valid.length === 1) {
    return new Float32Array(valid[0]!);
  }

  const len = valid[0]!.length;
  const mono = new Float32Array(len);
  const invCount = 1 / valid.length;

  for (let ch = 0; ch < valid.length; ch++) {
    const buf = valid[ch]!;
    const chLen = Math.min(len, buf.length);
    for (let i = 0; i < chLen; i++) {
      mono[i] = (mono[i] ?? 0) + (buf[i] ?? 0) * invCount;
    }
  }
  return mono;
}

/**
 * Finds a near-zero-crossing / low-energy sample index within ±searchWindowSec of targetSec
 * to minimize audible clicks at loop boundaries.
 */
export function snapLoopToLowEnergy(
  monoSamples: Float32Array,
  sampleRate: number,
  targetSec: number,
  searchWindowSec: number = DEFAULT_SNAP_SEARCH_SEC,
): number {
  const n = monoSamples.length;
  if (n <= 1 || sampleRate <= 0) {
    return Math.max(0, targetSec);
  }

  const centerIdx = Math.max(0, Math.min(n - 1, Math.round(targetSec * sampleRate)));
  const radius = Math.max(1, Math.round(searchWindowSec * sampleRate));
  const lo = Math.max(1, centerIdx - radius);
  const hi = Math.min(n - 2, centerIdx + radius);

  if (lo > hi) {
    return centerIdx / sampleRate;
  }

  let bestIdx = centerIdx;
  let bestCost = Infinity;

  for (let i = lo; i <= hi; i++) {
    const prev = monoSamples[i - 1] ?? 0;
    const curr = monoSamples[i] ?? 0;
    const next = monoSamples[i + 1] ?? 0;

    // Local amplitude envelope + tiny zero-crossing bonus
    const localPeak = Math.max(Math.abs(prev), Math.abs(curr), Math.abs(next));
    const isZeroCross = (prev <= 0 && curr >= 0) || (prev >= 0 && curr <= 0);
    const cost = Math.abs(curr) * 0.7 + localPeak * 0.3 - (isZeroCross ? 1e-4 : 0);

    if (cost < bestCost) {
      bestCost = cost;
      bestIdx = i;
    }
  }

  return bestIdx / sampleRate;
}

function createHannWindow(size: number): Float64Array {
  const win = new Float64Array(size);
  const denom = Math.max(1, size - 1);
  for (let i = 0; i < size; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  return win;
}

/**
 * Analyzes mono PCM samples via sliding-frame radix-2 FFT to locate optimal ~12 s
 * loop segments for Bass (40-180 Hz), Vokal (400-3500 Hz), and Treble (5-14 kHz).
 */
export function analyzeSmartLoopsFromMono(
  mono: Float32Array,
  sampleRate: number,
  options: SmartLoopOptions = {},
): SmartLoopAnalysisResult {
  const targetDurationSec = options.targetDurationSec ?? DEFAULT_SMART_LOOP_DURATION_SEC;
  const fftSize = options.fftSize ?? DEFAULT_SMART_LOOP_FFT_SIZE;
  const hopSec = options.hopSec ?? DEFAULT_SMART_LOOP_HOP_SEC;
  const silenceGateDb = options.silenceGateDb ?? DEFAULT_SMART_LOOP_SILENCE_GATE_DB;
  const snapSearchSec = options.snapSearchSec ?? DEFAULT_SNAP_SEARCH_SEC;

  const durationSec = sampleRate > 0 ? mono.length / sampleRate : 0;
  const fullWindow: LoopWindow = { startSec: 0, endSec: durationSec };

  if (mono.length < fftSize || durationSec <= 0) {
    const emptySeg = (mode: SmartLoopBand): SmartLoopSegment => ({
      mode,
      startSec: 0,
      endSec: durationSec,
      score: 0,
      peakBandRatio: 0,
    });
    return {
      balanced: { ...fullWindow, score: 0 },
      windows: {
        full: fullWindow,
        bass: fullWindow,
        vocal: fullWindow,
        treble: fullWindow,
      },
      segments: {
        bass: emptySeg('bass'),
        vocal: emptySeg('vocal'),
        treble: emptySeg('treble'),
      },
    };
  }

  const hopSamples = Math.max(1, Math.round(hopSec * sampleRate));
  const numFrames = Math.max(1, Math.floor((mono.length - fftSize) / hopSamples) + 1);
  const hann = createHannWindow(fftSize);

  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);

  const binHz = sampleRate / fftSize;
  const halfBins = fftSize >> 1;

  const binRange = (minHz: number, maxHz: number): [number, number] => [
    Math.max(1, Math.floor(minHz / binHz)),
    Math.min(halfBins, Math.ceil(maxHz / binHz)),
  ];

  const [totalLo, totalHi] = binRange(20, 16000);
  const [bassLo, bassHi] = binRange(SMART_LOOP_BANDS.bass.minHz, SMART_LOOP_BANDS.bass.maxHz);
  const [vocalLo, vocalHi] = binRange(SMART_LOOP_BANDS.vocal.minHz, SMART_LOOP_BANDS.vocal.maxHz);
  const [trebleLo, trebleHi] = binRange(SMART_LOOP_BANDS.treble.minHz, SMART_LOOP_BANDS.treble.maxHz);

  const frameScores: Record<SmartLoopBand, Float64Array> = {
    bass: new Float64Array(numFrames),
    vocal: new Float64Array(numFrames),
    treble: new Float64Array(numFrames),
  };
  const frameRatios: Record<SmartLoopBand, Float64Array> = {
    bass: new Float64Array(numFrames),
    vocal: new Float64Array(numFrames),
    treble: new Float64Array(numFrames),
  };
  const frameVocalRms = new Float64Array(numFrames);
  const vocalBinPowers = new Float64Array(Math.max(1, vocalHi - vocalLo + 1));

  const gateRmsLinear = Math.pow(10, silenceGateDb / 20);

  for (let f = 0; f < numFrames; f++) {
    const startSample = f * hopSamples;
    let sumSq = 0;
    for (let i = 0; i < fftSize; i++) {
      const s = mono[startSample + i] ?? 0;
      sumSq += s * s;
      re[i] = s * hann[i]!;
      im[i] = 0;
    }

    const frameRms = Math.sqrt(sumSq / fftSize);
    if (frameRms < gateRmsLinear) {
      continue;
    }

    fftRadix2(re, im);

    let totalPower = 0;
    let bassPower = 0;
    let vocalPower = 0;
    let treblePower = 0;
    let maxVocalBinPower = 0;
    let peakVocalOffset = 0;

    for (let k = totalLo; k <= totalHi; k++) {
      const p = re[k]! * re[k]! + im[k]! * im[k]!;
      totalPower += p;
      if (k >= bassLo && k <= bassHi) bassPower += p;
      if (k >= vocalLo && k <= vocalHi) {
        vocalPower += p;
        const offset = k - vocalLo;
        vocalBinPowers[offset] = p;
        if (p > maxVocalBinPower) {
          maxVocalBinPower = p;
          peakVocalOffset = offset;
        }
      }
      if (k >= trebleLo && k <= trebleHi) treblePower += p;
    }

    if (totalPower <= 1e-24) {
      continue;
    }

    const rmsDb = 20 * Math.log10(Math.max(frameRms, 1e-12));
    // Gentle loudness factor [0.25 .. 1.0] favoring energetic active sections without drowning ratio
    const loudnessFactor = Math.min(1, Math.max(0.25, (rmsDb - silenceGateDb) / 30));

    const bassRatio = bassPower / totalPower;
    const vocalRatio = vocalPower / totalPower;
    const trebleRatio = treblePower / totalPower;

    // Deterministic spectral-spread guard for vocals:
    // A Hann-windowed pure sine puts > 98% of its vocal-band power inside 3 adjacent bins
    // (peak +/- 1 bin), whereas real singing/speech distributes harmonic + formant energy
    // across many bins (peak3Ratio <= 0.35). Keep a 0.08 floor so tonal test fixtures still
    // separate vocal-band segments from silence/sub-bass while rejecting sine false positives.
    let vocalSpreadFactor = 1.0;
    if (vocalPower > 1e-24) {
      const maxOffset = vocalHi - vocalLo;
      const pLeft = peakVocalOffset > 0 ? (vocalBinPowers[peakVocalOffset - 1] ?? 0) : 0;
      const pCenter = vocalBinPowers[peakVocalOffset] ?? 0;
      const pRight = peakVocalOffset < maxOffset ? (vocalBinPowers[peakVocalOffset + 1] ?? 0) : 0;
      const peak3Ratio = (pLeft + pCenter + pRight) / vocalPower;
      vocalSpreadFactor = Math.min(1.0, Math.max(0.08, 1 - (peak3Ratio - 0.35) / 0.45));
    }

    frameVocalRms[f] = Math.sqrt(Math.max(0, vocalPower));

    frameRatios.bass[f] = bassRatio;
    frameRatios.vocal[f] = vocalRatio;
    frameRatios.treble[f] = trebleRatio;

    frameScores.bass[f] = bassRatio * (0.3 + 0.7 * loudnessFactor);
    frameScores.vocal[f] = vocalRatio * (0.3 + 0.7 * loudnessFactor) * vocalSpreadFactor;
    frameScores.treble[f] = trebleRatio * (0.3 + 0.7 * loudnessFactor);
  }

  /**
   * Computes temporal vocal envelope modulation strictly across active-to-active vocal frames
   * inside `[startFrame, endFrame)`. Static tones / steady drones yield ~0.25 while expressive
   * singing/speech with syllabic phrasing yields up to 1.0 without distorting edge boundaries.
   */
  const computeVocalModulationFactor = (startFrame: number, endFrame: number): number => {
    let activeSum = 0;
    let activeCount = 0;
    for (let i = startFrame; i < endFrame; i++) {
      const r = frameVocalRms[i] ?? 0;
      if (r > 1e-12) {
        activeSum += r;
        activeCount++;
      }
    }
    if (activeCount < 2 || activeSum <= 1e-12) {
      return 0.25;
    }
    const meanActive = activeSum / activeCount;
    const activeFloor = meanActive * 0.1;

    let deltaSum = 0;
    let pairCount = 0;
    for (let i = startFrame + 1; i < endFrame; i++) {
      const prev = frameVocalRms[i - 1] ?? 0;
      const curr = frameVocalRms[i] ?? 0;
      if (prev >= activeFloor && curr >= activeFloor) {
        deltaSum += Math.abs(curr - prev);
        pairCount++;
      }
    }
    if (pairCount === 0) {
      return 0.25;
    }
    const modRatio = deltaSum / pairCount / meanActive;
    return 0.25 + 0.75 * Math.min(1, Math.max(0, modRatio / 0.12));
  };

  const pickBestWindow = <M extends SmartLoopBand | 'full'>(mode: M) => {
    // Geometric mean rewards simultaneous coverage. A single dominant band
    // cannot win Full by itself. Keep the three original estimators unchanged.
    const scores = mode === 'full'
      ? frameScores.bass.map((bass, i) =>
          Math.cbrt(bass * frameScores.vocal[i]! * frameScores.treble[i]!))
      : frameScores[mode as SmartLoopBand];
    const ratios = mode === 'full' ? scores : frameRatios[mode as SmartLoopBand];

    // If track is shorter than or equal to targetDurationSec, return the full track [0, duration]
    if (durationSec <= targetDurationSec) {
      let scoreSum = 0;
      let peakRatio = 0;
      for (let i = 0; i < numFrames; i++) {
        scoreSum += scores[i]!;
        if (ratios[i]! > peakRatio) peakRatio = ratios[i]!;
      }
      const modFactor = mode === 'vocal' ? computeVocalModulationFactor(0, numFrames) : 1.0;
      return {
        mode,
        startSec: 0,
        endSec: durationSec,
        score: (scoreSum / numFrames) * modFactor,
        peakBandRatio: peakRatio,
      };
    }

    const winFrames = Math.max(1, Math.min(numFrames, Math.round(targetDurationSec / hopSec)));

    // Sliding window sum over scores (weighted by internal temporal modulation for vocal windows)
    let currentSum = 0;
    for (let i = 0; i < winFrames; i++) {
      currentSum += scores[i]!;
    }

    let bestStartFrame = 0;
    let bestScore =
      (currentSum / winFrames) *
      (mode === 'vocal' ? computeVocalModulationFactor(0, winFrames) : 1.0);

    for (let start = 1; start <= numFrames - winFrames; start++) {
      currentSum += scores[start + winFrames - 1]! - scores[start - 1]!;
      const candidateScore =
        (currentSum / winFrames) *
        (mode === 'vocal' ? computeVocalModulationFactor(start, start + winFrames) : 1.0);
      if (candidateScore > bestScore) {
        bestScore = candidateScore;
        bestStartFrame = start;
      }
    }

    let peakRatio = 0;
    for (let i = bestStartFrame; i < bestStartFrame + winFrames; i++) {
      if (ratios[i]! > peakRatio) peakRatio = ratios[i]!;
    }

    const rawStartSec = (bestStartFrame * hopSamples) / sampleRate;
    const rawEndSec = Math.min(durationSec, rawStartSec + targetDurationSec);

    const snappedStart = snapLoopToLowEnergy(mono, sampleRate, rawStartSec, snapSearchSec);
    const snappedEnd = Math.min(
      durationSec,
      Math.max(
        snappedStart + 1.0,
        snapLoopToLowEnergy(mono, sampleRate, rawEndSec, snapSearchSec),
      ),
    );

    return {
      mode,
      startSec: snappedStart,
      endSec: snappedEnd,
      score: bestScore,
      peakBandRatio: peakRatio,
    };
  };

  const bassSeg = pickBestWindow('bass');
  const vocalSeg = pickBestWindow('vocal');
  const trebleSeg = pickBestWindow('treble');

  return {
    balanced: pickBestWindow('full'),
    windows: {
      full: fullWindow,
      bass: { startSec: bassSeg.startSec, endSec: bassSeg.endSec },
      vocal: { startSec: vocalSeg.startSec, endSec: vocalSeg.endSec },
      treble: { startSec: trebleSeg.startSec, endSec: trebleSeg.endSec },
    },
    segments: {
      bass: bassSeg,
      vocal: vocalSeg,
      treble: trebleSeg,
    },
  };
}

/**
 * Convenience wrapper analyzing multi-channel PCM arrays directly.
 */
export function analyzeSmartLoops(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: SmartLoopOptions = {},
): SmartLoopAnalysisResult {
  const mono = downmixToMono(channels);
  return analyzeSmartLoopsFromMono(mono, sampleRate, options);
}

/**
 * Computes a lightweight audio content fingerprint from start/mid/end PCM samples,
 * duration/sample count, sample rate, and channel count (never relies on filename).
 */
export function computeAudioContentFingerprint(
  channels: readonly Float32Array[],
  sampleRate: number,
): string {
  const chCount = channels.length;
  const len = channels[0]?.length ?? 0;
  let hash = 0x811c9dc5;

  const mixInt = (val: number) => {
    hash ^= val & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (val >>> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (val >>> 16) & 0xff;
    hash = Math.imul(hash, 0x01000193);
    hash ^= (val >>> 24) & 0xff;
    hash = Math.imul(hash, 0x01000193);
  };

  mixInt(Math.round(sampleRate));
  mixInt(chCount);
  mixInt(len);

  if (len > 0 && chCount > 0) {
    const sampleCount = 32;
    const probeStarts = [
      0,
      Math.max(0, Math.floor(len * 0.5) - Math.floor(sampleCount / 2)),
      Math.max(0, len - sampleCount),
    ];
    const maxCh = Math.min(2, chCount);
    for (let ch = 0; ch < maxCh; ch++) {
      const buf = channels[ch]!;
      for (const start of probeStarts) {
        const end = Math.min(buf.length, start + sampleCount);
        for (let i = start; i < end; i++) {
          const q = Math.round((buf[i] ?? 0) * 32767);
          mixInt(q);
        }
      }
    }
  }

  return `fp-${Math.round(sampleRate)}-${chCount}-${len}-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Extracts a stereo/multi-channel loop segment `[startSec, endSec)` and applies a short
 * raised-cosine crossfade across both channels at the wrap seam so looping repeats
 * cleanly with zero click or stereo discontinuity.
 */
export function buildCrossfadedStereoLoop(
  channels: readonly Float32Array[],
  sampleRate: number,
  startSec: number,
  endSec: number,
  crossfadeMs: number = 18,
): Float32Array[] {
  if (channels.length === 0 || sampleRate <= 0) {
    return [];
  }
  const srcLen = channels[0]!.length;
  const startIdx = Math.max(0, Math.min(srcLen - 1, Math.round(startSec * sampleRate)));
  const endIdx = Math.max(startIdx + 1, Math.min(srcLen, Math.round(endSec * sampleRate)));
  const segLen = endIdx - startIdx;

  const requestedXfade = Math.round((sampleRate * crossfadeMs) / 1000);
  const xfade = Math.min(Math.floor(segLen / 4), Math.max(0, requestedXfade));

  // If segment is too short for crossfade, return clean sliced copy
  if (xfade <= 2) {
    return channels.map((ch) => ch.slice(startIdx, endIdx));
  }

  const outLen = segLen - xfade;
  return channels.map((ch) => {
    const out = new Float32Array(outLen);
    // Seam wrap: blend tail [endIdx - xfade .. endIdx) fading out into head [startIdx .. startIdx + xfade) fading in
    for (let i = 0; i < xfade; i++) {
      const t = i / (xfade - 1);
      const wIn = 0.5 * (1 - Math.cos(Math.PI * t));
      const wOut = 1 - wIn;
      const headSample = ch[startIdx + i] ?? 0;
      const tailSample = ch[startIdx + outLen + i] ?? 0;
      out[i] = headSample * wIn + tailSample * wOut;
    }
    for (let i = xfade; i < outLen; i++) {
      out[i] = ch[startIdx + i] ?? 0;
    }
    return out;
  });
}

/**
 * Shifts a loop window forward or backward by `deltaSec` while preserving its duration
 * and clamping cleanly within `[0, durationSec]`.
 */
export function shiftLoopWindow(
  window: LoopWindow,
  deltaSec: number,
  durationSec: number,
): LoopWindow {
  if (durationSec <= 0) {
    return { startSec: 0, endSec: 0 };
  }
  const span = Math.min(durationSec, Math.max(1, window.endSec - window.startSec));
  const maxStart = Math.max(0, durationSec - span);
  const nextStart = Math.max(0, Math.min(maxStart, window.startSec + deltaSec));
  return {
    startSec: nextStart,
    endSec: Math.min(durationSec, nextStart + span),
  };
}
