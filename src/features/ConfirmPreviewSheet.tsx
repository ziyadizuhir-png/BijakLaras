import { GainReport } from './GainReport.tsx';
import { ActiveAudit } from './ActiveAudit.tsx';
import { RenderReport } from './RenderReport.tsx';
import { FitReport } from './FitReport.tsx';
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
 *   - Opens directly to Compare switcher (Asal / Asas IEF 2025 / Talaan),
 *     A/B Loudness Match selector (Auto / Off / Manual), Save Session CTA,
 *     optional Blind Ear-Check portal, and Hardware-Aware PersonalPEQCard.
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
    jointControl,
    saveAsNeutralChoice,
    setSaveAsNeutralChoice,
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
  const [sessionSaved, setSessionSaved] = useState<boolean>(false);

  useEffect(() => {
    setShowBlindTest(false);
    if (open) {
      setEvaluation(null);
      setAbxEvaluation(null);
      setSaveAsNeutralChoice(false);
      setSessionSaved(false);
    }
  }, [open, setSaveAsNeutralChoice]);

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
      eyebrow={showBlindTest ? 'PILIHAN · TIADA PENALTI' : 'HASIL & PENGESAHAN'}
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
          {/* Unified Audition Mode + Context-Aware Loudness Match Card */}
          <section className="rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-3.5">
            <div className="space-y-1.5">
              <span className="block bl-mono-label">{t.confirmSheet.auditionLabel}</span>
              <div className="grid grid-cols-3 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
                {auditionOptions.map((opt) => {
                  const active = state.auditionMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      disabled={opt.disabled}
                      onClick={() => setAuditionMode(opt.id)}
                      className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
                        active
                          ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                          : opt.disabled
                            ? 'text-[var(--color-text-dim)] cursor-not-allowed'
                            : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5 pt-3 border-t border-[var(--color-border-hairline)]">
              <div className="flex items-center justify-between gap-2">
                <span className="bl-mono-label">{t.confirmSheet.loudnessMatchLabel}</span>
                <span className="font-mono text-[10.5px] text-[var(--color-paper)] tabular-nums">
                  {state.loudnessMatchMode === 'auto'
                    ? 'K-WEIGHT'
                    : state.loudnessMatchMode === 'off'
                      ? '0.0 DB'
                      : `${state.manualMatchDb > 0 ? '+' : ''}${state.manualMatchDb.toFixed(1)} DB`}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
                {loudnessOptions.map((opt) => {
                  const active = state.loudnessMatchMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setLoudnessMatchMode(opt.id)}
                      className={`min-h-[36px] rounded-[11px] text-[11.5px] transition ${
                        active
                          ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                          : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {state.loudnessMatchMode === 'manual' && (
                <div className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 space-y-1 mt-1.5">
                  <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                    <span className="text-[var(--color-text-muted)]">
                      {t.confirmSheet.loudnessManualTrim(state.manualMatchDb)}
                    </span>
                    {state.manualMatchDb !== 0 && (
                      <button
                        type="button"
                        onClick={() => setManualMatchDb(0)}
                        className="font-semibold text-[var(--color-paper)] underline underline-offset-2"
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
                    className="bl-range"
                  />
                </div>
              )}
            </div>
          </section>

          {/* Optional ABX / Blind Pick Result Banners */}
          {abxEvaluation && (
            <div
              className={`rounded-2xl border px-3.5 py-2.5 text-[12px] font-medium ${
                abxEvaluation.statisticallyAudible
                  ? 'bg-[var(--color-verified)]/12 border-[var(--color-verified)]/30 text-[var(--color-verified)]'
                  : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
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

          {evaluation?.outcome === 'tuned_preferred' && (
            <div className="rounded-2xl bg-[var(--color-verified)]/12 border border-[var(--color-verified)]/30 px-3.5 py-2.5 flex items-center gap-2.5 text-[12px] font-medium text-[var(--color-verified)]">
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
            <div className="rounded-[20px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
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
                  className={`py-2 px-2 rounded-xl text-[11px] font-semibold border transition ${
                    saveAsNeutralChoice
                      ? 'bg-[var(--color-paper)] border-[var(--color-paper)] text-[var(--color-canvas)]'
                      : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                  }`}
                >
                  {isMySoundStart
                    ? t.blindAB.keepMySoundBaseButton
                    : t.blindAB.saveNeutralButton}
                </button>
                <button
                  type="button"
                  onClick={() => setSaveAsNeutralChoice(false)}
                  className={`py-2 px-2 rounded-xl text-[11px] font-semibold border transition ${
                    !saveAsNeutralChoice
                      ? 'bg-[var(--color-paper)] border-[var(--color-paper)] text-[var(--color-canvas)]'
                      : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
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
            <div className="rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 text-[12px] text-[var(--color-text-muted)]">
              {t.blindAB.outcomeInconclusive(
                Math.max(evaluation.tunedWins, evaluation.baselineWins),
                evaluation.totalTrials || BLIND_AB_TRIAL_COUNT,
                evaluation.pValue,
              )}
            </div>
          )}

          {/* Primary Save Session CTA (Zero Blind-Test Gate!) */}
          {hasLoadedFR ? (
            <button
              type="button"
              disabled={sessionSaved}
              onClick={() => void handleSave(saveAsNeutralChoice)}
              className={`w-full min-h-[50px] rounded-full text-[15px] font-semibold active:scale-[0.98] transition ${
                sessionSaved
                  ? 'bg-[var(--color-verified)]/16 border border-[var(--color-verified)]/35 text-[var(--color-verified)]'
                  : 'bg-[var(--color-paper)] text-[var(--color-canvas)]'
              }`}
            >
              {sessionSaved
                ? t.confirmSheet.sessionSavedButton
                : t.confirmSheet.saveSessionButton}
            </button>
          ) : (
            <div className="rounded-[20px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-2.5">
              <p className="text-[12px] leading-relaxed text-[var(--color-text-muted)]">
                {t.confirmSheet.noFrSaveNotice}
              </p>
              <button
                type="button"
                onClick={() => {
                  close();
                  openNewIemWizard({ rigType: state.activeIem.rigType, startingMode: 'ief2025' });
                }}
                className="w-full min-h-[44px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[13px] font-semibold active:scale-[0.98] transition"
              >
                {t.confirmSheet.addIemFrButton}
              </button>
            </div>
          )}

          {/* Optional Blind Pick / ABX Portal Row */}
          {!evaluation && !abxEvaluation && (
            <button
              type="button"
              disabled={sessionSaved}
              onClick={() => {
                setSaveAsNeutralChoice(false);
                setConsolidationMode('full');
                setPreview10Band(true);
                setShowBlindTest(true);
              }}
              className="w-full rounded-[22px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-4 py-3.5 flex items-center gap-3 text-left hover:border-[var(--color-border-strong)] active:scale-[0.99] transition disabled:opacity-40"
            >
              <span className="h-9 w-9 rounded-[11px] bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] flex items-center justify-center shrink-0 text-[var(--color-paper)]">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <path
                    d="M4 8H19L15.5 4.5M20 16H5L8.5 19.5"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className="flex-1 min-w-0">
                <span className="flex items-center gap-2 flex-wrap">
                  <span className="text-[13.5px] font-semibold leading-snug text-[var(--color-text-primary)]">
                    {t.blindAB.optionalCardTitle}
                  </span>
                  <span className="shrink-0 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2 py-0.5 font-mono text-[9.5px] text-[var(--color-text-muted)]">
                    {t.blindAB.optionalBadge}
                  </span>
                </span>
                <span className="block text-[11.5px] leading-snug text-[var(--color-text-muted)] mt-0.5">
                  {t.blindAB.optionalCardDesc}
                </span>
              </span>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="text-[var(--color-text-muted)] shrink-0">
                <path d="M9 6L15 12L9 18" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}

          <FitReport />
          <RenderReport />
          {open && <ActiveAudit />}
          {open && <GainReport />}
          {/* Full Hardware-Aware Personal PEQ Card */}
          <PersonalPEQCard
            headingLevel={2}
            iemId={state.activeIem.id ?? 'active'}
            iemName={state.activeIem.name.trim() || 'IEM'}
            jointControl={jointControl}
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
            className="w-full min-h-[44px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] transition"
          >
            {t.confirmSheet.doneButton}
          </button>
        </div>
      )}
    </BottomSheet>
  );
}
