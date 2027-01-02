import { useEffect, useRef } from 'react';
import { I18nProvider } from './i18n/index.tsx';
import { AppStoreProvider, useAppStore } from './store/appStore.tsx';
import { PwaStatusProvider } from './pwa/usePwaStatus.ts';
import { AppShell } from './components/AppShell.tsx';
import { SoundprintAppIcon } from './components/SoundprintMark.tsx';
import { LarasScreen } from './features/LarasScreen.tsx';
import { IEMScreen } from './features/IEMScreen.tsx';
import { MySoundScreen } from './features/MySoundScreen.tsx';
import { ConfirmPreviewSheet } from './features/ConfirmPreviewSheet.tsx';
import { PeakDipSheet } from './features/PeakDipSheet.tsx';
import { SettingsSheet } from './features/SettingsSheet.tsx';
import {
  configureNativeStatusBar,
  mirrorDatabaseToNativeStorage,
  registerNativeLifecycle,
} from './native/index.ts';

function BijakLarasContent() {
  const { state, setActiveSheet, setActiveTab, stopSweep, flushPendingWrites } = useAppStore();
  const navRef = useRef({ activeSheet: state.activeSheet, activeTab: state.activeTab });
  navRef.current = { activeSheet: state.activeSheet, activeTab: state.activeTab };

  useEffect(() => {
    void configureNativeStatusBar();
    return registerNativeLifecycle({
      onBackButton: () => {
        if (navRef.current.activeSheet !== 'none') {
          setActiveSheet('none');
          return true;
        }
        if (navRef.current.activeTab !== 'laras') {
          setActiveTab('laras');
          return true;
        }
        return false;
      },
      onAppBackground: () => {
        stopSweep();
        void flushPendingWrites().then(() => {
          void mirrorDatabaseToNativeStorage();
        }).catch(() => { /* The store reports failed writes and retains pending edits. */ });
      },
    });
  }, [setActiveSheet, setActiveTab, stopSweep, flushPendingWrites]);

  // Fast matte-obsidian hydration gate (zero white flash while IndexedDB hydrates)
  if (!state.isHydrated) {
    return (
      <div className="h-[100dvh] w-full bg-[var(--color-canvas)] text-[var(--color-text-muted)] flex flex-col items-center justify-center gap-3">
        <SoundprintAppIcon size={64} pulse={true} />
        <span className="bl-mono-label tracking-[0.18em]">BIJAK LARAS</span>
      </div>
    );
  }

  return (
    <AppShell>
      {state.activeTab === 'laras' && <LarasScreen />}
      {state.activeTab === 'iem' && <IEMScreen />}
      {state.activeTab === 'mysound' && <MySoundScreen />}

      <ConfirmPreviewSheet />
      <PeakDipSheet />
      <SettingsSheet />
    </AppShell>
  );
}

export default function App() {
  return (
    <I18nProvider>
      <AppStoreProvider>
        <PwaStatusProvider>
          <BijakLarasContent />
        </PwaStatusProvider>
      </AppStoreProvider>
    </I18nProvider>
  );
}
