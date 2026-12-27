import { useRef, type ChangeEvent } from 'react';
import type { RigType } from '../types/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';

const RIG_OPTIONS: RigType[] = ['BK-5128', 'IEC-711', 'OTHER'];

/**
 * Minimalist Phase 2 IEM tab with in-memory .txt/.csv FR importer and rig selector.
 * For rigs with bundled offline JM-1 targets (BK-5128, IEC-711), uploading an FR immediately
 * runs Layer 0 AutoEQ (HpTF 5 kHz cap) toward JM-1 with zero manual DF import needed.
 */
export function IEMScreen() {
  const {
    state,
    activeTargetRef,
    layer0Filters,
    isJm1BaseActive,
    setIemName,
    setIemRig,
    importIemFRFile,
    clearIemFR,
    setActiveSheet,
  } = useAppStore();

  const frInputRef = useRef<HTMLInputElement | null>(null);
  const rigLabel = ms.rigs[state.activeIem.rigType];

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await importIemFRFile(file);
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 space-y-4">
      <div className="space-y-1">
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
          {ms.iemScreen.title}
        </h1>
        <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
          {ms.iemScreen.subtitle}
        </p>
      </div>

      {/* Active IEM Metadata Card */}
      <section className="rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor="iem-name-input"
            className="block text-[12px] font-medium text-[var(--color-text-muted)]"
          >
            {ms.iemScreen.nameLabel}
          </label>
          <input
            id="iem-name-input"
            type="text"
            value={state.activeIem.name}
            onChange={(e) => setIemName(e.target.value)}
            placeholder={ms.iemScreen.namePlaceholder}
            className="w-full h-11 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 text-[14px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)]/60 outline-none focus:border-[var(--color-accent)]"
          />
        </div>

        <div className="space-y-1.5">
          <span className="block text-[12px] font-medium text-[var(--color-text-muted)]">
            {ms.iemScreen.rigLabel}
          </span>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
            {RIG_OPTIONS.map((rig) => (
              <button
                key={rig}
                type="button"
                onClick={() => setIemRig(rig)}
                className={`py-2 rounded-lg text-[12px] font-medium transition ${
                  state.activeIem.rigType === rig
                    ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {ms.rigs[rig]}
              </button>
            ))}
          </div>
        </div>

        <input
          ref={frInputRef}
          type="file"
          accept=".txt,.csv,text/plain,text/csv"
          onChange={handleFileChange}
          className="hidden"
        />

        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => frInputRef.current?.click()}
            className="flex-1 h-11 rounded-xl bg-[var(--color-accent)] text-white text-[14px] font-semibold active:scale-[0.99] transition"
          >
            {state.activeIem.rawFR ? ms.iemScreen.replaceFrButton : ms.iemScreen.uploadFrButton}
          </button>

          {state.activeIem.rawFR && (
            <button
              type="button"
              onClick={clearIemFR}
              className="h-11 px-3.5 rounded-xl bg-[var(--color-surface-2)] text-[13px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
            >
              {ms.iemScreen.clearFrButton}
            </button>
          )}
        </div>
      </section>

      {/* Honest FR / Layer 0 Status Card */}
      <section className="rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-2">
        {state.activeIem.rawFR ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                {ms.iemScreen.activeFrTitle}
              </span>
              <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
                {rigLabel}
              </span>
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
              {isJm1BaseActive
                ? ms.iemScreen.layer0ActiveText(layer0Filters.length)
                : ms.iemScreen.layer0WaitingTargetText(rigLabel)}
            </p>
            {activeTargetRef.isPlaceholder && (
              <button
                type="button"
                onClick={() => setActiveSheet('settings')}
                className="pt-1 text-[12px] font-medium text-[var(--color-accent)]"
              >
                {ms.settingsSheet.importDfButton} →
              </button>
            )}
          </>
        ) : (
          <>
            <div className="text-[13px] font-semibold text-[var(--color-text-primary)]">
              {ms.iemScreen.noFrTitle}
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
              {ms.iemScreen.noFrBody}
            </p>
          </>
        )}
      </section>

      {state.confirmedSessions.length > 0 && (
        <p className="text-[12px] text-center font-medium text-[var(--color-verified)] pt-1">
          {ms.iemScreen.confirmedCountNote(state.confirmedSessions.length)}
        </p>
      )}

      <p className="text-[11px] text-center text-[var(--color-text-muted)]/80 pt-1">
        {ms.iemScreen.phase4Note}
      </p>
    </div>
  );
}
