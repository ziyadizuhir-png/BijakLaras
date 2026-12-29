import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { RigType, TargetKind } from '../types/index.ts';
import {
  computeTargetChecksum,
  parseAndValidateBackup,
  type BackupSummary,
  type BijakLarasBackup,
} from '../db/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { usePwaStatus } from '../pwa/usePwaStatus.ts';
import { useI18n } from '../i18n/index.tsx';
import { APP_VERSION_LABEL } from '../version.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';

const RIG_OPTIONS: RigType[] = ['BK-5128', 'IEC-711', 'OTHER'];

function formatDateShort(ts: number, locale: 'ms' | 'en'): string {
  try {
    return new Date(ts).toLocaleDateString(locale === 'en' ? 'en-US' : 'ms-MY', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

/**
 * Compact dark OLED Settings sheet:
 *  - Audio engine telemetry & Track Loudness Trim toggle
 *  - Active IEF 2025 / DF target inspection per rig (with persisted IndexedDB custom targets & checksum)
 *  - Versioned JSON Backup & Restore (preview -> Gabung Data vs Ganti Semua)
 *  - Aplikasi & Offline (Language BM/EN, App Version, PWA install, update check, persistent storage)
 *  - Double-confirmed Reset Semua Data
 */
export function SettingsSheet() {
  const {
    state,
    setActiveSheet,
    setTrackNormalizeEnabled,
    importCustomDFFile,
    removeCustomTarget,
    exportBackup,
    applyBackupRestore,
    resetAllAppData,
  } = useAppStore();

  const pwa = usePwaStatus();
  const { locale, setLocale, t: ms } = useI18n();

  const [selectedRig, setSelectedRig] = useState<RigType>(state.activeIem.rigType);
  const [importKind, setImportKind] = useState<TargetKind>('final_base_target');
  const [pendingBackup, setPendingBackup] = useState<{
    backup: BijakLarasBackup;
    summary: BackupSummary;
  } | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [confirmResetStep, setConfirmResetStep] = useState(false);

  const dfFileInputRef = useRef<HTMLInputElement | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);

  const open = state.activeSheet === 'settings';

  useEffect(() => {
    if (open) {
      setSelectedRig(state.activeIem.rigType);
    }
  }, [open, state.activeIem.rigType]);
  const close = () => {
    setPendingBackup(null);
    setBackupError(null);
    setConfirmReplace(false);
    setConfirmResetStep(false);
    setActiveSheet('none');
  };

  const selectedTarget = state.targetRegistry[selectedRig];
  const activeCustomRecord = useMemo(
    () =>
      selectedTarget.source === 'custom_import'
        ? state.customTargetRecords.find((r) => r.id === selectedTarget.id) ?? null
        : null,
    [selectedTarget, state.customTargetRecords],
  );

  const selectedChecksum = useMemo(
    () =>
      selectedTarget.isPlaceholder
        ? null
        : computeTargetChecksum(selectedTarget.curve, selectedTarget.targetKind),
    [selectedTarget],
  );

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

  const handleBackupFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBackupError(null);
    setConfirmReplace(false);

    try {
      const text = await file.text();
      const parsed = parseAndValidateBackup(text);
      if (!parsed.ok) {
        setPendingBackup(null);
        setBackupError(parsed.error);
        return;
      }
      setPendingBackup({ backup: parsed.backup, summary: parsed.summary });
    } catch {
      setPendingBackup(null);
      setBackupError(ms.settingsSheet.backupReadError);
    }
  };

  const handleRestore = async (mode: 'merge' | 'replace') => {
    if (!pendingBackup) return;
    try {
      await applyBackupRestore(pendingBackup.backup, mode);
      setPendingBackup(null);
      setConfirmReplace(false);
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : ms.settingsSheet.backupReadError);
    }
  };

  const handleResetAll = async () => {
    try {
      await resetAllAppData();
      setConfirmResetStep(false);
      close();
    } catch {
      setConfirmResetStep(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      title={ms.settingsSheet.title}
      closeAriaLabel={ms.settingsSheet.closeAria}
      onClose={close}
    >
      {/* 1. Audio Engine Telemetry */}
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

          <div className="px-3.5 py-2.5 space-y-1">
            <div className="flex items-center justify-between text-[13px]">
              <span className="text-[var(--color-text-muted)]">{ms.settingsSheet.dspModeLabel}</span>
              <span className="font-medium text-[var(--color-text-primary)]">
                {!state.engineStatus.initialized
                  ? ms.settingsSheet.dspModeWorklet
                  : state.engineStatus.usingWorklet
                    ? ms.settingsSheet.dspModeWorklet
                    : ms.settingsSheet.dspModeFallback}
              </span>
            </div>
            {state.engineStatus.initialized && !state.engineStatus.usingWorklet && (
              <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
                {ms.settingsSheet.dspModeFallbackNote}
              </p>
            )}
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
              aria-label={ms.settingsSheet.trackNormLabel}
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

        <p className="text-[11px] leading-snug text-[var(--color-text-muted)] px-1">
          {ms.settingsSheet.osDspReminder}
        </p>
      </section>

      {/* 2. Active IEF 2025 Target Inspection & Persisted Custom Override */}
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
              aria-pressed={selectedRig === rig}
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

          {selectedChecksum && (
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--color-text-muted)]">
                {ms.settingsSheet.targetChecksumLabel}
              </span>
              <span className="font-mono tabular-nums text-[var(--color-text-muted)]">
                {selectedChecksum}
              </span>
            </div>
          )}

          <div className="space-y-1.5 pt-1">
            <span className="block text-[11px] text-[var(--color-text-muted)]">
              {ms.settingsSheet.customKindPrompt}
            </span>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
              <button
                type="button"
                aria-pressed={importKind === 'final_base_target'}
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
                aria-pressed={importKind === 'raw_df'}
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

            {activeCustomRecord && (
              <button
                type="button"
                onClick={() => void removeCustomTarget(activeCustomRecord.id, selectedRig)}
                className="h-10 px-3 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
              >
                {ms.settingsSheet.resetTargetButton}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* 3. Versioned JSON Backup & Restore */}
      <section className="space-y-2.5 pt-2 border-t border-[var(--color-border-hairline)]">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          {ms.settingsSheet.backupHeading}
        </h2>
        <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
          {ms.settingsSheet.backupDesc}
        </p>

        <input
          ref={backupFileInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleBackupFileChange}
          className="hidden"
        />

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void exportBackup()}
            className="h-10 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[12px] font-semibold text-[var(--color-text-primary)] hover:bg-white/[0.08] transition"
          >
            {ms.settingsSheet.exportBackupButton}
          </button>
          <button
            type="button"
            onClick={() => backupFileInputRef.current?.click()}
            className="h-10 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[12px] font-semibold text-[var(--color-accent)] hover:bg-white/[0.08] transition"
          >
            {ms.settingsSheet.importBackupButton}
          </button>
        </div>

        {backupError && (
          <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[12px] text-[var(--color-caution)]">
            {backupError}
          </div>
        )}

        {pendingBackup && (
          <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-accent)]/35 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-semibold text-[var(--color-text-primary)]">
                {ms.settingsSheet.backupPreviewTitle}
              </span>
              <span className="text-[11px] tabular-nums text-[var(--color-text-muted)]">
                {formatDateShort(pendingBackup.summary.exportedAt, locale)}
              </span>
            </div>
            <p className="text-[12px] tabular-nums text-[var(--color-text-muted)]">
              {ms.settingsSheet.backupPreviewCounts(
                pendingBackup.summary.iemCount,
                pendingBackup.summary.sessionCount,
                pendingBackup.summary.targetCount,
              )}
            </p>

            {!confirmReplace ? (
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleRestore('merge')}
                  className="h-10 rounded-xl bg-[var(--color-accent-solid)] text-white text-[12px] font-semibold"
                >
                  {ms.settingsSheet.restoreMergeButton}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReplace(true)}
                  className="h-10 rounded-xl bg-[var(--color-caution)]/15 border border-[var(--color-caution)]/35 text-[var(--color-caution)] text-[12px] font-semibold"
                >
                  {ms.settingsSheet.restoreReplaceButton}
                </button>
              </div>
            ) : (
              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleRestore('replace')}
                  className="w-full h-10 rounded-xl bg-[var(--color-caution)] text-black text-[12px] font-semibold"
                >
                  {ms.settingsSheet.restoreReplaceConfirmButton}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmReplace(false)}
                  className="w-full h-9 rounded-lg bg-[var(--color-surface-1)] text-[12px] text-[var(--color-text-muted)]"
                >
                  {ms.settingsSheet.restoreCancelButton}
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. Aplikasi & Offline (Language, Version, PWA Install, Update Check, Storage Persistence) */}
      <section className="space-y-2.5 pt-2 border-t border-[var(--color-border-hairline)]">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          {ms.pwa.sectionHeading}
        </h2>

        <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] divide-y divide-[var(--color-border-hairline)]">
          <div className="flex items-center justify-between px-3.5 py-2.5 text-[13px]">
            <span className="text-[var(--color-text-muted)]">{ms.pwa.languageLabel}</span>
            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
              <button
                type="button"
                aria-pressed={locale === 'ms'}
                onClick={() => setLocale('ms')}
                className={`min-h-[34px] min-w-[40px] px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                  locale === 'ms'
                    ? 'bg-[var(--color-accent-solid)] text-white'
                    : 'text-[var(--color-text-muted)]'
                }`}
              >
                BM
              </button>
              <button
                type="button"
                aria-pressed={locale === 'en'}
                onClick={() => setLocale('en')}
                className={`min-h-[34px] min-w-[40px] px-2.5 py-1 rounded-md text-[11px] font-semibold transition ${
                  locale === 'en'
                    ? 'bg-[var(--color-accent-solid)] text-white'
                    : 'text-[var(--color-text-muted)]'
                }`}
              >
                EN
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5 text-[13px]">
            <span className="text-[var(--color-text-muted)]">{ms.pwa.versionLabel}</span>
            <span className="font-mono text-[12px] font-semibold tabular-nums text-[var(--color-text-primary)]">
              {APP_VERSION_LABEL}
            </span>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5 text-[13px]">
            <span className="text-[var(--color-text-muted)]">{ms.pwa.statusLabel}</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                pwa.isStandalone || pwa.swRegistered
                  ? 'bg-[var(--color-verified)]/15 text-[var(--color-verified)]'
                  : 'bg-white/[0.08] text-[var(--color-text-muted)]'
              }`}
            >
              {pwa.isStandalone
                ? ms.pwa.statusInstalled
                : pwa.swRegistered
                  ? ms.pwa.statusOfflineReady
                  : ms.pwa.statusInBrowser}
            </span>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5 text-[13px]">
            <span className="text-[var(--color-text-muted)]">{ms.pwa.storageLabel}</span>
            <span className="text-[12px] font-medium text-[var(--color-text-primary)]">
              {pwa.storagePersisted === true
                ? ms.pwa.storageProtected
                : pwa.storagePersisted === false
                  ? ms.pwa.storageStandard
                  : ms.pwa.storageUnavailable}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {pwa.canInstall && (
            <button
              type="button"
              onClick={() => void pwa.triggerInstall()}
              className="flex-1 min-w-[140px] h-10 rounded-xl bg-[var(--color-accent-solid)] text-white text-[12px] font-semibold active:scale-[0.99] transition"
            >
              {ms.pwa.installButton}
            </button>
          )}

          {pwa.swRegistered && (
            <button
              type="button"
              disabled={pwa.checkingUpdate}
              onClick={() =>
                void (pwa.needRefresh ? pwa.updateServiceWorker() : pwa.checkForUpdates())
              }
              className="flex-1 min-w-[140px] h-10 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-text-primary)] hover:bg-white/[0.08] disabled:opacity-50 transition"
            >
              {pwa.needRefresh ? ms.pwa.reloadButton : ms.pwa.checkUpdateButton}
            </button>
          )}

          {pwa.storagePersisted === false && (
            <button
              type="button"
              onClick={() => void pwa.requestStoragePersistence()}
              className="flex-1 min-w-[140px] h-10 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-accent)] hover:bg-white/[0.08] transition"
            >
              {ms.pwa.storageRequestButton}
            </button>
          )}
        </div>

        {pwa.isIosSafari && !pwa.isStandalone && (
          <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
            {ms.pwa.iosInstallHint}
          </p>
        )}
      </section>

      {/* 5. Double-Confirmed Reset All Data */}
      <section className="space-y-2 pt-2 border-t border-[var(--color-border-hairline)]">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
          {ms.settingsSheet.resetHeading}
        </h2>
        {!confirmResetStep ? (
          <button
            type="button"
            onClick={() => setConfirmResetStep(true)}
            className="w-full h-10 rounded-xl bg-[var(--color-caution)]/10 border border-[var(--color-caution)]/25 text-[12px] font-semibold text-[var(--color-caution)] hover:bg-[var(--color-caution)]/20 transition"
          >
            {ms.settingsSheet.resetAllButton}
          </button>
        ) : (
          <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/35 p-3.5 space-y-2.5">
            <p className="text-[12px] leading-relaxed text-[var(--color-caution)]">
              {ms.settingsSheet.resetConfirmPrompt}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmResetStep(false)}
                className="h-10 rounded-xl bg-[var(--color-surface-2)] text-[12px] font-medium text-[var(--color-text-primary)]"
              >
                {ms.settingsSheet.restoreCancelButton}
              </button>
              <button
                type="button"
                onClick={() => void handleResetAll()}
                className="h-10 rounded-xl bg-[var(--color-caution)] text-black text-[12px] font-semibold"
              >
                {ms.settingsSheet.resetConfirmFinalButton}
              </button>
            </div>
          </div>
        )}
      </section>
    </BottomSheet>
  );
}
