import { useMemo, useState } from 'react';
import {
  consolidatePEQ,
  createLogGrid,
  getTargetReferenceForRig,
} from '../dsp/index.ts';
import { computeTargetChecksum, type IEMRecord, type SessionRecord } from '../db/index.ts';
import { useAppStore } from '../store/appStore.tsx';
import { ms } from '../i18n/ms.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';

export interface IEMDetailSheetProps {
  record: IEMRecord | null;
  sessions: SessionRecord[];
  onClose: () => void;
  onEdit: (record: IEMRecord) => void;
}

const GRID = createLogGrid();

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString('ms-MY', {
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
 * Per-IEM inspector & confirmed session history bottom sheet.
 * Displays read-only compact PEQ summary (X/10 Band, Preamp) — full .txt/Wavelet export is Phase 5.
 */
export function IEMDetailSheet({
  record,
  sessions,
  onClose,
  onEdit,
}: IEMDetailSheetProps) {
  const { state, selectIem, deleteIemRecord, deleteSessionRecord } = useAppStore();
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const open = record !== null;

  const sortedSessions = useMemo(
    () => [...sessions].sort((a, b) => b.confirmedAt - a.confirmedAt),
    [sessions],
  );
  const latestSessionId = sortedSessions[0]?.sessionId ?? null;

  const peqSummary = useMemo(() => {
    if (!record) return null;
    return consolidatePEQ({
      layer0Filters: record.layer0Filters,
      layerA: record.draftLayerA,
      layerBFilters: record.draftLayerB,
      freqs: GRID,
      mode: 'full',
      sampleRate: state.engineStatus.sampleRate,
    });
  }, [record, state.engineStatus.sampleRate]);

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
    await deleteIemRecord(record.id, cascadeSessions);
    handleClose();
  };

  return (
    <BottomSheet
      open={open}
      title={record ? record.name : ms.iemScreen.detailTitle}
      closeAriaLabel={ms.iemScreen.detailCloseAria}
      onClose={handleClose}
    >
      {record && peqSummary && (
        <div className="space-y-4">
          {record.notes && (
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              {record.notes}
            </p>
          )}

          {/* Metadata Summary */}
          <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] divide-y divide-[var(--color-border-hairline)] text-[13px]">
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-[var(--color-text-muted)]">{ms.iemScreen.detailRig}</span>
              <span className="font-medium text-[var(--color-text-primary)]">
                {ms.rigs[record.rigType]}
              </span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-[var(--color-text-muted)]">
                {ms.iemScreen.detailTargetStatus}
              </span>
              <span className="font-medium text-[var(--color-text-primary)]">
                {rigTargetRef?.isPlaceholder
                  ? ms.header.badgeNeedsTarget(ms.rigs[record.rigType])
                  : ms.header.badgeJm1Base}
              </span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-[var(--color-text-muted)]">
                {ms.iemScreen.detailVolumeTrim}
              </span>
              <span className="font-medium tabular-nums text-[var(--color-text-primary)]">
                {record.listeningTrimDb <= -40
                  ? ms.iemScreen.detailVolumeMute
                  : `${record.listeningTrimDb.toFixed(1)} dB`}
              </span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-[var(--color-text-muted)]">{ms.iemScreen.detailLayerA}</span>
              <span className="text-[12px] font-medium tabular-nums text-[var(--color-text-primary)]">
                B {fmtSigned(record.draftLayerA.bass)} · T {fmtSigned(record.draftLayerA.tilt)} · V{' '}
                {fmtSigned(record.draftLayerA.vocal)} · A {fmtSigned(record.draftLayerA.air)}
              </span>
            </div>
            <div className="flex items-center justify-between px-3.5 py-2.5">
              <span className="text-[var(--color-text-muted)]">{ms.iemScreen.detailLayerB}</span>
              <span className="font-medium tabular-nums text-[var(--color-text-primary)]">
                {record.draftLayerB.length}/10
              </span>
            </div>
          </div>

          {/* Read-Only Compact PEQ Summary (Export UI stays in Phase 5) */}
          <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3.5 space-y-2">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-[var(--color-text-muted)]">
                {ms.iemScreen.detailPeqSummary}
              </span>
              <div className="flex items-center gap-2 tabular-nums font-semibold">
                <span className="text-[var(--color-text-primary)]">
                  {ms.confirmSheet.bandsValue(peqSummary.bandCount, peqSummary.maxBands)}
                </span>
                <span className="text-white/20">·</span>
                <span
                  className={
                    peqSummary.headroomWarning
                      ? 'text-[var(--color-caution)]'
                      : 'text-[var(--color-text-primary)]'
                  }
                >
                  Preamp {peqSummary.preampDb.toFixed(1)} dB
                </span>
              </div>
            </div>
            {peqSummary.headroomWarning && (
              <p className="text-[11px] leading-snug text-[var(--color-caution)]">
                {ms.confirmSheet.headroomWarning}
              </p>
            )}
            <p className="text-[11px] text-[var(--color-text-muted)]">
              {ms.iemScreen.detailPeqPhase5Note}
            </p>
          </div>

          {/* Primary Actions */}
          <div className="space-y-2">
            <button
              type="button"
              onClick={() => void handleTuneNow()}
              className="w-full h-11 rounded-xl bg-[var(--color-accent)] text-white text-[14px] font-semibold active:scale-[0.99] transition"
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
                className="h-10 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[12px] font-medium text-[var(--color-text-primary)] hover:bg-white/[0.08] transition"
              >
                {ms.iemScreen.editButton}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen((v) => !v)}
                className="h-10 rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 text-[12px] font-medium text-[var(--color-caution)] hover:bg-[var(--color-caution)]/20 transition"
              >
                {ms.iemScreen.deleteButton}
              </button>
            </div>
          </div>

          {/* Inline Delete Confirmation */}
          {confirmDeleteOpen && (
            <div className="rounded-xl bg-[var(--color-caution)]/10 border border-[var(--color-caution)]/30 p-3.5 space-y-2.5">
              <div className="text-[13px] font-semibold text-[var(--color-caution)]">
                {ms.iemScreen.deleteConfirmTitle}
              </div>
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => void handleDelete(true)}
                  className="w-full h-10 rounded-lg bg-[var(--color-caution)] text-black text-[12px] font-semibold"
                >
                  {ms.iemScreen.deleteCascadeSessions}
                </button>
                {sortedSessions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(false)}
                    className="w-full h-10 rounded-lg bg-[var(--color-surface-2)] text-[12px] font-medium text-[var(--color-text-primary)]"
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
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-text-muted)]">
                {ms.iemScreen.sessionHistoryHeading}
              </h2>
              <span className="text-[11px] tabular-nums text-[var(--color-text-muted)]">
                {sortedSessions.length}
              </span>
            </div>

            {sortedSessions.length === 0 ? (
              <p className="rounded-xl bg-[var(--color-surface-2)]/60 border border-[var(--color-border-hairline)] px-3.5 py-3 text-[12px] text-[var(--color-text-muted)] text-center">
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
                      className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-medium tabular-nums text-[var(--color-text-primary)]">
                          {formatDate(sess.confirmedAt)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void deleteSessionRecord(sess.sessionId)}
                          className="text-[11px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-caution)] transition"
                        >
                          {ms.iemScreen.deleteSessionButton}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium">
                        {isUsedInMySound && (
                          <span className="rounded-full bg-[var(--color-verified)]/15 text-[var(--color-verified)] px-2 py-0.5">
                            {ms.iemScreen.usedInMySoundPill}
                          </span>
                        )}
                        <span className="rounded-full bg-white/[0.08] text-[var(--color-text-muted)] px-2 py-0.5 tabular-nums">
                          {sess.blindVerified
                            ? ms.iemScreen.blindVerifiedTag
                            : ms.iemScreen.unverifiedTag}{' '}
                          · w={sess.qualityWeight.toFixed(1)}
                        </span>
                        <span className="rounded-full bg-white/[0.08] text-[var(--color-text-muted)] px-2 py-0.5 tabular-nums">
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
