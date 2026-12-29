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
  buildPeqFilename,
  buildWaveletFilename,
  classifyRmseQuality,
  computeModeResponseForWavelet,
  consolidatePEQ,
  DEFAULT_SAMPLE_RATE,
  EXPORT_HARDWARE_PRESETS,
  formatAutoEqPEQ,
  formatWaveletGraphicEQ,
  isLayerAFlat,
  MAX_PEQ_BANDS,
  sanitizeExportConstraints,
  type RmseQualityTier,
} from '../dsp/index.ts';
import { copyTextToClipboard, downloadTextFile } from '../utils/fileExport.ts';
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
    return 'bg-[var(--color-verified)]/15 text-[var(--color-verified)] border-[var(--color-verified)]/30';
  }
  if (tier === 'good') {
    return 'bg-[var(--color-accent)]/15 text-[var(--color-accent)] border-[var(--color-accent)]/30';
  }
  if (tier === 'fair') {
    return 'bg-white/[0.08] text-[var(--color-text-primary)] border-[var(--color-border-hairline)]';
  }
  return 'bg-[var(--color-caution)]/15 text-[var(--color-caution)] border-[var(--color-caution)]/35';
}

/**
 * Full Jobs-era dark OLED Hardware-Aware Personal PEQ Card:
 *  - Export-only hardware profile selector: Standard 10-Band | TWS 5-Band PK | Custom
 *  - Conditional `Penuh` | `Laras` | `Peak/Dip` switcher (rendered ONLY when active Layer B exists)
 *  - Live `Enjin Penuh` vs Hardware-Synced PEQ Preview toggle when viewing the active IEM
 *  - Honest RMSE quality badge + 1-line Wavelet pre-consolidation note
 *  - 1-tap Salin PEQ, Muat Turun AutoEq .txt, and Eksport Wavelet 127-band GraphicEQ .txt
 *
 * STRICT: NEVER displayed on Tab 1: Laras; NEVER includes Master Volume or listeningTrimDb.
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
  preview10Band = false,
  onPreview10BandChange,
  compact = false,
  sourceLabel,
  frozenSnapshot,
  headingLevel = 3,
}: PersonalPEQCardProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const HeadingTag = headingLevel === 2 ? 'h2' : 'h3';

  // Local fallback constraints when inspecting a non-active historical IEM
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
  const effectiveMode: ConsolidationMode = hasLayerB ? mode : 'tasteOnly';

  const layerBKindById = useMemo(() => {
    const map = new Map<string, 'peak' | 'dip'>();
    for (const f of layerBFilters) {
      map.set(f.id, f.kind);
    }
    return map;
  }, [layerBFilters]);

  // Frozen snapshot applies only for Standard 10-Band matching mode; hardware-constrained exports optimize fresh
  const usingFrozenSnapshot =
    presetId === 'standard10' &&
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
      layer0Filters,
      layerA,
      layerBFilters,
      freqs,
      mode: effectiveMode,
      sampleRate: frozenSnapshot?.sampleRate ?? sampleRate,
      constraints: hardwareConstraints,
    });
  }, [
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

  const handleDownloadPeq = () => {
    const filename = buildPeqFilename(iemName || 'iem', effectiveMode);
    downloadTextFile(filename, peqText);
  };

  const handleDownloadWavelet = () => {
    const resp = computeModeResponseForWavelet({
      layer0Filters,
      layerA,
      layerBFilters,
      freqs,
      mode: effectiveMode,
      sampleRate,
    });
    const content = formatWaveletGraphicEQ(freqs, resp);
    const filename = buildWaveletFilename(iemName || 'iem', effectiveMode);
    downloadTextFile(filename, content);
  };

  const modeOptions: Array<{ id: ConsolidationMode; label: string }> = [
    { id: 'full', label: t.peqCard.modeFull },
    { id: 'tasteOnly', label: t.peqCard.modeTaste },
    { id: 'sweepOnly', label: t.peqCard.modeSweep },
  ];

  const hardwarePresets: Array<{ id: ExportPresetId; label: string }> = [
    { id: 'standard10', label: t.peqCard.presetStandard10 },
    { id: 'tws5pk', label: t.peqCard.presetTws5Pk },
    { id: 'custom', label: t.peqCard.presetCustom },
  ];

  const isExhausted = result.bandCount === result.maxBands && result.tonalSlotsExhausted;

  return (
    <section className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-3">
      {/* Header Row: Title, Band Counter Pill, Preamp */}
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <HeadingTag className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--color-text-primary)]">
              {t.peqCard.title}
            </HeadingTag>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums border ${
                isExhausted
                  ? 'border-[var(--color-caution)]/45 bg-[var(--color-caution)]/12 text-[var(--color-caution)]'
                  : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-1)] text-[var(--color-text-primary)]'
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
          <div
            className={`text-[13px] font-semibold tabular-nums ${
              result.headroomWarning
                ? 'text-[var(--color-caution)]'
                : 'text-[var(--color-text-primary)]'
            }`}
          >
            Preamp: {result.preampDb.toFixed(1)} dB
          </div>
          {!compact && (
            <div className="text-[10px] text-[var(--color-text-muted)]">
              {t.peqCard.preampNote}
            </div>
          )}
        </div>
      </div>

      {/* Hardware Profile Constraints (Export Card ONLY — never on Laras) */}
      {!compact && (
        <div className="space-y-2">
          <span className="block text-[11px] font-medium text-[var(--color-text-muted)]">
            {t.peqCard.hardwareProfileLabel}
          </span>
          <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
            {hardwarePresets.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={presetId === p.id}
                onClick={() => handleSelectPreset(p.id)}
                className={`py-1.5 px-1 rounded-lg text-[11px] font-medium transition truncate ${
                  presetId === p.id
                    ? 'bg-[var(--color-surface-2)] text-[var(--color-text-primary)] border border-white/[0.12]'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {presetId === 'custom' && (
            <div className="rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3 space-y-2.5 text-[11px]">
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
                    className="w-24 accent-[var(--color-accent)]"
                  />
                  <span className="w-10 text-right font-semibold tabular-nums text-[var(--color-text-primary)]">
                    {hardwareConstraints.maxBands}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--color-text-muted)]">
                  {t.peqCard.customFilterTypesLabel}
                </span>
                <div className="inline-flex p-0.5 rounded-lg bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
                  <button
                    type="button"
                    aria-pressed={!hardwareConstraints.allowShelves}
                    onClick={() => updateCustomField({ allowShelves: false })}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-medium ${
                      !hardwareConstraints.allowShelves
                        ? 'bg-[var(--color-accent-solid)] text-white'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.peqCard.customPkOnly}
                  </button>
                  <button
                    type="button"
                    aria-pressed={hardwareConstraints.allowShelves}
                    onClick={() => updateCustomField({ allowShelves: true })}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-medium ${
                      hardwareConstraints.allowShelves
                        ? 'bg-[var(--color-accent-solid)] text-white'
                        : 'text-[var(--color-text-muted)]'
                    }`}
                  >
                    {t.peqCard.customPkShelf}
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
                    className="w-24 accent-[var(--color-accent)]"
                  />
                  <span className="w-10 text-right font-semibold tabular-nums text-[var(--color-text-primary)]">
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
                    className="w-24 accent-[var(--color-accent)]"
                  />
                  <span className="w-10 text-right font-semibold tabular-nums text-[var(--color-text-primary)]">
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
                    className="w-24 accent-[var(--color-accent)]"
                  />
                  <span className="w-10 text-right font-semibold tabular-nums text-[var(--color-text-primary)]">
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
                    className="w-24 accent-[var(--color-accent)]"
                  />
                  <span className="w-10 text-right font-semibold tabular-nums text-[var(--color-text-primary)]">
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
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
          {modeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={effectiveMode === opt.id}
              onClick={() => onModeChange(opt.id)}
              className={`py-1.5 rounded-lg text-[11px] font-medium transition ${
                effectiveMode === opt.id
                  ? 'bg-[var(--color-surface-2)] text-[var(--color-text-primary)] border border-white/[0.12]'
                  : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}

      {/* Live Hardware-Synced PEQ Preview Audition Toggle */}
      {isActiveIem && onPreview10BandChange ? (
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
          <button
            type="button"
            aria-pressed={!preview10Band}
            onClick={() => onPreview10BandChange(false)}
            className={`py-1.5 rounded-lg text-[12px] font-medium transition ${
              !preview10Band
                ? 'bg-[var(--color-accent-solid)] text-white'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            {t.confirmSheet.branchFull}
          </button>
          <button
            type="button"
            aria-pressed={preview10Band}
            onClick={() => onPreview10BandChange(true)}
            className={`py-1.5 rounded-lg text-[12px] font-medium transition ${
              preview10Band
                ? 'bg-[var(--color-accent-solid)] text-white'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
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
        <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)]">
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

      {/* Compact Filter Table */}
      {result.filters.length === 0 ? (
        <p className="rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3 py-2.5 text-[12px] text-[var(--color-text-muted)] text-center">
          {t.peqCard.flatNotice}
        </p>
      ) : (
        <div className="rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] overflow-hidden">
          <table className="w-full text-left border-collapse tabular-nums">
            <thead>
              <tr className="border-b border-[var(--color-border-hairline)] text-[10px] uppercase tracking-wider text-[var(--color-text-muted)]">
                <th className="py-1.5 pl-2.5 pr-1 font-medium">#</th>
                <th className="py-1.5 px-1 font-medium">{t.peqCard.colType}</th>
                <th className="py-1.5 px-1 font-medium text-right">{t.peqCard.colFc}</th>
                <th className="py-1.5 px-1 font-medium text-right">{t.peqCard.colGain}</th>
                <th className="py-1.5 pl-1 pr-2.5 font-medium text-right">{t.peqCard.colQ}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-hairline)] text-[12px]">
              {result.filters.map((f, idx) => {
                const layerBKind = layerBKindById.get(f.id);
                return (
                  <tr key={`${f.id}-${idx}`} className="text-[var(--color-text-primary)]">
                    <td className="py-1.5 pl-2.5 pr-1 text-[var(--color-text-muted)]">
                      {idx + 1}
                    </td>
                    <td className="py-1.5 px-1">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <span>{f.type}</span>
                        {layerBKind === 'peak' && (
                          <span className="rounded px-1 py-[1px] text-[9px] font-semibold bg-[var(--color-caution)]/15 text-[var(--color-caution)]">
                            {t.peakDipSheet.peakTag}
                          </span>
                        )}
                        {layerBKind === 'dip' && (
                          <span className="rounded px-1 py-[1px] text-[9px] font-semibold bg-[var(--color-accent)]/15 text-[var(--color-accent)]">
                            {t.peakDipSheet.dipTag}
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="py-1.5 px-1 text-right">
                      {Math.round(f.fc).toLocaleString('en-US')} Hz
                    </td>
                    <td className="py-1.5 px-1 text-right">
                      {f.gain > 0 ? `+${f.gain.toFixed(1)}` : f.gain.toFixed(1)} dB
                    </td>
                    <td className="py-1.5 pl-1 pr-2.5 text-right text-[var(--color-text-muted)]">
                      {f.q.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Honest RMSE Quality Indicator & Snapshot Metadata */}
      {effectiveMode !== 'sweepOnly' && result.bandCount > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] tabular-nums">
            <span
              className={`rounded-full border px-2 py-0.5 font-semibold ${rmseBadgeClass(rmseTier)}`}
            >
              {rmseLabel}
            </span>
            <span className="text-[var(--color-text-muted)]">
              {t.peqCard.fitAccuracy(result.rmseDb, result.maxErrorDb)}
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
        <div className="text-[10px] text-[var(--color-text-muted)] tabular-nums text-right">
          {t.peqCard.snapshotMeta(frozenSnapshot.sampleRate, frozenSnapshot.solverVersion)}
        </div>
      )}

      {/* Action Row: Salin PEQ, Muat Turun .txt, Eksport Wavelet */}
      <div className="space-y-2 pt-0.5">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className={`min-h-[44px] rounded-xl text-[13px] font-semibold active:scale-[0.98] transition ${
              copied
                ? 'bg-[var(--color-verified)] text-black'
                : 'bg-[var(--color-accent-solid)] text-white'
            }`}
          >
            {copied ? t.peqCard.copiedDone : t.peqCard.copyPeq}
          </button>

          <button
            type="button"
            onClick={handleDownloadPeq}
            className="min-h-[44px] rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[13px] font-semibold text-[var(--color-text-primary)] hover:bg-white/[0.06] active:scale-[0.98] transition"
          >
            {t.peqCard.downloadPeq}
          </button>
        </div>

        <button
          type="button"
          onClick={handleDownloadWavelet}
          className="w-full min-h-[40px] rounded-xl bg-transparent border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-white/[0.04] transition"
        >
          {t.peqCard.exportWavelet}
        </button>

        {!compact && (
          <p className="text-[10px] leading-snug text-[var(--color-text-muted)]">
            {t.peqCard.waveletDiffNote}
          </p>
        )}
      </div>
    </section>
  );
}
