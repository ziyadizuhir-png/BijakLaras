import { useMemo, useState } from 'react';
import type { ConfidenceLevel, MySoundProfileStatus, RigType } from '../types/index.ts';
import {
  buildMySoundTargetFilename,
  buildMySoundTargetTxt,
  computeEffectiveFR,
  computeMySound,
  DEFAULT_DF_MODIFIER,
  getTargetReferenceForRig,
  resolveBaseTarget,
} from '../dsp/index.ts';
import { computeTargetChecksum, toIEMSessionSnapshot } from '../db/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { downloadTextFile } from '../utils/fileExport.ts';
import { LogFRCanvas } from '../components/LogFRCanvas.tsx';
import type { FRChartViewMode } from '../components/logFrMath.ts';
import { detectBaselineMismatch, summarizeMySound } from './mysound/summaryMath.ts';

const RIG_OPTIONS: RigType[] = ['BK-5128', 'IEC-711', 'OTHER'];

function confidenceDotClass(level: ConfidenceLevel): string {
  if (level === 'high') return 'bg-[var(--color-verified)]';
  if (level === 'medium') return 'bg-[var(--color-accent)]';
  return 'bg-[var(--color-caution)]/75';
}

function profileStatusPillClass(status: MySoundProfileStatus): string {
  if (status === 'high_confidence') {
    return 'bg-[var(--color-verified)]/15 border-[var(--color-verified)]/30 text-[var(--color-verified)]';
  }
  if (status === 'verified') {
    return 'bg-[var(--color-accent)]/15 border-[var(--color-accent)]/30 text-[var(--color-accent)]';
  }
  return 'bg-[var(--color-caution)]/12 border-[var(--color-caution)]/30 text-[var(--color-caution)]';
}

/**
 * Rig-Isolated Tab 3: My Sound v2 Dashboard.
 * Strictly isolates BK-5128 / IEC-711 / OTHER, excludes Layer B & listeningTrimDb,
 * deduplicates per unique iemId (latest confirmedAt), computes N_eff, flags target checksum
 * mismatches, and launches New IEM AutoEQ toward dampened My Sound or exports the target (.txt).
 */
export function MySoundScreen() {
  const {
    state,
    layer0Filters,
    setActiveMySoundRig,
    setActiveSheet,
    setActiveTab,
    openNewIemWizard,
    showToast,
  } = useAppStore();
  const { locale, t } = useI18n();

  const [viewMode, setViewMode] = useState<FRChartViewMode>('delta');
  const [showRawOverlay, setShowRawOverlay] = useState(false);
  const [showTunedOverlay, setShowTunedOverlay] = useState(false);

  const selectedRig = state.activeMySoundRig;
  const targetRef = useMemo(
    () => getTargetReferenceForRig(state.targetRegistry, selectedRig),
    [state.targetRegistry, selectedRig],
  );
  const targetChecksum = useMemo(
    () =>
      targetRef.isPlaceholder
        ? null
        : computeTargetChecksum(targetRef.curve, targetRef.targetKind),
    [targetRef],
  );

  const rigSessions = useMemo(
    () => state.sessions.filter((s) => s.rigType === selectedRig),
    [state.sessions, selectedRig],
  );

  const mySoundResult = useMemo(() => {
    if (targetRef.isPlaceholder) return null;
    const sr = state.engineStatus.sampleRate;
    const baseTarget = resolveBaseTarget(targetRef, DEFAULT_DF_MODIFIER, sr);
    const snapshots = rigSessions.map(toIEMSessionSnapshot);
    return computeMySound(snapshots, selectedRig, baseTarget, sr);
  }, [targetRef, rigSessions, selectedRig, state.engineStatus.sampleRate]);

  const summary = useMemo(
    () => (mySoundResult ? summarizeMySound(mySoundResult, locale) : null),
    [mySoundResult, locale],
  );

  const mismatch = useMemo(
    () => detectBaselineMismatch(rigSessions, targetChecksum),
    [rigSessions, targetChecksum],
  );

  const confidenceText = (level: ConfidenceLevel): string => {
    if (level === 'high') return t.mySoundScreen.confidenceHigh;
    if (level === 'medium') return t.mySoundScreen.confidenceMedium;
    return t.mySoundScreen.confidenceLow;
  };

  const profileStatusText = (status: MySoundProfileStatus): string => {
    if (status === 'high_confidence') return t.mySoundScreen.statusHighConfidence;
    if (status === 'verified') return t.mySoundScreen.statusVerified;
    return t.mySoundScreen.statusProvisional;
  };

  // Active IEM overlays only permitted when active IEM matches selected rigType
  // Effective FR strictly excludes Layer B (Peak & Dip) and listeningTrimDb!
  const activeIemMatchesRig =
    state.activeIem.rawFR !== null && state.activeIem.rigType === selectedRig;

  const rawOverlaySpl = useMemo(
    () => (activeIemMatchesRig && showRawOverlay ? state.activeIem.rawFR?.spl ?? null : null),
    [activeIemMatchesRig, showRawOverlay, state.activeIem.rawFR],
  );

  const tunedOverlaySpl = useMemo(() => {
    if (!activeIemMatchesRig || !showTunedOverlay || !state.activeIem.rawFR) return null;
    return computeEffectiveFR(
      state.activeIem.rawFR,
      layer0Filters,
      state.layerA,
      state.engineStatus.sampleRate,
    );
  }, [
    activeIemMatchesRig,
    showTunedOverlay,
    state.activeIem.rawFR,
    layer0Filters,
    state.layerA,
    state.engineStatus.sampleRate,
  ]);

  const handleExportMySoundTarget = () => {
    if (!mySoundResult || targetRef.isPlaceholder) return;
    const content = buildMySoundTargetTxt(mySoundResult, {
      targetName: targetRef.name,
      targetChecksum: targetChecksum ?? undefined,
      exportedAt: Date.now(),
    });
    downloadTextFile(buildMySoundTargetFilename(selectedRig), content);
    showToast(t.mySoundScreen.exportTargetToast);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Header + Rig Switcher */}
      <div className="shrink-0 flex items-center justify-between gap-3 px-5 pt-2 pb-3">
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
          {t.mySoundScreen.title}
        </h1>

        <div className="flex items-center gap-0.5 p-0.5 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
          {RIG_OPTIONS.map((rig) => (
            <button
              key={rig}
              type="button"
              aria-pressed={selectedRig === rig}
              onClick={() => setActiveMySoundRig(rig)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition ${
                selectedRig === rig
                  ? 'bg-[var(--color-surface-2)] text-[var(--color-text-primary)] border border-white/[0.12]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {t.rigShort[rig]}
            </button>
          ))}
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-5 space-y-3.5">
        {targetRef.isPlaceholder ? (
          <section className="mt-4 rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-6 text-center space-y-3">
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              {t.mySoundScreen.needsTargetTitle(t.rigs[selectedRig])}
            </h2>
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              {t.mySoundScreen.needsTargetBody}
            </p>
            <button
              type="button"
              onClick={() => setActiveSheet('settings')}
              className="mt-1 h-11 px-5 rounded-xl bg-[var(--color-accent-solid)] text-white text-[13px] font-semibold"
            >
              {t.mySoundScreen.openSettingsButton}
            </button>
          </section>
        ) : !mySoundResult || mySoundResult.iemCount === 0 || !summary ? (
          <section className="mt-4 rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-6 text-center space-y-3">
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              {t.mySoundScreen.emptyTitle}
            </h2>
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              {t.mySoundScreen.emptyBody(t.rigs[selectedRig])}
            </p>
            {(mySoundResult?.excludedLegacyCount ?? 0) > 0 && (
              <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)] text-left">
                {t.mySoundScreen.legacyExcludedBanner(mySoundResult!.excludedLegacyCount!)}
              </div>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('laras')}
              className="mt-1 h-11 px-5 rounded-xl bg-[var(--color-accent-solid)] text-white text-[13px] font-semibold"
            >
              {t.mySoundScreen.goToLarasButton}
            </button>
          </section>
        ) : (
          <>
            {/* Character Summary Card + Honest Status & N_eff Readout */}
            <section className="rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${profileStatusPillClass(
                      mySoundResult.profileStatus,
                    )}`}
                  >
                    {profileStatusText(mySoundResult.profileStatus)}
                  </span>
                  <span className="inline-flex items-center rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-text-muted)] tabular-nums">
                    {t.mySoundScreen.dedupeBadge(mySoundResult.iemCount, rigSessions.length)}
                  </span>
                  <span className="inline-flex items-center rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-text-muted)] tabular-nums">
                    {t.mySoundScreen.nEffBadge(mySoundResult.effectiveSampleSize)}
                  </span>
                </div>
                <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
                  {t.rigs[selectedRig]}
                </span>
              </div>

              <p className="text-[14px] font-medium leading-snug text-[var(--color-text-primary)]">
                {summary.headline}
              </p>

              {summary.caveat && (
                <p className="text-[11px] leading-relaxed text-[var(--color-text-muted)]">
                  {summary.caveat}
                </p>
              )}

              {(mySoundResult.excludedLegacyCount ?? 0) > 0 && (
                <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3 py-2 text-[11px] leading-snug text-[var(--color-text-muted)]">
                  {t.mySoundScreen.legacyExcludedBanner(mySoundResult.excludedLegacyCount!)}
                </div>
              )}

              {mismatch.mismatchCount > 0 && (
                <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)]">
                  {t.mySoundScreen.mismatchBanner(mismatch.mismatchCount, mismatch.totalCount)}
                </div>
              )}
            </section>

            {/* View Toggle + High-DPI Canvas 2D Log-FR Graph */}
            <section className="rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
                  <button
                    type="button"
                    onClick={() => setViewMode('delta')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                      viewMode === 'delta'
                        ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)]'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.mySoundScreen.viewDelta}
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('full')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                      viewMode === 'full'
                        ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)]'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.mySoundScreen.viewFull}
                  </button>
                </div>

                <div className="flex items-center gap-3 text-[10px] text-[var(--color-text-muted)]">
                  <span className="inline-flex items-center gap-1">
                    <span className="h-0.5 w-3 rounded-full bg-[var(--color-accent)]" />
                    {t.mySoundScreen.legendMySound}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="h-0.5 w-3 border-t border-dashed border-[var(--color-text-muted)]" />
                    {t.mySoundScreen.legendBaseTarget}
                  </span>
                </div>
              </div>

              <LogFRCanvas
                result={mySoundResult}
                viewMode={viewMode}
                rawIemSpl={rawOverlaySpl}
                tunedIemSpl={tunedOverlaySpl}
              />

              {/* Optional Overlay Pills (only enabled when active IEM matches selected rig) */}
              {activeIemMatchesRig && (
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowRawOverlay((v) => !v)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
                      showRawOverlay
                        ? 'bg-white/[0.12] border-white/25 text-[var(--color-text-primary)]'
                        : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.mySoundScreen.overlayRawIem}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowTunedOverlay((v) => !v)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
                      showTunedOverlay
                        ? 'bg-[var(--color-verified)]/15 border-[var(--color-verified)]/40 text-[var(--color-verified)]'
                        : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.mySoundScreen.overlayTunedIem}
                  </button>
                </div>
              )}
            </section>

            {/* 2x2 Regional Confidence Cards */}
            <section className="grid grid-cols-2 gap-2.5">
              {summary.regions.map((region) => (
                <div
                  key={region.key}
                  className="rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-[var(--color-text-muted)]">
                      {region.label}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--color-text-muted)]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${confidenceDotClass(region.confidence)}`}
                        aria-hidden="true"
                      />
                      {confidenceText(region.confidence)}
                    </span>
                  </div>
                  <div className="text-[16px] font-semibold tabular-nums text-[var(--color-text-primary)]">
                    {region.meanDeltaDb > 0
                      ? `+${region.meanDeltaDb.toFixed(1)}`
                      : region.meanDeltaDb.toFixed(1)}{' '}
                    dB
                  </div>
                  <div className="text-[11px] capitalize text-[var(--color-text-muted)]">
                    {region.descriptor}
                  </div>
                </div>
              ))}
            </section>

            {/* Actions: AutoEQ New IEM toward My Sound + Optional Export Target (.txt) */}
            <section className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  openNewIemWizard({ rigType: selectedRig, startingMode: 'mySound' })
                }
                className="w-full h-12 rounded-2xl bg-[var(--color-accent-solid)] text-white text-[14px] font-semibold active:scale-[0.99] transition"
              >
                {t.mySoundScreen.autoEqNewIemButton}
              </button>

              <button
                type="button"
                onClick={handleExportMySoundTarget}
                className="w-full h-10 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-white/[0.04] transition"
              >
                {t.mySoundScreen.exportTargetButton}
              </button>

              <p className="text-[11px] leading-snug text-[var(--color-text-muted)] text-center pt-1">
                {t.confirmSheet.multiTrackSealTip}
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
