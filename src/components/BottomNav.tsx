import type { AppTab } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { SoundprintGlyph } from './SoundprintMark.tsx';

export interface BottomNavProps {
  activeTab: AppTab;
  onSelect: (tab: AppTab) => void;
}

export function BottomNav({ activeTab, onSelect }: BottomNavProps) {
  const { t } = useI18n();
  const items: Array<{ id: AppTab; label: string; icon: (active: boolean) => React.ReactNode }> = [
    {
      id: 'laras',
      label: t.tabs.laras,
      icon: () => (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 7H10M14 7H20M4 12H14M18 12H20M4 17H7M11 17H20"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <circle cx="12" cy="7" r="2" fill="currentColor" />
          <circle cx="16" cy="12" r="2" fill="currentColor" />
          <circle cx="9" cy="17" r="2" fill="currentColor" />
        </svg>
      ),
    },
    {
      id: 'iem',
      label: t.tabs.iem,
      icon: () => (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M5 13V11C5 7.13 8.13 4 12 4C15.87 4 19 7.13 19 11V13"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <rect
            x="3.5"
            y="13"
            width="3.5"
            height="6.5"
            rx="1.75"
            stroke="currentColor"
            strokeWidth="1.75"
          />
          <rect
            x="17"
            y="13"
            width="3.5"
            height="6.5"
            rx="1.75"
            stroke="currentColor"
            strokeWidth="1.75"
          />
        </svg>
      ),
    },
    {
      id: 'mysound',
      label: t.tabs.mysound,
      icon: (active) => <SoundprintGlyph size={21} active={active} />,
    },
  ];

  return (
    <nav
      aria-label="Navigasi utama"
      className="shrink-0 backdrop-blur-xl bg-[#0E0F12]/94 border-t border-[var(--color-border-hairline)]"
      style={{ paddingBottom: 'max(0.45rem, env(safe-area-inset-bottom))' }}
    >
      <div className="grid grid-cols-3 pt-1.5 px-2">
        {items.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl transition-colors ${
                active
                  ? 'text-[var(--color-paper)]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {item.icon(active)}
              <span
                className={`text-[10.5px] tracking-[-0.01em] ${
                  active ? 'font-semibold' : 'font-medium'
                }`}
              >
                {item.label}
              </span>
              <span
                aria-hidden="true"
                className={`mt-0.5 h-1 w-1 rounded-full transition-opacity ${
                  active ? 'bg-[var(--color-signal)] opacity-100' : 'opacity-0'
                }`}
              />
            </button>
          );
        })}
      </div>
    </nav>
  );
}
