import { useEffect, useMemo, useState } from 'react';
import type { ConsolidationMode } from '../types/index.ts';
import { getTargetReferenceForRig } from '../dsp/index.ts';
import { computeTargetChecksum, type IEMRecord, type SessionRecord } from '../db/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { PersonalPEQCard } from '../components/PersonalPEQCard.tsx';

export interface IEMDetailSheetProps {
  record: IEMRecord | null;
  sessions: SessionRecord[];
  onClose: () => void;
  onEdit: (record: IEMRecord) => void;
}

function formatDate(ts: number, locale: 'ms' | 'en'): string {
  try {
    return new Date(ts).toLocaleDateString(locale === 'en' ? 'en-US' : 'ms-MY', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

function fmtSigned(v: number): string {
  if (Math.abs(v) < 0.05) return '0.0';
  return v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1);
}

/**
 * Per-IEM inspector, full Personal PEQ Card (Salin / AutoEq .txt / Wavelet .txt),
 * and confirmed session history bottom sheet.
 */
export function IEMDetailSheet({
  record,
  sessions,
  onClose,
  onEdit,
}: IEMDetailSheetProps) {
  const {
    state,
    dspFreqs,
    selectIem,
    deleteIemRecord,
    deleteSessionRecord,
    setConsolidationMode,
    setExportConstraints,
    setPreview10Band,
    jointControl,
    effectiveLayerB,
    setAuditionMode,
  } = useAppStore();
  const { locale, t: ms } = useI18n();
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [peqSource, setPeqSource] = useState<'draft' | 'confirmed'>('draft');
  const [localMode, setLocalMode] = useState<ConsolidationMode>('full');

  const open = record !== null;
  const isActiveIem = record !== null && state.activeIem.id === record.id;

  const sortedSessions = useMemo(
    () => [...sessions].sort((a, b) => b.confirmedAt - a.confirmedAt),
    [sessions],
  );
  const latestSession = sortedSessions[0] ?? null;
  const latestSessionId = latestSession?.sessionId ?? null;

  useEffect(() => {
    if (open) {
      setPeqSource('draft');
      setLocalMode('full');
      setConfirmDeleteOpen(false);
    }
  }, [open, record?.id]);

  const rigTargetRef = record
    ? getTargetReferenceForRig(state.targetRegistry, record.rigType)
    : null;
  const currentRigChecksum =
    rigTargetRef && !rigTargetRef.isPlaceholder
      ? computeTargetChecksum(rigTargetRef.curve, rigTargetRef.targetKind)
      : null;

  const handleClose = () => {
    setConfirmDeleteOpen(false);
    onClose();
  };

  const handleTuneNow = async () => {
    if (!record) return;
    await selectIem(record.id, true);
    handleClose();
  };

  const handleDelete = async (cascadeSessions: boolean) => {
    if (!record) return;
    try {
      await deleteIemRecord(record.id, cascadeSessions);
      handleClose();
    } catch {
      // Error is surfaced honestly by appStore via state.errorMessage
      setConfirmDeleteOpen(false);
    }
  };

  const viewingConfirmed = peqSource === 'confirmed' && latestSession !== null;
  const cardLayer0 = viewingConfirmed
    ? latestSession.layer0Filters
    : isActiveIem
      ? state.layer0Filters
      : record?.layer0Filters ?? [];
  const cardLayerA = viewingConfirmed
    ? latestSession.layerA
    : isActiveIem
      ? state.layerA
      : record?.draftLayerA;
  const cardLayerB = viewingConfirmed
    ? latestSession.layerB
    : isActiveIem
      ? effectiveLayerB
      : record?.draftLayerB ?? [];
  const canLivePreview = isActiveIem && !viewingConfirmed;
  const cardMode = canLivePreview ? state.consolidationMode : localMode;

  const targetStatusText = rigTargetRef?.isPlaceholder
    ? ms.header.badgeNeedsTarget(ms.rigs[record?.rigType ?? 'BK-5128'])
    : record?.startingMode === 'mySound'
      ? `${ms.header.badgeMySoundBase}${
          record.startingMySoundCount ? ` (${record.startingMySoundCount} IEM)` : ''
        }`
      : ms.header.badgeIefBase;

  return (
    <BottomSheet
      open={open}
      eyebrow={record ? ms.rigShort[record.rigType] : undefined}
      title={record ? record.name : ms.iemScreen.detailTitle}
      closeAriaLabel={ms.iemScreen.detailCloseAria}
      onClose={handleClose}
    >
      {record && cardLayerA && (
        <div className="space-y-4">
          {record.notes && (
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              {record.notes}
            </p>
          )}

          {/* Metadata Summary */}
          <div className="rounded-[20px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] divide-y divide-[var(--color-border-hairline)] text-[13px]">
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-[var(--color-text-muted)]">{ms.iemScreen.detailRig}</span>
              <span className="font-mono text-[12px] font-medium text-[var(--color-text-primary)]">
                {ms.rigs[record.rigType]}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-[var(--color-text-muted)]">
                {ms.iemScreen.detailTargetStatus}
              </span>
              <span className="font-medium text-[var(--color-text-primary)]">
                {targetStatusText}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-[var(--color-text-muted)]">
                {ms.iemScreen.detailVolumeTrim}
              </span>
              <span className="font-mono text-[12px] font-medium tabular-nums text-[var(--color-text-primary)]">
                {record.listeningTrimDb <= -40
                  ? ms.iemScreen.detailVolumeMute
                  : `${record.listeningTrimDb.toFixed(1)} dB`}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-[var(--color-text-muted)]">{ms.iemScreen.detailLayerA}</span>
              <span className="font-mono text-[11.5px] font-medium tabular-nums text-[var(--color-text-primary)]">
                {cardLayerA.schema === 'v1_4slider'
                  ? `B ${fmtSigned(cardLayerA.bass)} · T ${fmtSigned(cardLayerA.legacyTilt ?? 0)} · V ${fmtSigned(cardLayerA.vocal)} · A ${fmtSigned(cardLayerA.legacyAir ?? 0)}`
                  : `B ${fmtSigned(cardLayerA.bass)} · V ${fmtSigned(cardLayerA.vocal)} · Tr ${fmtSigned(cardLayerA.treble)}`}
              </span>
            </div>
            <div className="flex items-center justify-between px-4 py-2.5">
              <span className="text-[var(--color-text-muted)]">{ms.iemScreen.detailLayerB}</span>
              <span className="font-mono text-[12px] font-medium tabular-nums text-[var(--color-text-primary)]">
                {cardLayerB.length}/10
              </span>
            </div>
          </div>

          {/* Draft vs Latest Confirmed Session PEQ Selector */}
          {latestSession && (
            <div className="grid grid-cols-2 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)]">
              <button
                type="button"
                onClick={() => setPeqSource('draft')}
                className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
                  peqSource === 'draft'
                    ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                    : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                }`}
              >
                {ms.iemScreen.detailPeqDraftLabel}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPeqSource('confirmed');
                  if (latestSession.peqSnapshot) {
                    setLocalMode(latestSession.peqSnapshot.mode);
                  }
                }}
                className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
                  peqSource === 'confirmed'
                    ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                    : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                }`}
              >
                {ms.iemScreen.detailPeqConfirmedLabel}
              </button>
            </div>
          )}

          {/* Full Personal PEQ Card */}
          <PersonalPEQCard
            iemId={record.id}
            iemName={record.name}
            isActiveIem={canLivePreview}
            jointControl={canLivePreview ? jointControl : undefined}
            layer0Filters={cardLayer0}
            layerA={cardLayerA}
            layerBFilters={cardLayerB}
            freqs={dspFreqs}
            sampleRate={
              viewingConfirmed && latestSession.peqSnapshot
                ? latestSession.peqSnapshot.sampleRate
                : state.engineStatus.sampleRate
            }
            mode={cardMode}
            onModeChange={(nextMode) => {
              if (canLivePreview) {
                setConsolidationMode(nextMode);
              } else {
                setLocalMode(nextMode);
              }
            }}
            constraints={canLivePreview ? state.exportConstraints : undefined}
            onConstraintsChange={canLivePreview ? setExportConstraints : undefined}
            preview10Band={canLivePreview ? state.preview10Band : false}
            onPreview10BandChange={
              canLivePreview
                ? (enabled) => {
                    setAuditionMode('tuned');
                    setPreview10Band(enabled);
                  }
                : undefined
            }
            sourceLabel={
              latestSession
                ? viewingConfirmed
                  ? ms.iemScreen.detailPeqConfirmedLabel
                  : ms.iemScreen.detailPeqDraftLabel
                : undefined
            }
            frozenSnapshot={viewingConfirmed ? latestSession.peqSnapshot : undefined}
          />

          {/* Primary Actions */}
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => void handleTuneNow()}
              className="w-full min-h-[48px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14.5px] font-semibold active:scale-[0.98] transition"
            >
              {ms.iemScreen.tuneNowButton}
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = record;
                  handleClose();
                  onEdit(target);
                }}
                className="min-h-[44px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[12.5px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] transition"
              >
                {ms.iemScreen.editButton}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen((v) => !v)}
                className="min-h-[44px] rounded-full bg-[var(--color-signal)]/12 border border-[var(--color-signal)]/30 text-[12.5px] font-medium text-[var(--color-signal)] hover:bg-[var(--color-signal)]/20 transition"
              >
                {ms.iemScreen.deleteButton}
              </button>
            </div>
          </div>

          {/* Inline Delete Confirmation */}
          {confirmDeleteOpen && (
            <div className="rounded-[20px] bg-[var(--color-signal)]/10 border border-[var(--color-signal)]/30 p-3.5 space-y-2.5">
              <div className="text-[13px] font-semibold text-[var(--color-signal)]">
                {ms.iemScreen.deleteConfirmTitle}
              </div>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => void handleDelete(true)}
                  className="w-full min-h-[42px] rounded-full bg-[var(--color-signal)] text-white text-[12.5px] font-semibold"
                >
                  {ms.iemScreen.deleteCascadeSessions}
                </button>
                {sortedSessions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(false)}
                    className="w-full min-h-[42px] rounded-full bg-[var(--color-surface-2)] text-[12.5px] font-medium text-[var(--color-text-primary)]"
                  >
                    {ms.iemScreen.deleteKeepSessions}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Confirmed Session History */}
          <section className="space-y-2 pt-1">
            <div className="flex items-center justify-between">
              <h2 className="bl-mono-label">{ms.iemScreen.sessionHistoryHeading}</h2>
              <span className="font-mono text-[11px] tabular-nums text-[var(--color-text-muted)]">
                {sortedSessions.length}
              </span>
            </div>

            {sortedSessions.length === 0 ? (
              <p className="rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3.5 py-3 text-[12px] text-[var(--color-text-muted)] text-center">
                {ms.iemScreen.sessionEmpty}
              </p>
            ) : (
              <div className="space-y-2">
                {sortedSessions.map((sess) => {
                  const isUsedInMySound = sess.sessionId === latestSessionId;
                  const hasMismatch =
                    currentRigChecksum !== null &&
                    sess.targetChecksum !== null &&
                    sess.targetChecksum !== currentRigChecksum;

                  return (
                    <div
                      key={sess.sessionId}
                      className="rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11.5px] font-medium tabular-nums text-[var(--color-text-primary)]">
                          {formatDate(sess.confirmedAt, locale)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void deleteSessionRecord(sess.sessionId)}
                          className="text-[11px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-signal)] transition"
                        >
                          {ms.iemScreen.deleteSessionButton}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-medium">
                        {isUsedInMySound && (
                          <span className="rounded-full bg-[var(--color-verified)]/14 text-[var(--color-verified)] px-2 py-0.5">
                            {ms.iemScreen.usedInMySoundPill}
                          </span>
                        )}
                        <span className="rounded-full bg-[var(--color-surface-2)] text-[var(--color-text-muted)] px-2 py-0.5 tabular-nums">
                          {sess.blindVerified
                            ? ms.iemScreen.blindVerifiedTag
                            : ms.iemScreen.unverifiedTag}{' '}
                          · w={sess.qualityWeight.toFixed(1)}
                        </span>
                        <span className="rounded-full bg-[var(--color-surface-2)] text-[var(--color-text-muted)] px-2 py-0.5 tabular-nums">
                          {sess.consolidatedBandCount}/10 Band · {sess.consolidatedPreampDb.toFixed(1)} dB
                        </span>
                        {hasMismatch && (
                          <span className="rounded-full bg-[var(--color-caution)]/15 text-[var(--color-caution)] px-2 py-0.5">
                            {ms.iemScreen.mismatchTag}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}
    </BottomSheet>
  );
}
