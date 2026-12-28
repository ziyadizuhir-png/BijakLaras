import { useEffect, useRef, useState } from 'react';
import {
  canConfirmBlindABTrial,
  createBlindABSession,
  evaluateBlindAB,
  getBlindABSlotRouting,
  recordBlindABChoice,
  resolveRecommendedBlindABLoopPreset,
  type BlindABChoice,
  type BlindABEvaluation,
  type BlindABExcerptPreset,
  type BlindABSlot,
  type BlindABTrial,
} from '../audio/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';

export interface BlindABGateProps {
  onComplete: (evaluation: BlindABEvaluation) => void;
}

const EXCERPT_ORDER: readonly BlindABExcerptPreset[] = ['full', 'bass', 'vocal', 'treble'];

/**
 * Randomized 5-Trial Blind A/B Verification Gate:
 *  1. Requires a loaded local track AND active audition of BOTH Slot A and Slot B before Confirm.
 *  2. Strictly isolates Layer B (`layerBBypassed = true`) during comparison so only
 *     Base (`Layer 0` / `raw`) vs `Layer 0 + Layer A` tonal taste is evaluated.
 *  3. Automatically plays the active or dominant Smart Loop excerpt (e.g. Bass excerpt when
 *     verifying a Bass adjustment) and lets the listener switch excerpts mid-test while keeping
 *     the exact same loop window between Slot A and Slot B.
 *  4. Provides an honest "Tiada Beza" / "No Difference" option so users never guess randomly.
 */
export function BlindABGate({ onComplete }: BlindABGateProps) {
  const {
    state,
    hasLayer0Active,
    setAuditionMode,
    setLayerBBypassed,
    setPreview10Band,
    selectLoopPreset,
    ensureMusicPlaying,
  } = useAppStore();
  const { t } = useI18n();

  const [trials, setTrials] = useState<BlindABTrial[]>(() =>
    createBlindABSession(hasLayer0Active),
  );
  const [trialIndex, setTrialIndex] = useState<number>(0);
  const [selectedChoice, setSelectedChoice] = useState<BlindABChoice | null>(null);
  const [auditioned, setAuditioned] = useState<{ A: boolean; B: boolean }>({
    A: false,
    B: false,
  });

  // Preserve & restore previous Layer B bypass state cleanly on exit
  const prevLayerBBypassedRef = useRef<boolean>(state.layerBBypassed);

  useEffect(() => {
    setLayerBBypassed(true);
    return () => {
      setLayerBBypassed(prevLayerBBypassedRef.current);
    };
  }, [setLayerBBypassed]);

  const currentTrial = trials[trialIndex];
  const totalTrials = trials.length;
  const hasTrack = state.track !== null;

  // Auto-select relevant Smart Loop excerpt once when Blind A/B opens (preserves active Smart Loop
  // or auto-focuses dominant Layer A band once FFT analysis is ready).
  const autoExcerptAppliedRef = useRef(false);
  const userChangedExcerptRef = useRef(false);
  const initialLayerARef = useRef(state.layerA);
  const initialLoopPresetRef = useRef(state.activeLoopPreset);

  useEffect(() => {
    if (!hasTrack || state.loopAnalyzing || autoExcerptAppliedRef.current || userChangedExcerptRef.current) {
      return;
    }
    autoExcerptAppliedRef.current = true;
    const recommended = resolveRecommendedBlindABLoopPreset(
      initialLoopPresetRef.current,
      initialLayerARef.current,
    );
    if (recommended !== state.activeLoopPreset) {
      selectLoopPreset(recommended);
    }
  }, [hasTrack, state.loopAnalyzing, state.activeLoopPreset, selectLoopPreset]);

  const playingRef = useRef(false);
  playingRef.current = hasTrack && state.isPlaying;

  // Reset hanya apabila pusingan bertukar, bukan apabila play/pause
  useEffect(() => {
    const trial = trials[trialIndex];
    if (!trial) return;
    const routing = getBlindABSlotRouting(trial, 'A');
    setPreview10Band(routing.preview10Band);
    setLayerBBypassed(routing.layerBBypassed);
    setAuditionMode(routing.auditionMode);
    setSelectedChoice(playingRef.current ? 'A' : null);
    setAuditioned({ A: playingRef.current, B: false });
  }, [trialIndex, setPreview10Band, setLayerBBypassed, setAuditionMode]);

  const handleSelectExcerpt = (preset: BlindABExcerptPreset) => {
    if (!hasTrack) return;
    userChangedExcerptRef.current = true;
    selectLoopPreset(preset);
  };

  const handleSelectSlot = async (slot: BlindABSlot) => {
    if (!currentTrial || !hasTrack) return;
    const routing = getBlindABSlotRouting(currentTrial, slot);
    setPreview10Band(routing.preview10Band);
    setLayerBBypassed(routing.layerBBypassed);
    setAuditionMode(routing.auditionMode);

    if (!state.isPlaying) {
      await ensureMusicPlaying();
    }

    setSelectedChoice(slot);
    setAuditioned((prev) => ({ ...prev, [slot]: true }));
  };

  const canConfirm = canConfirmBlindABTrial({
    hasTrack,
    auditionedA: auditioned.A,
    auditionedB: auditioned.B,
    selectedChoice,
  });

  const handleConfirmPick = () => {
    if (!canConfirm || !selectedChoice || !currentTrial) return;
    const updated = recordBlindABChoice(trials, trialIndex, selectedChoice);
    setTrials(updated);

    if (trialIndex + 1 < totalTrials) {
      setTrialIndex(trialIndex + 1);
    } else {
      const evaluation = evaluateBlindAB(updated, false);
      setAuditionMode('tuned');
      setLayerBBypassed(prevLayerBBypassedRef.current);
      onComplete(evaluation);
    }
  };

  const handleSkip = () => {
    const evaluation = evaluateBlindAB(trials, true);
    setAuditionMode('tuned');
    setLayerBBypassed(prevLayerBBypassedRef.current);
    onComplete(evaluation);
  };

  return (
    <div className="space-y-4">
      {/* Trial Progress Dots */}
      <div className="flex items-center justify-between">
        <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
          {t.blindAB.subtitle}
        </p>
        <div className="shrink-0 flex items-center gap-1.5 pl-3">
          {trials.map((tr, idx) => (
            <span
              key={tr.index}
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

      {state.layerB.some((f) => f.enabled) && (
        <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
          {t.blindAB.tasteIsolationNote}
        </p>
      )}

      <div className="text-center text-[11px] font-medium uppercase tracking-wider text-[var(--color-text-muted)]">
        {t.blindAB.trialProgress(trialIndex + 1, totalTrials)}
      </div>

      {/* Compact 1-Row Excerpt Switcher (same loop window shared identically across A and B) */}
      {hasTrack && (
        <div className="space-y-1.5">
          <span className="block text-[10px] font-medium uppercase tracking-wider text-[var(--color-text-muted)] text-center">
            {t.blindAB.excerptLabel}
          </span>
          <div className="flex items-center gap-1.5">
            {EXCERPT_ORDER.map((preset) => {
              const isActive = state.activeLoopPreset === preset;
              const ready = !state.loopAnalyzing || preset === 'full';
              return (
                <button
                  key={preset}
                  type="button"
                  disabled={!ready}
                  onClick={() => handleSelectExcerpt(preset)}
                  className={`flex-1 rounded-full py-1 text-[11px] font-medium transition disabled:opacity-45 ${
                    isActive
                      ? 'bg-[var(--color-accent)]/15 text-[var(--color-accent)] border border-[var(--color-accent)]/35'
                      : 'bg-[var(--color-surface-2)] text-[var(--color-text-muted)] border border-[var(--color-border-hairline)] hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {t.laras.loopPresets[preset]}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!hasTrack && (
        <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[12px] text-[var(--color-caution)]">
          {t.blindAB.noTrackWarning}
        </div>
      )}

      {/* Masked Equal-Styling Pilihan A & Pilihan B Buttons */}
      <div className="grid grid-cols-2 gap-3">
        {(['A', 'B'] as const).map((slot) => {
          const isSelected = selectedChoice === slot;
          const wasHeard = auditioned[slot];
          return (
            <button
              key={slot}
              type="button"
              disabled={!hasTrack}
              onClick={() => void handleSelectSlot(slot)}
              className={`h-24 rounded-2xl border flex flex-col items-center justify-center gap-1.5 transition active:scale-[0.98] disabled:opacity-40 ${
                isSelected
                  ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text-primary)]'
                  : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)] hover:border-white/20'
              }`}
            >
              <span className="text-[18px] font-semibold tracking-[-0.02em]">
                {slot === 'A' ? t.blindAB.optionA : t.blindAB.optionB}
              </span>
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isSelected
                    ? 'bg-[var(--color-accent)]'
                    : wasHeard
                      ? 'bg-[var(--color-verified)]/70'
                      : 'bg-white/20'
                }`}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>

      {/* Honest "No Difference" Option (prevents forced random guessing) */}
      <button
        type="button"
        disabled={!hasTrack || !(auditioned.A && auditioned.B)}
        onClick={() => setSelectedChoice('tie')}
        className={`w-full h-10 rounded-xl border text-[13px] font-medium transition disabled:opacity-35 ${
          selectedChoice === 'tie'
            ? 'bg-[var(--color-surface-1)] border-[var(--color-accent)] text-[var(--color-accent)]'
            : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
        }`}
      >
        {t.blindAB.noDifference}
      </button>

      {hasTrack && !(auditioned.A && auditioned.B) && (
        <p className="text-center text-[12px] text-[var(--color-text-muted)]">
          {t.blindAB.listenBothHint}
        </p>
      )}

      {/* Confirm Trial Pick */}
      <button
        type="button"
        disabled={!canConfirm}
        onClick={handleConfirmPick}
        className="w-full h-12 rounded-2xl bg-[var(--color-accent)] text-white text-[15px] font-semibold disabled:opacity-35 active:scale-[0.99] transition"
      >
        {t.blindAB.confirmPick}
      </button>

      {/* Subtle Skip Action (qualityWeight = 0.5, blindVerified = false) */}
      <div className="flex justify-center pt-1">
        <button
          type="button"
          onClick={handleSkip}
          className="py-1.5 px-3 text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
        >
          {t.blindAB.skipButton}
        </button>
      </div>
    </div>
  );
}
