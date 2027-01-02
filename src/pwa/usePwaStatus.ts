import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { isNativePlatform } from '../native/index.ts';
import { runServiceWorkerUpdate } from './updateFlow.ts';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export interface PwaStatusValue {
  needRefresh: boolean;
  offlineReady: boolean;
  swRegistered: boolean;
  isStandalone: boolean;
  isIosSafari: boolean;
  canInstall: boolean;
  storagePersisted: boolean | null;
  checkingUpdate: boolean;
  updateServiceWorker: () => Promise<void>;
  dismissUpdate: () => void;
  checkForUpdates: () => Promise<void>;
  triggerInstall: () => Promise<void>;
  requestStoragePersistence: () => Promise<void>;
}

const PwaStatusContext = createContext<PwaStatusValue | null>(null);

function detectStandalone(): boolean {
  if (isNativePlatform()) return true;
  if (typeof window === 'undefined') return false;
  const mqStandalone = window.matchMedia?.('(display-mode: standalone)').matches ?? false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return mqStandalone || nav.standalone === true;
}

function detectIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isWebkit = /WebKit/.test(ua);
  const isOtherIosBrowser = /CriOS|FxiOS|OPiOS|EdgiOS/.test(ua);
  return isIos && isWebkit && !isOtherIosBrowser;
}

export function PwaStatusProvider({ children }: { children: ReactNode }) {
  const { showToast, flushPendingWrites } = useAppStore();
  const { t } = useI18n();
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const offlineToastShownRef = useRef(false);

  const [swRegistered, setSwRegistered] = useState(false);
  const [isStandalone, setIsStandalone] = useState<boolean>(() => detectStandalone());
  const [installPromptEvent, setInstallPromptEvent] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [storagePersisted, setStoragePersisted] = useState<boolean | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const isIosSafari = useMemo(() => detectIosSafari(), []);

  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker: registerUpdateSw,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        registrationRef.current = registration;
        setSwRegistered(true);
      }
    },
    onRegisterError() {
      setSwRegistered(false);
    },
  });

  // Show subtle offline-ready toast once when precache completes
  useEffect(() => {
    if (offlineReady && !offlineToastShownRef.current) {
      offlineToastShownRef.current = true;
      showToast(t.pwa.offlineReadyToast);
      setOfflineReady(false);
    }
  }, [offlineReady, setOfflineReady, showToast, t.pwa.offlineReadyToast]);

  // Listen for beforeinstallprompt and appinstalled events
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallPromptEvent(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setInstallPromptEvent(null);
      setIsStandalone(true);
    };

    const mq = window.matchMedia?.('(display-mode: standalone)');
    const handleDisplayModeChange = (e: MediaQueryListEvent) => {
      setIsStandalone(e.matches || detectStandalone());
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);
    mq?.addEventListener?.('change', handleDisplayModeChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
      mq?.removeEventListener?.('change', handleDisplayModeChange);
    };
  }, []);

  // Quietly query navigator.storage.persisted() on mount
  useEffect(() => {
    let active = true;
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!storage || typeof storage.persisted !== 'function') {
      setStoragePersisted(null);
      return;
    }
    storage
      .persisted()
      .then((persisted) => {
        if (active) setStoragePersisted(Boolean(persisted));
      })
      .catch(() => {
        if (active) setStoragePersisted(null);
      });
    return () => {
      active = false;
    };
  }, []);

  // Safe PWA update: flush all pending IndexedDB draft/trim writes BEFORE skipWaiting & reload.
  // A failed flush blocks the reload; reloading would discard the edit and the error banner.
  const updateServiceWorker = useCallback(async () => {
    await runServiceWorkerUpdate({
      flush: flushPendingWrites,
      skipWaiting: async () => {
        await registerUpdateSw(true);
      },
      notifyBlocked: () => showToast(t.pwa.updateBlockedToast),
    });
  }, [flushPendingWrites, registerUpdateSw, showToast, t.pwa.updateBlockedToast]);

  const dismissUpdate = useCallback(() => {
    setNeedRefresh(false);
  }, [setNeedRefresh]);

  const checkForUpdates = useCallback(async () => {
    const reg = registrationRef.current;
    if (!reg) {
      showToast(t.pwa.upToDateToast);
      return;
    }
    setCheckingUpdate(true);
    let updatedOk: boolean;
    try {
      await reg.update();
      updatedOk = true;
    } catch {
      updatedOk = false;
    }
    if (updatedOk) {
      // A worker that has finished installing is `installed`/`waiting`; asking again
      // while it is still installing is not "already up to date".
      if (!reg.waiting && !reg.installing && !needRefresh) {
        showToast(t.pwa.upToDateToast);
      }
    } else {
      showToast(t.pwa.updateCheckFailedToast);
    }
    setCheckingUpdate(false);
  }, [needRefresh, showToast, t.pwa.upToDateToast, t.pwa.updateCheckFailedToast]);

  const triggerInstall = useCallback(async () => {
    if (!installPromptEvent) return;
    try {
      await installPromptEvent.prompt();
      await installPromptEvent.userChoice;
    } catch {
      // The browser rejected or already consumed this event; drop it either way.
    } finally {
      // A BeforeInstallPromptEvent is single-use. Keeping a consumed event would
      // leave canInstall true and make every later tap a silent no-op.
      setInstallPromptEvent(null);
    }
  }, [installPromptEvent]);

  const requestStoragePersistence = useCallback(async () => {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!storage || typeof storage.persist !== 'function') return;
    try {
      const granted = await storage.persist();
      setStoragePersisted(Boolean(granted));
      showToast(granted ? t.pwa.storageGrantedToast : t.pwa.storageDeniedToast);
    } catch {
      showToast(t.pwa.storageDeniedToast);
    }
  }, [showToast, t.pwa.storageGrantedToast, t.pwa.storageDeniedToast]);

  const value = useMemo<PwaStatusValue>(
    () => ({
      needRefresh,
      offlineReady,
      swRegistered,
      isStandalone,
      isIosSafari,
      canInstall: installPromptEvent !== null && !isStandalone,
      storagePersisted,
      checkingUpdate,
      updateServiceWorker,
      dismissUpdate,
      checkForUpdates,
      triggerInstall,
      requestStoragePersistence,
    }),
    [
      needRefresh,
      offlineReady,
      swRegistered,
      isStandalone,
      isIosSafari,
      installPromptEvent,
      storagePersisted,
      checkingUpdate,
      updateServiceWorker,
      dismissUpdate,
      checkForUpdates,
      triggerInstall,
      requestStoragePersistence,
    ],
  );

  return createElement(PwaStatusContext.Provider, { value }, children);
}

export function usePwaStatus(): PwaStatusValue {
  const ctx = useContext(PwaStatusContext);
  if (!ctx) {
    throw new Error('usePwaStatus mesti digunakan di dalam PwaStatusProvider.');
  }
  return ctx;
}
