import { useRef, useState, type ChangeEvent } from 'react';
import type { RigType, TargetKind } from '../types/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';

const RIG_OPTIONS: RigType[] = ['BK-5128', 'IEC-711', 'OTHER'];

/**
 * Compact dark OLED Settings sheet:
 *  - Live audio engine status (sampleRate, AudioWorklet vs Fallback, Track Loudness Trim)
 *  - Active JM-1 / DF target inspection per rig (showing source & targetKind:
 *    'Base Target Siap' vs 'DF Mentah + Modifier') plus optional custom .txt override.
 */
export function SettingsSheet() {
  const {
    state,
    setActiveSheet,
    setTrackNormalizeEnabled,
    importCustomDFFile,
    resetTargetToDefault,
  } = useAppStore();

  const [selectedRig, setSelectedRig] = useState<RigType>(state.activeIem.rigType);
  const [importKind, setImportKind] = useState<TargetKind>('final_base_target');
  const dfFileInputRef = useRef<HTMLInputElement | null>(null);

  const open = state.activeSheet === 'settings';
  const close = () => setActiveSheet('none');

  const selectedTarget = state.targetRegistry[selectedRig];

  const sourceLabel = selectedTarget.isPlaceholder
    ? ms.settingsSheet.sourcePlaceholder
    : selectedTarget.source === 'user_provided'
      ? ms.settingsSheet.sourceUserProvided
      : ms.settingsSheet.sourceCustomImport;

  const kindLabel =
    selectedTarget.targetKind === 'final_base_target'
      ? ms.settingsSheet.kindFinalBase
      : ms.settingsSheet.kindRawDf;

  const handleDfFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await importCustomDFFile(file, selectedRig, importKind);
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

      {/* Active JM-1 Target Inspection & Optional Custom Override */}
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

        <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-3">
          <div className="flex items-start justify-between gap-2 text-[12px]">
            <span className="font-medium text-[var(--color-text-primary)] leading-snug">
              {selectedTarget.name}
            </span>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                selectedTarget.isPlaceholder
                  ? 'bg-[var(--color-caution)]/15 text-[var(--color-caution)]'
                  : 'bg-[var(--color-verified)]/15 text-[var(--color-verified)]'
              }`}
            >
              {sourceLabel}
            </span>
          </div>

          <div className="flex items-center justify-between text-[11px] pt-2 border-t border-[var(--color-border-hairline)]">
            <span className="text-[var(--color-text-muted)]">{ms.settingsSheet.targetKindLabel}</span>
            <span className="font-medium text-[var(--color-text-primary)]">{kindLabel}</span>
          </div>

          {/* Optional Custom Override Kind Selector */}
          <div className="space-y-1.5 pt-1">
            <span className="block text-[11px] text-[var(--color-text-muted)]">
              {ms.settingsSheet.customKindPrompt}
            </span>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
              <button
                type="button"
                onClick={() => setImportKind('final_base_target')}
                className={`py-1.5 rounded-md text-[11px] font-medium transition ${
                  importKind === 'final_base_target'
                    ? 'bg-[var(--color-surface-2)] text-[var(--color-text-primary)]'
                    : 'text-[var(--color-text-muted)]'
                }`}
              >
                {ms.settingsSheet.kindFinalBase}
              </button>
              <button
                type="button"
                onClick={() => setImportKind('raw_df')}
                className={`py-1.5 rounded-md text-[11px] font-medium transition ${
                  importKind === 'raw_df'
                    ? 'bg-[var(--color-surface-2)] text-[var(--color-text-primary)]'
                    : 'text-[var(--color-text-muted)]'
                }`}
              >
                {ms.settingsSheet.kindRawDf}
              </button>
            </div>
          </div>

          <input
            ref={dfFileInputRef}
            type="file"
            accept=".txt,.csv,text/plain,text/csv"
            onChange={handleDfFileChange}
            className="hidden"
          />

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => dfFileInputRef.current?.click()}
              className="flex-1 h-10 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-accent)] hover:bg-white/[0.04] transition"
            >
              {ms.settingsSheet.importDfButton}
            </button>

            {selectedTarget.source === 'custom_import' && (
              <button
                type="button"
                onClick={() => resetTargetToDefault(selectedRig)}
                className="h-10 px-3 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
              >
                {ms.settingsSheet.resetTargetButton}
              </button>
            )}
          </div>
        </div>
      </section>
    </BottomSheet>
  );
}
