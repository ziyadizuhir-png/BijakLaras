import { useMemo, useState } from 'react';
import type {
  ConfirmedPEQSnapshot,
  ConsolidationMode,
  ConsolidationResult,
  LayerAState,
  LayerBFilter,
  PEQFilter,
} from '../types/index.ts';
import {
  buildPeqFilename,
  buildWaveletFilename,
  computeModeResponseForWavelet,
  consolidatePEQ,
  DEFAULT_SAMPLE_RATE,
  formatAutoEqPEQ,
  formatWaveletGraphicEQ,
  MAX_PEQ_BANDS,
} from '../dsp/index.ts';
import { copyTextToClipboard, downloadTextFile } from '../utils/fileExport.ts';
import { ms } from '../i18n/ms.ts';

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
  preview10Band?: boolean;
  onPreview10BandChange?: (enabled: boolean) => void;
  compact?: boolean;
  sourceLabel?: string;
  /** Immutable PEQ snapshot captured at session confirmation time. */
  frozenSnapshot?: ConfirmedPEQSnapshot;
}

/**
 * Full Jobs-era dark OLED Personal PEQ Card (hard max 10 bands):
 *  - Conditional `Penuh` | `Laras` | `Peak/Dip` switcher (rendered ONLY when active Layer B exists)
 *  - Live `Enjin Penuh` vs `Pratonton PEQ 10-Band` toggle when viewing the active IEM
 *  - Compact tabular-nums filter table preserving Layer B Peak/Dip tags verbatim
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
  preview10Band = false,
  onPreview10BandChange,
  compact = false,
  sourceLabel,
  frozenSnapshot,
}: PersonalPEQCardProps) {
  const [copied, setCopied] = useState(false);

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

  const usingFrozenSnapshot =
    frozenSnapshot !== undefined && frozenSnapshot.mode === effectiveMode;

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
            Math.abs(layerA.bass) > 1e-9 ||
            Math.abs(layerA.tilt) > 1e-9 ||
            Math.abs(layerA.vocal) > 1e-9 ||
            Math.abs(layerA.air) > 1e-9),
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
  ]);

  const peqText = useMemo(() => formatAutoEqPEQ(result), [result]);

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
    { id: 'full', label: ms.peqCard.modeFull },
    { id: 'tasteOnly', label: ms.peqCard.modeTaste },
    { id: 'sweepOnly', label: ms.peqCard.modeSweep },
  ];

  const isExhausted = result.bandCount === 10 && result.tonalSlotsExhausted;

  return (
    <section className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-3">
      {/* Header Row: Title, Band Counter Pill, Preamp */}
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <h3 className="text-[14px] font-semibold tracking-[-0.01em] text-[var(--color-text-primary)]">
              {ms.peqCard.title}
            </h3>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums border ${
                isExhausted
                  ? 'border-[var(--color-caution)]/45 bg-[var(--color-caution)]/12 text-[var(--color-caution)]'
                  : 'border-[var(--color-border-hairline)] bg-[var(--color-surface-1)] text-[var(--color-text-primary)]'
              }`}
            >
              {ms.confirmSheet.bandsValue(result.bandCount, result.maxBands)}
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
              {ms.peqCard.preampNote}
            </div>
          )}
        </div>
      </div>

      {/* Conditional Mode Switcher (ONLY when active Layer B filters exist) */}
      {hasLayerB && (
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
          {modeOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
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

      {/* Live 10-Band Preview Audition Toggle */}
      {isActiveIem && onPreview10BandChange ? (
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
          <button
            type="button"
            onClick={() => onPreview10BandChange(false)}
            className={`py-1.5 rounded-lg text-[12px] font-medium transition ${
              !preview10Band
                ? 'bg-[var(--color-accent)] text-white'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            {ms.confirmSheet.branchFull}
          </button>
          <button
            type="button"
            onClick={() => onPreview10BandChange(true)}
            className={`py-1.5 rounded-lg text-[12px] font-medium transition ${
              preview10Band
                ? 'bg-[var(--color-accent)] text-white'
                : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            {ms.confirmSheet.branch10Band}
          </button>
        </div>
      ) : (
        !compact && (
          <p className="text-[11px] text-[var(--color-text-muted)]">
            {ms.peqCard.loadToPreviewHint}
          </p>
        )
      )}

      {/* Contextual Notices */}
      {result.headroomWarning && (
        <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)]">
          {ms.confirmSheet.headroomWarning}
        </div>
      )}

      {effectiveMode === 'sweepOnly' && result.dialedOnTunedCurve && (
        <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
          {ms.peqCard.sweepOnTunedNote}
        </p>
      )}

      {result.tonalSlotsExhausted && (
        <p className="text-[11px] leading-snug text-[var(--color-caution)]">
          {ms.peakDipSheet.tonalSlotsExhaustedNote}
        </p>
      )}

      {/* Compact Filter Table */}
      {result.filters.length === 0 ? (
        <p className="rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3 py-2.5 text-[12px] text-[var(--color-text-muted)] text-center">
          {ms.peqCard.flatNotice}
        </p>
      ) : (
        <div className="rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] overflow-hidden">
          <table className="w-full text-left border-collapse tabular-nums">
            <thead>
              <tr className="border-b border-[var(--color-border-hairline)] text-[10px] uppercase tracking-wider text-[var(--color-text-muted)]">
                <th className="py-1.5 pl-2.5 pr-1 font-medium">#</th>
                <th className="py-1.5 px-1 font-medium">{ms.peqCard.colType}</th>
                <th className="py-1.5 px-1 font-medium text-right">{ms.peqCard.colFc}</th>
                <th className="py-1.5 px-1 font-medium text-right">{ms.peqCard.colGain}</th>
                <th className="py-1.5 pl-1 pr-2.5 font-medium text-right">{ms.peqCard.colQ}</th>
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
                            {ms.peakDipSheet.peakTag}
                          </span>
                        )}
                        {layerBKind === 'dip' && (
                          <span className="rounded px-1 py-[1px] text-[9px] font-semibold bg-[var(--color-accent)]/15 text-[var(--color-accent)]">
                            {ms.peakDipSheet.dipTag}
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

      {/* Subtle Fit RMSE & Immutable Snapshot Metadata Footer */}
      {effectiveMode !== 'sweepOnly' && result.tonalBudget > 0 && result.bandCount > 0 && (
        <div className="text-[10px] text-[var(--color-text-muted)] tabular-nums text-right">
          {ms.peqCard.fitAccuracy(result.rmseDb, result.maxErrorDb)}
        </div>
      )}
      {usingFrozenSnapshot && frozenSnapshot && (
        <div className="text-[10px] text-[var(--color-text-muted)] tabular-nums text-right">
          {ms.peqCard.snapshotMeta(frozenSnapshot.sampleRate, frozenSnapshot.solverVersion)}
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
                : 'bg-[var(--color-accent)] text-white'
            }`}
          >
            {copied ? ms.peqCard.copiedDone : ms.peqCard.copyPeq}
          </button>

          <button
            type="button"
            onClick={handleDownloadPeq}
            className="min-h-[44px] rounded-xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] text-[13px] font-semibold text-[var(--color-text-primary)] hover:bg-white/[0.06] active:scale-[0.98] transition"
          >
            {ms.peqCard.downloadPeq}
          </button>
        </div>

        <button
          type="button"
          onClick={handleDownloadWavelet}
          className="w-full min-h-[40px] rounded-xl bg-transparent border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-white/[0.04] transition"
        >
          {ms.peqCard.exportWavelet}
        </button>
      </div>
    </section>
  );
}
