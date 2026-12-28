import { useEffect, useState } from 'react';
import type { ConsolidationMode } from '../types/index.ts';
import type { AuditionMode, BlindABEvaluation } from '../audio/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { BlindABGate } from '../components/BlindABGate.tsx';

/**
 * Two-step Sahkan Bunyi flow:
 *   Step 1: Randomized 3-trial Blind A/B Gate (default, skippable with weight 0.5)
 *   Step 2: Reveal & Confirm Result with live Enjin Penuh vs Pratonton PEQ 10-Band toggle,
 *           ConsolidationMode switcher (when Layer B exists), Preamp/Headroom metrics,
 *           and in-memory session confirmation ready for Phase 4 IndexedDB.
 */
export function ConfirmPreviewSheet() {
  const {
    state,
    hasLayer0Active,
    consolidationResult,
    setActiveSheet,
    setPreview10Band,
    setAuditionMode,
    setConsolidationMode,
    saveConfirmedSession,
  } = useAppStore();

  const open = state.activeSheet === 'confirm';
  const [evaluation, setEvaluation] = useState<BlindABEvaluation | null>(null);
  const [saveAsNeutralChoice, setSaveAsNeutralChoice] = useState<boolean>(false);

  // Reset to Step 1 (Blind A/B) cleanly each time the sheet opens
  useEffect(() => {
    if (open) {
      setEvaluation(null);
      setSaveAsNeutralChoice(false);
    }
  }, [open]);

  const close = () => setActiveSheet('none');

  const auditionOptions: Array<{ id: AuditionMode; label: string; disabled?: boolean }> = [
    { id: 'raw', label: ms.confirmSheet.modeRaw },
    { id: 'jm1Base', label: ms.confirmSheet.modeJm1, disabled: !hasLayer0Active },
    { id: 'tuned', label: ms.confirmSheet.modeTuned },
  ];

  const modeOptions: Array<{ id: ConsolidationMode; label: string }> = [
    { id: 'full', label: ms.confirmSheet.modeFull },
    { id: 'tasteOnly', label: ms.confirmSheet.modeTasteOnly },
    { id: 'sweepOnly', label: ms.confirmSheet.modeSweepOnly },
  ];

  const activePreampDb = state.preview10Band
    ? consolidationResult.preampDb
    : state.engineStatus.preampFullDb;

  const handleSave = async (asNeutral: boolean) => {
    if (!evaluation) return;
    await saveConfirmedSession({
      qualityWeight: evaluation.qualityWeight,
      blindVerified: evaluation.blindVerified,
      saveAsNeutral: asNeutral,
    });
    close();
  };

  return (
    <BottomSheet
      open={open}
      title={evaluation ? ms.confirmSheet.revealTitle : ms.blindAB.title}
      closeAriaLabel={ms.confirmSheet.closeAria}
      onClose={close}
    >
      {!evaluation ? (
        <BlindABGate
          onComplete={(evalResult) => {
            setEvaluation(evalResult);
            setSaveAsNeutralChoice(false);
          }}
        />
      ) : (
        <div className="space-y-4">
          {/* Blind A/B Outcome Banner */}
          {evaluation.outcome === 'tuned_preferred' && (
            <div className="rounded-xl bg-[var(--color-verified)]/12 border border-[var(--color-verified)]/30 px-3.5 py-2.5 flex items-center gap-2.5 text-[12px] font-medium text-[var(--color-verified)]">
              <span className="h-2 w-2 rounded-full bg-[var(--color-verified)] shrink-0" />
              <span>{ms.blindAB.outcomeTuned(evaluation.tunedWins, 3)}</span>
            </div>
          )}

          {evaluation.outcome === 'baseline_preferred' && (
            <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
              <p className="text-[12px] leading-relaxed text-[var(--color-text-primary)]">
                {ms.blindAB.outcomeBaseline(evaluation.baselineWins, 3)}
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setSaveAsNeutralChoice(true)}
                  className={`py-2 px-2 rounded-lg text-[11px] font-semibold border transition ${
                    saveAsNeutralChoice
                      ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-accent)]'
                      : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                  }`}
                >
                  {ms.blindAB.saveNeutralButton}
                </button>
                <button
                  type="button"
                  onClick={() => setSaveAsNeutralChoice(false)}
                  className={`py-2 px-2 rounded-lg text-[11px] font-semibold border transition ${
                    !saveAsNeutralChoice
                      ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-accent)]'
                      : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                  }`}
                >
                  {ms.blindAB.keepTunedButton}
                </button>
              </div>
            </div>
          )}

          {evaluation.outcome === 'skipped' && (
            <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 text-[12px] text-[var(--color-text-muted)]">
              {ms.blindAB.outcomeSkipped}
            </div>
          )}

          {/* Live Parallel Branch Toggle: Full Engine vs 10-Band PEQ Preview */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-[var(--color-text-muted)]">
              {ms.confirmSheet.engineBranchLabel}
            </span>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
              <button
                type="button"
                onClick={() => {
                  setAuditionMode('tuned');
                  setPreview10Band(false);
                }}
                className={`py-2 rounded-lg text-[13px] font-medium transition ${
                  !state.preview10Band && state.auditionMode === 'tuned'
                    ? 'bg-[var(--color-accent)] text-white'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {ms.confirmSheet.branchFull}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuditionMode('tuned');
                  setPreview10Band(true);
                }}
                className={`py-2 rounded-lg text-[13px] font-medium transition ${
                  state.preview10Band && state.auditionMode === 'tuned'
                    ? 'bg-[var(--color-accent)] text-white'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {ms.confirmSheet.branch10Band}
              </button>
            </div>
          </div>

          {/* Live Audition Mode Switcher: Asal | Asas JM-1 | Talaan */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-[var(--color-text-muted)]">
              {ms.confirmSheet.auditionLabel}
            </span>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
              {auditionOptions.map((opt) => {
                const active = state.auditionMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={opt.disabled}
                    onClick={() => setAuditionMode(opt.id)}
                    className={`py-1.5 rounded-lg text-[12px] font-medium transition ${
                      active
                        ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                        : opt.disabled
                          ? 'text-[var(--color-text-muted)]/35 cursor-not-allowed'
                          : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Consolidation Mode Switcher — rendered ONLY when Layer B filters exist */}
          {state.layerB.length > 0 && (
            <div className="space-y-2">
              <span className="block text-xs font-medium text-[var(--color-text-muted)]">
                {ms.confirmSheet.consolidationModeLabel}
              </span>
              <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
                {modeOptions.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setConsolidationMode(m.id)}
                    className={`py-1.5 rounded-lg text-[11px] font-medium transition ${
                      state.consolidationMode === m.id
                        ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                        : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              {state.consolidationMode === 'sweepOnly' && consolidationResult.dialedOnTunedCurve && (
                <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
                  {ms.confirmSheet.dialedOnTunedCurveNote}
                </p>
              )}
            </div>
          )}

          {/* Calm Technical Metrics (tabular-nums allowed inside results sheet) */}
          <div className="grid grid-cols-2 gap-3 pt-1">
            <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5">
              <div className="text-[11px] text-[var(--color-text-muted)]">
                {ms.confirmSheet.bandsLabel}
              </div>
              <div className="mt-1 text-[17px] font-semibold tabular-nums text-[var(--color-text-primary)]">
                {ms.confirmSheet.bandsValue(
                  consolidationResult.bandCount,
                  consolidationResult.maxBands,
                )}
              </div>
            </div>

            <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5">
              <div className="text-[11px] text-[var(--color-text-muted)]">
                {ms.confirmSheet.preampLabel}
              </div>
              <div
                className={`mt-1 text-[17px] font-semibold tabular-nums ${
                  consolidationResult.headroomWarning
                    ? 'text-[var(--color-caution)]'
                    : 'text-[var(--color-text-primary)]'
                }`}
              >
                {activePreampDb.toFixed(1)} dB
              </div>
            </div>
          </div>

          {consolidationResult.headroomWarning && (
            <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--color-caution)]">
              {ms.confirmSheet.headroomWarning}
            </div>
          )}

          <p className="text-[11px] text-[var(--color-text-muted)]">
            {ms.confirmSheet.exportPhase5Note}
          </p>

          <div className="space-y-2">
            <button
              type="button"
              onClick={() => handleSave(saveAsNeutralChoice)}
              className="w-full h-12 rounded-2xl bg-[var(--color-accent)] text-white text-[15px] font-semibold active:scale-[0.99] transition"
            >
              {ms.confirmSheet.saveSessionButton}
            </button>

            <button
              type="button"
              onClick={close}
              className="w-full h-10 rounded-xl bg-[var(--color-surface-2)] text-[13px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
            >
              {ms.confirmSheet.doneButton}
            </button>
          </div>
        </div>
      )}
    </BottomSheet>
  );
}
