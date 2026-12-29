import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import type { ConfidenceLevel, MySoundResult } from '../types/index.ts';
import { useI18n } from '../i18n/index.tsx';
import {
  CHART_X_TICKS,
  computeYBounds,
  dbToY,
  findNearestFreqIndex,
  freqToX,
  xToFreq,
  type FRChartViewMode,
} from './logFrMath.ts';

export interface LogFRCanvasProps {
  result: MySoundResult;
  viewMode: FRChartViewMode;
  /** Optional active IEM raw FR overlay (only passed when active IEM rig matches). */
  rawIemSpl?: Float64Array | null;
  /** Optional active IEM effective FR overlay (RawFR + Layer0 + LayerA, excluding Layer B). */
  tunedIemSpl?: Float64Array | null;
}

const PAD_LEFT = 34;
const PAD_RIGHT = 12;
const PAD_TOP = 14;
const PAD_BOTTOM = 26;
const CONF_STRIP_HEIGHT = 3.5;

function formatTickHz(hz: number): string {
  return hz >= 1000 ? `${hz / 1000}k` : `${hz}`;
}

function formatReadoutHz(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`;
}

function formatDb(v: number): string {
  const clean = Math.abs(v) < 0.05 ? 0 : v;
  return `${clean > 0 ? '+' : ''}${clean.toFixed(1)} dB`;
}

function confidenceColor(level: ConfidenceLevel): string {
  if (level === 'high') return '#4CD97B';
  if (level === 'medium') return 'rgba(245, 243, 236, 0.52)';
  return 'rgba(242, 167, 59, 0.65)';
}

/**
 * Lightweight High-DPI Canvas 2D Log-Frequency (20 Hz–20 kHz) renderer for My Sound.
 * Quiet Precision palette: Warm Paper primary curve (#F5F3EC), subtle confidence ribbon,
 * dashed IEF 2025 baseline, Signal Red interactive crosshair dot.
 * Shown ONLY inside My Sound / Reveal views (NEVER on Tab 1: Laras).
 */
export function LogFRCanvas({
  result,
  viewMode,
  rawIemSpl = null,
  tunedIemSpl = null,
}: LogFRCanvasProps) {
  const { t: ms } = useI18n();
  const confidenceLabel = (level: ConfidenceLevel): string => {
    if (level === 'high') return ms.mySoundScreen.confidenceHigh;
    if (level === 'medium') return ms.mySoundScreen.confidenceMedium;
    return ms.mySoundScreen.confidenceLow;
  };
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 320, height: 220 });
  const [scrubIdx, setScrubIdx] = useState<number | null>(null);

  // Observe responsive container width cleanly
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect || rect.width <= 0) return;
      setSize({ width: Math.round(rect.width), height: 220 });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Derive plotted curves depending on 'delta' vs 'full' mode
  const plotted = useMemo(() => {
    const { freqs, baseTarget, mySound, meanDelta, stdDev } = result;
    const n = freqs.length;

    const main = new Float64Array(n);
    const upper = new Float64Array(n);
    const lower = new Float64Array(n);
    const base = new Float64Array(n);
    const rawOverlay = rawIemSpl ? new Float64Array(n) : null;
    const tunedOverlay = tunedIemSpl ? new Float64Array(n) : null;

    for (let i = 0; i < n; i++) {
      const b = baseTarget[i] ?? 0;
      const m = viewMode === 'delta' ? (meanDelta[i] ?? 0) : (mySound[i] ?? 0);
      const sd = stdDev[i] ?? 0;
      main[i] = m;
      upper[i] = m + sd;
      lower[i] = m - sd;
      base[i] = viewMode === 'delta' ? 0 : b;
      if (rawOverlay && rawIemSpl) {
        rawOverlay[i] = viewMode === 'delta' ? (rawIemSpl[i] ?? 0) - b : (rawIemSpl[i] ?? 0);
      }
      if (tunedOverlay && tunedIemSpl) {
        tunedOverlay[i] = viewMode === 'delta' ? (tunedIemSpl[i] ?? 0) - b : (tunedIemSpl[i] ?? 0);
      }
    }

    const curvesForBounds: ArrayLike<number>[] = [main, upper, lower, base];
    if (rawOverlay) curvesForBounds.push(rawOverlay);
    if (tunedOverlay) curvesForBounds.push(tunedOverlay);
    const [yMin, yMax] = computeYBounds(curvesForBounds, viewMode);

    return { main, upper, lower, base, rawOverlay, tunedOverlay, yMin, yMax };
  }, [result, viewMode, rawIemSpl, tunedIemSpl]);

  // Render high-DPI Canvas 2D plot
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const { width, height } = size;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const plotW = Math.max(10, width - PAD_LEFT - PAD_RIGHT);
    const plotH = Math.max(10, height - PAD_TOP - PAD_BOTTOM - CONF_STRIP_HEIGHT);
    const { freqs, confidence } = result;
    const { main, upper, lower, base, rawOverlay, tunedOverlay, yMin, yMax } = plotted;

    ctx.clearRect(0, 0, width, height);

    // 1. Hairline Horizontal Grid + Monospace Y Axis Labels
    const yStep = viewMode === 'delta' ? (yMax - yMin <= 16 ? 4 : 5) : 5;
    ctx.font = '9.5px ui-monospace, "SF Mono", "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let db = Math.ceil(yMin / yStep) * yStep; db <= yMax; db += yStep) {
      const y = PAD_TOP + dbToY(db, plotH, yMin, yMax);
      ctx.strokeStyle = db === 0 ? 'rgba(245, 243, 236, 0.18)' : 'rgba(245, 243, 236, 0.065)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(PAD_LEFT, y);
      ctx.lineTo(PAD_LEFT + plotW, y);
      ctx.stroke();

      ctx.fillStyle = '#8C8A84';
      ctx.fillText(db > 0 ? `+${db}` : `${db}`, PAD_LEFT - 6, y);
    }

    // 2. Hairline Vertical Log-Frequency Grid + X Axis Labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const tick of CHART_X_TICKS) {
      const x = PAD_LEFT + freqToX(tick, plotW);
      ctx.strokeStyle = tick === 1000 ? 'rgba(245, 243, 236, 0.15)' : 'rgba(245, 243, 236, 0.05)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, PAD_TOP);
      ctx.lineTo(x, PAD_TOP + plotH);
      ctx.stroke();

      if (width < 320 && tick === 50) continue;
      ctx.fillStyle = '#8C8A84';
      ctx.fillText(formatTickHz(tick), x, PAD_TOP + plotH + CONF_STRIP_HEIGHT + 6);
    }

    // Clip curves to plot area
    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD_LEFT, PAD_TOP, plotW, plotH);
    ctx.clip();

    // 3. Confidence Band Envelope (shaded mySound +- stdDev)
    if (result.iemCount >= 2) {
      const n = freqs.length;
      let segStart = 0;
      while (segStart < n - 1) {
        const segConf = confidence[segStart] ?? 'low';
        let segEnd = segStart + 1;
        while (segEnd < n - 1 && (confidence[segEnd] ?? 'low') === segConf) {
          segEnd++;
        }

        ctx.beginPath();
        for (let i = segStart; i <= segEnd; i++) {
          const x = PAD_LEFT + freqToX(freqs[i]!, plotW);
          const y = PAD_TOP + dbToY(upper[i]!, plotH, yMin, yMax);
          if (i === segStart) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        for (let i = segEnd; i >= segStart; i--) {
          const x = PAD_LEFT + freqToX(freqs[i]!, plotW);
          const y = PAD_TOP + dbToY(lower[i]!, plotH, yMin, yMax);
          ctx.lineTo(x, y);
        }
        ctx.closePath();

        ctx.fillStyle =
          segConf === 'high'
            ? 'rgba(245, 243, 236, 0.13)'
            : segConf === 'medium'
              ? 'rgba(245, 243, 236, 0.085)'
              : 'rgba(245, 243, 236, 0.045)';
        ctx.fill();

        segStart = segEnd;
      }
    }

    const drawCurve = (
      values: Float64Array,
      strokeStyle: string,
      lineWidth: number,
      dash: number[] = [],
    ) => {
      ctx.save();
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash(dash);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i < freqs.length; i++) {
        const x = PAD_LEFT + freqToX(freqs[i]!, plotW);
        const y = PAD_TOP + dbToY(values[i]!, plotH, yMin, yMax);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    // 4. Base Target (dashed muted ivory line)
    drawCurve(base, 'rgba(245, 243, 236, 0.34)', 1.3, [4, 4]);

    // 5. Optional Active IEM Overlays (Raw FR & Effective Tuned FR excluding Layer B)
    if (rawOverlay) {
      drawCurve(rawOverlay, 'rgba(242, 167, 59, 0.68)', 1.25, [2, 3]);
    }
    if (tunedOverlay) {
      drawCurve(tunedOverlay, 'rgba(255, 77, 61, 0.78)', 1.55);
    }

    // 6. Primary My Sound Curve (Warm Paper #F5F3EC)
    drawCurve(main, '#F5F3EC', 2.3);

    // 7. Interactive Crosshair Vertical Line + Signal Red Focal Dot
    if (scrubIdx !== null && scrubIdx >= 0 && scrubIdx < freqs.length) {
      const cx = PAD_LEFT + freqToX(freqs[scrubIdx]!, plotW);
      const cy = PAD_TOP + dbToY(main[scrubIdx]!, plotH, yMin, yMax);

      ctx.strokeStyle = 'rgba(245, 243, 236, 0.3)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, PAD_TOP);
      ctx.lineTo(cx, PAD_TOP + plotH);
      ctx.stroke();

      ctx.fillStyle = '#FF4D3D';
      ctx.beginPath();
      ctx.arc(cx, cy, 4.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#F5F3EC';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.restore();

    // 8. Bottom Confidence Strip
    const stripY = PAD_TOP + plotH + 1;
    const n = freqs.length;
    for (let i = 0; i < n - 1; i++) {
      const x0 = PAD_LEFT + freqToX(freqs[i]!, plotW);
      const x1 = PAD_LEFT + freqToX(freqs[i + 1]!, plotW);
      ctx.fillStyle = confidenceColor(confidence[i] ?? 'low');
      ctx.fillRect(x0, stripY, Math.max(1, x1 - x0 + 0.5), CONF_STRIP_HEIGHT);
    }
  }, [size, result, plotted, viewMode, scrubIdx]);

  const updateScrubFromClientX = useCallback(
    (clientX: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const plotW = Math.max(10, rect.width - PAD_LEFT - PAD_RIGHT);
      const localX = clientX - rect.left - PAD_LEFT;
      const hz = xToFreq(localX, plotW);
      setScrubIdx(findNearestFreqIndex(result.freqs, hz));
    },
    [result.freqs],
  );

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    updateScrubFromClientX(e.clientX);
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    updateScrubFromClientX(e.clientX);
  };

  const handlePointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setScrubIdx(null);
  };

  const activeConf: ConfidenceLevel =
    scrubIdx !== null ? (result.confidence[scrubIdx] ?? 'low') : 'low';

  return (
    <div ref={containerRef} className="space-y-1.5 select-none">
      {/* Floating Crosshair Readout Pill (or calm scrub hint) */}
      <div className="h-7 flex items-center justify-center">
        {scrubIdx !== null ? (
          <div className="inline-flex items-center gap-2 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-strong)] px-3 py-1 font-mono text-[10.5px] font-medium tabular-nums">
            <span className="text-[var(--color-paper)]">
              {formatReadoutHz(result.freqs[scrubIdx] ?? 1000)}
            </span>
            <span className="text-[var(--color-text-dim)]">·</span>
            <span className="text-[var(--color-paper)]">
              {formatDb(result.mySound[scrubIdx] ?? 0)}
            </span>
            <span className="text-[var(--color-text-dim)]">·</span>
            <span className="text-[var(--color-text-muted)]">
              Δ {formatDb(result.meanDelta[scrubIdx] ?? 0)}
            </span>
            <span className="text-[var(--color-text-dim)]">·</span>
            <span className="text-[var(--color-text-muted)]">
              σ {(result.stdDev[scrubIdx] ?? 0).toFixed(1)}
            </span>
            <span
              className="rounded-full px-1.5 py-[1px] text-[9.5px]"
              style={{
                color: activeConf === 'low' ? '#F2A73B' : confidenceColor(activeConf),
                backgroundColor: 'rgba(245,243,236,0.06)',
              }}
            >
              {confidenceLabel(activeConf)}
            </span>
          </div>
        ) : (
          <span className="font-mono text-[10px] tracking-[0.04em] text-[var(--color-text-dim)]">
            {ms.mySoundScreen.scrubHint}
          </span>
        )}
      </div>

      {/* High-DPI Canvas */}
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        style={{
          width: '100%',
          height: `${size.height}px`,
          touchAction: 'none',
        }}
        className="block rounded-2xl bg-[var(--color-canvas)]/55 cursor-crosshair"
        aria-label="Graf Respons Frekuensi My Sound"
      />
    </div>
  );
}
