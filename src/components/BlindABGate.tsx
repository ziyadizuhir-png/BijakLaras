import { useEffect, useState } from 'react';
import {
  createBlindABSession,
  evaluateBlindAB,
  getTrialSlotAuditionMode,
  recordBlindABChoice,
  type BlindABEvaluation,
  type BlindABSlot,
  type BlindABTrial,
} from '../audio/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';

export interface BlindABGateProps {
  onComplete: (evaluation: BlindABEvaluation) => void;
}

/**
 * Randomized 3-Trial Blind A/B Verification Gate.
 * Strictly masks `Talaan` vs `Asas JM-1` / `Asas My Sound` / `Asal` behind identical
 * Pilihan A / Pilihan B buttons and switches live through the loudness-matched Web Audio bus.
 * Each trial starts by immediately engaging its freshly randomized Pilihan A so no audio state
 * from the previous trial can leak the identity of the new trial's slots.
 */
export function BlindABGate({ onComplete }: BlindABGateProps) {
  const {
    state,
    hasLayer0Active,
    setAuditionMode,
    setPreview10Band,
    ensureMusicPlaying,
  } = useAppStore();

  const [trials, setTrials] = useState<BlindABTrial[]>(() =>
    createBlindABSession(hasLayer0Active),
  );
  const [trialIndex, setTrialIndex] = useState<number>(0);
  const [selectedSlot, setSelectedSlot] = useState<BlindABSlot | null>('A');
  const [auditioned, setAuditioned] = useState<{ A: boolean; B: boolean }>({ A: true, B: false });

  const currentTrial = trials[trialIndex];
  const totalTrials = trials.length;

  // Immediately engage each trial's freshly randomized Pilihan A on Branch A to prevent cross-trial leaks
  useEffect(() => {
    if (!currentTrial) return;
    setPreview10Band(false);
    setAuditionMode(getTrialSlotAuditionMode(currentTrial, 'A'));
    setSelectedSlot('A');
    setAuditioned({ A: true, B: false });
  }, [currentTrial, setPreview10Band, setAuditionMode]);

  const handleSelectSlot = async (slot: BlindABSlot) => {
    if (!currentTrial) return;
    setSelectedSlot(slot);
    setAuditioned((prev) => ({ ...prev, [slot]: true }));
    // Ensure Branch A runs cleanly during blind comparison against baseline
    setPreview10Band(false);
    const targetMode = getTrialSlotAuditionMode(currentTrial, slot);
    setAuditionMode(targetMode);
    if (state.track && !state.isPlaying) {
      await ensureMusicPlaying();
    }
  };

  const canConfirm =
    selectedSlot !== null && (!state.track || (auditioned.A && auditioned.B));

  const handleConfirmPick = () => {
    if (!canConfirm || !selectedSlot || !currentTrial) return;
    const updated = recordBlindABChoice(trials, trialIndex, selectedSlot);
    setTrials(updated);

    if (trialIndex + 1 < totalTrials) {
      setTrialIndex(trialIndex + 1);
    } else {
      const evaluation = evaluateBlindAB(updated, false);
      setAuditionMode('tuned');
      onComplete(evaluation);
    }
  };

  const handleSkip = () => {
    const evaluation = evaluateBlindAB(trials, true);
    setAuditionMode('tuned');
    onComplete(evaluation);
  };

  return (
    <div className="space-y-4">
      {/* Trial Progress Dots */}
      <div className="flex items-center justify-between">
        <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
          {ms.blindAB.subtitle}
        </p>
        <div className="shrink-0 flex items-center gap-1.5 pl-3">
          {trials.map((t, idx) => (
            <span
              key={t.index}
              aria-hidden="true"
              className={`h-2 w-2 rounded-full transition-colors ${
                idx < trialIndex
                  ? 'bg-[var(--color-verified)]'
                  : idx === trialIndex
                    ? 'bg-[var(--color-accent)]'
                    : 'bg-white/20'
              }`}
            />
          ))}
        </div>
      </div>

      <div className="text-center text-[11px] font-medium uppercase tracking-wider text-[var(--color-text-muted)]">
        {ms.blindAB.trialProgress(trialIndex + 1, totalTrials)}
      </div>

      {!state.track && (
        <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 text-[12px] text-[var(--color-text-muted)]">
          {ms.blindAB.noTrackWarning}
        </div>
      )}

      {/* Masked Equal-Styling Pilihan A & Pilihan B Buttons */}
      <div className="grid grid-cols-2 gap-3">
        {(['A', 'B'] as const).map((slot) => {
          const isSelected = selectedSlot === slot;
          return (
            <button
              key={slot}
              type="button"
              onClick={() => void handleSelectSlot(slot)}
              className={`h-24 rounded-2xl border flex flex-col items-center justify-center gap-1.5 transition active:scale-[0.98] ${
                isSelected
                  ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text-primary)]'
                  : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)] hover:border-white/20'
              }`}
            >
              <span className="text-[18px] font-semibold tracking-[-0.02em]">
                {slot === 'A' ? ms.blindAB.optionA : ms.blindAB.optionB}
              </span>
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isSelected ? 'bg-[var(--color-accent)]' : 'bg-white/20'
                }`}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>

      {state.track && !(auditioned.A && auditioned.B) && (
        <p className="text-center text-[12px] text-[var(--color-text-muted)]">
          {ms.blindAB.listenBothHint}
        </p>
      )}

      {/* Confirm Trial Pick */}
      <button
        type="button"
        disabled={!canConfirm}
        onClick={handleConfirmPick}
        className="w-full h-12 rounded-2xl bg-[var(--color-accent)] text-white text-[15px] font-semibold disabled:opacity-35 active:scale-[0.99] transition"
      >
        {ms.blindAB.confirmPick}
      </button>

      {/* Subtle Skip Action (qualityWeight = 0.5) */}
      <div className="flex justify-center pt-1">
        <button
          type="button"
          onClick={handleSkip}
          className="py-1.5 px-3 text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
        >
          {ms.blindAB.skipButton}
        </button>
      </div>
    </div>
  );
}
