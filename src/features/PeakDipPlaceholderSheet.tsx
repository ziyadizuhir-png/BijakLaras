import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { SlimVolumeBar } from '../components/SlimVolumeBar.tsx';

/**
 * Phase 2 Peak & Dip placeholder sheet confirming shared post-EQ bus readiness
 * and offering quick access to the engine-only SlimVolumeBar.
 */
export function PeakDipPlaceholderSheet() {
  const { state, setActiveSheet, setMasterVolumeNorm } = useAppStore();

  const open = state.activeSheet === 'peakDip';
  const close = () => setActiveSheet('none');

  return (
    <BottomSheet
      open={open}
      title={ms.peakDipSheet.title}
      closeAriaLabel={ms.peakDipSheet.closeAria}
      onClose={close}
    >
      <div className="inline-flex items-center gap-2 rounded-full bg-[var(--color-verified)]/12 border border-[var(--color-verified)]/25 px-3 py-1 text-[12px] font-medium text-[var(--color-verified)]">
        <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-verified)]" aria-hidden="true" />
        {ms.peakDipSheet.postEqPill}
      </div>

      {/* Same engine-only Slim Master Volume bar for safe listening level adjustment */}
      <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-3 space-y-1.5">
        <span className="block text-[11px] font-medium text-[var(--color-text-muted)]">
          {ms.peakDipSheet.volumeCaption}
        </span>
        <SlimVolumeBar value={state.masterVolumeNorm} onChange={setMasterVolumeNorm} />
      </div>

      <p className="text-[13px] leading-relaxed text-[var(--color-text-primary)]/90">
        {ms.peakDipSheet.phase3Body}
      </p>

      <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
        {ms.peakDipSheet.busReadyNote}
      </p>

      <button
        type="button"
        onClick={close}
        className="w-full h-11 rounded-xl bg-[var(--color-surface-2)] text-[14px] font-semibold text-[var(--color-text-primary)] hover:bg-white/[0.12] transition"
      >
        {ms.peakDipSheet.closeButton}
      </button>
    </BottomSheet>
  );
}
