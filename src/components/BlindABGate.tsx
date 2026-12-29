import { useEffect, useRef, useState } from 'react';
import { isLayerAFlat } from '../dsp/index.ts';
import {
  BLIND_AB_MIN_AUDITION_MS,
  BLIND_AB_TRIAL_COUNT,
  canConfirmBlindABTrial,
  createBlindABSession,
  evaluateBlindAB,
  getBlindABSlotRouting,
  isSlotAuditionComplete,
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

/**
 * Balanced Randomized Blind A/B Verification Gate (5 real trials + 1 identical-EQ catch trial):
 *  1. Automatically selects the most relevant Smart Loop excerpt and immediately starts playback
 *     so the listener never has to pick excerpts manually.
 *  2. Requires a loaded local track AND >= 3.0 s of active (unpaused, unmuted) listening
 *     on BOTH Slot A and Slot B before selecting/confirming a pick.
 *  3. Separates live auditioning (`activeSlot`) from tentative choice (`tentativeChoice`)
 *     and final confirmation (`handleConfirmPick`).
 *  4. Strictly isolates Layer B (`layerBBypassed = true`) during comparison so only
 *     Base (`Layer 0` / `raw`) vs `Layer 0 + Layer A` tonal taste is evaluated.
 *  5. Provides an honest "Tiada Beza" / "No Difference" option so users never guess randomly.
 */
export function BlindABGate({ onComplete }: BlindABGateProps) {
  const {
    state,
    hasLayer0Active,
    applyAuditionRouting,
    selectLoopPreset,
    ensureMusicPlaying,
  } = useAppStore();
  const { t } = useI18n();

  const [trials, setTrials] = useState<BlindABTrial[]>(() =>
    createBlindABSession(hasLayer0Active, Math.random, BLIND_AB_TRIAL_COUNT, {
      includeCatchTrial: true,
    }),
  );
  const [trialIndex, setTrialIndex] = useState<number>(0);
  const [activeSlot, setActiveSlot] = useState<BlindABSlot | null>('A');
  const [tentativeChoice, setTentativeChoice] = useState<BlindABChoice | null>(null);
  const [auditionMs, setAuditionMs] = useState<{ A: number; B: number }>({
    A: 0,
    B: 0,
  });

  // Preserve & restore previous routing & Smart Loop state cleanly on exit or unmount
  const prevLayerBBypassedRef = useRef<boolean>(state.layerBBypassed);
  const prevPreview10BandRef = useRef<boolean>(state.preview10Band);
  const prevLoopPresetRef = useRef<BlindABExcerptPreset>(state.activeLoopPreset);
  const restoredRef = useRef<boolean>(false);

  const currentTrial = trials[trialIndex];
  const totalTrials = trials.length;
  const hasTrack = state.track !== null;
  const layerAIsFlat = isLayerAFlat(state.layerA);
  const isActivelyAudible =
    hasTrack && state.isPlaying && state.masterVolumeNorm > 0 && state.errorMessage === null;

  // Determine the auto-selected Smart Loop excerpt once for this Blind A/B session
  const autoPresetRef = useRef<BlindABExcerptPreset>(
    resolveRecommendedBlindABLoopPreset(state.activeLoopPreset, state.layerA),
  );
  const autoExcerptAppliedRef = useRef(false);
  const autoPlayTriggeredRef = useRef(false);

  const restoreAudioState = () => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    applyAuditionRouting({
      auditionMode: 'tuned',
      layerBBypassed: prevLayerBBypassedRef.current,
      preview10Band: prevPreview10BandRef.current,
    });
    if (
      autoExcerptAppliedRef.current &&
      autoPresetRef.current !== prevLoopPresetRef.current
    ) {
      selectLoopPreset(prevLoopPresetRef.current, { restartFromWindowStart: false });
    }
  };

  useEffect(() => {
    return () => {
      restoreAudioState();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync per-trial Slot A routing synchronously to the audio engine BEFORE auto-play triggers
  useEffect(() => {
    const trial = trials[trialIndex];
    if (!trial) return;
    const routing = getBlindABSlotRouting(trial, 'A');
    applyAuditionRouting(routing);
    setActiveSlot('A');
    setTentativeChoice(null);
    setAuditionMs({ A: 0, B: 0 });
  }, [trialIndex, trials, applyAuditionRouting]);

  // Automatically apply the recommended excerpt and start playing immediately without user clicks
  useEffect(() => {
    if (!hasTrack) return;

    if (!state.loopAnalyzing && !autoExcerptAppliedRef.current) {
      autoExcerptAppliedRef.current = true;
      const targetPreset = autoPresetRef.current;
      selectLoopPreset(targetPreset, { restartFromWindowStart: targetPreset !== 'full' });
    }

    if (!autoPlayTriggeredRef.current) {
      autoPlayTriggeredRef.current = true;
      void ensureMusicPlaying().catch(() => {
        // Browser autoplay guard: tapping Option A or B will still start playback
      });
    }
  }, [hasTrack, state.loopAnalyzing, selectLoopPreset, ensureMusicPlaying]);

  // Accumulate active listening duration ONLY when music is actually playing & audible
  useEffect(() => {
    if (!isActivelyAudible || !activeSlot) return;
    let lastTs = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      const delta = Math.max(0, Math.min(500, now - lastTs));
      lastTs = now;
      setAuditionMs((prev) => {
        const cur = prev[activeSlot];
        if (cur >= BLIND_AB_MIN_AUDITION_MS) return prev;
        return {
          ...prev,
          [activeSlot]: Math.min(BLIND_AB_MIN_AUDITION_MS, cur + delta),
        };
      });
    }, 100);
    return () => window.clearInterval(id);
  }, [isActivelyAudible, activeSlot]);

  const handleAuditionSlot = async (slot: BlindABSlot) => {
    if (!currentTrial || !hasTrack) return;
    const routing = getBlindABSlotRouting(currentTrial, slot);
    applyAuditionRouting(routing);
    setActiveSlot(slot);

    await ensureMusicPlaying();
  };

  const auditionedA = isSlotAuditionComplete(auditionMs.A);
  const auditionedB = isSlotAuditionComplete(auditionMs.B);
  const bothAuditioned = auditionedA && auditionedB;

  const canConfirm = canConfirmBlindABTrial({
    hasTrack,
    auditionedA,
    auditionedB,
    auditionMsA: auditionMs.A,
    auditionMsB: auditionMs.B,
    selectedChoice: tentativeChoice,
  });

  const handleConfirmPick = () => {
    if (!canConfirm || !tentativeChoice || !currentTrial) return;
    const updated = recordBlindABChoice(trials, trialIndex, tentativeChoice);
    setTrials(updated);

    if (trialIndex + 1 < totalTrials) {
      setTrialIndex(trialIndex + 1);
    } else {
      const evaluation = evaluateBlindAB(updated, false);
      restoreAudioState();
      onComplete(evaluation);
    }
  };

  const handleSkip = () => {
    const evaluation = evaluateBlindAB(trials, true);
    restoreAudioState();
    onComplete(evaluation);
  };

  const activeAutoExcerptLabel = state.loopAnalyzing
    ? t.blindAB.autoExcerptAnalyzing
    : t.blindAB.autoExcerptBadge(t.laras.loopPresets[autoPresetRef.current]);

  return (
    <div className="space-y-4">
      {/* Trial Progress Dots */}
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
            {t.blindAB.subtitle}
          </p>
          <p className="text-[11px] leading-snug text-[var(--color-text-muted)]/80">
            {t.blindAB.catchTrialHint}
          </p>
        </div>
        <div className="shrink-0 flex items-center gap-1.5 pl-3 pt-1">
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

      {layerAIsFlat && (
        <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[12px] leading-snug text-[var(--color-caution)]">
          {t.blindAB.flatLayerANotice}
        </div>
      )}

      {state.layerB.some((f) => f.enabled) && (
        <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
          {t.blindAB.tasteIsolationNote}
        </p>
      )}

      <div className="flex items-center justify-center gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--color-text-muted)]">
          {t.blindAB.trialProgress(trialIndex + 1, totalTrials)}
        </span>
        {hasTrack && (
          <span className="inline-flex items-center rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2.5 py-0.5 text-[10px] font-medium text-[var(--color-text-muted)]">
            {activeAutoExcerptLabel}
          </span>
        )}
      </div>

      {!hasTrack && (
        <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[12px] text-[var(--color-caution)]">
          {t.blindAB.noTrackWarning}
        </div>
      )}

      {/* Masked Equal-Styling Pilihan A & Pilihan B Audition Buttons */}
      <div className="grid grid-cols-2 gap-3">
        {(['A', 'B'] as const).map((slot) => {
          const isListening = activeSlot === slot;
          const elapsed = auditionMs[slot];
          const progressPct = Math.min(100, Math.round((elapsed / BLIND_AB_MIN_AUDITION_MS) * 100));
          const isComplete = isSlotAuditionComplete(elapsed);
          return (
            <button
              key={slot}
              type="button"
              disabled={!hasTrack}
              onClick={() => void handleAuditionSlot(slot)}
              className={`relative overflow-hidden h-24 rounded-2xl border flex flex-col items-center justify-center gap-1.5 transition active:scale-[0.98] disabled:opacity-40 ${
                isListening
                  ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text-primary)]'
                  : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)] hover:border-white/20'
              }`}
            >
              <span className="text-[18px] font-semibold tracking-[-0.02em]">
                {slot === 'A' ? t.blindAB.optionA : t.blindAB.optionB}
              </span>
              <span className="text-[11px] tabular-nums text-[var(--color-text-muted)]">
                {isComplete ? '✓' : `${(elapsed / 1000).toFixed(1)}s / 3.0s`}
              </span>
              {/* Subtle 3-second active listening progress bar */}
              <span
                aria-hidden="true"
                className="absolute bottom-0 left-0 right-0 h-1 bg-white/10"
              >
                <span
                  className={`block h-full transition-[width] duration-100 ${
                    isComplete ? 'bg-[var(--color-verified)]' : 'bg-[var(--color-accent)]'
                  }`}
                  style={{ width: `${progressPct}%` }}
                />
              </span>
            </button>
          );
        })}
      </div>

      {/* Separated Tentative Choice Selector (A | No Difference | B) */}
      <div className="space-y-1.5">
        <span className="block text-[10px] font-medium uppercase tracking-wider text-[var(--color-text-muted)] text-center">
          {t.blindAB.pickLabel}
        </span>
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              { id: 'A' as const, label: t.blindAB.optionA },
              { id: 'tie' as const, label: t.blindAB.noDifference },
              { id: 'B' as const, label: t.blindAB.optionB },
            ] as const
          ).map((opt) => {
            const isChosen = tentativeChoice === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={!hasTrack || !bothAuditioned}
                onClick={() => setTentativeChoice(opt.id)}
                className={`h-10 rounded-xl border text-[12px] font-medium transition disabled:opacity-35 ${
                  isChosen
                    ? 'bg-[var(--color-surface-1)] border-[var(--color-accent)] text-[var(--color-accent)]'
                    : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {hasTrack && !bothAuditioned && (
        <p className="text-center text-[12px] text-[var(--color-text-muted)]">
          {t.blindAB.listenBothHint}
        </p>
      )}

      {/* Confirm Trial Pick */}
      <button
        type="button"
        disabled={!canConfirm}
        onClick={handleConfirmPick}
        className="w-full h-12 rounded-2xl bg-[var(--color-accent-solid)] text-white text-[15px] font-semibold disabled:opacity-35 active:scale-[0.99] transition"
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
