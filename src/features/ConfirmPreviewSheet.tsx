import type { AuditionMode } from '../audio/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';

/**
 * Confirmation & live 10-band PEQ audition sheet opened from "Sahkan Bunyi".
 * Switches the real Web Audio parallel branches (Full Engine vs Consolidated <=10-Band Preview)
 * and audition modes (Raw / JM-1 Base / Tuned) with midband loudness matching.
 */
export function ConfirmPreviewSheet() {
  const {
    state,
    hasLayer0Active,
    consolidationResult,
    setActiveSheet,
    setPreview10Band,
    setAuditionMode,
  } = useAppStore();

  const open = state.activeSheet === 'confirm';
  const close = () => setActiveSheet('none');

  const auditionOptions: Array<{ id: AuditionMode; label: string; disabled?: boolean }> = [
    { id: 'raw', label: ms.confirmSheet.modeRaw },
    { id: 'jm1Base', label: ms.confirmSheet.modeJm1, disabled: !hasLayer0Active },
    { id: 'tuned', label: ms.confirmSheet.modeTuned },
  ];

  const activePreampDb = state.preview10Band
    ? consolidationResult.preampDb
    : state.engineStatus.preampFullDb;

  return (
    <BottomSheet
      open={open}
      title={ms.confirmSheet.title}
      closeAriaLabel={ms.confirmSheet.closeAria}
      onClose={close}
    >
      <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
        {ms.confirmSheet.blindNote}
      </p>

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

      {/* Calm Technical Metrics (tabular-nums allowed inside results sheet) */}
      <div className="grid grid-cols-2 gap-3 pt-1">
        <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5">
          <div className="text-[11px] text-[var(--color-text-muted)]">
            {ms.confirmSheet.bandsLabel}
          </div>
          <div className="mt-1 text-[17px] font-semibold tabular-nums text-[var(--color-text-primary)]">
            {ms.confirmSheet.bandsValue(consolidationResult.bandCount, consolidationResult.maxBands)}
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

      <button
        type="button"
        onClick={close}
        className="w-full h-11 rounded-xl bg-[var(--color-surface-2)] text-[14px] font-semibold text-[var(--color-text-primary)] hover:bg-white/[0.12] transition"
      >
        {ms.confirmSheet.doneButton}
      </button>
    </BottomSheet>
  );
}
