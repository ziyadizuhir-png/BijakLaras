import { AppStoreProvider, useAppStore } from './store/appStore.tsx';
import { AppShell } from './components/AppShell.tsx';
import { LarasScreen } from './features/LarasScreen.tsx';
import { IEMScreen } from './features/IEMScreen.tsx';
import { MySoundScreen } from './features/MySoundScreen.tsx';
import { ConfirmPreviewSheet } from './features/ConfirmPreviewSheet.tsx';
import { PeakDipSheet } from './features/PeakDipSheet.tsx';
import { SettingsSheet } from './features/SettingsSheet.tsx';

function BijakLarasContent() {
  const { state } = useAppStore();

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
    <AppStoreProvider>
      <BijakLarasContent />
    </AppStoreProvider>
  );
}
