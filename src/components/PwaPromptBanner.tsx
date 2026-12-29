import { usePwaStatus } from '../pwa/usePwaStatus.ts';
import { useI18n } from '../i18n/index.tsx';

/**
 * Non-intrusive floating pill positioned safely above BottomNav
 * when a new Service Worker update is waiting (registerType: 'prompt').
 * Never forces a mid-listening reload.
 */
export function PwaPromptBanner() {
  const { needRefresh, updateServiceWorker, dismissUpdate } = usePwaStatus();
  const { t } = useI18n();

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute left-4 right-4 bottom-20 z-20 flex items-center justify-between gap-2.5 rounded-full bg-[var(--color-surface-2)]/95 border border-[var(--color-border-strong)] pl-4 pr-2 py-2 shadow-xl backdrop-blur-xl"
    >
      <span className="text-[12px] font-medium text-[var(--color-text-primary)] truncate">
        {t.pwa.updateBannerText}
      </span>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => void updateServiceWorker()}
          className="h-7 px-3 rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[11px] font-semibold active:scale-95 transition"
        >
          {t.pwa.reloadButton}
        </button>
        <button
          type="button"
          onClick={dismissUpdate}
          aria-label={t.pwa.dismissAria}
          className="h-7 w-7 rounded-full flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
        >
          ×
        </button>
      </div>
    </div>
  );
}
