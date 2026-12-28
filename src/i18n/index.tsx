/**
 * Lightweight zero-dependency bilingual i18n provider (`ms` | `en`).
 *  - Persists user language choice in `localStorage` (`bijak-laras-locale`).
 *  - Switches instantly in-memory without reloading the page or interrupting Web Audio playback.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ms } from './ms.ts';
import { en } from './en.ts';
import type { AppDictionary, Locale } from './types.ts';

export type { AppDictionary, Locale } from './types.ts';
export { ms } from './ms.ts';
export { en } from './en.ts';

export const LOCALE_STORAGE_KEY = 'bijak-laras-locale';

const DICTIONARIES: Record<Locale, AppDictionary> = {
  ms,
  en,
};

export function getDictionary(locale: Locale): AppDictionary {
  return DICTIONARIES[locale] ?? ms;
}

export function readStoredLocale(): Locale {
  if (typeof window === 'undefined') return 'ms';
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === 'en' || raw === 'ms') {
      return raw;
    }
  } catch {
    // Ignore storage restriction in private browsing
  }
  return 'ms';
}

export function writeStoredLocale(locale: Locale): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage restriction
  }
}

export interface I18nContextValue {
  locale: Locale;
  t: AppDictionary;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'ms',
  t: ms,
  setLocale: () => {},
  toggleLocale: () => {},
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => readStoredLocale());

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    writeStoredLocale(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: Locale = prev === 'ms' ? 'en' : 'ms';
      writeStoredLocale(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      t: getDictionary(locale),
      setLocale,
      toggleLocale,
    }),
    [locale, setLocale, toggleLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
