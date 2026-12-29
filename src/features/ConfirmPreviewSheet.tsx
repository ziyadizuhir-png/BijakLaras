import { useEffect, useState } from 'react';
import { DEFAULT_LAYER_A } from '../dsp/index.ts';
import {
  BLIND_AB_TRIAL_COUNT,
  evaluateBlindAB,
  MANUAL_MATCH_MAX_DB,
  MANUAL_MATCH_MIN_DB,
  resolveBlindABSaveMetadata,
  type AuditionMode,
  type BlindABEvaluation,
  type BlindABXEvaluation,
  type LoudnessMatchMode,
} from '../audio/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { BlindABGate } from '../components/BlindABGate.tsx';
import { PersonalPEQCard } from '../components/PersonalPEQCard.tsx';

/**
 * Sahkan Bunyi flow (Blind Pick / ABX is OPTIONAL with zero My Sound penalty):
 *   - Opens directly to Result, Save Session, Asal / Asas IEF 2025 / Talaan compare switcher,
 *     A/B Loudness Match selector (Auto / Off / Manual), and Hardware-Aware PersonalPEQCard.
 */
export function ConfirmPreviewSheet() {
  const {
    state,
    dspFreqs,
    layer0Filters,
    effectiveLayerB,
    hasLayer0Active,
    setActiveSheet,
    setPreview10Band,
    setAuditionMode,
    setLoudnessMatchMode,
    setManualMatchDb,
    setConsolidationMode,
    setExportConstraints,
    saveConfirmedSession,
    openNewIemWizard,
  } = useAppStore();
  const { t } = useI18n();

  const open = state.activeSheet === 'confirm';
  const [showBlindTest, setShowBlindTest] = useState<boolean>(false);
  const [evaluation, setEvaluation] = useState<BlindABEvaluation | null>(null);
  const [abxEvaluation, setAbxEvaluation] = useState<BlindABXEvaluation | null>(null);
  const [saveAsNeutralChoice, setSaveAsNeutralChoice] = useState<boolean>(false);
  const [sessionSaved, setSessionSaved] = useState<boolean>(false);

  // Open directly to Result & PEQ Preview each time the sheet opens (Blind Test is optional)
  useEffect(() => {
    if (open) {
      setShowBlindTest(false);
      setEvaluation(null);
      setAbxEvaluation(null);
      setSaveAsNeutralChoice(false);
      setSessionSaved(false);
    }
  }, [open]);

  const close = () => setActiveSheet('none');

  const hasLoadedFR = state.activeIem.rawFR !== null;
  const isMySoundStart = state.activeIem.startingMode === 'mySound';
  const auditionOptions: Array<{ id: AuditionMode; label: string; disabled?: boolean }> = [
    { id: 'raw', label: t.confirmSheet.modeRaw },
    {
      id: 'ief2025Base',
      label: isMySoundStart ? t.confirmSheet.modeMySoundBase : t.confirmSheet.modeIef2025,
      disabled: !hasLayer0Active,
    },
    { id: 'tuned', label: t.confirmSheet.modeTuned },
  ];
  const loudnessOptions: Array<{ id: LoudnessMatchMode; label: string }> = [
    { id: 'auto', label: t.confirmSheet.loudnessAuto },
    { id: 'off', label: t.confirmSheet.loudnessOff },
    { id: 'manual', label: t.confirmSheet.loudnessManual },
  ];

  const handleSave = async (asNeutral: boolean) => {
    if (!hasLoadedFR) return;
    const effectiveEval = evaluation ?? evaluateBlindAB([], true);
    const resolved = resolveBlindABSaveMetadata(effectiveEval, asNeutral);
    const saved = await saveConfirmedSession({
      qualityWeight: resolved.qualityWeight,
      blindVerified: resolved.blindVerified,
      saveAsNeutral: asNeutral,
    });
    if (saved) {
      setSessionSaved(true);
    }
  };

  const previewLayerA = saveAsNeutralChoice ? DEFAULT_LAYER_A : state.layerA;

  return (
    <BottomSheet
      open={open}
      title={showBlindTest ? t.blindAB.title : t.confirmSheet.revealTitle}
      closeAriaLabel={t.confirmSheet.closeAria}
      onClose={close}
    >
      {showBlindTest ? (
        <BlindABGate
          onComplete={(evalResult) => {
            setShowBlindTest(false);
            if (evalResult.outcome === 'skipped') {
              return;
            }
            setEvaluation(evalResult);
            setSaveAsNeutralChoice(evalResult.outcome === 'baseline_preferred');
          }}
          onCompleteAbx={(abxResult) => {
            setShowBlindTest(false);
            setAbxEvaluation(abxResult);
          }}
        />
      ) : (
        <div className="space-y-4">
          {/* Optional Blind Pick / ABX Card */}
          {!evaluation && !abxEvaluation && (
            <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[13px] font-semibold text-[var(--color-text-primary)] truncate">
                    {t.blindAB.optionalCardTitle}
                  </span>
                  <span className="shrink-0 rounded-full bg-white/[0.08] border border-[var(--color-border-hairline)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-text-muted)]">
                    {t.blindAB.optionalBadge}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={sessionSaved}
                  onClick={() => setShowBlindTest(true)}
                  className="shrink-0 rounded-xl bg-[var(--color-accent)]/15 border border-[var(--color-accent)]/35 px-3 py-1.5 text-[12px] font-semibold text-[var(--color-accent)] hover:bg-[var(--color-accent)]/25 active:scale-[0.98] transition disabled:opacity-40"
                >
                  {t.blindAB.startOptionalButton}
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-[var(--color-text-muted)]">
                {t.blindAB.optionalCardDesc}
              </p>
            </div>
          )}

          {/* Optional ABX Result Banner */}
          {abxEvaluation && (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-[12px] font-medium ${
                abxEvaluation.statisticallyAudible
                  ? 'bg-[var(--color-verified)]/12 border-[var(--color-verified)]/30 text-[var(--color-verified)]'
                  : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
              }`}
            >
              {t.blindAB.abxOutcome(
                abxEvaluation.correctCount,
                abxEvaluation.totalTrials,
                abxEvaluation.pValue,
                abxEvaluation.statisticallyAudible,
              )}
            </div>
          )}

          {/* Blind Pick Outcome Banners */}
          {evaluation?.outcome === 'tuned_preferred' && (
            <div className="rounded-xl bg-[var(--color-verified)]/12 border border-[var(--color-verified)]/30 px-3.5 py-2.5 flex items-center gap-2.5 text-[12px] font-medium text-[var(--color-verified)]">
              <span className="h-2 w-2 rounded-full bg-[var(--color-verified)] shrink-0" />
              <span>
                {t.blindAB.outcomeTuned(
                  evaluation.tunedWins,
                  evaluation.totalTrials || BLIND_AB_TRIAL_COUNT,
                  evaluation.pValue,
                )}
              </span>
            </div>
          )}

          {evaluation?.outcome === 'baseline_preferred' && (
            <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
              <p className="text-[12px] leading-relaxed text-[var(--color-text-primary)]">
                {t.blindAB.outcomeBaseline(
                  evaluation.baselineWins,
                  evaluation.totalTrials || BLIND_AB_TRIAL_COUNT,
                  evaluation.pValue,
                )}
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
                  {isMySoundStart
                    ? t.blindAB.keepMySoundBaseButton
                    : t.blindAB.saveNeutralButton}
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
                  {t.blindAB.keepTunedButton}
                </button>
              </div>
              {!saveAsNeutralChoice && (
                <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
                  {t.blindAB.losingTunedWarning}
                </p>
              )}
            </div>
          )}

          {evaluation?.outcome === 'inconclusive' && (
            <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 text-[12px] text-[var(--color-text-muted)]">
              {t.blindAB.outcomeInconclusive(
                Math.max(evaluation.tunedWins, evaluation.baselineWins),
                evaluation.totalTrials || BLIND_AB_TRIAL_COUNT,
                evaluation.pValue,
              )}
            </div>
          )}

          {/* Save Session Action */}
          {hasLoadedFR ? (
            <div className="space-y-2">
              <button
                type="button"
                disabled={sessionSaved}
                onClick={() => void handleSave(saveAsNeutralChoice)}
                className={`w-full h-12 rounded-2xl text-[15px] font-semibold active:scale-[0.99] transition ${
                  sessionSaved
                    ? 'bg-[var(--color-verified)]/18 border border-[var(--color-verified)]/35 text-[var(--color-verified)]'
                    : 'bg-[var(--color-accent-solid)] text-white'
                }`}
              >
                {sessionSaved
                  ? t.confirmSheet.sessionSavedButton
                  : t.confirmSheet.saveSessionButton}
              </button>
            </div>
          ) : (
            <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
              <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
                {t.confirmSheet.noFrSaveNotice}
              </p>
              <button
                type="button"
                onClick={() => {
                  close();
                  openNewIemWizard({ rigType: state.activeIem.rigType, startingMode: 'ief2025' });
                }}
                className="w-full h-10 rounded-xl bg-[var(--color-accent)]/15 border border-[var(--color-accent)]/35 text-[12px] font-semibold text-[var(--color-accent)] hover:bg-[var(--color-accent)]/25 transition"
              >
                {t.confirmSheet.addIemFrButton}
              </button>
            </div>
          )}

          {/* Live Audition Mode Switcher: Asal | Asas IEF 2025 | Talaan */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-[var(--color-text-muted)]">
              {t.confirmSheet.auditionLabel}
            </span>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
              {auditionOptions.map((opt) => {
                const active = state.auditionMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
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

          {/* Context-Aware A/B Loudness Match Mode (Auto / Off / Manual) */}
          <div className="space-y-2">
            <span className="block text-xs font-medium text-[var(--color-text-muted)]">
              {t.confirmSheet.loudnessMatchLabel}
            </span>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
              {loudnessOptions.map((opt) => {
                const active = state.loudnessMatchMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setLoudnessMatchMode(opt.id)}
                    className={`py-1.5 rounded-lg text-[11px] font-medium transition ${
                      active
                        ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                        : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {state.loudnessMatchMode === 'manual' && (
              <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3 py-2 space-y-1">
                <div className="flex items-center justify-between text-[11px] tabular-nums">
                  <span className="text-[var(--color-text-muted)]">
                    {t.confirmSheet.loudnessManualTrim(state.manualMatchDb)}
                  </span>
                  {state.manualMatchDb !== 0 && (
                    <button
                      type="button"
                      onClick={() => setManualMatchDb(0)}
                      className="text-[11px] font-medium text-[var(--color-accent)]"
                    >
                      0.0 dB
                    </button>
                  )}
                </div>
                <input
                  type="range"
                  aria-label={t.confirmSheet.loudnessMatchLabel}
                  min={MANUAL_MATCH_MIN_DB}
                  max={MANUAL_MATCH_MAX_DB}
                  step={0.5}
                  value={state.manualMatchDb}
                  onChange={(e) => setManualMatchDb(Number(e.target.value))}
                  className="w-full accent-[var(--color-accent)]"
                />
              </div>
            )}
          </div>

          {/* Full Hardware-Aware Personal PEQ Card */}
          <PersonalPEQCard
            headingLevel={2}
            iemId={state.activeIem.id ?? 'active'}
            iemName={state.activeIem.name.trim() || 'IEM'}
            isActiveIem={true}
            layer0Filters={layer0Filters}
            layerA={previewLayerA}
            layerBFilters={effectiveLayerB}
            freqs={dspFreqs}
            sampleRate={state.engineStatus.sampleRate}
            mode={state.consolidationMode}
            onModeChange={setConsolidationMode}
            constraints={state.exportConstraints}
            onConstraintsChange={setExportConstraints}
            preview10Band={state.preview10Band}
            onPreview10BandChange={(enabled) => {
              setAuditionMode('tuned');
              setPreview10Band(enabled);
            }}
          />

          <p className="text-[11px] leading-snug text-[var(--color-text-muted)] text-center px-1">
            {t.confirmSheet.multiTrackSealTip}
          </p>

          <button
            type="button"
            onClick={close}
            className="w-full h-10 rounded-xl bg-[var(--color-surface-2)] text-[13px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
          >
            {t.confirmSheet.doneButton}
          </button>
        </div>
      )}
    </BottomSheet>
  );
}
