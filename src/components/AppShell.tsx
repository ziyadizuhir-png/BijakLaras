import type { ReactNode } from 'react';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { BottomNav } from './BottomNav.tsx';
import { PwaPromptBanner } from './PwaPromptBanner.tsx';
import { SoundprintAppIcon } from './SoundprintMark.tsx';

export interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const {
    state,
    activeTargetRef,
    isBaseTargetActive,
    setActiveTab,
    setActiveSheet,
    clearError,
  } = useAppStore();
  const { locale, toggleLocale, t } = useI18n();

  const iemTitle = state.activeIem.name.trim() || t.header.selectIem;
  const activeRigShort = t.rigShort[state.activeIem.rigType];
  const activeRigLabel = t.rigs[state.activeIem.rigType];

  const isMySoundStart = isBaseTargetActive && state.activeIem.startingMode === 'mySound';
  const statusText = isMySoundStart
    ? `${t.header.badgeMySoundBase} · ${activeRigShort}`
    : isBaseTargetActive
      ? `${t.header.badgeIefBase} · ${activeRigShort}`
      : activeTargetRef.isPlaceholder
        ? t.header.badgeNeedsTarget(activeRigLabel)
        : `${t.header.badgeDirectEq} · ${activeRigShort}`;

  const statusDotClass = isMySoundStart
    ? 'bg-[var(--color-signal)]'
    : isBaseTargetActive
      ? 'bg-[var(--color-verified)]'
      : activeTargetRef.isPlaceholder
        ? 'bg-[var(--color-caution)]'
        : 'bg-[var(--color-text-dim)]';

  return (
    <div className="h-[100dvh] w-full bg-[var(--color-canvas)] flex justify-center overflow-hidden">
      <div className="relative h-[100dvh] w-full max-w-[480px] overflow-hidden flex flex-col bg-[var(--color-canvas)] text-[var(--color-text-primary)] sm:border-x sm:border-[var(--color-border-hairline)]">
        {/* Quiet Precision Top Bar with Soundprint Identity + Active IEM Switcher */}
        <header
          className="shrink-0 flex items-center justify-between px-4 pb-2 gap-2"
          style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
        >
          <button
            type="button"
            onClick={() => setActiveTab('iem')}
            className="min-w-0 min-h-[44px] flex items-center gap-2.5 text-left px-1.5 py-1 rounded-2xl hover:bg-[var(--color-surface-1)] active:scale-[0.99] transition group"
          >
            <SoundprintAppIcon size={34} />
            <span className="min-w-0 flex flex-col">
              <span className="text-[15.5px] font-semibold tracking-[-0.02em] leading-tight truncate text-[var(--color-text-primary)] group-hover:opacity-90 transition">
                {iemTitle}
              </span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] tracking-[0.06em] uppercase text-[var(--color-text-muted)] truncate mt-0.5">
                <span
                  className={`h-1.5 w-1.5 rounded-full shrink-0 ${statusDotClass}`}
                  aria-hidden="true"
                />
                <span className="truncate">{statusText}</span>
              </span>
            </span>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={toggleLocale}
              aria-label={`${locale === 'ms' ? 'BM' : 'EN'} — ${t.pwa.languageLabel}`}
              className="min-h-[36px] min-w-[38px] px-2.5 rounded-full border border-[var(--color-border-hairline)] bg-[var(--color-surface-1)] font-mono text-[10.5px] font-semibold tracking-[0.06em] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] active:scale-95 transition"
            >
              {locale === 'ms' ? 'MS' : 'EN'}
            </button>

            <button
              type="button"
              onClick={() => setActiveSheet('settings')}
              aria-label={t.header.settingsAria}
              className="h-11 w-11 rounded-full flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-1)] active:scale-95 transition shrink-0"
            >
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.7" />
                <path
                  d="M19.4 15A1.65 1.65 0 0 0 19.73 16.82L19.79 16.88A2 2 0 1 1 16.96 19.71L16.9 19.65A1.65 1.65 0 0 0 15.08 19.32A1.65 1.65 0 0 0 14.08 20.83V21A2 2 0 1 1 10.08 21V20.91A1.65 1.65 0 0 0 9 19.4A1.65 1.65 0 0 0 7.18 19.73L7.12 19.79A2 2 0 1 1 4.29 16.96L4.35 16.9A1.65 1.65 0 0 0 4.68 15.08A1.65 1.65 0 0 0 3.17 14.08H3A2 2 0 1 1 3 10.08H3.09A1.65 1.65 0 0 0 4.6 9A1.65 1.65 0 0 0 4.27 7.18L4.21 7.12A2 2 0 1 1 7.04 4.29L7.1 4.35A1.65 1.65 0 0 0 8.92 4.68H9A1.65 1.65 0 0 0 10 3.17V3A2 2 0 1 1 14 3V3.09A1.65 1.65 0 0 0 15 4.6A1.65 1.65 0 0 0 16.82 4.27L16.88 4.21A2 2 0 1 1 19.71 7.04L19.65 7.1A1.65 1.65 0 0 0 19.32 8.92V9A1.65 1.65 0 0 0 20.83 10H21A2 2 0 1 1 21 14H20.91A1.65 1.65 0 0 0 19.4 15Z"
                  stroke="currentColor"
                  strokeWidth="1.55"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </header>

        {/* Calm non-blocking IndexedDB fallback notice if private browsing blocks storage */}
        {state.storageWarning && (
          <div
            role="status"
            className="mx-4 mb-2 rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3.5 py-2 text-[11px] text-[var(--color-text-muted)]"
          >
            {state.storageWarning}
          </div>
        )}

        {/* Dismissible Error Banner */}
        {state.errorMessage && (
          <div
            role="alert"
            className="mx-4 mb-2 flex items-start justify-between gap-2 rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-xs text-[var(--color-caution)]"
          >
            <span>{state.errorMessage}</span>
            <button
              type="button"
              onClick={clearError}
              aria-label={t.header.dismissErrorAria}
              className="shrink-0 opacity-80 hover:opacity-100 font-semibold"
            >
              ✕
            </button>
          </div>
        )}

        {/* Active Screen */}
        <main className="flex-1 min-h-0 overflow-hidden flex flex-col">{children}</main>

        {/* Keep player title clear and let touches pass through */}
        {state.toastMessage && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute left-1/2 -translate-x-1/2 bottom-[calc(5rem+env(safe-area-inset-bottom))] w-max z-20 max-w-[90%] rounded-full bg-[var(--color-paper)] px-4 py-1.5 text-[12px] font-semibold text-[var(--color-canvas)] shadow-[0_10px_28px_rgba(0,0,0,0.65)] text-center"
          >
            {state.toastMessage}
          </div>
        )}

        {/* Floating PWA Update Prompt Pill (registerType: 'prompt') */}
        <PwaPromptBanner />

        {/* 3-Tab Bottom Navigation */}
        <BottomNav activeTab={state.activeTab} onSelect={setActiveTab} />
      </div>
    </div>
  );
}
