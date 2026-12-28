/**
 * Pure logarithmic-frequency Canvas 2D coordinate mapping & Y-axis scaling utilities.
 * Zero DOM or Canvas runtime dependencies — unit-tested directly in Vitest.
 */

export type FRChartViewMode = 'delta' | 'full';

export const CHART_MIN_HZ = 20;
export const CHART_MAX_HZ = 20000;
export const CHART_X_TICKS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000] as const;

/**
 * Maps frequency in Hz logarithmically to an X coordinate in [0, width].
 */
export function freqToX(
  freq: number,
  width: number,
  minHz: number = CHART_MIN_HZ,
  maxHz: number = CHART_MAX_HZ,
): number {
  if (width <= 0 || maxHz <= minHz) return 0;
  const clamped = Math.min(Math.max(freq, minHz), maxHz);
  const ratio = Math.log(clamped / minHz) / Math.log(maxHz / minHz);
  return ratio * width;
}

/**
 * Inverse mapping from X coordinate in [0, width] back to frequency in Hz.
 */
export function xToFreq(
  x: number,
  width: number,
  minHz: number = CHART_MIN_HZ,
  maxHz: number = CHART_MAX_HZ,
): number {
  if (width <= 0 || maxHz <= minHz) return minHz;
  const ratio = Math.min(Math.max(x / width, 0), 1);
  return minHz * Math.pow(maxHz / minHz, ratio);
}

/**
 * Maps an SPL or delta value (dB) to a Y coordinate in [0, height] (higher dB = smaller Y).
 */
export function dbToY(db: number, height: number, yMin: number, yMax: number): number {
  if (height <= 0 || yMax <= yMin) return 0;
  const ratio = (db - yMin) / (yMax - yMin);
  return height * (1 - ratio);
}

/**
 * Computes clean, rounded [yMin, yMax] bounds across all visible curves.
 *  - `'delta'` mode defaults tightly to [-8, +8] dB, expanding cleanly in 2 dB steps if exceeded.
 *  - `'full'` mode snaps to 5 dB steps with at least +-2.5 dB vertical breathing room.
 */
export function computeYBounds(
  curves: readonly ArrayLike<number>[],
  viewMode: FRChartViewMode,
): [number, number] {
  let minVal = Infinity;
  let maxVal = -Infinity;

  for (let c = 0; c < curves.length; c++) {
    const arr = curves[c]!;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i];
      if (v !== undefined && Number.isFinite(v)) {
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
      }
    }
  }

  if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) {
    return viewMode === 'delta' ? [-8, 8] : [-15, 15];
  }

  if (viewMode === 'delta') {
    const absMax = Math.max(Math.abs(minVal), Math.abs(maxVal));
    if (absMax <= 7) {
      return [-8, 8];
    }
    const bound = Math.ceil((absMax + 1.5) / 2) * 2;
    return [-bound, bound];
  }

  // 'full' mode: snap cleanly to 5 dB steps with breathing room
  const yMin = Math.floor((minVal - 2.5) / 5) * 5;
  const yMax = Math.ceil((maxVal + 2.5) / 5) * 5;
  if (yMax - yMin < 15) {
    const mid = Math.round(((yMin + yMax) / 2) / 5) * 5;
    return [mid - 10, mid + 10];
  }
  return [yMin, yMax];
}

/**
 * Binary-searches a sorted ascending frequency array for the index nearest `targetHz`
 * in log-frequency space.
 */
export function findNearestFreqIndex(freqs: ArrayLike<number>, targetHz: number): number {
  const n = freqs.length;
  if (n <= 1) return 0;
  if (targetHz <= (freqs[0] ?? 0)) return 0;
  if (targetHz >= (freqs[n - 1] ?? 0)) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if ((freqs[mid] ?? 0) <= targetHz) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const logTarget = Math.log(Math.max(targetHz, 1e-6));
  const distLo = Math.abs(logTarget - Math.log(Math.max(freqs[lo] ?? 1e-6, 1e-6)));
  const distHi = Math.abs(Math.log(Math.max(freqs[hi] ?? 1e-6, 1e-6)) - logTarget);
  return distLo <= distHi ? lo : hi;
}
