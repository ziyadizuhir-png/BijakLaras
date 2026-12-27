import { useRef, useState, type ChangeEvent } from 'react';
import type { RigType } from '../types/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';

const RIG_OPTIONS: RigType[] = ['BK-5128', 'IEC-711', 'OTHER'];

/**
 * Compact dark OLED Settings sheet: audio engine telemetry (sampleRate, AudioWorklet vs Fallback,
 * Track Loudness Trim toggle) and genuine Diffuse Field (.txt) target importer per rigType.
 */
export function SettingsSheet() {
  const {
    state,
    setActiveSheet,
    setTrackNormalizeEnabled,
    importCustomDFFile,
  } = useAppStore();

  const [selectedRig, setSelectedRig] = useState<RigType>(state.activeIem.rigType);
  const dfFileInputRef = useRef<HTMLInputElement | null>(null);

  const open = state.activeSheet === 'settings';
  const close = () => setActiveSheet('none');

  const selectedTarget = state.targetRegistry[selectedRig];

  const handleDfFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await importCustomDFFile(file, selectedRig);
  };

  return (
    <BottomSheet
      open={open}
      title={ms.settingsSheet.title}
      closeAriaLabel={ms.settingsSheet.closeAria}
      onClose={close}
    >
      {/* Audio Engine Telemetry */}
      <section className="space-y-2.5">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          {ms.settingsSheet.audioEngineHeading}
        </h2>

        <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] divide-y divide-[var(--color-border-hairline)]">
          <div className="flex items-center justify-between px-3.5 py-2.5 text-[13px]">
            <span className="text-[var(--color-text-muted)]">{ms.settingsSheet.sampleRateLabel}</span>
            <span className="font-medium tabular-nums text-[var(--color-text-primary)]">
              {state.engineStatus.initialized
                ? `${state.engineStatus.sampleRate} Hz`
                : ms.settingsSheet.sampleRateIdle}
            </span>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5 text-[13px]">
            <span className="text-[var(--color-text-muted)]">{ms.settingsSheet.dspModeLabel}</span>
            <span className="font-medium text-[var(--color-text-primary)]">
              {!state.engineStatus.initialized
                ? ms.settingsSheet.dspModeWorklet
                : state.engineStatus.usingWorklet
                  ? ms.settingsSheet.dspModeWorklet
                  : ms.settingsSheet.dspModeFallback}
            </span>
          </div>

          <div className="flex items-center justify-between gap-3 px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-[13px] font-medium text-[var(--color-text-primary)]">
                {ms.settingsSheet.trackNormLabel}
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-[var(--color-text-muted)]">
                {ms.settingsSheet.trackNormDesc}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={state.trackNormalizeEnabled}
              onClick={() => setTrackNormalizeEnabled(!state.trackNormalizeEnabled)}
              className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                state.trackNormalizeEnabled ? 'bg-[var(--color-accent)]' : 'bg-white/15'
              }`}
            >
              <span
                className={`block h-5.5 w-5.5 rounded-full bg-white shadow transition-transform ${
                  state.trackNormalizeEnabled ? 'translate-x-5.5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>
      </section>

      {/* Genuine Diffuse Field (.txt) Importer */}
      <section className="space-y-2.5 pt-1">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          {ms.settingsSheet.targetHeading}
        </h2>
        <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
          {ms.settingsSheet.targetDesc}
        </p>

        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
          {RIG_OPTIONS.map((rig) => (
            <button
              key={rig}
              type="button"
              onClick={() => setSelectedRig(rig)}
              className={`py-1.5 rounded-lg text-[12px] font-medium transition ${
                selectedRig === rig
                  ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {ms.rigs[rig]}
            </button>
          ))}
        </div>

        <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="truncate font-medium text-[var(--color-text-primary)]">
              {selectedTarget.name}
            </span>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                selectedTarget.isPlaceholder
                  ? 'bg-white/[0.08] text-[var(--color-text-muted)]'
                  : 'bg-[var(--color-verified)]/15 text-[var(--color-verified)]'
              }`}
            >
              {selectedTarget.isPlaceholder
                ? ms.settingsSheet.statusPlaceholder
                : ms.settingsSheet.statusImported}
            </span>
          </div>

          <input
            ref={dfFileInputRef}
            type="file"
            accept=".txt,.csv,text/plain,text/csv"
            onChange={handleDfFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => dfFileInputRef.current?.click()}
            className="w-full h-10 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[13px] font-medium text-[var(--color-accent)] hover:bg-white/[0.04] transition"
          >
            {ms.settingsSheet.importDfButton}
          </button>
        </div>
      </section>
    </BottomSheet>
  );
}
