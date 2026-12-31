import { useMemo, useState } from 'react';
import type { ConfidenceLevel, MySoundProfileStatus, RigType } from '../types/index.ts';
import {
  buildMySoundTargetFilename,
  buildMySoundTargetTxt,
  computeEffectiveFR,
  personalTargets,
  DEFAULT_DF_MODIFIER,
  getTargetReferenceForRig,
  resolveBaseTarget,
} from '../dsp/index.ts';
import { computeTargetChecksum, toIEMSessionSnapshot } from '../db/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { downloadTextFile, exportMessage } from '../utils/fileExport.ts';
import { LogFRCanvas } from '../components/LogFRCanvas.tsx';
import type { FRChartViewMode } from '../components/logFrMath.ts';
import { SoundprintAppIcon, SoundprintAura } from '../components/SoundprintMark.tsx';
import { detectBaselineMismatch, summarizeMySound } from './mysound/summaryMath.ts';

const RIG_OPTIONS: RigType[] = ['BK-5128', 'IEC-711', 'OTHER'];

function confidenceDotClass(level: ConfidenceLevel): string {
  if (level === 'high') return 'bg-[var(--color-verified)]';
  if (level === 'medium') return 'bg-[var(--color-paper)]/70';
  return 'bg-[var(--color-caution)]';
}

function profileStatusPillClass(status: MySoundProfileStatus): string {
  if (status === 'high_confidence') {
    return 'bg-[var(--color-verified)]/14 border-[var(--color-verified)]/30 text-[var(--color-verified)]';
  }
  if (status === 'verified') {
    return 'bg-[var(--color-paper)]/10 border-[var(--color-border-strong)] text-[var(--color-paper)]';
  }
  return 'bg-[var(--color-caution)]/12 border-[var(--color-caution)]/30 text-[var(--color-caution)]';
}

/**
 * Rig-Isolated Tab 3: My Sound v2 Dashboard (Soundprint Quiet Precision).
 * Isolates rigs, includes only recurring peak cuts in preference, excludes listeningTrimDb,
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

  const [selectedCurve, setCurve] = useState<"smooth" | "raw" | "realized">("smooth");
  const targets = useMemo(() => {
    if (targetRef.isPlaceholder) return null;
    const sr = state.engineStatus.sampleRate;
    const baseTarget = resolveBaseTarget(targetRef, DEFAULT_DF_MODIFIER, sr);
    const snapshots = rigSessions.map(toIEMSessionSnapshot);
    return personalTargets(snapshots, selectedRig, baseTarget, sr, [], targetChecksum);
  }, [targetRef, targetChecksum, rigSessions, selectedRig, state.engineStatus.sampleRate]);

  const hasPreference = (targets?.smooth.iemCount ?? 0) > 0;
  const curve = hasPreference ? selectedCurve : 'realized';
  const graphResult = targets?.[curve] ?? null;
  // Realized includes historical fits that cannot establish a tonal preference.
  const mySoundResult = curve === 'realized' ? targets?.smooth : graphResult;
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

  const handleExportMySoundTarget = async () => {
    if (!targets || !hasPreference || targetRef.isPlaceholder) return;
    const content = buildMySoundTargetTxt(targets.smooth, {
      targetName: targetRef.name,
      targetChecksum: targetChecksum ?? undefined,
      exportedAt: Date.now(),
    });
    const status = await downloadTextFile(buildMySoundTargetFilename(selectedRig), '# My Sound · Smooth\n' + content);
    showToast(exportMessage(status, locale));
  };

  const auraDeltas = useMemo(() => {
    if (!summary) return { bass: 0, vocal: 0, treble: 0 };
    const findRegion = (key: string) =>
      summary.regions.find((r) => r.key === key)?.meanDeltaDb ?? 0;
    return {
      bass: findRegion('bass'),
      vocal: findRegion('upperMid') || findRegion('mid'),
      treble: findRegion('treble') || findRegion('air'),
    };
  }, [summary]);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Header + Status Pill */}
      <div className="shrink-0 flex items-end justify-between gap-3 px-4 pt-1 pb-2.5">
        <div>
          <div className="bl-mono-label">SOUNDPRINT · V3</div>
          <h1 className="text-[24px] font-semibold tracking-[-0.03em] leading-tight text-[var(--color-text-primary)] mt-0.5">
            {t.mySoundScreen.title}
          </h1>
        </div>

        {mySoundResult && mySoundResult.iemCount > 0 && (
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] font-medium tracking-[0.04em] ${profileStatusPillClass(
              mySoundResult.profileStatus,
            )}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                mySoundResult.profileStatus === 'high_confidence'
                  ? 'bg-[var(--color-verified)]'
                  : mySoundResult.profileStatus === 'verified'
                    ? 'bg-[var(--color-paper)]'
                    : 'bg-[var(--color-caution)]'
              }`}
              aria-hidden="true"
            />
            {profileStatusText(mySoundResult.profileStatus)}
          </span>
        )}
      </div>

      {/* Full-Width Rig Segmented Control (B&K 5128 | IEC-711 | Lain) */}
      <div className="shrink-0 px-4 pb-3">
        <div className="grid grid-cols-3 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
          {RIG_OPTIONS.map((rig) => (
            <button
              key={rig}
              type="button"
              aria-pressed={selectedRig === rig}
              onClick={() => setActiveMySoundRig(rig)}
              className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
                selectedRig === rig
                  ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                  : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
              }`}
            >
              {t.rigShort[rig]}
            </button>
          ))}
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-5 space-y-3">
        {targets && targets.realized.iemCount > targets.smooth.iemCount && (
          <p className="text-xs leading-relaxed text-[var(--color-caution)]">
            {t.mySoundScreen.seedExcluded(targets.realized.iemCount - targets.smooth.iemCount)}
          </p>
        )}
        {targetRef.isPlaceholder ? (
          <section className="rounded-[24px] bg-[var(--color-surface-1)] bl-dot-matrix border border-[var(--color-border-hairline)] px-5 py-8 text-center flex flex-col items-center gap-3">
            <SoundprintAppIcon size={64} />
            <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
              {t.mySoundScreen.needsTargetTitle(t.rigs[selectedRig])}
            </h2>
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)] max-w-[290px]">
              {t.mySoundScreen.needsTargetBody}
            </p>
            <button
              type="button"
              onClick={() => setActiveSheet('settings')}
              className="mt-1 min-h-[46px] px-6 rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14px] font-semibold active:scale-[0.98] transition"
            >
              {t.mySoundScreen.openSettingsButton}
            </button>
          </section>
        ) : !graphResult || graphResult.iemCount === 0 || !mySoundResult || !summary ? (
          <section className="rounded-[24px] bg-[var(--color-surface-1)] bl-dot-matrix border border-[var(--color-border-hairline)] px-5 py-8 text-center flex flex-col items-center gap-3">
            <SoundprintAppIcon size={64} />
            <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
              {t.mySoundScreen.emptyTitle}
            </h2>
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)] max-w-[290px]">
              {t.mySoundScreen.emptyBody(t.rigs[selectedRig])}
            </p>
            {(mySoundResult?.excludedLegacyCount ?? 0) > 0 && (
              <div className="w-full rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[11.5px] leading-snug text-[var(--color-caution)] text-left">
                {t.mySoundScreen.legacyExcludedBanner(mySoundResult!.excludedLegacyCount!)}
              </div>
            )}
            <button
              type="button"
              onClick={() => setActiveTab('laras')}
              className="mt-1 min-h-[46px] px-6 rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14px] font-semibold active:scale-[0.98] transition"
            >
              {t.mySoundScreen.goToLarasButton}
            </button>
          </section>
        ) : (
          <>
            {hasPreference && <>
            {/* Soundprint Dot-Matrix Aura Hero Card */}
            <section className="rounded-[24px] bg-[var(--color-surface-1)] bl-dot-matrix border border-[var(--color-border-hairline)] p-4 text-center space-y-2.5">
              <SoundprintAura
                bassDb={auraDeltas.bass}
                vocalDb={auraDeltas.vocal}
                trebleDb={auraDeltas.treble}
              />

              <p className="text-[16px] font-semibold tracking-[-0.02em] leading-snug text-[var(--color-text-primary)]">
                {summary.headline}
              </p>

              <div className="flex items-center justify-center gap-1.5 flex-wrap">
                <span className="rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--color-text-muted)] tabular-nums">
                  {t.mySoundScreen.dedupeBadge(mySoundResult.iemCount, rigSessions.length)}
                </span>
                <span className="rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--color-text-muted)] tabular-nums">
                  {t.mySoundScreen.nEffBadge(mySoundResult.effectiveSampleSize)}
                </span>
                <span className="rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--color-text-muted)]">
                  {t.rigShort[selectedRig]}
                </span>
              </div>

              {summary.caveat && (
                <p className="text-[11.5px] leading-relaxed text-[var(--color-text-muted)]">
                  {summary.caveat}
                </p>
              )}

              {(mySoundResult.excludedLegacyCount ?? 0) > 0 && (
                <div className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3 py-2 text-[11px] leading-snug text-[var(--color-text-muted)] text-left">
                  {t.mySoundScreen.legacyExcludedBanner(mySoundResult.excludedLegacyCount!)}
                </div>
              )}

              {mismatch.mismatchCount > 0 && (
                <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)] text-left">
                  {t.mySoundScreen.mismatchBanner(mismatch.mismatchCount, mismatch.totalCount)}
                </div>
              )}
            </section>

            {/* 2x2 Regional Confidence Stat Tiles */}
            <section className="grid grid-cols-2 gap-2">
              {summary.regions.map((region) => (
                <div
                  key={region.key}
                  className="rounded-[18px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="bl-mono-label">{region.label}</span>
                    <span className="inline-flex items-center gap-1 font-mono text-[9.5px] text-[var(--color-text-muted)]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${confidenceDotClass(region.confidence)}`}
                        aria-hidden="true"
                      />
                      {confidenceText(region.confidence)}
                    </span>
                  </div>
                  <div className="font-mono text-[18px] font-semibold tracking-[-0.02em] tabular-nums text-[var(--color-paper)]">
                    {region.meanDeltaDb > 0
                      ? `+${region.meanDeltaDb.toFixed(1)}`
                      : region.meanDeltaDb.toFixed(1)}{' '}
                    <span className="text-[11px] font-normal text-[var(--color-text-muted)]">dB</span>
                  </div>
                  <div className="text-[11.5px] capitalize text-[var(--color-text-muted)]">
                    {region.descriptor}
                  </div>
                </div>
              ))}
            </section>

            </>}

            {/* Interactive High-DPI Log-FR Graph Card */}
            <section className="rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="bl-mono-label">{t.mySoundScreen.legendMySound}</span>
                {activeIemMatchesRig && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowRawOverlay((v) => !v)}
                      className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium border transition ${
                        showRawOverlay
                          ? 'bg-[var(--color-caution)]/15 border-[var(--color-caution)]/35 text-[var(--color-caution)]'
                          : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                      }`}
                    >
                      + {t.mySoundScreen.overlayRawIem}
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowTunedOverlay((v) => !v)}
                      className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium border transition ${
                        showTunedOverlay
                          ? 'bg-[var(--color-signal)]/15 border-[var(--color-signal)]/35 text-[var(--color-signal)]'
                          : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                      }`}
                    >
                      + {t.mySoundScreen.overlayTunedIem}
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-0.5 p-[3px] rounded-[14px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
                <button
                  type="button"
                  onClick={() => setViewMode('delta')}
                  className={`min-h-[34px] rounded-[10px] text-[11.5px] transition ${
                    viewMode === 'delta'
                      ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                      : 'text-[var(--color-text-muted)] font-medium'
                  }`}
                >
                  {t.mySoundScreen.viewDelta}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('full')}
                  className={`min-h-[34px] rounded-[10px] text-[11.5px] transition ${
                    viewMode === 'full'
                      ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                      : 'text-[var(--color-text-muted)] font-medium'
                  }`}
                >
                  {t.mySoundScreen.viewFull}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1 rounded-2xl p-1 bg-[var(--color-canvas)]">
                {(['smooth','raw','realized'] as const).map(key => (
                  <button key={key} type="button" aria-pressed={curve===key}
                    disabled={!hasPreference && key !== 'realized'}
                    onClick={()=>setCurve(key)}
                    className="min-h-11 text-xs rounded-xl disabled:opacity-40 aria-pressed:bg-[var(--color-paper)] aria-pressed:text-[var(--color-canvas)]">
                    {{smooth:'Smooth',raw:'Raw',realized:'Realized'}[key]}
                  </button>
                ))}
              </div>
              <LogFRCanvas
                result={graphResult}
                viewMode={viewMode}
                rawIemSpl={rawOverlaySpl}
                tunedIemSpl={tunedOverlaySpl}
              />

              <div className="flex items-center justify-between gap-2 pt-0.5 font-mono text-[9.5px] tracking-[0.06em] uppercase text-[var(--color-text-muted)]">
                <span className="truncate">
                  ━ {t.mySoundScreen.legendMySound} &nbsp; ┄ {t.mySoundScreen.legendBaseTarget}
                </span>
                <span className="shrink-0 text-[var(--color-verified)]">± σ · {curve === 'realized' ? 'IEM' : 'Tonal'}</span>
              </div>
            </section>

            <p className="text-xs text-[var(--color-text-muted)]">
              {curve === 'realized'
                ? (locale === 'ms' ? 'Jalur menunjukkan variasi respons IEM sebelum Peak & Dip.' : 'The band shows IEM response spread before Peak & Dip.')
                : (locale === 'ms' ? 'Jalur dan keyakinan tonal dikira sebelum potongan peak berulang.' : 'Spread and tonal confidence are calculated before recurring peak cuts.')}
              {hasPreference && ' '}{hasPreference && (locale === 'ms' ? 'Eksport menggunakan Smooth. AutoEQ menimbang tona dan peak secara berasingan.' : 'Export uses Smooth. AutoEQ weights tone and peaks separately.')}
            </p>
            {!!targets?.patterns.length && <details className="rounded-2xl bg-[var(--color-surface-1)] px-4 text-sm">
              <summary className="py-3 cursor-pointer">Personal Resonance · {targets.patterns.length}</summary>
              {targets.patterns.map(p => <div key={p.kind+p.low} className="py-2">
                <div className="flex flex-wrap justify-between gap-x-2">
                  <span className="capitalize">{p.kind} · {Math.round(p.low)}–{Math.round(p.high)} Hz</span>
                  <span>{p.count} IEM</span>
                </div>
                {p.applied && <div className="mt-1 text-xs text-[var(--color-text-muted)]">
                  <span className={p.verifiedCount >= 2 ? 'text-[var(--color-verified)]' : 'text-[var(--color-caution)]'}>
                    {p.verifiedCount >= 2
                      ? (locale === 'ms' ? 'Disahkan' : 'Verified')
                      : (locale === 'ms' ? 'Sementara' : 'Provisional')}
                  </span>
                  {' · '}Re-Seat {p.verifiedCount}/{p.eligible} IEM
                  <div>{p.autoEqWeight > 0
                    ? (locale === 'ms' ? 'Termasuk dalam Smooth dan AutoEQ' : 'Included in Smooth and AutoEQ')
                    : (locale === 'ms' ? 'Smooth sahaja · AutoEQ dimatikan untuk peak ini' : 'Smooth only · AutoEQ off for this peak')}</div>
                </div>}
              </div>)}
              <p className="py-3 text-xs text-[var(--color-text-muted)]">{locale === 'ms'
                ? 'Untuk peak 6 kHz ke atas, pasang semula dan sahkan peak pada dua IEM berbeza sebelum AutoEQ menggunakannya. Dip kekal pada IEM asal.'
                : 'At 6 kHz and above, re-seat and verify the peak on two different IEMs before AutoEQ uses it. Dips stay on the original IEM.'}</p>
            </details>}
            {/* Actions: AutoEQ New IEM toward My Sound + Optional Export Target (.txt) */}
            {hasPreference && <section className="space-y-2 pt-0.5">
              <button
                type="button"
                onClick={() =>
                  openNewIemWizard({ rigType: selectedRig, startingMode: 'mySound' })
                }
                className="w-full min-h-[50px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14.5px] font-semibold active:scale-[0.98] transition"
              >
                {t.mySoundScreen.autoEqNewIemButton}
              </button>

              <button
                type="button"
                onClick={handleExportMySoundTarget}
                className="w-full min-h-[44px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] active:scale-[0.98] transition"
              >
                {t.mySoundScreen.exportTargetButton} · Smooth
              </button>

              <p className="text-[11px] leading-snug text-[var(--color-text-muted)] text-center pt-1">
                {t.confirmSheet.multiTrackSealTip}
              </p>
            </section>}
          </>
        )}
      </div>
    </div>
  );
}
