import { useCallback, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n } from '../i18n/index.tsx';

export interface SlimVolumeBarProps {
  /** Normalized [0, 1] volume position (0 = mute, 1 = 0 dB). */
  value: number;
  onChange: (nextNorm01: number) => void;
}

/**
 * Visually subordinate slim (3px) Master Volume bar with zero numeric dB readouts.
 * Engine-only monitoring volume control placed inside the player capsule and Peak & Dip studio.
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
    <div className="flex items-center gap-2 select-none">
      <button
        type="button"
        onClick={toggleMute}
        aria-label={isMuted ? t.laras.unmuteAria : t.laras.muteAria}
        className="h-7 w-7 -ml-1 flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition shrink-0"
      >
        {isMuted ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4V9.5Z"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <path
              d="M16 9.5L20.5 15M20.5 9.5L16 15"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4V9.5Z"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <path
              d="M15.5 9.2A4.2 4.2 0 0 1 15.5 14.8"
              stroke="currentColor"
              strokeWidth="1.8"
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
        className="relative flex-1 h-7 flex items-center cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-signal)] rounded-md"
      >
        <div className="relative w-full h-[3px] rounded-full bg-[var(--color-surface-3)] overflow-hidden">
          <span
            aria-hidden="true"
            className="absolute left-0 top-0 bottom-0 rounded-full bg-[var(--color-text-muted)]"
            style={{ width: `${clamped * 100}%` }}
          />
        </div>
        <span
          aria-hidden="true"
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3 w-3 rounded-full bg-[var(--color-paper)] shadow-[0_1px_5px_rgba(0,0,0,0.65)] pointer-events-none"
          style={{ left: `${clamped * 100}%` }}
        />
      </div>

      <span
        className="h-7 w-5 flex items-center justify-end text-[var(--color-text-dim)] shrink-0"
        aria-hidden="true"
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
          <path
            d="M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4V9.5Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M15.5 9.2A4.2 4.2 0 0 1 15.5 14.8M18.2 6.8A7.4 7.4 0 0 1 18.2 17.2"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </span>
    </div>
  );
}
