import { useEffect, useRef, useState } from 'react';
import { isLayerAFlat } from '../dsp/index.ts';
import {
  BLIND_AB_MIN_AUDITION_MS,
  BLIND_AB_TRIAL_COUNT,
  BLIND_ABX_TRIAL_COUNT,
  canConfirmBlindABTrial,
  createBlindABSession,
  createBlindABXSession,
  evaluateBlindAB,
  evaluateBlindABX,
  getABXSlotRouting,
  getBlindABSlotRouting,
  isSlotAuditionComplete,
  recordBlindABChoice,
  recordBlindABXChoice,
  resolveRecommendedBlindABLoopPreset,
  type ABXSlot,
  type BlindABChoice,
  type BlindABEvaluation,
  type BlindABExcerptPreset,
  type BlindABSlot,
  type BlindABTrial,
  type BlindABXEvaluation,
  type BlindABXTrial,
  type BlindTestMode,
} from '../audio/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';

export interface BlindABGateProps {
  onComplete: (evaluation: BlindABEvaluation) => void;
  onCompleteAbx?: (evaluation: BlindABXEvaluation) => void;
}

/**
 * Optional Blind Ear-Check Tool (Blind Pick A/B + ABX Audibility):
 *  - Completely decoupled from My Sound (zero weight penalties).
 *  - Automatically selects the most relevant Smart Loop excerpt and starts playback.
 *  - Uses a symmetrical 36 ms midpoint fade (`pulseBlindSwitchTransition`) on slot switches
 *    so identical slots (catch trials / ABX X === A) never reveal a click/transition cue.
 *  - Strictly isolates Layer B (`layerBBypassed = true`) during comparison so only
 *    Base (`Layer 0` / `raw`) vs `Layer 0 + Layer A` tonal taste is evaluated.
 */
export function BlindABGate({ onComplete, onCompleteAbx }: BlindABGateProps) {
  const {
    state,
    hasLayer0Active,
    applyAuditionRouting,
    pulseBlindSwitchTransition,
    selectLoopPreset,
    ensureMusicPlaying,
  } = useAppStore();
  const { t } = useI18n();

  const [testMode, setTestMode] = useState<BlindTestMode>('pick');

  // --- Mode 1: Blind Pick state ---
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

  // --- Mode 2: ABX Audibility state ---
  const [abxTrials, setAbxTrials] = useState<BlindABXTrial[]>(() =>
    createBlindABXSession(hasLayer0Active, Math.random, BLIND_ABX_TRIAL_COUNT),
  );
  const [abxIndex, setAbxIndex] = useState<number>(0);
  const [activeAbxSlot, setActiveAbxSlot] = useState<ABXSlot>('A');
  const [abxHeard, setAbxHeard] = useState<{ A: boolean; B: boolean; X: boolean }>({
    A: false,
    B: false,
    X: false,
  });
  const [abxGuess, setAbxGuess] = useState<'A' | 'B' | null>(null);

  // Preserve & restore previous routing & Smart Loop state cleanly on exit or unmount
  const prevLayerBBypassedRef = useRef<boolean>(state.layerBBypassed);
  const prevPreview10BandRef = useRef<boolean>(state.preview10Band);
  const prevLoopPresetRef = useRef<BlindABExcerptPreset>(state.activeLoopPreset);
  const restoredRef = useRef<boolean>(false);

  const currentTrial = trials[trialIndex];
  const currentAbxTrial = abxTrials[abxIndex];
  const totalTrials = testMode === 'pick' ? trials.length : abxTrials.length;
  const activeTrialIdx = testMode === 'pick' ? trialIndex : abxIndex;
  const hasTrack = state.track !== null;
  const layerAIsFlat = isLayerAFlat(state.layerA);
  const isActivelyAudible =
    hasTrack && state.isPlaying && state.masterVolumeNorm > 0 && state.errorMessage === null;

  // Determine the auto-selected Smart Loop excerpt once for this Blind session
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

  // Sync per-trial Slot A routing synchronously for Blind Pick
  useEffect(() => {
    if (testMode !== 'pick') return;
    const trial = trials[trialIndex];
    if (!trial) return;
    const routing = getBlindABSlotRouting(trial, 'A');
    applyAuditionRouting(routing);
    setActiveSlot('A');
    setTentativeChoice(null);
    setAuditionMs({ A: 0, B: 0 });
  }, [testMode, trialIndex, trials, applyAuditionRouting]);

  // Sync per-trial Slot A routing synchronously for ABX
  useEffect(() => {
    if (testMode !== 'abx') return;
    const trial = abxTrials[abxIndex];
    if (!trial) return;
    const routing = getABXSlotRouting(trial, 'A');
    applyAuditionRouting(routing);
    setActiveAbxSlot('A');
    setAbxGuess(null);
    setAbxHeard({ A: false, B: false, X: false });
  }, [testMode, abxIndex, abxTrials, applyAuditionRouting]);

  // Automatically apply the recommended excerpt and start playing immediately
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
        // Browser autoplay guard: tapping A/B/X will still start playback
      });
    }
  }, [hasTrack, state.loopAnalyzing, selectLoopPreset, ensureMusicPlaying]);

  // Accumulate active listening duration in Blind Pick mode
  useEffect(() => {
    if (testMode !== 'pick' || !isActivelyAudible || !activeSlot) return;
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
  }, [testMode, isActivelyAudible, activeSlot]);

  // Mark active ABX slot as heard once audio is actively audible on that slot
  useEffect(() => {
    if (testMode !== 'abx' || !isActivelyAudible) return;
    const timer = window.setTimeout(() => {
      setAbxHeard((prev) => (prev[activeAbxSlot] ? prev : { ...prev, [activeAbxSlot]: true }));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [testMode, isActivelyAudible, activeAbxSlot]);

  const handleSwitchMode = (nextMode: BlindTestMode) => {
    if (nextMode === testMode) return;
    pulseBlindSwitchTransition();
    setTestMode(nextMode);
  };

  const handleAuditionSlot = async (slot: BlindABSlot) => {
    if (!currentTrial || !hasTrack) return;
    pulseBlindSwitchTransition();
    const routing = getBlindABSlotRouting(currentTrial, slot);
    applyAuditionRouting(routing);
    setActiveSlot(slot);
    await ensureMusicPlaying();
  };

  const handleAuditionAbxSlot = async (slot: ABXSlot) => {
    if (!currentAbxTrial || !hasTrack) return;
    pulseBlindSwitchTransition();
    const routing = getABXSlotRouting(currentAbxTrial, slot);
    applyAuditionRouting(routing);
    setActiveAbxSlot(slot);
    await ensureMusicPlaying();
  };

  const auditionedA = isSlotAuditionComplete(auditionMs.A);
  const auditionedB = isSlotAuditionComplete(auditionMs.B);
  const bothAuditioned = auditionedA && auditionedB;

  const canConfirmPick = canConfirmBlindABTrial({
    hasTrack,
    auditionedA,
    auditionedB,
    auditionMsA: auditionMs.A,
    auditionMsB: auditionMs.B,
    selectedChoice: tentativeChoice,
  });

  const allAbxHeard = abxHeard.A && abxHeard.B && abxHeard.X;
  const canConfirmAbx = hasTrack && allAbxHeard && abxGuess !== null;

  const handleConfirmPick = () => {
    if (!canConfirmPick || !tentativeChoice || !currentTrial) return;
    const updated = recordBlindABChoice(trials, trialIndex, tentativeChoice);
    setTrials(updated);

    if (trialIndex + 1 < trials.length) {
      pulseBlindSwitchTransition();
      setTrialIndex(trialIndex + 1);
    } else {
      const evaluation = evaluateBlindAB(updated, false);
      restoreAudioState();
      onComplete(evaluation);
    }
  };

  const handleConfirmAbx = () => {
    if (!canConfirmAbx || !abxGuess || !currentAbxTrial) return;
    const updated = recordBlindABXChoice(abxTrials, abxIndex, abxGuess);
    setAbxTrials(updated);

    if (abxIndex + 1 < abxTrials.length) {
      pulseBlindSwitchTransition();
      setAbxIndex(abxIndex + 1);
    } else {
      const abxEval = evaluateBlindABX(updated);
      restoreAudioState();
      if (onCompleteAbx) {
        onCompleteAbx(abxEval);
      } else {
        onComplete(evaluateBlindAB([], true));
      }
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
      {/* Mode Switcher: Blind Pick (A vs B) | ABX (Audibility) */}
      <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
        {(
          [
            { id: 'pick' as const, label: t.blindAB.modePick },
            { id: 'abx' as const, label: t.blindAB.modeAbx },
          ] as const
        ).map((m) => (
          <button
            key={m.id}
            type="button"
            aria-pressed={testMode === m.id}
            onClick={() => handleSwitchMode(m.id)}
            className={`py-1.5 rounded-lg text-[12px] font-semibold transition ${
              testMode === m.id
                ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* Trial Progress Dots */}
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
            {testMode === 'pick' ? t.blindAB.subtitle : t.blindAB.abxSubtitle}
          </p>
          {testMode === 'pick' && (
            <p className="text-[11px] leading-snug text-[var(--color-text-muted)]/85">
              {t.blindAB.catchTrialHint}
            </p>
          )}
        </div>
        <div className="shrink-0 flex items-center gap-1.5 pl-3 pt-1">
          {Array.from({ length: totalTrials }).map((_, idx) => (
            <span
              key={idx}
              aria-hidden="true"
              className={`h-2 w-2 rounded-full transition-colors ${
                idx < activeTrialIdx
                  ? 'bg-[var(--color-verified)]'
                  : idx === activeTrialIdx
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
          {t.blindAB.trialProgress(activeTrialIdx + 1, totalTrials)}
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

      {testMode === 'pick' ? (
        <>
          {/* Masked Equal-Styling Pilihan A & Pilihan B Audition Buttons */}
          <div className="grid grid-cols-2 gap-3">
            {(['A', 'B'] as const).map((slot) => {
              const isListening = activeSlot === slot;
              const elapsed = auditionMs[slot];
              const progressPct = Math.min(
                100,
                Math.round((elapsed / BLIND_AB_MIN_AUDITION_MS) * 100),
              );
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

          <button
            type="button"
            disabled={!canConfirmPick}
            onClick={handleConfirmPick}
            className="w-full h-12 rounded-2xl bg-[var(--color-accent-solid)] text-white text-[15px] font-semibold disabled:opacity-35 active:scale-[0.99] transition"
          >
            {t.blindAB.confirmPick}
          </button>
        </>
      ) : (
        <>
          {/* ABX 3-Slot Audition Buttons: A (Tuned) | B (Base) | X (Hidden) */}
          <div className="grid grid-cols-3 gap-2.5">
            {(
              [
                { id: 'A' as const, title: 'A', sub: t.confirmSheet.modeTuned },
                { id: 'B' as const, title: 'B', sub: hasLayer0Active ? t.confirmSheet.modeIef2025 : t.confirmSheet.modeRaw },
                { id: 'X' as const, title: 'X', sub: '?' },
              ] as const
            ).map((slot) => {
              const isListening = activeAbxSlot === slot.id;
              const heard = abxHeard[slot.id];
              return (
                <button
                  key={slot.id}
                  type="button"
                  disabled={!hasTrack}
                  onClick={() => void handleAuditionAbxSlot(slot.id)}
                  className={`h-24 rounded-2xl border flex flex-col items-center justify-center gap-1 transition active:scale-[0.98] disabled:opacity-40 ${
                    isListening
                      ? 'bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text-primary)]'
                      : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)] hover:border-white/20'
                  }`}
                >
                  <span className="text-[20px] font-semibold">{slot.title}</span>
                  <span className="text-[10px] text-[var(--color-text-muted)] truncate max-w-[90%]">
                    {heard ? `${slot.sub} ✓` : slot.sub}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <span className="block text-[10px] font-medium uppercase tracking-wider text-[var(--color-text-muted)] text-center">
              {t.blindAB.abxGuessLabel}
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              {(['A', 'B'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  disabled={!hasTrack || !allAbxHeard}
                  onClick={() => setAbxGuess(g)}
                  className={`h-11 rounded-xl border text-[13px] font-semibold transition disabled:opacity-35 ${
                    abxGuess === g
                      ? 'bg-[var(--color-surface-1)] border-[var(--color-accent)] text-[var(--color-accent)]'
                      : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                  }`}
                >
                  {g === 'A' ? 'X = A' : 'X = B'}
                </button>
              ))}
            </div>
          </div>

          {hasTrack && !allAbxHeard && (
            <p className="text-center text-[12px] text-[var(--color-text-muted)]">
              {t.blindAB.abxListenAllHint}
            </p>
          )}

          <button
            type="button"
            disabled={!canConfirmAbx}
            onClick={handleConfirmAbx}
            className="w-full h-12 rounded-2xl bg-[var(--color-accent-solid)] text-white text-[15px] font-semibold disabled:opacity-35 active:scale-[0.99] transition"
          >
            {t.blindAB.confirmPick}
          </button>
        </>
      )}

      {/* Subtle Skip Action (Zero My Sound penalty) */}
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
