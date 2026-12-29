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
 * Thumb-zone tactile OLED macro slider for the 3 fixed orthogonal Layer A controls.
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
    // Double-tap: cepat DAN di tempat yang hampir sama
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
    <div className="min-h-[64px] flex flex-col justify-center select-none">
      <div className="flex items-center justify-between gap-2 mb-0.5">
        <span className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--color-text-primary)]">
          {label}
        </span>
        <button
          type="button"
          disabled={isNeutral}
          onClick={handleReset}
          aria-label={`${resetLabel} ${label}`}
          className={`min-h-[28px] px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 text-[11px] font-medium border transition ${
            isNeutral
              ? 'border-[var(--color-border-hairline)] bg-[var(--color-surface-1)]/60 text-[var(--color-text-muted)]/45 cursor-default'
              : 'border-[var(--color-accent)]/35 bg-[var(--color-accent)]/12 text-[var(--color-accent)] hover:bg-[var(--color-accent)]/20 active:scale-95'
          }`}
        >
          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M3.5 8A4.5 4.5 0 1 1 5.05 11.4M3.5 8V4.8M3.5 8H6.7"
              stroke="currentColor"
              strokeWidth="1.6"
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
        className="relative h-10 flex items-center cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] rounded-xl"
      >
        {/* 6px recessed tactile fader groove */}
        <div className="relative w-full h-[6px] rounded-full bg-[var(--color-track)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)] overflow-visible">
          {/* Center neutral detent tick */}
          <span
            aria-hidden="true"
            className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 h-3.5 w-[1.5px] rounded-full bg-white/30"
          />

          {/* Center-outward active fill */}
          {fillWidth > 0.2 && (
            <span
              aria-hidden="true"
              className="absolute top-0 bottom-0 rounded-full bg-[var(--color-accent)]"
              style={{
                left: `${fillLeft}%`,
                width: `${fillWidth}%`,
              }}
            />
          )}
        </div>

        {/* 48x48px touch hit envelope around 28px machined precision studio knob */}
        <span
          aria-hidden="true"
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-12 w-12 flex items-center justify-center pointer-events-none"
          style={{ left: `${pct}%` }}
        >
          <span
            className={`h-7 w-7 rounded-full flex items-center justify-center shadow-[0_3px_10px_rgba(0,0,0,0.45)] transition-transform duration-75 ${
              isNeutral
                ? 'bg-gradient-to-b from-[#ECEEF2] to-[#CFD4DE] ring-1 ring-white/25'
                : 'bg-gradient-to-b from-[#FFFFFF] to-[#E1E5EE] ring-2 ring-[var(--color-accent)]/70'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                isNeutral ? 'bg-[#8F96A3]/55' : 'bg-[var(--color-accent)]'
              }`}
            />
          </span>
        </span>
      </div>

      {/* Left · Neutral · Right labels aligned directly beneath full-width track */}
      <div className="grid grid-cols-3 items-center text-[11px] font-medium -mt-0.5 pointer-events-none">
        <span
          className={`text-left transition-colors ${
            value < -0.15 ? 'text-[var(--color-text-primary)]' : 'text-[var(--color-text-muted)]'
          }`}
        >
          {lowLabel}
        </span>
        <span
          className={`text-center transition-colors ${
            isNeutral ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]/70'
          }`}
        >
          {neutralLabel}
        </span>
        <span
          className={`text-right transition-colors ${
            value > 0.15 ? 'text-[var(--color-text-primary)]' : 'text-[var(--color-text-muted)]'
          }`}
        >
          {highLabel}
        </span>
      </div>
    </div>
  );
}
