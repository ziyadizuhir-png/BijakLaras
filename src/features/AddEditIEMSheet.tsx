import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { FRCurve, RigType } from '../types/index.ts';
import {
  averageLeftRightFR,
  parseFRText,
  type AverageLRResult,
  type StartingBaseMode,
} from '../dsp/index.ts';
import { deserializeFRCurve, type IEMRecord } from '../db/index.ts';
import { useAppStore, type NewIemWizardPreset } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { BottomSheet } from '../components/BottomSheet.tsx';

export interface AddEditIEMSheetProps {
  open: boolean;
  editingRecord: IEMRecord | null;
  hasConfirmedSessions: boolean;
  initialPreset?: NewIemWizardPreset | null;
  onClose: () => void;
  onSaved?: (record: IEMRecord, isNew: boolean) => void;
}

const RIG_OPTIONS: RigType[] = ['BK-5128', 'IEC-711', 'OTHER'];

function inferIemNameFromFilename(filename: string): string {
  return filename
    .replace(/\.(txt|csv)$/i, '')
    .replace(/(?:[\s_-]+\(?[LR]\)?|\([LR]\))$/i, '')
    .trim();
}

/**
 * Create / Edit / Re-import FR bottom sheet for the IEM collection.
 * Supports New IEM AutoEQ toward rig-isolated dampened My Sound and L+R FR averaging.
 */
export function AddEditIEMSheet({
  open,
  editingRecord,
  hasConfirmedSessions,
  initialPreset = null,
  onClose,
  onSaved,
}: AddEditIEMSheetProps) {
  const { getMySoundForRig, saveIemRecord } = useAppStore();
  const { t: ms } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState('');
  const [rigType, setRigType] = useState<RigType>('BK-5128');
  const [startingMode, setStartingMode] = useState<StartingBaseMode>('ief2025');
  const [notes, setNotes] = useState('');
  const [parsedFR, setParsedFR] = useState<FRCurve | null>(null);
  const [frLabel, setFrLabel] = useState<string | null>(null);
  const [lrInfo, setLrInfo] = useState<AverageLRResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const rigInfo = useMemo(() => getMySoundForRig(rigType), [getMySoundForRig, rigType]);
  const targetRef = rigInfo.targetRef;
  const mySoundIemCount = rigInfo.result?.iemCount ?? 0;
  const canUseMySound = !targetRef.isPlaceholder && mySoundIemCount >= 1;

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setLrInfo(null);
    setSaving(false);
    if (editingRecord) {
      setName(editingRecord.name);
      setRigType(editingRecord.rigType);
      setStartingMode(editingRecord.startingMode ?? 'ief2025');
      setNotes(editingRecord.notes);
      try {
        setParsedFR(deserializeFRCurve(editingRecord.rawFR));
        setFrLabel(editingRecord.rawFR.sourceName ?? editingRecord.name);
      } catch {
        setParsedFR(null);
        setFrLabel(null);
      }
    } else {
      const nextRig = initialPreset?.rigType ?? 'BK-5128';
      const nextRigInfo = getMySoundForRig(nextRig);
      const nextCount = nextRigInfo.result?.iemCount ?? 0;
      const nextCanUse = !nextRigInfo.targetRef.isPlaceholder && nextCount >= 1;
      const defaultMode: StartingBaseMode =
        nextCanUse && (initialPreset?.startingMode === 'mySound' || nextCount >= 3)
          ? 'mySound'
          : 'ief2025';
      setName('');
      setRigType(nextRig);
      setStartingMode(defaultMode);
      setNotes('');
      setParsedFR(null);
      setFrLabel(null);
    }
  }, [open, editingRecord, initialPreset, getMySoundForRig]);

  const handleRigSelect = (nextRig: RigType) => {
    setRigType(nextRig);
    if (!editingRecord) {
      const nextInfo = getMySoundForRig(nextRig);
      const nextCount = nextInfo.result?.iemCount ?? 0;
      const nextCanUse = !nextInfo.targetRef.isPlaceholder && nextCount >= 1;
      setStartingMode(nextCanUse && nextCount >= 3 ? 'mySound' : 'ief2025');
    } else {
      const nextInfo = getMySoundForRig(nextRig);
      if (nextInfo.targetRef.isPlaceholder || (nextInfo.result?.iemCount ?? 0) < 1) {
        setStartingMode('ief2025');
      }
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    try {
      setFormError(null);
      if (files.length > 2) throw new Error(ms.iemScreen.frLrHint);
      if (files.length === 1) {
        const file = files[0]!;
        const text = await file.text();
        const inferred = inferIemNameFromFilename(file.name);
        const curve = parseFRText(text, { rigType, sourceName: inferred || file.name });
        setParsedFR(curve);
        setFrLabel(file.name);
        setLrInfo(null);
        if (!name.trim() && inferred) {
          setName(inferred);
        }
      } else {
        const [fileA, fileB] = files;
        const [textA, textB] = await Promise.all([fileA!.text(), fileB!.text()]);
        const inferred = inferIemNameFromFilename(fileA!.name) || inferIemNameFromFilename(fileB!.name);
        const curveA = parseFRText(textA, { rigType, sourceName: fileA!.name });
        const curveB = parseFRText(textB, { rigType, sourceName: fileB!.name });
        const averaged = averageLeftRightFR(curveA, curveB, inferred || `${fileA!.name} + ${fileB!.name}`);
        setParsedFR(averaged.curve);
        setLrInfo(averaged);
        setFrLabel(`${fileA!.name} + ${fileB!.name}`);
        if (!name.trim() && inferred) {
          setName(inferred);
        }
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : ms.iemScreen.errorReadFr);
    }
  };

  const rigChangedWithHistory =
    Boolean(editingRecord) && hasConfirmedSessions && editingRecord?.rigType !== rigType;
  const hasSavedStart = editingRecord?.rigType === rigType && editingRecord.startingMode === 'mySound';
  const effectiveSelectedMode: StartingBaseMode = canUseMySound || hasSavedStart ? startingMode : 'ief2025';

  const handleSubmit = async () => {
    if (!parsedFR) {
      setFormError(ms.iemScreen.errorMissingFr);
      return;
    }
    if (!name.trim()) {
      setFormError(ms.iemScreen.errorMissingName);
      return;
    }
    setSaving(true);
    try {
      const curveWithRig: FRCurve = {
        ...parsedFR,
        rigType,
        sourceName: name.trim(),
      };
      const saved = await saveIemRecord({
        id: editingRecord?.id,
        name: name.trim(),
        rigType,
        notes: notes.trim(),
        rawFR: curveWithRig,
        startingMode: effectiveSelectedMode,
      });
      onClose();
      onSaved?.(saved, !editingRecord);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : ms.iemScreen.errorSaveIem);
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      eyebrow="IMPORT FR LOKAL"
      title={editingRecord ? ms.iemScreen.addEditTitleEdit : ms.iemScreen.addEditTitleNew}
      closeAriaLabel={ms.iemScreen.addEditCloseAria}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="rounded-[22px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="add-edit-iem-name" className="block bl-mono-label">
              {ms.iemScreen.nameLabel}
            </label>
            <input
              id="add-edit-iem-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={ms.iemScreen.namePlaceholder}
              className="w-full h-11 rounded-[14px] bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 text-[14px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-dim)] outline-none focus:border-[var(--color-border-strong)]"
            />
          </div>

          <div className="space-y-1.5">
            <span className="block bl-mono-label">{ms.iemScreen.rigLabel}</span>
            <div className="grid grid-cols-3 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
              {RIG_OPTIONS.map((rig) => (
                <button
                  key={rig}
                  type="button"
                  aria-pressed={rigType === rig}
                  onClick={() => handleRigSelect(rig)}
                  className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
                    rigType === rig
                      ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                      : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {ms.rigShort[rig]}
                </button>
              ))}
            </div>
          </div>

          {rigChangedWithHistory && (
            <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[11.5px] leading-snug text-[var(--color-caution)]">
              {ms.iemScreen.rigChangeNotice}
            </div>
          )}

          {targetRef.isPlaceholder && (
            <div className="rounded-2xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 text-[11.5px] leading-snug text-[var(--color-text-muted)]">
              {ms.iemScreen.placeholderTargetNotice(ms.rigs[rigType])}
            </div>
          )}

          {/* A saved My Sound profile can still switch back to IEF for a fresh fit. */}
          {(canUseMySound || hasSavedStart) && (
            <div className="space-y-1.5">
              <span className="block bl-mono-label">{ms.iemScreen.startingModeLabel}</span>
              <div className="grid grid-cols-2 gap-0.5 p-[3px] rounded-[15px] bg-[var(--color-canvas)] border border-[var(--color-border-hairline)]">
                <button
                  type="button"
                  aria-pressed={effectiveSelectedMode === 'ief2025'}
                  onClick={() => setStartingMode('ief2025')}
                  className={`min-h-[36px] rounded-[11px] text-[12px] transition ${
                    effectiveSelectedMode === 'ief2025'
                      ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                      : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {ms.iemScreen.startingModeIef2025}
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveSelectedMode === 'mySound'}
                  onClick={() => setStartingMode('mySound')}
                  className={`min-h-[36px] rounded-[11px] text-[12px] tabular-nums transition ${
                    effectiveSelectedMode === 'mySound'
                      ? 'bg-[var(--color-paper)] text-[var(--color-canvas)] font-semibold'
                      : 'text-[var(--color-text-muted)] font-medium hover:text-[var(--color-text-primary)]'
                  }`}
                >
                  {ms.iemScreen.startingModeMySound(mySoundIemCount || editingRecord?.startingMySoundCount || 0)}
                </button>
              </div>

              {mySoundIemCount < 3 && (
                <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
                  {ms.iemScreen.startingModeBuildingHint}
                </p>
              )}

              {effectiveSelectedMode === 'mySound' && (
                <p className="text-[11px] leading-snug text-[var(--color-text-muted)]">
                  {ms.iemScreen.startingModeEarCheckHint}
                </p>
              )}
            </div>
          )}

          {/* Dashed Local FR Dropzone (supports 1 file or 2 L+R files for automatic averaging) */}
          <div className="space-y-1.5">
            <span className="block bl-mono-label">{ms.iemScreen.frFileLabel}</span>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              aria-label={ms.iemScreen.frFileLabel}
              accept=".txt,.csv,text/plain,text/csv"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full rounded-[18px] border border-dashed border-[var(--color-border-strong)] bg-[var(--color-paper)]/[0.02] hover:bg-[var(--color-paper)]/[0.04] px-4 py-4 flex flex-col items-center justify-center gap-1.5 text-center transition active:scale-[0.99]"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M12 15V4M7.5 8.5L12 4L16.5 8.5M5 18.5H19"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="text-[13.5px] font-semibold text-[var(--color-text-primary)] truncate max-w-full">
                {frLabel ?? ms.iemScreen.uploadFrButton}
              </span>
              {parsedFR ? (
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  <span className="rounded-full bg-[var(--color-verified)]/14 border border-[var(--color-verified)]/30 text-[var(--color-verified)] px-2.5 py-0.5 font-mono text-[10px] font-medium">
                    {ms.iemScreen.frLoadedBadge}
                  </span>
                  {lrInfo && (
                    <span
                      className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-medium tabular-nums border ${
                        lrInfo.hasImbalanceWarning
                          ? 'bg-[var(--color-caution)]/14 border-[var(--color-caution)]/35 text-[var(--color-caution)]'
                          : 'bg-[var(--color-surface-2)] border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                      }`}
                    >
                      {ms.iemScreen.frLrAveragedBadge(lrInfo.maxImbalanceDb)}
                    </span>
                  )}
                </div>
              ) : (
                <span className="text-[11.5px] text-[var(--color-text-muted)]">
                  {ms.iemScreen.pickFileAction} · {ms.iemScreen.frLrHint}
                </span>
              )}
            </button>
            {parsedFR?.lr && (
              <label className="min-h-11 flex items-center gap-2 text-xs text-[var(--color-text-muted)]">
                <input type="checkbox" checked={parsedFR.lr.weighting}
                  onChange={e => setParsedFR({...parsedFR,
                    lr: {differenceDb: parsedFR.lr!.differenceDb, weighting: e.target.checked}})} />
                {ms.iemScreen.lrWeighting}
              </label>
            )}
            {lrInfo?.hasImbalanceWarning && (
              <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[11.5px] leading-snug text-[var(--color-caution)]">
                {ms.iemScreen.frLrImbalanceWarning(lrInfo.maxImbalanceDb, lrInfo.imbalanceFreqHz)}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="add-edit-iem-notes" className="block bl-mono-label">
              {ms.iemScreen.notesLabel}
            </label>
            <textarea
              id="add-edit-iem-notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={ms.iemScreen.notesPlaceholder}
              className="w-full rounded-[14px] bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 text-[13px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-dim)] outline-none focus:border-[var(--color-border-strong)] resize-none"
            />
          </div>
        </div>

        {formError && (
          <div className="rounded-2xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3.5 py-2.5 text-[12px] text-[var(--color-caution)]">
            {formError}
          </div>
        )}

        <button
          type="button"
          disabled={saving || !parsedFR}
          onClick={() => void handleSubmit()}
          className="w-full min-h-[50px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[15px] font-semibold disabled:opacity-35 active:scale-[0.98] transition"
        >
          {ms.iemScreen.saveIemButton}
        </button>
      </div>
    </BottomSheet>
  );
}
