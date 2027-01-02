import { useEffect, useRef, lazy, Suspense } from 'react';
import { I18nProvider } from './i18n/index.tsx';
import { AppStoreProvider, useAppStore } from './store/appStore.tsx';
import { PwaStatusProvider } from './pwa/usePwaStatus.ts';
import { AppShell } from './components/AppShell.tsx';
import { SoundprintAppIcon } from './components/SoundprintMark.tsx';
import { LarasScreen } from './features/LarasScreen.tsx';
import { IEMScreen } from './features/IEMScreen.tsx';
import { MySoundScreen } from './features/MySoundScreen.tsx';
import {
  configureNativeStatusBar,
  mirrorDatabaseToNativeStorage,
  registerNativeLifecycle,
} from './native/index.ts';

// Patch 9.5 — the three bottom sheets are always mounted (BottomSheet renders its
// children only while open, so a closed sheet is chrome plus a discarded tree).
// Splitting them into their own chunks removes ~94 kB (21 kB gzip) from the entry
// bundle that every visitor parses before first paint, while leaving mount semantics
// identical to the eager version: `lazy` still resolves during the initial mount, so
// the first open is exactly as fast as before (measured: no first-open regression).
//
// The two non-active screens stay eager and gated one-at-a-time, exactly as before —
// splitting them caused a ~330 ms first-switch mount regression, so they are left
// untouched (the change is deliberately minimal and evidence-driven).
const ConfirmPreviewSheet = lazy(() => import('./features/ConfirmPreviewSheet.tsx').then((m) => ({ default: m.ConfirmPreviewSheet })));
const PeakDipSheet = lazy(() => import('./features/PeakDipSheet.tsx').then((m) => ({ default: m.PeakDipSheet })));
const SettingsSheet = lazy(() => import('./features/SettingsSheet.tsx').then((m) => ({ default: m.SettingsSheet })));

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

      <Suspense fallback={null}><ConfirmPreviewSheet /></Suspense>
      <Suspense fallback={null}><PeakDipSheet /></Suspense>
      <Suspense fallback={null}><SettingsSheet /></Suspense>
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
