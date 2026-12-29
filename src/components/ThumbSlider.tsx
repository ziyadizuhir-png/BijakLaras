import { useCallback, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { DEFAULT_LAYER_A_DETENT, snapLayerADetent } from '../dsp/index.ts';

export interface ThumbSliderProps {
  label: string;
  lowLabel: string;
  highLabel: string;
  neutralLabel?: string;
  resetLabel?: string;
  value: number;
  min: number;
  max: number;
  onChange: (nextValue: number) => void;
}

/**
 * Piecewise-linear mapping so neutral `0` always sits dead-center (50%) across all 3 sliders
 * (even for asymmetric Bass: -6.0 to +5.0 dB and Treble: -5.0 to +6.0 dB), creating a clean vertical detent axis.
 */
function valueToPercent(value: number, min: number, max: number): number {
  if (value === 0) return 50;
  if (value < 0) {
    const ratio = Math.min(Math.max(value / min, 0), 1); // 0 at center, 1 at min
    return 50 * (1 - ratio);
  }
  const ratio = Math.min(Math.max(value / max, 0), 1); // 0 at center, 1 at max
  return 50 + 50 * ratio;
}

function percentToValue(pct: number, min: number, max: number): number {
  const clamped = Math.min(Math.max(pct, 0), 100);
  if (clamped < 50) {
    const ratio = (50 - clamped) / 50;
    return min * ratio;
  }
  const ratio = (clamped - 50) / 50;
  return max * ratio;
}

function triggerDetentHaptic(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(8);
    }
  } catch {
    // Ignore unsupported vibration environments
  }
}

/**
 * Thumb-zone Quiet Precision macro slider for the 3 fixed orthogonal Layer A controls.
 * Strictly blind-by-default: displays ZERO dB numbers or Hz/Q values.
 */
export function ThumbSlider({
  label,
  lowLabel,
  highLabel,
  neutralLabel = 'Neutral',
  resetLabel = 'Reset',
  value,
  min,
  max,
  onChange,
}: ThumbSliderProps) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const lastTapRef = useRef({ time: 0, x: 0 });
  const prevWasZeroRef = useRef<boolean>(value === 0);

  const commitValue = useCallback(
    (rawVal: number) => {
      const snapped = snapLayerADetent(rawVal, DEFAULT_LAYER_A_DETENT);
      const isNowZero = snapped === 0;
      if (isNowZero && !prevWasZeroRef.current) {
        triggerDetentHaptic();
      }
      prevWasZeroRef.current = isNowZero;
      onChange(snapped);
    },
    [onChange],
  );

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const rail = railRef.current;
      if (!rail) return;
      const rect = rail.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      commitValue(percentToValue(pct, min, max));
    },
    [commitValue, min, max],
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const now = performance.now();
    const last = lastTapRef.current;
    // Double-tap: fast AND near the same point
    if (now - last.time < 280 && Math.abs(e.clientX - last.x) < 24) {
      lastTapRef.current = { time: 0, x: 0 };
      prevWasZeroRef.current = false;
      commitValue(0);
      return;
    }
    lastTapRef.current = { time: now, x: e.clientX };

    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    updateFromClientX(e.clientX);
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = 0.2;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      commitValue(Math.min(max, value + step));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      commitValue(Math.max(min, value - step));
    } else if (e.key === '0' || e.key === 'Home') {
      e.preventDefault();
      commitValue(0);
    }
  };

  const handleReset = () => {
    prevWasZeroRef.current = false;
    commitValue(0);
  };

  const pct = valueToPercent(value, min, max);
  const fillLeft = Math.min(50, pct);
  const fillWidth = Math.abs(pct - 50);
  const isNeutral = Math.abs(value) < 1e-6;

  return (
    <div className="min-h-[60px] flex flex-col justify-center select-none">
      <div className="flex items-center justify-between gap-2 mb-0.5">
        <span className="text-[15.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]">
          {label}
        </span>
        <button
          type="button"
          disabled={isNeutral}
          onClick={handleReset}
          aria-label={`${resetLabel} ${label}`}
          className={`min-h-[26px] px-2.5 rounded-full inline-flex items-center gap-1 font-mono text-[10.5px] tracking-[0.04em] border transition ${
            isNeutral
              ? 'border-transparent bg-transparent text-[var(--color-text-dim)] cursor-default'
              : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-2)] text-[var(--color-paper)] hover:border-[var(--color-border-strong)] active:scale-95'
          }`}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4.5 9.5A7.5 7.5 0 1 1 6.2 14.7M4.5 5V9.5H9"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span>{resetLabel}</span>
        </button>
      </div>

      <div
        ref={railRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number(value.toFixed(2))}
        aria-valuetext={isNeutral ? neutralLabel : value > 0 ? highLabel : lowLabel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
        style={{ touchAction: 'none' }}
        className="relative h-9 flex items-center cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-signal)] rounded-xl"
      >
        {/* 6px precision recessed groove */}
        <div className="relative w-full h-[6px] rounded-full bg-[var(--color-surface-3)] overflow-visible">
          {/* Center neutral detent notch */}
          <span
            aria-hidden="true"
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-3.5 w-[2px] rounded-full bg-[var(--color-paper)]/28"
          />

          {/* Center-outward warm paper active fill */}
          {fillWidth > 0.2 && (
            <span
              aria-hidden="true"
              className="absolute top-0 bottom-0 rounded-full bg-[var(--color-paper)]"
              style={{
                left: `${fillLeft}%`,
                width: `${fillWidth}%`,
              }}
            />
          )}
        </div>

        {/* 48x48px touch envelope around 26px warm-paper knob with Signal Red micro-core */}
        <span
          aria-hidden="true"
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-12 w-12 flex items-center justify-center pointer-events-none"
          style={{ left: `${pct}%` }}
        >
          <span className="h-[26px] w-[26px] rounded-full bg-[var(--color-paper)] shadow-[0_3px_12px_rgba(0,0,0,0.65),0_0_0_3px_var(--color-surface-1)] flex items-center justify-center transition-transform duration-75">
            <span
              className={`h-1.5 w-1.5 rounded-full transition-colors ${
                isNeutral ? 'bg-[var(--color-text-dim)]' : 'bg-[var(--color-signal)]'
              }`}
            />
          </span>
        </span>
      </div>

      {/* Left · NEUTRAL · Right semantic poles */}
      <div className="grid grid-cols-3 items-center -mt-0.5 pointer-events-none">
        <span
          className={`text-left text-[11.5px] transition-colors ${
            value < -0.15
              ? 'text-[var(--color-paper)] font-medium'
              : 'text-[var(--color-text-muted)]'
          }`}
        >
          {lowLabel}
        </span>
        <span
          className={`text-center font-mono text-[9.5px] tracking-[0.08em] uppercase transition-colors ${
            isNeutral ? 'text-[var(--color-paper)]' : 'text-[var(--color-text-dim)]'
          }`}
        >
          {neutralLabel}
        </span>
        <span
          className={`text-right text-[11.5px] transition-colors ${
            value > 0.15
              ? 'text-[var(--color-paper)] font-medium'
              : 'text-[var(--color-text-muted)]'
          }`}
        >
          {highLabel}
        </span>
      </div>
    </div>
  );
}
