import { useEffect, useMemo, useState } from 'react';
import type { IEMRecord, SessionRecord } from '../db/index.ts';
import { useAppStore, type NewIemWizardPreset } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { SoundprintAppIcon } from '../components/SoundprintMark.tsx';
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
    setActiveTab,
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
    const map = new Map<string, SessionRecord[]>();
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

  const activeSavedRecord = useMemo(
    () => (state.activeIem.id ? state.iems.find((i) => i.id === state.activeIem.id) ?? null : null),
    [state.activeIem.id, state.iems],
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
      <div className="shrink-0 flex items-center justify-between gap-3 px-4 pt-1 pb-3">
        <div>
          <div className="bl-mono-label">RIG-ISOLATED</div>
          <h1 className="text-[24px] font-semibold tracking-[-0.03em] leading-tight text-[var(--color-text-primary)] mt-0.5">
            {ms.iemScreen.title}
          </h1>
          <p className="text-[12px] text-[var(--color-text-muted)] mt-0.5">
            {ms.iemScreen.countSubtitle(state.iems.length, confirmedIemCount)}
          </p>
        </div>

        <button
          type="button"
          onClick={openAddNew}
          aria-label={ms.iemScreen.addButton}
          className="h-11 w-11 rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] flex items-center justify-center active:scale-95 transition shrink-0 shadow-sm"
        >
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 5V19M5 12H19"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      {/* Scrollable IEM List */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-5 space-y-3">
        {state.iems.length === 0 ? (
          <section className="mt-2 rounded-[24px] bg-[var(--color-surface-1)] bl-dot-matrix border border-[var(--color-border-hairline)] p-6 text-center flex flex-col items-center gap-3.5">
            <SoundprintAppIcon size={76} pulse={true} />
            <div className="space-y-1.5 max-w-[290px]">
              <div className="bl-mono-label">BIJAK LARAS · SOUNDPRINT</div>
              <h2 className="text-[20px] font-semibold tracking-[-0.025em] leading-snug text-[var(--color-text-primary)]">
                {ms.iemScreen.emptyTitle}
              </h2>
              <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
                {ms.iemScreen.emptyBody}
              </p>
            </div>
            <div className="w-full space-y-2 pt-2">
              <button
                type="button"
                onClick={openAddNew}
                className="w-full min-h-[48px] px-5 rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[14.5px] font-semibold active:scale-[0.98] transition"
              >
                {ms.iemScreen.addButton}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('laras')}
                className="w-full min-h-[44px] px-5 rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13.5px] font-medium text-[var(--color-text-primary)] active:scale-[0.98] transition"
              >
                {ms.mySoundScreen.goToLarasButton}
              </button>
            </div>
          </section>
        ) : (
          <>
            {/* Unified Collection Card */}
            <section className="rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] px-3.5 py-1 divide-y divide-[var(--color-border-hairline)]">
              {state.iems.map((iem) => {
                const isActive = state.activeIem.id === iem.id;
                const iemSessions = sessionsByIem.get(iem.id) ?? [];
                const sessionCount = iemSessions.length;
                const layerBCount = iem.draftLayerB.filter((f) => f.enabled).length;

                return (
                  <div key={iem.id} className="flex items-center gap-2 py-2.5">
                    {/* Main Touch Area: Switch Active IEM & Jump to Laras */}
                    <button
                      type="button"
                      onClick={() => void selectIem(iem.id, true)}
                      className="flex-1 min-w-0 min-h-[52px] flex items-center gap-3 text-left active:opacity-80 transition"
                    >
                      <span
                        className={`h-9 w-9 rounded-[11px] flex items-center justify-center shrink-0 transition ${
                          isActive
                            ? 'bg-[var(--color-paper)] text-[var(--color-canvas)]'
                            : 'bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[var(--color-text-muted)]'
                        }`}
                      >
                        {isActive ? (
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                            <path
                              d="M5 12.5L9.5 17L19 7.5"
                              stroke="currentColor"
                              strokeWidth="2.2"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            />
                          </svg>
                        ) : (
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                            <path
                              d="M5 13V11C5 7.13 8.13 4 12 4C15.87 4 19 7.13 19 11V13"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              strokeLinecap="round"
                            />
                            <rect x="3.5" y="13" width="3.5" height="6.5" rx="1.75" stroke="currentColor" strokeWidth="1.8" />
                            <rect x="17" y="13" width="3.5" height="6.5" rx="1.75" stroke="currentColor" strokeWidth="1.8" />
                          </svg>
                        )}
                      </span>

                      <span className="flex-1 min-w-0">
                        <span className="block text-[14.5px] font-semibold tracking-[-0.015em] text-[var(--color-text-primary)] truncate">
                          {iem.name}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11.5px] text-[var(--color-text-muted)]">
                          <span>{ms.rigShort[iem.rigType]}</span>
                          <span>·</span>
                          <span>
                            {iem.startingMode === 'mySound'
                              ? ms.header.badgeMySoundBase
                              : ms.header.badgeIefBase}
                          </span>
                          <span>·</span>
                          <span className={sessionCount > 0 ? 'text-[var(--color-text-primary)]/85' : ''}>
                            {sessionCount > 0
                              ? sessionCount === 1
                                ? ms.iemScreen.sessionsSingle
                                : ms.iemScreen.sessionsMulti(sessionCount)
                              : ms.iemScreen.draftPill}
                          </span>
                          {layerBCount > 0 && (
                            <>
                              <span>·</span>
                              <span className="text-[var(--color-caution)]">
                                {ms.iemScreen.layerBPill(layerBCount)}
                              </span>
                            </>
                          )}
                        </span>
                      </span>

                      {isActive && (
                        <span className="shrink-0 rounded-full bg-[var(--color-verified)]/14 border border-[var(--color-verified)]/30 text-[var(--color-verified)] px-2.5 py-0.5 font-mono text-[10px] font-medium tracking-[0.04em]">
                          {ms.iemScreen.activePill}
                        </span>
                      )}
                    </button>

                    {/* Detail Sheet Chevron Button (>= 44px touch target) */}
                    <button
                      type="button"
                      onClick={() => setDetailIemId(iem.id)}
                      aria-label={`Butiran ${iem.name}`}
                      className="h-11 w-11 shrink-0 rounded-xl flex items-center justify-center text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-2)] active:scale-95 transition"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                        <path
                          d="M9 6L15 12L9 18"
                          stroke="currentColor"
                          strokeWidth="1.9"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  </div>
                );
              })}
            </section>

            {/* Quick Active IEM Action Card */}
            {activeSavedRecord && (
              <section className="rounded-[24px] bg-[var(--color-surface-1)] border border-[var(--color-border-hairline)] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="bl-mono-label truncate">
                    {activeSavedRecord.name} · DETAIL
                  </span>
                  <span className="rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] px-2.5 py-0.5 font-mono text-[10px] text-[var(--color-text-muted)]">
                    {ms.rigShort[activeSavedRecord.rigType]}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDetailIemId(activeSavedRecord.id)}
                    className="min-h-[44px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] active:scale-[0.98] transition"
                  >
                    {ms.peqCard.title}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('laras')}
                    className="min-h-[44px] rounded-full bg-[var(--color-paper)] text-[var(--color-canvas)] text-[13px] font-semibold active:scale-[0.98] transition"
                  >
                    {ms.iemScreen.tuneNowButton}
                  </button>
                </div>
              </section>
            )}

            <button
              type="button"
              onClick={openAddNew}
              className="w-full min-h-[46px] rounded-full bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[13.5px] font-medium text-[var(--color-text-primary)] hover:bg-[var(--color-surface-3)] active:scale-[0.98] transition"
            >
              {ms.iemScreen.addButton} (.txt / .csv)
            </button>
          </>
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
