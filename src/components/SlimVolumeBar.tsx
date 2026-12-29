import { useCallback, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n } from '../i18n/index.tsx';

export interface SlimVolumeBarProps {
  /** Normalized [0, 1] volume position (0 = mute, 1 = 0 dB). */
  value: number;
  onChange: (nextNorm01: number) => void;
}

/**
 * Visually subordinate slim (2.5px) Master Volume bar with zero dB numbers.
 * Engine-only monitoring volume control placed in the passive top zone of Laras
 * and inside the Peak & Dip sheet so users never confuse it with the Bass slider.
 */
export function SlimVolumeBar({ value, onChange }: SlimVolumeBarProps) {
  const { t } = useI18n();
  const railRef = useRef<HTMLDivElement | null>(null);
  const lastNonZeroRef = useRef<number>(value > 0 ? value : 0.9);

  const clamped = Math.max(0, Math.min(1, value));
  if (clamped > 0.02) {
    lastNonZeroRef.current = clamped;
  }

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const rail = railRef.current;
      if (!rail) return;
      const rect = rail.getBoundingClientRect();
      if (rect.width <= 0) return;
      const next = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      onChange(next < 0.02 ? 0 : next);
    },
    [onChange],
  );

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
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
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      onChange(Math.min(1, clamped + 0.05));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.max(0, clamped - 0.05);
      onChange(next < 0.02 ? 0 : next);
    }
  };

  const toggleMute = () => {
    if (clamped <= 0) {
      onChange(lastNonZeroRef.current);
    } else {
      onChange(0);
    }
  };

  const isMuted = clamped <= 0;

  return (
    <div className="flex items-center gap-2.5 select-none">
      <button
        type="button"
        onClick={toggleMute}
        aria-label={isMuted ? t.laras.unmuteAria : t.laras.muteAria}
        className="h-9 w-9 -ml-1.5 flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition shrink-0"
      >
        {isMuted ? (
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2.5 6H5.2L8.5 3.2V12.8L5.2 10H2.5V6Z"
              fill="currentColor"
            />
            <path
              d="M11 6L14 10M14 6L11 10"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M2.5 6H5.2L8.5 3.2V12.8L5.2 10H2.5V6Z"
              fill="currentColor"
            />
            <path
              d="M10.8 6.2C11.4 6.7 11.7 7.3 11.7 8C11.7 8.7 11.4 9.3 10.8 9.8"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
          </svg>
        )}
      </button>

      <div
        ref={railRef}
        role="slider"
        tabIndex={0}
        aria-label={t.laras.masterVolumeAria}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(clamped * 100)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
        style={{ touchAction: 'none' }}
        className="relative flex-1 h-8 flex items-center cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-white/40 rounded-md"
      >
        <div className="relative w-full h-[2.5px] rounded-full bg-white/[0.14]">
          <span
            aria-hidden="true"
            className="absolute left-0 top-0 bottom-0 rounded-full bg-white/65"
            style={{ width: `${clamped * 100}%` }}
          />
        </div>
        <span
          aria-hidden="true"
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3 w-3 rounded-full bg-[#E5E5EA] shadow-sm pointer-events-none"
          style={{ left: `${clamped * 100}%` }}
        />
      </div>

      <span className="h-7 w-7 flex items-center justify-center text-[var(--color-text-muted)] shrink-0" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path
            d="M2 6H4.6L7.8 3.2V12.8L4.6 10H2V6Z"
            fill="currentColor"
          />
          <path
            d="M10 6.1C10.6 6.6 11 7.3 11 8C11 8.7 10.6 9.4 10 9.9M12 4.4C13.1 5.3 13.7 6.6 13.7 8C13.7 9.4 13.1 10.7 12 11.6"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      </span>
    </div>
  );
}
