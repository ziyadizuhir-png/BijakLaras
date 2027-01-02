import { useCallback, type Dispatch, type RefObject } from 'react';
import type { PEQFilter, RigType, TargetKind } from '../types/index.ts';
import {
  fitAutoEQ,
  DEFAULT_DF_MODIFIER,
  DEFAULT_LAYER_A,
  getTargetReferenceForRig,
  parseCustomDFTarget,
  quantizeLayerA,
  resolveBaseTarget,
  type StartingBaseMode,
} from '../dsp/index.ts';
import { BijakLarasAudioEngine, BijakLarasSweepGenerator } from '../audio/index.ts';
import {
  computeTargetChecksum,
  deleteCustomTarget,
  deleteIEM,
  deleteSession,
  deserializeFRCurve,
  sanitizeListeningTrimDb,
  serializeFRCurve,
  setSetting,
  SETTING_KEYS,
  updateIEMDraft,
  upsertCustomTarget,
  upsertIEM,
  type CustomTargetRecord,
  type IEMRecord,
} from '../db/index.ts';
import { useI18n } from '../i18n/index.tsx';
import { abandonNativeAudioFocus, mirrorDatabaseToNativeStorage } from '../native/index.ts';
import type { Action, SaveIemInput, AppState } from './appTypes.ts';
import { DEFAULT_LISTENING_TRIM_DB } from './appState.ts';
import {
  normalizeActiveDraftLayerA,
  buildRegistryFromCustomTargets,
  computeRigMySoundInfo,
  computeLayer0ForFR,
} from './profileMath.ts';

export function useIemProfiles({
  playbackFocusSeqRef,
  flushPendingWrites,
  sweepGenRef,
  engineRef,
  dispatch,
  state,
  reportStorageError,
  t,
  showToast,
}: {
  playbackFocusSeqRef: RefObject<number>;
  flushPendingWrites: (automaticRetry?: boolean) => Promise<void>;
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  dispatch: Dispatch<Action>;
  state: AppState;
  reportStorageError: (actionLabel: string, err: unknown) => void;
  t: ReturnType<typeof useI18n>['t'];
  showToast: (message: string) => void;
}) {

  // Flush outgoing IEM draft, stop sweep, load incoming IEM's FR + Layer 0/A/B + listeningTrimDb
  const selectIem = useCallback(
    async (iemId: string, goToLaras = false) => {
      playbackFocusSeqRef.current++;
      try {
        await flushPendingWrites();
      } catch {
        // Error already surfaced via reportStorageError; allow switching after reporting
      }
      sweepGenRef.current?.stop();
      engineRef.current?.pause();
      void abandonNativeAudioFocus();
      engineRef.current?.setRefinementHeadroomLock(false);
      engineRef.current?.releaseTunedSweepLock(false);
      dispatch({ type: 'SET_PLAYING', isPlaying: false });
      if (engineRef.current) {
        dispatch({ type: 'SYNC_ENGINE_STATUS', status: engineRef.current.getStatus() });
      }

      const record = state.iems.find((i) => i.id === iemId);
      if (!record) return;

      const rawFR = deserializeFRCurve(record.rawFR);
      const targetRef = getTargetReferenceForRig(state.targetRegistry, record.rigType);
      const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
      const currentChecksum = targetRef.isPlaceholder
        ? null
        : computeTargetChecksum(targetRef.curve, targetRef.targetKind);

      let l0 = record.layer0Filters;
      let nextRecord = record;
      if (record.targetChecksum !== currentChecksum) {
        const startMode = record.startingMode ?? 'ief2025';
        const rigMySound =
          startMode === 'mySound'
            ? computeRigMySoundInfo(state.sessions, state.targetRegistry, record.rigType, sr, record.draftLayerB).result
            : null;
        const fitted = computeLayer0ForFR(rawFR, targetRef, sr, {
          startingMode: startMode,
          mySoundResult: rigMySound,
        });
        l0 = fitted.filters;
        nextRecord = {
          ...record,
          layer0Filters: l0,
          targetId: fitted.targetId,
          targetChecksum: fitted.targetChecksum,
          startingTarget: fitted.startingTarget,
          startingMode: fitted.effectiveStartMode,
          startingMySoundCount: fitted.usedMySoundIemCount,
        };
        try {
          await updateIEMDraft(record.id, {
            layer0Filters: l0,
            targetId: fitted.targetId,
            targetChecksum: fitted.targetChecksum,
            startingTarget: fitted.startingTarget,
            startingMode: fitted.effectiveStartMode,
            startingMySoundCount: fitted.usedMySoundIemCount,
          });
        } catch (err) {
          reportStorageError('kemas kini Layer 0 IEM', err);
        }
      }

      dispatch({
        type: 'LOAD_ACTIVE_IEM_RECORD',
        record: nextRecord,
        rawFR,
        layer0Filters: l0,
      });

      if (goToLaras) {
        dispatch({ type: 'SET_TAB', tab: 'laras' });
      }

      try {
        await setSetting(SETTING_KEYS.ACTIVE_IEM_ID, record.id);
      } catch (err) {
        reportStorageError('pilihan IEM aktif', err);
      }
    },
    [flushPendingWrites, state.iems, state.sessions, state.targetRegistry, reportStorageError, playbackFocusSeqRef, sweepGenRef, engineRef, dispatch],
  );

  const saveIemRecord = useCallback(
    async (input: SaveIemInput): Promise<IEMRecord> => {
      await flushPendingWrites();
      const now = Date.now();
      const existing = input.id ? state.iems.find((i) => i.id === input.id) : undefined;
      const targetRef = getTargetReferenceForRig(state.targetRegistry, input.rigType);
      const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
      const requestedStartMode: StartingBaseMode =
        input.startingMode ?? existing?.startingMode ?? 'ief2025';
      // Editing labels must not re-seed a profile from today's My Sound.
      const reuse = existing && existing.rigType === input.rigType &&
        requestedStartMode === (existing.startingMode ?? 'ief2025') &&
        existing.targetChecksum === (targetRef.isPlaceholder ? null :
          computeTargetChecksum(targetRef.curve, targetRef.targetKind)) &&
        existing.rawFR.minMeasuredHz === input.rawFR.minMeasuredHz &&
        existing.rawFR.maxMeasuredHz === input.rawFR.maxMeasuredHz &&
        existing.rawFR.freqs.length === input.rawFR.freqs.length &&
        existing.rawFR.freqs.every((f, i) => f === input.rawFR.freqs[i] && existing.rawFR.spl[i] === input.rawFR.spl[i]);
      // A change to L/R confidence can leave the mean curve unchanged.
      // Refit against the captured starting target, preserving My Sound.
      const priorLR = existing?.rawFR.lr;
      const nextLR = input.rawFR.lr;
      const lrChanged = Boolean(priorLR?.weighting) !== Boolean(nextLR?.weighting) ||
        (nextLR?.weighting && nextLR.differenceDb.some((d,i) => d !== priorLR?.differenceDb[i]));
      const frozen = existing?.startingTarget;
      const reuseStart = reuse && (!lrChanged || frozen);
      const rigMySound =
        !reuseStart && requestedStartMode === 'mySound'
          ? computeRigMySoundInfo(state.sessions, state.targetRegistry, input.rigType, sr, existing?.draftLayerB).result
          : null;
      const fitted = reuseStart ? {
        filters: lrChanged && frozen ? fitAutoEQ(input.rawFR, {
          ...resolveBaseTarget(targetRef, DEFAULT_DF_MODIFIER, sr),
          freqs: Float64Array.from(frozen.freqs), spl: Float64Array.from(frozen.targetDb),
        }, {sampleRate:sr}) : existing.layer0Filters,
        targetId: existing.targetId,
        targetChecksum: existing.targetChecksum,
        startingTarget: existing.startingTarget,
        effectiveStartMode: requestedStartMode,
        usedMySoundIemCount: existing.startingMySoundCount ?? 0,
      } : computeLayer0ForFR(input.rawFR, targetRef, sr, {
        startingMode: requestedStartMode,
        mySoundResult: rigMySound,
      });

      const id =
        existing?.id ??
        `iem-${input.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'custom'}-${now.toString(36)}`;

      const record: IEMRecord = {
        id,
        name: input.name.trim() || t.storeToasts.unnamedIem,
        rigType: input.rigType,
        notes: input.notes.trim(),
        rawFR: serializeFRCurve(input.rawFR),
        layer0Filters: fitted.filters,
        draftLayerA: existing
          ? normalizeActiveDraftLayerA(existing.draftLayerA)
          : { ...DEFAULT_LAYER_A },
        draftLayerB: existing
          ? existing.draftLayerB.map((f) => ({
              ...f,
              ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
            }))
          : [],
        tunedAtLayerA: existing?.tunedAtLayerA ? quantizeLayerA(existing.tunedAtLayerA) : null,
        listeningTrimDb: existing
          ? sanitizeListeningTrimDb(existing.listeningTrimDb)
          : DEFAULT_LISTENING_TRIM_DB,
        targetId: fitted.targetId,
        targetChecksum: fitted.targetChecksum,
        startingTarget: fitted.startingTarget,
        startingMode: fitted.effectiveStartMode,
        startingMySoundCount: fitted.usedMySoundIemCount,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      try {
        await upsertIEM(record);
      } catch (err) {
        reportStorageError('profil IEM', err);
        throw err;
      }

      const nextIems = [record, ...state.iems.filter((i) => i.id !== record.id)].sort(
        (a, b) => b.updatedAt - a.updatedAt,
      );
      dispatch({ type: 'SET_IEMS_AND_SESSIONS', iems: nextIems, sessions: state.sessions });

      // Automatically activate if creating a new IEM or updating the currently active one
      if (!existing || state.activeIem.id === record.id) {
        sweepGenRef.current?.stop();
        engineRef.current?.pause();
        engineRef.current?.setRefinementHeadroomLock(false);
        engineRef.current?.releaseTunedSweepLock(false);
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
        if (engineRef.current) {
          dispatch({ type: 'SYNC_ENGINE_STATUS', status: engineRef.current.getStatus() });
        }
        dispatch({
          type: 'LOAD_ACTIVE_IEM_RECORD',
          record,
          rawFR: input.rawFR,
          layer0Filters: fitted.filters,
        });
        try {
          await setSetting(SETTING_KEYS.ACTIVE_IEM_ID, record.id);
        } catch (err) {
          reportStorageError('pilihan IEM aktif', err);
        }
      }

      showToast(existing ? t.storeToasts.iemUpdated(record.name) : t.storeToasts.iemAdded(record.name));
      void mirrorDatabaseToNativeStorage();
      return record;
    },
    [
      flushPendingWrites,
      state.iems,
      state.sessions,
      state.targetRegistry,
      state.activeIem.id,
      showToast,
      reportStorageError,
      t,
    sweepGenRef, engineRef, dispatch,
  ],
  );

  const deleteIemRecord = useCallback(
    async (iemId: string, deleteSessions: boolean) => {
      await flushPendingWrites();
      try {
        await deleteIEM(iemId, { deleteSessions });
      } catch (err) {
        reportStorageError('pemadaman IEM', err);
        throw err;
      }

      const nextIems = state.iems.filter((i) => i.id !== iemId);
      const nextSessions = deleteSessions
        ? state.sessions.filter((s) => s.iemId !== iemId)
        : state.sessions;

      dispatch({ type: 'SET_IEMS_AND_SESSIONS', iems: nextIems, sessions: nextSessions });

      if (state.activeIem.id === iemId) {
        sweepGenRef.current?.stop();
        engineRef.current?.pause();
        engineRef.current?.setRefinementHeadroomLock(false);
        engineRef.current?.releaseTunedSweepLock(false);
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
        if (engineRef.current) {
          dispatch({ type: 'SYNC_ENGINE_STATUS', status: engineRef.current.getStatus() });
        }
        const fallback = nextIems[0];
        if (fallback) {
          const rawFR = deserializeFRCurve(fallback.rawFR);
          dispatch({
            type: 'LOAD_ACTIVE_IEM_RECORD',
            record: fallback,
            rawFR,
            layer0Filters: fallback.layer0Filters,
          });
          try {
            await setSetting(SETTING_KEYS.ACTIVE_IEM_ID, fallback.id);
          } catch (err) {
            reportStorageError('pilihan IEM aktif', err);
          }
        } else {
          dispatch({ type: 'CLEAR_ACTIVE_IEM' });
        }
      }

      showToast(t.storeToasts.iemDeleted);
      void mirrorDatabaseToNativeStorage();
    },
    [
      flushPendingWrites,
      state.iems,
      state.sessions,
      state.activeIem.id,
      showToast,
      reportStorageError,
      t,
    sweepGenRef, engineRef, dispatch,
  ],
  );

  const deleteSessionRecord = useCallback(
    async (sessionId: string) => {
      try {
        await deleteSession(sessionId);
      } catch (err) {
        reportStorageError('pemadaman sesi', err);
        throw err;
      }
      dispatch({ type: 'REMOVE_SESSION_LOCAL', sessionId });
      showToast(t.storeToasts.sessionDeleted);
      void mirrorDatabaseToNativeStorage();
    },
    [showToast, reportStorageError, t, dispatch],
  );

  const importCustomDFFile = useCallback(
    async (file: File, rigType: RigType, targetKind: TargetKind = 'raw_df') => {
      try {
        dispatch({ type: 'SET_ERROR', message: null });
        const text = await file.text();
        const cleanName = file.name.replace(/\.(txt|csv)$/i, '').trim() || `Target ${rigType}`;
        const customRef = parseCustomDFTarget(text, rigType, cleanName, targetKind);
        const checksum = computeTargetChecksum(customRef.curve, targetKind);
        const record: CustomTargetRecord = {
          id: `${customRef.id}-${Date.now().toString(36)}`,
          name: customRef.name,
          rigType,
          targetKind,
          curve: serializeFRCurve(customRef.curve),
          checksum,
          importedAt: Date.now(),
        };

        await upsertCustomTarget(record);

        const nextRecords = [record, ...state.customTargetRecords.filter((r) => r.id !== record.id)];
        const nextRegistry = buildRegistryFromCustomTargets(nextRecords);

        // If the active IEM matches this rig, refit Layer 0 cleanly while preserving startingMode
        let refitted:
          | {
              layer0Filters: PEQFilter[];
              targetId: string | null;
              startingTarget?: IEMRecord['startingTarget'];
              targetChecksum: string | null;
              startingMode: StartingBaseMode;
              startingMySoundCount: number;
            }
          | undefined;
        if (state.activeIem.rawFR && state.activeIem.rigType === rigType) {
          const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
          const newTargetRef = getTargetReferenceForRig(nextRegistry, rigType);
          const startMode = state.activeIem.startingMode;
          const rigMySound =
            startMode === 'mySound'
              ? computeRigMySoundInfo(state.sessions, nextRegistry, rigType, sr, state.layerB).result
              : null;
          const fitted = computeLayer0ForFR(state.activeIem.rawFR, newTargetRef, sr, {
            startingMode: startMode,
            mySoundResult: rigMySound,
          });
          refitted = {
            layer0Filters: fitted.filters,
            targetId: fitted.targetId,
            targetChecksum: fitted.targetChecksum,
            startingTarget: fitted.startingTarget,
            startingMode: fitted.effectiveStartMode,
            startingMySoundCount: fitted.usedMySoundIemCount,
          };
          if (state.activeIem.id) {
            await updateIEMDraft(state.activeIem.id, {
              layer0Filters: fitted.filters,
              targetId: fitted.targetId,
              targetChecksum: fitted.targetChecksum,
              startingTarget: fitted.startingTarget,
              startingMode: fitted.effectiveStartMode,
              startingMySoundCount: fitted.usedMySoundIemCount,
            });
          }
        }

        dispatch({
          type: 'SET_CUSTOM_TARGETS',
          records: nextRecords,
          registry: nextRegistry,
          refitted,
        });
        showToast(t.storeToasts.targetSaved(rigType, cleanName));
        void mirrorDatabaseToNativeStorage();
      } catch (err) {
        const msg = err instanceof Error ? err.message : t.storeToasts.targetReadError;
        dispatch({ type: 'SET_ERROR', message: msg });
      }
    },
    [state.customTargetRecords, state.sessions, state.activeIem, state.layerB, showToast, t, engineRef, dispatch],
  );

  const removeCustomTarget = useCallback(
    async (targetId: string, rigType: RigType) => {
      try {
        await deleteCustomTarget(targetId);

        const nextRecords = state.customTargetRecords.filter((r) => r.id !== targetId);
        const nextRegistry = buildRegistryFromCustomTargets(nextRecords);

        let refitted:
          | {
              layer0Filters: PEQFilter[];
              targetId: string | null;
              startingTarget?: IEMRecord['startingTarget'];
              targetChecksum: string | null;
              startingMode: StartingBaseMode;
              startingMySoundCount: number;
            }
          | undefined;
        if (state.activeIem.rawFR && state.activeIem.rigType === rigType) {
          const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
          const newTargetRef = getTargetReferenceForRig(nextRegistry, rigType);
          const startMode = state.activeIem.startingMode;
          const rigMySound =
            startMode === 'mySound'
              ? computeRigMySoundInfo(state.sessions, nextRegistry, rigType, sr, state.layerB).result
              : null;
          const fitted = computeLayer0ForFR(state.activeIem.rawFR, newTargetRef, sr, {
            startingMode: startMode,
            mySoundResult: rigMySound,
          });
          refitted = {
            layer0Filters: fitted.filters,
            targetId: fitted.targetId,
            targetChecksum: fitted.targetChecksum,
            startingTarget: fitted.startingTarget,
            startingMode: fitted.effectiveStartMode,
            startingMySoundCount: fitted.usedMySoundIemCount,
          };
          if (state.activeIem.id) {
            await updateIEMDraft(state.activeIem.id, {
              layer0Filters: fitted.filters,
              targetId: fitted.targetId,
              targetChecksum: fitted.targetChecksum,
              startingTarget: fitted.startingTarget,
              startingMode: fitted.effectiveStartMode,
              startingMySoundCount: fitted.usedMySoundIemCount,
            });
          }
        }

        dispatch({
          type: 'SET_CUSTOM_TARGETS',
          records: nextRecords,
          registry: nextRegistry,
          refitted,
        });
        showToast(t.storeToasts.targetRestored(rigType));
        void mirrorDatabaseToNativeStorage();
      } catch (err) {
        reportStorageError('pemulihan target lalai', err);
      }
    },
    [state.customTargetRecords, state.sessions, state.activeIem, state.layerB, showToast, reportStorageError, t, engineRef, dispatch],
  );

  return {
    selectIem,
    saveIemRecord,
    deleteIemRecord,
    deleteSessionRecord,
    importCustomDFFile,
    removeCustomTarget,
  };
}
