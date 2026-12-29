import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { FRCurve, RigType } from '../types/index.ts';
import {
  parseFRText,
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

/**
 * Create / Edit / Re-import FR bottom sheet for the IEM collection.
 * Supports New IEM AutoEQ toward rig-isolated dampened My Sound.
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
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const rigInfo = useMemo(() => getMySoundForRig(rigType), [getMySoundForRig, rigType]);
  const targetRef = rigInfo.targetRef;
  const mySoundIemCount = rigInfo.result?.iemCount ?? 0;
  const canUseMySound = !targetRef.isPlaceholder && mySoundIemCount >= 1;

  useEffect(() => {
    if (!open) return;
    setFormError(null);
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
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setFormError(null);
      const text = await file.text();
      const inferred = file.name.replace(/\.(txt|csv)$/i, '').trim();
      const curve = parseFRText(text, { rigType, sourceName: inferred });
      setParsedFR(curve);
      setFrLabel(file.name);
      if (!name.trim() && inferred) {
        setName(inferred);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : ms.iemScreen.errorReadFr);
    }
  };

  const rigChangedWithHistory =
    Boolean(editingRecord) && hasConfirmedSessions && editingRecord?.rigType !== rigType;
  const effectiveSelectedMode: StartingBaseMode = canUseMySound ? startingMode : 'ief2025';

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
      title={editingRecord ? ms.iemScreen.addEditTitleEdit : ms.iemScreen.addEditTitleNew}
      closeAriaLabel={ms.iemScreen.addEditCloseAria}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor="add-edit-iem-name"
            className="block text-[12px] font-medium text-[var(--color-text-muted)]"
          >
            {ms.iemScreen.nameLabel}
          </label>
          <input
            id="add-edit-iem-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={ms.iemScreen.namePlaceholder}
            className="w-full h-11 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 text-[14px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)]/60 outline-none focus:border-[var(--color-accent)]"
          />
        </div>

        <div className="space-y-1.5">
          <span className="block text-[12px] font-medium text-[var(--color-text-muted)]">
            {ms.iemScreen.rigLabel}
          </span>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
            {RIG_OPTIONS.map((rig) => (
              <button
                key={rig}
                type="button"
                aria-pressed={rigType === rig}
                onClick={() => handleRigSelect(rig)}
                className={`py-2 rounded-lg text-[12px] font-medium transition ${
                  rigType === rig
                    ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {ms.rigs[rig]}
              </button>
            ))}
          </div>
        </div>

        {rigChangedWithHistory && (
          <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[11px] leading-snug text-[var(--color-caution)]">
            {ms.iemScreen.rigChangeNotice}
          </div>
        )}

        {targetRef.isPlaceholder && (
          <div className="rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3 py-2 text-[11px] leading-snug text-[var(--color-text-muted)]">
            {ms.iemScreen.placeholderTargetNotice(ms.rigs[rigType])}
          </div>
        )}

        {/* Phase 5: Rig-Isolated Starting AutoEQ Base Selector (only when same-rig My Sound >= 1 IEM) */}
        {canUseMySound && (
          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-[var(--color-text-muted)]">
              {ms.iemScreen.startingModeLabel}
            </span>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)]">
              <button
                type="button"
                aria-pressed={effectiveSelectedMode === 'ief2025'}
                onClick={() => setStartingMode('ief2025')}
                className={`py-2 rounded-lg text-[12px] font-medium transition ${
                  effectiveSelectedMode === 'ief2025'
                    ? 'bg-[var(--color-surface-1)] text-[var(--color-text-primary)] border border-white/[0.12]'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {ms.iemScreen.startingModeIef2025}
              </button>
              <button
                type="button"
                aria-pressed={effectiveSelectedMode === 'mySound'}
                onClick={() => setStartingMode('mySound')}
                className={`py-2 rounded-lg text-[12px] font-medium tabular-nums transition ${
                  effectiveSelectedMode === 'mySound'
                    ? 'bg-[var(--color-accent-solid)] text-white'
                    : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)]'
                }`}
              >
                {ms.iemScreen.startingModeMySound(mySoundIemCount)}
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

        <div className="space-y-1.5">
          <span className="block text-[12px] font-medium text-[var(--color-text-muted)]">
            {ms.iemScreen.frFileLabel}
          </span>
          <input
            ref={fileInputRef}
            type="file"
            aria-label={ms.iemScreen.frFileLabel}
            accept=".txt,.csv,text/plain,text/csv"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="w-full h-11 rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 flex items-center justify-between text-[13px] hover:border-white/20 transition"
          >
            <span className="truncate text-[var(--color-text-primary)]">
              {frLabel ?? ms.iemScreen.uploadFrButton}
            </span>
            {parsedFR ? (
              <span className="shrink-0 rounded-full bg-[var(--color-verified)]/15 text-[var(--color-verified)] px-2 py-0.5 text-[10px] font-medium">
                {ms.iemScreen.frLoadedBadge}
              </span>
            ) : (
              <span className="shrink-0 text-[12px] font-medium text-[var(--color-accent)]">
                {ms.iemScreen.pickFileAction}
              </span>
            )}
          </button>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="add-edit-iem-notes"
            className="block text-[12px] font-medium text-[var(--color-text-muted)]"
          >
            {ms.iemScreen.notesLabel}
          </label>
          <textarea
            id="add-edit-iem-notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={ms.iemScreen.notesPlaceholder}
            className="w-full rounded-xl bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-3.5 py-2.5 text-[13px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-muted)]/60 outline-none focus:border-[var(--color-accent)] resize-none"
          />
        </div>

        {formError && (
          <div className="rounded-xl bg-[var(--color-caution)]/12 border border-[var(--color-caution)]/30 px-3 py-2 text-[12px] text-[var(--color-caution)]">
            {formError}
          </div>
        )}

        <button
          type="button"
          disabled={saving || !parsedFR}
          onClick={() => void handleSubmit()}
          className="w-full h-12 rounded-2xl bg-[var(--color-accent-solid)] text-white text-[15px] font-semibold disabled:opacity-40 active:scale-[0.99] transition"
        >
          {ms.iemScreen.saveIemButton}
        </button>
      </div>
    </BottomSheet>
  );
}
