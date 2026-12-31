import { useEffect, useRef, useState } from 'react';
import { isLayerAFlat } from '../dsp/index.ts';
import {
  BLIND_AB_MIN_AUDITION_MS,
  blindRouteReady,
  BLIND_AB_TRIAL_COUNT,
  BLIND_ABX_TRIAL_COUNT,
  canConfirmBlindABTrial,
  createBlindABSession,
  createBlindAuditionScope,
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
  const { t, locale } = useI18n();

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

  const [auditionScope] = useState(() => createBlindAuditionScope(state, applyAuditionRouting));
  const prevLoopPresetRef = useRef<BlindABExcerptPreset>(state.activeLoopPreset);

  const currentTrial = trials[trialIndex];
  const currentAbxTrial = abxTrials[abxIndex];
  const totalTrials = testMode === 'pick' ? trials.length : abxTrials.length;
  const activeTrialIdx = testMode === 'pick' ? trialIndex : abxIndex;
  const hasTrack = state.track !== null;
  const layerAIsFlat = isLayerAFlat(state.layerA);
  const expected = testMode === "pick"
    ? currentTrial && activeSlot && getBlindABSlotRouting(currentTrial,activeSlot)
    : currentAbxTrial && getABXSlotRouting(currentAbxTrial,activeAbxSlot);
  const ready = !!expected && blindRouteReady(state.engineStatus,expected.auditionMode);
  const isActivelyAudible =
    ready && hasTrack && state.isPlaying && state.masterVolumeNorm > 0 && state.errorMessage === null;

  const autoPresetRef = useRef<BlindABExcerptPreset>(
    resolveRecommendedBlindABLoopPreset(state.activeLoopPreset, state.layerA),
  );
  const autoExcerptAppliedRef = useRef(false);
  const autoPlayTriggeredRef = useRef(false);

  const restoreAudioState = () => {
    if (!auditionScope.restore()) return;
    if (
      autoExcerptAppliedRef.current &&
      autoPresetRef.current !== prevLoopPresetRef.current
    ) {
      selectLoopPreset(prevLoopPresetRef.current, { restartFromWindowStart: false });
    }
  };

  useEffect(() => {
    auditionScope.start();
    autoExcerptAppliedRef.current = false;
    return () => {
      restoreAudioState();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (testMode !== 'pick') return;
    const trial = trials[trialIndex];
    if (!trial) return;
    const routing = getBlindABSlotRouting(trial, 'A');
    auditionScope.audition(routing);
    setActiveSlot('A');
    setTentativeChoice(null);
    setAuditionMs({ A: 0, B: 0 });
  }, [testMode, trialIndex, trials, auditionScope]);

  useEffect(() => {
    if (testMode !== 'abx') return;
    const trial = abxTrials[abxIndex];
    if (!trial) return;
    const routing = getABXSlotRouting(trial, 'A');
    auditionScope.audition(routing);
    setActiveAbxSlot('A');
    setAbxGuess(null);
    setAbxHeard({ A: false, B: false, X: false });
  }, [testMode, abxIndex, abxTrials, auditionScope]);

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

  useEffect(() => {
    if (testMode !== 'pick' || !isActivelyAudible || !activeSlot) return;
    let lastTs = performance.now() + 120;
    const id = window.setInterval(() => {
      const now = performance.now();
      const delta = Math.max(0, Math.min(500, now - lastTs));
      lastTs = Math.max(lastTs, now);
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

  useEffect(() => {
    if (testMode !== 'abx' || !isActivelyAudible) return;
    const timer = window.setTimeout(() => {
      setAbxHeard((prev) => (prev[activeAbxSlot] ? prev : { ...prev, [activeAbxSlot]: true }));
    }, 720);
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
    auditionScope.audition(routing);
    setActiveSlot(slot);
    await ensureMusicPlaying();
  };

  const handleAuditionAbxSlot = async (slot: ABXSlot) => {
    if (!currentAbxTrial || !hasTrack) return;
    pulseBlindSwitchTransition();
    const routing = getABXSlotRouting(currentAbxTrial, slot);
    auditionScope.audition(routing);
    setActiveAbxSlot(slot);
    await ensureMusicPlaying();
  };

  const auditionedA = isSlotAuditionComplete(auditionMs.A);
  const auditionedB = isSlotAuditionComplete(auditionMs.B);
  const bothAuditioned = auditionedA && auditionedB;

  const canConfirmPick = ready && canConfirmBlindABTrial({
    hasTrack,
    auditionedA,
    auditionedB,
    auditionMsA: auditionMs.A,
    auditionMsB: auditionMs.B,
    selectedChoice: tentativeChoice,
  });

  const allAbxHeard = abxHeard.A && abxHeard.B && abxHeard.X;
  const canConfirmAbx = ready && hasTrack && allAbxHeard && abxGuess !== null;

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
      <div className="grid grid-cols-2 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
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
            className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
              testMode === m.id
                ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {hasTrack && Math.abs(state.engineStatus.blindDeltaDb ?? 0) > .5 && (
        <p role="alert">{locale === "en" ? "Level mismatch. Exit and check the EQ." : "Aras tidak sepadan. Keluar dan semak EQ."}</p>
      )}
      {/* Trial Progress Header + Dots */}
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-1">
          <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
            {testMode === 'pick' ? t.blindAB.subtitle : t.blindAB.abxSubtitle}
          </p>
          {testMode === 'pick' && (
            <p className="text-[11px] leading-snug text-[var(--color-text-dim)]">
              {t.blindAB.catchTrialHint}
            </p>
          )}
        </div>
        <div className="shrink-0 flex items-center gap-1.5 pl-2 pt-1">
          {Array.from({ length: totalTrials }).map((_, idx) => (
            <span
              key={idx}
              aria-hidden="true"
              className={`h-2 w-2 rounded-full transition-colors ${
                idx < activeTrialIdx
                  ? 'bg-[var(--color-verified)]'
                  : idx === activeTrialIdx
                    ? 'bg-[var(--color-signal)]'
                    : 'bg-[var(--color-paper)]/18'
              }`}
            />
          ))}
        </div>
      </div>

      {layerAIsFlat && (
        <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[12px] leading-snug text-[var(--color-caution)]">
          {t.blindAB.flatLayerANotice}
        </div>
      )}

      {state.layerB.some((f) => f.enabled) && (
        <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
          {t.blindAB.tasteIsolationNote}
        </p>
      )}

      <div className="flex items-center justify-center gap-2 flex-wrap">
        <span className="rounded-full bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-2.5 py-0.5 font-mono text-[10px] tracking-[0.08em] uppercase text-[var(--color-text-muted)]">
          {t.blindAB.trialProgress(activeTrialIdx + 1, totalTrials)}
        </span>
        {hasTrack && (
          <span className="inline-flex items-center rounded-full bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--color-text-muted)]">
            {activeAutoExcerptLabel}
          </span>
        )}
      </div>

      {!hasTrack && (
        <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[12px] text-[var(--color-caution)]">
          {t.blindAB.noTrackWarning}
        </div>
      )}

      {testMode === 'pick' ? (
        <>
          {/* Tactile Equal-Styling A & B Audition Pads */}
          <div className="grid grid-cols-2 gap-2.5">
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
                  className={`relative overflow-hidden h-24 rounded-[20px] border flex flex-col items-center justify-center gap-1 transition active:scale-[0.98] disabled:opacity-35 ${
                    isListening
                      ? 'bg-[var(--color-paper)] border-[var(--color-paper)] text-[var(--color-canvas)]'
                      : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)]'
                  }`}
                >
                  <span className="text-[24px] font-semibold tracking-[-0.03em] leading-none">
                    {slot}
                  </span>
                  <span
                    className={`font-mono text-[10.5px] tabular-nums ${
                      isListening ? 'text-[var(--color-canvas)]/70' : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {isListening
                      ? isComplete
                        ? '● ✓ 3.0s'
                        : `● ${(elapsed / 1000).toFixed(1)}s`
                      : isComplete
                        ? '✓ 3.0s'
                        : `${(elapsed / 1000).toFixed(1)}s / 3.0s`}
                  </span>
                  <span
                    aria-hidden="true"
                    className={`absolute bottom-0 left-0 right-0 h-[3px] ${
                      isListening ? 'bg-black/15' : 'bg-white/10'
                    }`}
                  >
                    <span
                      className={`block h-full transition-[width] duration-100 ${
                        isComplete
                          ? isListening
                            ? 'bg-[var(--color-canvas)]/55'
                            : 'bg-[var(--color-verified)]'
                          : 'bg-[var(--color-signal)]'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </span>
                </button>
              );
            })}
          </div>

          {/* Separated Choice Decision Card */}
          <section className="rounded-[22px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
            <span className="block bl-mono-label text-center">{t.blindAB.pickLabel}</span>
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
                    className={`min-h-[42px] rounded-xl border text-[12px] transition disabled:opacity-35 ${
                      isChosen
                        ? 'bg-[var(--color-paper)] border-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                        : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {hasTrack && !bothAuditioned && (
              <p className="text-center text-[11.5px] text-[var(--color-text-muted)]">
                {t.blindAB.listenBothHint}
              </p>
            )}

            <button
              type="button"
              disabled={!canConfirmPick}
              onClick={handleConfirmPick}
              className="w-full min-h-[48px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14.5px] font-semibold disabled:opacity-35 active:scale-[0.98] transition"
            >
              {t.blindAB.confirmPick}
            </button>
          </section>
        </>
      ) : (
        <>
          {/* ABX 3-Slot Audition Pads: A (Tuned) | B (Base) | X (Hidden) */}
          <div className="grid grid-cols-3 gap-2.5">
            {(
              [
                { id: 'A' as const, title: 'A', sub: t.confirmSheet.modeTuned },
                {
                  id: 'B' as const,
                  title: 'B',
                  sub: hasLayer0Active ? t.confirmSheet.modeIef2025 : t.confirmSheet.modeRaw,
                },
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
                  className={`h-24 rounded-[20px] border flex flex-col items-center justify-center gap-1 transition active:scale-[0.98] disabled:opacity-35 ${
                    isListening
                      ? 'bg-[var(--color-paper)] border-[var(--color-paper)] text-[var(--color-canvas)]'
                      : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)]'
                  }`}
                >
                  <span className="text-[22px] font-semibold tracking-[-0.03em] leading-none">
                    {slot.title}
                  </span>
                  <span
                    className={`font-mono text-[9.5px] truncate max-w-[90%] ${
                      isListening ? 'text-[var(--color-canvas)]/70' : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {heard ? `${slot.sub} ✓` : slot.sub}
                  </span>
                </button>
              );
            })}
          </div>

          <section className="rounded-[22px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
            <span className="block bl-mono-label text-center">{t.blindAB.abxGuessLabel}</span>
            <div className="grid grid-cols-2 gap-2.5">
              {(['A', 'B'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  disabled={!hasTrack || !allAbxHeard}
                  onClick={() => setAbxGuess(g)}
                  className={`min-h-[42px] rounded-xl border text-[13px] font-semibold transition disabled:opacity-35 ${
                    abxGuess === g
                      ? 'bg-[var(--color-paper)] border-[var(--color-paper)] text-[var(--color-canvas)]'
                      : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                  }`}
                >
                  {g === 'A' ? 'X = A' : 'X = B'}
                </button>
              ))}
            </div>

            {hasTrack && !allAbxHeard && (
              <p className="text-center text-[11.5px] text-[var(--color-text-muted)]">
                {t.blindAB.abxListenAllHint}
              </p>
            )}

            <button
              type="button"
              disabled={!canConfirmAbx}
              onClick={handleConfirmAbx}
              className="w-full min-h-[48px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14.5px] font-semibold disabled:opacity-35 active:scale-[0.98] transition"
            >
              {t.blindAB.confirmPick}
            </button>
          </section>
        </>
      )}

      {/* Subtle Skip Action (Zero My Sound penalty) */}
      <div className="flex justify-center pt-0.5">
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
