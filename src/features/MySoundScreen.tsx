import { ms } from '../i18n/ms.ts';

/**
 * Minimalist Phase 2 My Sound empty state (aggregation, Canvas 2D FR chart, and new IEM AutoEQ
 * are implemented in Phases 4–5).
 */
export function MySoundScreen() {
  return (
    <div className="flex-1 min-h-0 flex flex-col justify-center px-6 text-center">
      <div className="mx-auto w-full max-w-xs rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-6 space-y-3">
        <div className="mx-auto h-11 w-11 rounded-full bg-[var(--color-surface-2)] flex items-center justify-center text-[var(--color-accent)]">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M3.5 14C6.5 14 7.5 8 10.5 8C13.5 8 14 16 17 16C18.8 16 19.8 13.5 20.5 12"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <h1 className="text-[19px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
          {ms.mySoundScreen.emptyTitle}
        </h1>

        <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
          {ms.mySoundScreen.emptyBody}
        </p>

        <p className="pt-2 border-t border-[var(--color-border-hairline)] text-[11px] leading-relaxed text-[var(--color-text-muted)]/80">
          {ms.mySoundScreen.phase45Note}
        </p>
      </div>
    </div>
  );
}
