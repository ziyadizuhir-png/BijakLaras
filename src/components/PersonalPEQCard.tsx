import { DigitalCheck } from '../diagnostics/DigitalCheck.tsx';
import { BandCount } from '../diagnostics/BandCount.tsx';
import { Measurement } from '../diagnostics/Measurement.tsx';
import { selectPreview } from '../audio/previewSelection.ts';
import { auditExport, fixedShelfError } from '../dsp/exportAudit.ts';
import { auditConsolidatedPEQ } from '../dsp/peqAudit.ts';
import { useMemo, useState } from 'react';
import type {
  ConfirmedPEQSnapshot,
  ConsolidationMode,
  ConsolidationResult,
  ExportHardwareConstraints,
  ExportPresetId,
  LayerAState,
  LayerBFilter,
  PEQFilter,
} from '../types/index.ts';
import {
  buildConsolidationSignature,
  buildPeqFilename,
  buildPowerampFilename,
  buildWaveletFilename,
  classifyRmseQuality,
  type JointSource,
  consolidatePEQ,
  DEFAULT_SAMPLE_RATE,
  EXPORT_HARDWARE_PRESETS,
  formatAutoEqPEQ,
  formatPowerampEQJson,
  formatWaveletGraphicEQ,
  isLayerAFlat,
  MAX_PEQ_BANDS,
  sanitizeExportConstraints,
  type RmseQualityTier,
} from '../dsp/index.ts';
import { copyTextToClipboard, downloadTextFile, exportMessage } from '../utils/fileExport.ts';
import { useI18n } from '../i18n/index.tsx';

export interface PersonalPEQCardProps {
  iemId: string;
  iemName: string;
  isActiveIem: boolean;
  layer0Filters: readonly PEQFilter[];
  layerA: LayerAState;
  layerBFilters: readonly LayerBFilter[];
  freqs: Float64Array;
  sampleRate?: number;
  mode: ConsolidationMode;
  onModeChange: (mode: ConsolidationMode) => void;
  constraints?: ExportHardwareConstraints;
  onConstraintsChange?: (constraints: ExportHardwareConstraints) => void;
  jointControl?: { source?: JointSource; select: (enabled: boolean) => void };
  preview10Band?: boolean;
  onPreview10BandChange?: (enabled: boolean) => void;
  compact?: boolean;
  sourceLabel?: string;
  /** Immutable PEQ snapshot captured at session confirmation time. */
  frozenSnapshot?: ConfirmedPEQSnapshot;
  /** Heading level for card title so modal heading hierarchy never skips a level. */
  headingLevel?: 2 | 3;
}

function rmseBadgeClass(tier: RmseQualityTier): string {
  if (tier === 'accurate') {
    return 'bg-[var(--color-verified)]/14 text-[var(--color-verified)] border-[var(--color-verified)]/30';
  }
  if (tier === 'good') {
    return 'bg-[var(--color-paper)]/10 text-[var(--color-paper)] border-[var(--color-border-strong)]';
  }
  if (tier === 'fair') {
    return 'bg-[var(--color-surface-2)] text-[var(--color-text-primary)] border-[var(--color-border-hairline)]';
  }
  return 'bg-[var(--color-caution)]/15 text-[var(--color-caution)] border-[var(--color-caution)]/35';
}

/**
 * Quiet Precision Hardware-Aware Personal PEQ Card:
 *  - Export-only hardware profile selector: Standard 10-Band | TWS 5-Band PK | Custom
 *  - Conditional `Penuh` | `Laras` | `Peak/Dip` switcher (rendered ONLY when active Layer B exists)
 *  - Live `Enjin Penuh` vs Hardware-Synced PEQ Preview toggle when viewing the active IEM
 *  - Honest RMSE quality badge + Wavelet interpolation estimate
 *  - 1-tap Salin PEQ, Muat Turun AutoEq .txt, and Eksport Wavelet 127-band GraphicEQ .txt
 */
export function PersonalPEQCard({
  iemName,
  isActiveIem,
  layer0Filters,
  layerA,
  layerBFilters,
  freqs,
  sampleRate = DEFAULT_SAMPLE_RATE,
  mode,
  onModeChange,
  constraints,
  onConstraintsChange,
  jointControl,
  preview10Band = false,
  onPreview10BandChange,
  compact = false,
  sourceLabel,
  frozenSnapshot,
  headingLevel = 3,
}: PersonalPEQCardProps) {
  const { t, locale } = useI18n();
  const [copied, setCopied] = useState(false);
  const HeadingTag = headingLevel === 2 ? 'h2' : 'h3';

  const [localConstraints, setLocalConstraints] = useState<ExportHardwareConstraints>(
    EXPORT_HARDWARE_PRESETS.standard10,
  );
  const hardwareConstraints = constraints ?? localConstraints;
  const presetId = hardwareConstraints.presetId;

  const updateConstraints = (next: ExportHardwareConstraints) => {
    if (onConstraintsChange) {
      onConstraintsChange(next);
    } else {
      setLocalConstraints(next);
    }
  };

  const handleSelectPreset = (nextPreset: ExportPresetId) => {
    if (nextPreset === 'standard10') {
      updateConstraints(EXPORT_HARDWARE_PRESETS.standard10);
    } else if (nextPreset === 'protocolMicro8') {
      updateConstraints(EXPORT_HARDWARE_PRESETS.protocolMicro8);
    } else if (nextPreset === 'tws5pk') {
      updateConstraints(EXPORT_HARDWARE_PRESETS.tws5pk);
    } else {
      updateConstraints({
        ...hardwareConstraints,
        presetId: 'custom',
      });
    }
  };

  const updateCustomField = (patch: Partial<ExportHardwareConstraints>) => {
    const rawMinGain = patch.minGain ?? hardwareConstraints.minGain;
    const rawMaxGain = patch.maxGain ?? hardwareConstraints.maxGain;
    const nextMinGain = Math.min(rawMinGain, rawMaxGain);
    const nextMaxGain = Math.max(rawMinGain, rawMaxGain);

    const rawMinQ = patch.minQ ?? hardwareConstraints.minQ;
    const rawMaxQ = patch.maxQ ?? hardwareConstraints.maxQ;
    const nextMinQ = Math.min(rawMinQ, Math.max(0.1, rawMaxQ - 0.1));
    const nextMaxQ = Math.max(nextMinQ + 0.1, rawMaxQ);

    updateConstraints(
      sanitizeExportConstraints({
        ...hardwareConstraints,
        ...patch,
        presetId: 'custom',
        minGain: nextMinGain,
        maxGain: nextMaxGain,
        minQ: nextMinQ,
        maxQ: nextMaxQ,
      }),
    );
  };

  const activeLayerB = useMemo(
    () => layerBFilters.filter((f) => f.enabled && Math.abs(f.gain) > 1e-9),
    [layerBFilters],
  );
  const hasLayerB = activeLayerB.length > 0;
  const effectiveMode: ConsolidationMode = selectPreview(layerA,activeLayerB,mode,false).mode;

  const layerBKindById = useMemo(() => {
    const map = new Map<string, 'peak' | 'dip'>();
    for (const f of layerBFilters) {
      map.set(f.id, f.kind);
    }
    return map;
  }, [layerBFilters]);

  const usingFrozenSnapshot =
    presetId === 'standard10' && hardwareConstraints.allowShelves &&
    frozenSnapshot !== undefined &&
    frozenSnapshot.mode === effectiveMode;

  const result = useMemo<ConsolidationResult>(() => {
    if (usingFrozenSnapshot && frozenSnapshot) {
      const reservedLayerBCount =
        effectiveMode === 'tasteOnly' ? 0 : Math.min(activeLayerB.length, MAX_PEQ_BANDS);
      const tonalBudget =
        effectiveMode === 'sweepOnly'
          ? 0
          : Math.max(0, MAX_PEQ_BANDS - reservedLayerBCount);
      return {
        mode: frozenSnapshot.mode,
        filters: frozenSnapshot.filters,
        preampDb: frozenSnapshot.preampDb,
        bandCount: frozenSnapshot.bandCount,
        maxBands: MAX_PEQ_BANDS,
        reservedLayerBCount,
        tonalBudget,
        tonalSlotsExhausted: effectiveMode === 'full' && reservedLayerBCount >= MAX_PEQ_BANDS,
        dialedOnTunedCurve:
          effectiveMode === 'sweepOnly' &&
          (layer0Filters.some((f) => f.enabled && Math.abs(f.gain) > 1e-9) ||
            !isLayerAFlat(layerA)),
        headroomWarning: frozenSnapshot.headroomWarning,
        rmseDb: frozenSnapshot.rmseDb,
        maxErrorDb: frozenSnapshot.maxErrorDb,
      };
    }

    return consolidatePEQ({
      joint: jointControl?.source,
      layer0Filters,
      layerA,
      layerBFilters,
      freqs,
      mode: effectiveMode,
      sampleRate: frozenSnapshot?.sampleRate ?? sampleRate,
      constraints: hardwareConstraints,
    });
  }, [
    jointControl,
    usingFrozenSnapshot,
    frozenSnapshot,
    activeLayerB.length,
    layer0Filters,
    layerA,
    layerBFilters,
    freqs,
    effectiveMode,
    sampleRate,
    hardwareConstraints,
  ]);

  const fitRate = frozenSnapshot?.sampleRate ?? sampleRate;
  const bandInput = {joint:jointControl?.source,layer0Filters,layerA,layerBFilters,
    freqs,mode:effectiveMode,sampleRate:fitRate,constraints:hardwareConstraints};
  const jointSource = jointControl?.source;
  const audit = useMemo(() => auditConsolidatedPEQ({joint:jointSource,layer0Filters,layerA,layerBFilters,
    mode:effectiveMode,sampleRate:fitRate},result),
    [jointSource,layer0Filters,layerA,layerBFilters,effectiveMode,fitRate,result]);
  const graphLegend = audit.reference === 'joint'
    ? (locale === 'en' ? 'Green shows PEQ. The dashed line shows the Joint Fit target.'
      : 'Hijau ialah PEQ. Garis putus-putus ialah sasaran Joint Fit.')
    : t.peqCard.graphLegend;
  const peqText = useMemo(() => formatAutoEqPEQ(result), [result]);
  const rmseTier = classifyRmseQuality(result.rmseDb);
  const rmseLabel =
    rmseTier === 'accurate'
      ? t.peqCard.rmseAccurate
      : rmseTier === 'good'
        ? t.peqCard.rmseGood
        : rmseTier === 'fair'
          ? t.peqCard.rmseFair
          : t.peqCard.rmseLimited;

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(peqText);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const [downloadStatus, setDownloadStatus] = useState('');
  const saveExport = async (filename: string, content: string) => {
    setDownloadStatus('');
    setDownloadStatus(exportMessage(await downloadTextFile(filename, content), locale));
  };

  const handleDownloadPeq = () => {
    const filename = buildPeqFilename(iemName || 'iem', effectiveMode);
    void saveExport(filename, peqText);
  };

  const waveletText = useMemo(() => formatWaveletGraphicEQ(audit.freqs, audit.actual), [audit]);
  const exported = useMemo(() => auditExport(result, audit,
    waveletText, fitRate), [result, audit, waveletText, fitRate]);
  const shelfError = useMemo(()=>fixedShelfError(result.filters,audit.freqs,fitRate),
    [result,audit,fitRate]);
  const jointFit = result.allocationStrategy === 'joint' ||
    (usingFrozenSnapshot && frozenSnapshot?.solverVersion.endsWith('-joint'));
  const range = Math.ceil(Math.max(1, ...audit.actual.map(Math.abs), ...audit.expected.map(Math.abs)));
  const points = (db: Float64Array) => Array.from(db, (v,i) =>
    (300 * Math.log(audit.freqs[i]! / 20) / Math.log(1000)).toFixed(2) + ',' +
    (54 - 50 * v / range).toFixed(2)).join(' ');

  const handleDownloadWavelet = () => {
    const content = waveletText;
    const filename = buildWaveletFilename(iemName || 'iem', effectiveMode);
    void saveExport(filename, content);
  };

  const handleDownloadPoweramp = () => {
    const content = formatPowerampEQJson(iemName || 'Bijak Laras PEQ', result);
    const filename = buildPowerampFilename(iemName || 'iem', effectiveMode);
    void saveExport(filename, content);
  };

  const modeOptions: Array<{ id: ConsolidationMode; label: string }> = [
    { id: 'full', label: t.peqCard.modeFull },
    { id: 'tasteOnly', label: t.peqCard.modeTaste },
    { id: 'sweepOnly', label: t.peqCard.modeSweep },
  ];

  const hardwarePresets: Array<{ id: ExportPresetId; label: string }> = [
    { id: 'standard10', label: t.peqCard.presetStandard10 },
    { id: 'protocolMicro8', label: t.peqCard.presetProtocolMicro8 },
    { id: 'tws5pk', label: t.peqCard.presetTws5Pk },
    { id: 'custom', label: t.peqCard.presetCustom },
  ];

  const isExhausted = result.bandCount === result.maxBands && result.tonalSlotsExhausted;

  return (
    <section className="rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-3">
      {/* Header Row: Title + Band Counter + Monospace Auto-Preamp */}
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 flex-wrap">
            <HeadingTag className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)]">
              {t.peqCard.title}
            </HeadingTag>
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums border ${
                isExhausted
                  ? 'border-[var(--color-caution)]/45 bg-[var(--color-caution)]/12 text-[var(--color-caution)]'
                  : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-2)] text-[var(--color-text-muted)]'
              }`}
            >
              {t.confirmSheet.bandsValue(result.bandCount, result.maxBands)}
            </span>
          </div>
          {sourceLabel && (
            <div className="text-[11px] text-[var(--color-text-muted)]">{sourceLabel}</div>
          )}
        </div>

        <div className="text-right shrink-0">
          <div className="bl-mono-label text-[9.5px]">AUTO-PREAMP</div>
          <div
            className={`font-mono text-[16px] font-semibold tabular-nums leading-tight ${
              result.headroomWarning
                ? 'text-[var(--color-caution)]'
                : 'text-[var(--color-paper)]'
            }`}
          >
            {result.preampDb.toFixed(1)} dB
          </div>
          {!compact && (
            <div className="text-[10px] text-[var(--color-text-muted)] mt-0.5">
              {t.peqCard.preampNote}
            </div>
          )}
        </div>
      </div>

      {/* Hardware Profile Constraints */}
      {!compact && (
        <div className="space-y-2">
          <span className="block bl-mono-label">{t.peqCard.hardwareProfileLabel}</span>
          <div className="grid grid-cols-2 gap-0.5 p-[3px] rounded-[14px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
            {hardwarePresets.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={presetId === p.id}
                onClick={() => handleSelectPreset(p.id)}
                className={`min-h-[34px] px-2 rounded-[10px] text-[10.5px] leading-tight transition ${
                  presetId === p.id
                    ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                    : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {presetId === 'custom' && (
            <div className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3 space-y-2.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">{t.peqCard.customBandsLabel}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    aria-label={t.peqCard.customBandsLabel}
                    min={1}
                    max={10}
                    step={1}
                    value={hardwareConstraints.maxBands}
                    onChange={(e) => updateCustomField({ maxBands: Number(e.target.value) })}
                    className="bl-range w-24"
                  />
                  <span className="w-10 text-right font-mono font-semibold tabular-nums text-[var(--color-paper)]">
                    {hardwareConstraints.maxBands}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">
                  {t.peqCard.customFilterTypesLabel}
                </span>
                <div className="inline-flex p-0.5 rounded-[10px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
                  <button
                    type="button"
                    aria-pressed={!hardwareConstraints.allowShelves}
                    onClick={() => updateCustomField({ allowShelves: false })}
                    className={`px-2 py-1 rounded-md text-[10px] transition ${
                      !hardwareConstraints.allowShelves
                        ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.peqCard.customPkOnly}
                  </button>
                  <button
                    type="button"
                    aria-pressed={hardwareConstraints.allowShelves}
                    onClick={() => updateCustomField({ allowShelves: true })}
                    className={`px-2 py-1 rounded-md text-[10px] transition ${
                      hardwareConstraints.allowShelves
                        ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.peqCard.customPkShelf}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">
                  {t.peqCard.customPreampStepLabel}
                </span>
                <div className="inline-flex p-0.5 rounded-[10px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
                  <button
                    type="button"
                    aria-pressed={(hardwareConstraints.preampStepDb ?? 0.1) < 0.9}
                    onClick={() => updateCustomField({ preampStepDb: 0.1 })}
                    className={`px-2 py-1 rounded-md text-[10px] transition ${
                      (hardwareConstraints.preampStepDb ?? 0.1) < 0.9
                        ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.peqCard.customPreamp01}
                  </button>
                  <button
                    type="button"
                    aria-pressed={(hardwareConstraints.preampStepDb ?? 0.1) >= 0.9}
                    onClick={() => updateCustomField({ preampStepDb: 1.0 })}
                    className={`px-2 py-1 rounded-md text-[10px] transition ${
                      (hardwareConstraints.preampStepDb ?? 0.1) >= 0.9
                        ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.peqCard.customPreamp10}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">
                  {t.peqCard.customMinGainLabel}
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    aria-label={t.peqCard.customMinGainLabel}
                    min={-24}
                    max={-1}
                    step={1}
                    value={hardwareConstraints.minGain}
                    onChange={(e) => updateCustomField({ minGain: Number(e.target.value) })}
                    className="bl-range w-24"
                  />
                  <span className="w-10 text-right font-mono font-semibold tabular-nums text-[var(--color-paper)]">
                    {hardwareConstraints.minGain}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">
                  {t.peqCard.customMaxGainLabel}
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    aria-label={t.peqCard.customMaxGainLabel}
                    min={1}
                    max={24}
                    step={1}
                    value={hardwareConstraints.maxGain}
                    onChange={(e) => updateCustomField({ maxGain: Number(e.target.value) })}
                    className="bl-range w-24"
                  />
                  <span className="w-10 text-right font-mono font-semibold tabular-nums text-[var(--color-paper)]">
                    +{hardwareConstraints.maxGain}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">{t.peqCard.customMinQLabel}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    aria-label={t.peqCard.customMinQLabel}
                    min={0.1}
                    max={4.0}
                    step={0.1}
                    value={hardwareConstraints.minQ}
                    onChange={(e) => updateCustomField({ minQ: Number(e.target.value) })}
                    className="bl-range w-24"
                  />
                  <span className="w-10 text-right font-mono font-semibold tabular-nums text-[var(--color-paper)]">
                    {hardwareConstraints.minQ.toFixed(1)}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">{t.peqCard.customMaxQLabel}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    aria-label={t.peqCard.customMaxQLabel}
                    min={1.0}
                    max={18.0}
                    step={0.5}
                    value={hardwareConstraints.maxQ}
                    onChange={(e) => updateCustomField({ maxQ: Number(e.target.value) })}
                    className="bl-range w-24"
                  />
                  <span className="w-10 text-right font-mono font-semibold tabular-nums text-[var(--color-paper)]">
                    {hardwareConstraints.maxQ.toFixed(1)}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Conditional Mode Switcher (ONLY when active Layer B filters exist) */}
      {hasLayerB && (
        <div className="grid grid-cols-3 gap-0.5 p-[3px] rounded-[14px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
          {modeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={effectiveMode === opt.id}
              onClick={() => onModeChange(opt.id)}
              className={`min-h-[34px] rounded-[10px] text-[11px] transition ${
                effectiveMode === opt.id
                  ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                  : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}

      {jointControl && effectiveMode !== 'sweepOnly' && (
        <div className="text-xs text-[var(--color-text-muted)]">
          <label className="flex min-h-11 items-center gap-2 text-[var(--color-paper)]">
            <input type="checkbox" checked={!!jointControl.source}
              onChange={e => jointControl.select(e.target.checked)} />
            Joint Fit
          </label>
          {jointControl.source && !jointFit
            ? <p role="status" className="text-[var(--color-caution)]">{t.peqCard.jointFallback}</p>
            : <p>{jointFit ? t.peqCard.jointHint : t.peqCard.matchHint}</p>}
        </div>
      )}

      {/* Live Hardware-Synced PEQ Preview Audition Toggle */}
      {isActiveIem && onPreview10BandChange ? (
        <div className="grid grid-cols-2 gap-0.5 p-[3px] rounded-[14px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
          <button
            type="button"
            aria-pressed={!preview10Band}
            onClick={() => onPreview10BandChange(false)}
            className={`min-h-[36px] rounded-[10px] text-[12px] transition ${
              !preview10Band
                ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
            }`}
          >
            {t.confirmSheet.branchFull}
          </button>
          <button
            type="button"
            aria-pressed={preview10Band}
            onClick={() => onPreview10BandChange(true)}
            className={`min-h-[36px] rounded-[10px] text-[12px] transition ${
              preview10Band
                ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
            }`}
          >
            {t.peqCard.branchPreview(result.maxBands, !hardwareConstraints.allowShelves)}
          </button>
        </div>
      ) : (
        !compact && (
          <p className="text-[11px] text-[var(--color-text-muted)]">
            {t.peqCard.loadToPreviewHint}
          </p>
        )
      )}

      {/* Contextual Notices */}
      {result.headroomWarning && (
        <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)]">
          {t.confirmSheet.headroomWarning}
        </div>
      )}

      {effectiveMode === 'sweepOnly' && result.dialedOnTunedCurve && (
        <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
          {t.peqCard.sweepOnTunedNote}
        </p>
      )}

      {result.tonalSlotsExhausted && (
        <p className="text-[11px] leading-snug text-[var(--color-caution)]">
          {t.peakDipSheet.tonalSlotsExhaustedNote}
        </p>
      )}

      {/* Compact Monospace Filter Table */}
      {result.filters.length === 0 ? (
        <p className="rounded-2xl bg-[var(--color-canvas)]/70 border border-[var(--color-border-hairline)] px-3 py-3 text-[12px] text-[var(--color-text-muted)] text-center">
          {t.peqCard.flatNotice}
        </p>
      ) : (
        <div className="rounded-2xl bg-[var(--color-canvas)]/65 border border-[var(--color-border-hairline)] overflow-hidden">
          <table className="w-full text-left border-collapse font-mono tabular-nums">
            <thead>
              <tr className="border-b border-[var(--color-border-hairline)] text-[9.5px] uppercase tracking-[0.09em] text-[var(--color-text-dim)]">
                <th className="py-2 pl-3 pr-1 font-medium">#</th>
                <th className="py-2 px-1 font-medium">{t.peqCard.colType}</th>
                <th className="py-2 px-1 font-medium text-right">{t.peqCard.colFc}</th>
                <th className="py-2 px-1 font-medium text-right">{t.peqCard.colGain}</th>
                <th className="py-2 pl-1 pr-3 font-medium text-right">{t.peqCard.colQ}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-hairline)] text-[11.5px]">
              {result.filters.map((f, idx) => {
                const layerBKind = layerBKindById.get(f.id);
                return (
                  <tr key={`${f.id}-${idx}`} className="text-[var(--color-text-primary)]">
                    <td className="py-2 pl-3 pr-1 text-[var(--color-text-dim)]">{idx + 1}</td>
                    <td className="py-2 px-1">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <span>{f.type}</span>
                        {layerBKind === 'peak' && (
                          <span className="rounded px-1 py-[1px] text-[9px] font-semibold bg-[var(--color-signal)]/16 text-[var(--color-signal)]">
                            {t.peakDipSheet.peakTag}
                          </span>
                        )}
                        {layerBKind === 'dip' && (
                          <span className="rounded px-1 py-[1px] text-[9px] font-semibold bg-[var(--color-paper)]/12 text-[var(--color-paper)]">
                            {t.peakDipSheet.dipTag}
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="py-2 px-1 text-right">
                      {Math.round(f.fc).toLocaleString('en-US')}
                    </td>
                    <td
                      className={`py-2 px-1 text-right ${
                        f.gain > 0 ? 'text-[var(--color-paper)]' : 'text-[var(--color-text-muted)]'
                      }`}
                    >
                      {f.gain > 0 ? `+${f.gain.toFixed(1)}` : f.gain.toFixed(1)}
                    </td>
                    <td className="py-2 pl-1 pr-3 text-right text-[var(--color-text-muted)]">
                      {f.q.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <details className="text-xs text-[var(--color-text-muted)]">
        <summary className="min-h-11 py-3 cursor-pointer">{locale === "en" ? "Verify PEQ fit" : "Semak padanan PEQ"}</summary>
        <p>{locale === 'en' ? 'EQ before preamp' : 'EQ sebelum preamp'} · ±{range} dB</p>
        <svg viewBox="0 0 300 108" role="img" aria-label={graphLegend}>
          <path d="M0 54H300" stroke="currentColor" opacity=".35" />
          <polyline points={points(audit.expected)} stroke="currentColor" strokeDasharray="4 3" fill="none" />
          <polyline points={points(audit.actual)} stroke="var(--color-verified)" fill="none" />
        </svg>
        <div className="flex justify-between"><span>20 Hz</span><span>20 kHz</span></div>
        <p>{graphLegend}</p>
        <p>192 PPO · {fitRate} Hz · Δ Max {audit.error.max.toFixed(2)} dB @ {Math.round(audit.error.worstHz)} Hz</p>
        {audit.hasLocal && <p>Peak & Dip · Δ Max @ Fc {audit.localMax.toFixed(2)} dB</p>}
        <p className="mt-2">{locale === 'en' ? 'Predicted rounding error vs PEQ' : 'Ramalan ralat pembundaran berbanding PEQ'}</p>
        {([['TXT',exported.txt],['Poweramp',exported.poweramp]] as const).map(([name,r])=>
          <p key={name} className={r.peak>0?'text-[var(--color-caution)]':''}>
            {name} · Δ Max {r.error.max.toFixed(3)} dB · Peak {r.peak.toFixed(2)} dB
          </p>)}
        <p>Wavelet · {locale === 'en' ? 'Estimated shape vs PEQ' : 'Anggaran bentuk berbanding PEQ'}
          {' · log-linear @ 1 kHz · Δ Max '}{exported.wavelet.max.toFixed(2)} dB @ {Math.round(exported.wavelet.worstHz)} Hz</p>
        {shelfError && <div className="mt-2">
          <p>{locale==='en'
            ? 'Use centre frequency and Q for LSC/HSC. Don’t enter Q as slope S or copy as LS/HS.'
            : 'Guna frekuensi tengah dan Q untuk LSC/HSC. Jangan isi Q sebagai cerun S atau salin sebagai LS/HS.'}</p>
          <p>{locale==='en'?'Estimated difference at S = 1, Q ≈':'Anggaran beza pada S = 1, Q ≈'} 0.707 · Δ Max{' '}
            {shelfError.max.toFixed(3)} dB @ {Math.round(shelfError.worstHz)} Hz</p>
          <button type="button" className="min-h-11 px-3 rounded-full bg-[var(--color-surface-2)]"
            onClick={()=>updateCustomField({allowShelves:false})}>
            {locale==='en'?'Refit with PK only':'Padan semula dengan PK sahaja'}
          </button>
          {usingFrozenSnapshot && <p>{locale==='en'
            ? 'Refits the session layers. The saved preset stays unchanged.'
            : 'Padanan semula guna lapisan sesi. Preset tersimpan kekal.'}</p>}
        </div>}
        {!usingFrozenSnapshot && effectiveMode !== 'sweepOnly' && result.bandCount > 0 &&
          <BandCount key={buildConsolidationSignature(bandInput)} input={bandInput} />}
        {result.bandCount>0 && <DigitalCheck key={JSON.stringify([fitRate,result.filters,result.preampDb])}
          rate={fitRate} filters={result.filters} preampDb={result.preampDb} />}
        {result.bandCount>0 && <Measurement key={JSON.stringify([fitRate,result.filters])}
          rate={fitRate} filters={result.filters} />}
      </details>
      {/* Honest RMSE Quality Indicator & Snapshot Metadata */}
      {effectiveMode !== 'sweepOnly' && result.bandCount > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 font-mono text-[10px] tabular-nums">
            <span
              className={`rounded-full border px-2.5 py-0.5 font-semibold ${rmseBadgeClass(rmseTier)}`}
            >
              {rmseLabel}
            </span>
            <span className="text-[var(--color-text-muted)]">
              {jointFit ? 'Joint Fit · ' : ''}{t.peqCard.fitAccuracy(result.rmseDb, result.maxErrorDb)}
            </span>
          </div>
          {rmseTier === 'limited' && (
            <p className="text-[11px] leading-snug text-[var(--color-caution)]">
              {t.peqCard.rmseLimitedHint}
            </p>
          )}
        </div>
      )}
      {usingFrozenSnapshot && frozenSnapshot && (
        <div className="font-mono text-[10px] text-[var(--color-text-dim)] tabular-nums text-right">
          {t.peqCard.snapshotMeta(frozenSnapshot.sampleRate, frozenSnapshot.solverVersion)}
        </div>
      )}

      {/* Action Row: Salin PEQ + AutoEq .txt & Wavelet .txt */}
      <div className="space-y-2 pt-0.5">
        <button
          type="button"
          onClick={() => void handleCopy()}
          className={`w-full min-h-[46px] rounded-full text-[13.5px] font-semibold active:scale-[0.98] transition ${
            copied
              ? 'bg-[var(--color-verified)] text-[var(--color-canvas)]'
              : 'bg-[var(--color-paper)] text-[var(--color-canvas)]'
          }`}
        >
          {copied ? t.peqCard.copiedDone : t.peqCard.copyPeq}
        </button>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={handleDownloadPeq}
            className="min-h-[42px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[11px] leading-tight font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] active:scale-[0.98] transition px-2"
          >
            {t.peqCard.downloadPeq}
          </button>

          <button
            type="button"
            onClick={handleDownloadWavelet}
            className="min-h-[42px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[11px] leading-tight font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] active:scale-[0.98] transition px-2"
          >
            {t.peqCard.exportWavelet}
          </button>

          <button
            type="button"
            onClick={handleDownloadPoweramp}
            className="min-h-[42px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[11px] leading-tight font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] active:scale-[0.98] transition px-2"
          >
            {t.peqCard.exportPoweramp}
          </button>
        </div>

        {downloadStatus && <p role="status" className="text-xs break-words">{downloadStatus}</p>}
        {!compact && (
          <p className="text-[10.5px] leading-snug text-[var(--color-text-muted)]">
            {t.peqCard.waveletDiffNote}
          </p>
        )}
      </div>
    </section>
  );
}
