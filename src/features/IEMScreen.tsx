import { useEffect, useMemo, useState } from 'react';
import type { IEMRecord } from '../db/index.ts';
import { useAppStore, type NewIemWizardPreset } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { AddEditIEMSheet } from './AddEditIEMSheet.tsx';
import { IEMDetailSheet } from './IEMDetailSheet.tsx';

/**
 * Full Tab 2: IEM Collection Management backed by IndexedDB (Dexie.js).
 * Supports seamless IEM switching (preserving per-IEM listeningTrimDb & Layer 0/A/B),
 * FR import/re-import, New IEM AutoEQ toward My Sound, session history, and transactional delete.
 */
export function IEMScreen() {
  const {
    state,
    selectIem,
    newIemWizardPreset,
    clearNewIemWizardPreset,
  } = useAppStore();
  const { t: ms } = useI18n();

  const [addEditOpen, setAddEditOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<IEMRecord | null>(null);
  const [wizardPreset, setWizardPreset] = useState<NewIemWizardPreset | null>(null);
  const [detailIemId, setDetailIemId] = useState<string | null>(null);

  // Consume cross-tab wizard launch requests (e.g. from MySoundScreen "AutoEQ IEM Baru ke My Sound")
  useEffect(() => {
    if (!newIemWizardPreset) return;
    setEditingRecord(null);
    setWizardPreset(newIemWizardPreset);
    setAddEditOpen(true);
    clearNewIemWizardPreset();
  }, [newIemWizardPreset, clearNewIemWizardPreset]);

  const sessionsByIem = useMemo(() => {
    const map = new Map<string, typeof state.sessions>();
    for (const s of state.sessions) {
      const list = map.get(s.iemId) ?? [];
      list.push(s);
      map.set(s.iemId, list);
    }
    return map;
  }, [state.sessions]);

  const confirmedIemCount = useMemo(() => {
    let count = 0;
    for (const iem of state.iems) {
      if ((sessionsByIem.get(iem.id)?.length ?? 0) > 0) count++;
    }
    return count;
  }, [state.iems, sessionsByIem]);

  const detailRecord = useMemo(
    () => (detailIemId ? state.iems.find((i) => i.id === detailIemId) ?? null : null),
    [detailIemId, state.iems],
  );

  const openAddNew = () => {
    setEditingRecord(null);
    setWizardPreset(null);
    setAddEditOpen(true);
  };

  const openEdit = (rec: IEMRecord) => {
    setEditingRecord(rec);
    setWizardPreset(null);
    setAddEditOpen(true);
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Header Row */}
      <div className="shrink-0 flex items-center justify-between gap-3 px-5 pt-2 pb-3">
        <div>
          <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--color-text-primary)]">
            {ms.iemScreen.title}
          </h1>
          <p className="text-[12px] text-[var(--color-text-muted)]">
            {ms.iemScreen.countSubtitle(state.iems.length, confirmedIemCount)}
          </p>
        </div>

        <button
          type="button"
          onClick={openAddNew}
          className="h-10 px-4 rounded-full bg-[var(--color-accent-solid)] text-white text-[13px] font-semibold active:scale-[0.97] transition shrink-0"
        >
          {ms.iemScreen.addButton}
        </button>
      </div>

      {/* Scrollable IEM List */}
      <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-5 space-y-2.5">
        {state.iems.length === 0 ? (
          <section className="mt-6 rounded-2xl bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-6 text-center space-y-3">
            <h2 className="text-[16px] font-semibold text-[var(--color-text-primary)]">
              {ms.iemScreen.emptyTitle}
            </h2>
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              {ms.iemScreen.emptyBody}
            </p>
            <button
              type="button"
              onClick={openAddNew}
              className="mt-2 h-11 px-5 rounded-xl bg-[var(--color-accent-solid)] text-white text-[14px] font-semibold active:scale-[0.98] transition"
            >
              {ms.iemScreen.addButton}
            </button>
          </section>
        ) : (
          state.iems.map((iem) => {
            const isActive = state.activeIem.id === iem.id;
            const iemSessions = sessionsByIem.get(iem.id) ?? [];
            const sessionCount = iemSessions.length;
            const layerBCount = iem.draftLayerB.filter((f) => f.enabled).length;

            return (
              <div
                key={iem.id}
                className={`rounded-2xl border transition flex items-stretch overflow-hidden ${
                  isActive
                    ? 'bg-[var(--color-surface-2)] border-[var(--color-accent)]/45'
                    : 'bg-[var(--color-surface-1)] border-[var(--color-border-hairline)]'
                }`}
              >
                {/* Main Touch Area: Switch Active IEM & Jump to Laras */}
                <button
                  type="button"
                  onClick={() => void selectIem(iem.id, true)}
                  className="flex-1 min-w-0 min-h-[68px] px-4 py-3 text-left flex flex-col justify-center gap-1.5 active:bg-white/[0.03] transition"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--color-text-primary)] truncate">
                      {iem.name}
                    </span>
                    {isActive && (
                      <span className="shrink-0 rounded-full bg-[var(--color-accent)]/20 text-[var(--color-accent)] px-2 py-0.5 text-[10px] font-semibold">
                        {ms.iemScreen.activePill}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
                    <span className="rounded-md bg-white/[0.08] text-[var(--color-text-muted)] px-1.5 py-0.5">
                      {ms.rigShort[iem.rigType]}
                    </span>

                    {iem.startingMode === 'mySound' && (
                      <span className="rounded-md bg-[var(--color-accent)]/15 text-[var(--color-accent)] px-1.5 py-0.5">
                        {ms.header.badgeMySoundBase}
                      </span>
                    )}

                    {sessionCount > 0 ? (
                      <span className="inline-flex items-center gap-1 text-[var(--color-verified)]">
                        <span
                          className="h-1.5 w-1.5 rounded-full bg-[var(--color-verified)]"
                          aria-hidden="true"
                        />
                        {sessionCount === 1
                          ? ms.iemScreen.sessionsSingle
                          : ms.iemScreen.sessionsMulti(sessionCount)}
                      </span>
                    ) : (
                      <span className="text-[var(--color-text-muted)]">
                        {ms.iemScreen.draftPill}
                      </span>
                    )}

                    {layerBCount > 0 && (
                      <span className="rounded-md bg-[var(--color-caution)]/12 text-[var(--color-caution)] px-1.5 py-0.5">
                        {ms.iemScreen.layerBPill(layerBCount)}
                      </span>
                    )}
                  </div>
                </button>

                {/* Detail Sheet Chevron Button (>= 44px touch target) */}
                <button
                  type="button"
                  onClick={() => setDetailIemId(iem.id)}
                  aria-label={`Butiran ${iem.name}`}
                  className="w-12 shrink-0 border-l border-[var(--color-border-hairline)] flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-white/[0.04] transition"
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M6 3.5L10.5 8L6 12.5"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
            );
          })
        )}
      </div>

      <AddEditIEMSheet
        open={addEditOpen}
        editingRecord={editingRecord}
        hasConfirmedSessions={
          editingRecord ? (sessionsByIem.get(editingRecord.id)?.length ?? 0) > 0 : false
        }
        initialPreset={wizardPreset}
        onClose={() => {
          setAddEditOpen(false);
          setWizardPreset(null);
        }}
        onSaved={(saved, isNew) => {
          if (isNew) {
            setDetailIemId(saved.id);
          }
        }}
      />

      <IEMDetailSheet
        record={detailRecord}
        sessions={detailRecord ? sessionsByIem.get(detailRecord.id) ?? [] : []}
        onClose={() => setDetailIemId(null)}
        onEdit={openEdit}
      />
    </div>
  );
}
