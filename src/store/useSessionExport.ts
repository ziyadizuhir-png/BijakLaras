import { exportMessage } from '../utils/fileExport.ts';
import { type ListeningSet } from '../audio/rankedLoops.ts';
import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type {
  ConfirmedPEQSnapshot,
  ConsolidationMode,
  LayerAState,
  LayerBFilter,
  PEQFilter,
  TargetReference,
} from '../types/index.ts';
import {
  type JointSource,
  consolidatePEQ,
  DEFAULT_LAYER_A,
  PEQ_CONSOLIDATOR_VERSION,
  quantizeLayerA,
} from '../dsp/index.ts';
import { BijakLarasAudioEngine, BijakLarasSweepGenerator, clearSmartLoopCache } from '../audio/index.ts';
import {
  downloadBackupJson,
  exportBackupPayload,
  getDefaultDatabase,
  resetAllData,
  sanitizeListeningTrimDb,
  saveConfirmedSessionTx,
  serializeFRCurve,
  type BijakLarasBackup,
  type RestoreMode,
  type SessionRecord,
} from '../db/index.ts';
import { useI18n } from '../i18n/index.tsx';
import {
  abandonNativeAudioFocus,
  clearNativeDatabaseMirror,
  clearPersistedReferenceTrack,
  mirrorDatabaseToNativeStorage,
  restoreUserBackup,
} from '../native/index.ts';
import type { Action, SaveSessionInput, AppState } from './appTypes.ts';
import { DSP_FREQS } from './appState.ts';

export function useSessionExport({
  state,
  showToast,
  t,
  flushPendingWrites,
  engineRef,
  effectiveLayerB,
  joint,
  layer0Filters,
  activeTargetRef,
  activeTargetChecksum,
  reportStorageError,
  dispatch,
  locale,
  playbackFocusSeqRef,
  sweepGenRef,
  hydrateFromDb,
  trackLoadSeqRef,
  setListeningSet,
  setRankedBusy,
}: {
  state: AppState;
  showToast: (message: string) => void;
  t: ReturnType<typeof useI18n>['t'];
  flushPendingWrites: (automaticRetry?: boolean) => Promise<void>;
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  effectiveLayerB: LayerBFilter[];
  joint: JointSource | undefined;
  layer0Filters: PEQFilter[];
  activeTargetRef: TargetReference;
  activeTargetChecksum: string | null;
  reportStorageError: (actionLabel: string, err: unknown) => void;
  dispatch: Dispatch<Action>;
  locale: ReturnType<typeof useI18n>['locale'];
  playbackFocusSeqRef: RefObject<number>;
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  hydrateFromDb: (startup?: boolean) => Promise<void>;
  trackLoadSeqRef: RefObject<number>;
  setListeningSet: Dispatch<SetStateAction<ListeningSet | null>>;
  setRankedBusy: Dispatch<SetStateAction<boolean>>;
}) {

  const saveConfirmedSession = useCallback(
    async ({
      qualityWeight,
      blindVerified,
      saveAsNeutral = false,
    }: SaveSessionInput): Promise<SessionRecord | null> => {
      if (!state.activeIem.rawFR) {
        showToast(t.confirmSheet.noFrSaveNotice);
        return null;
      }

      try {
        await flushPendingWrites();
      } catch {
        // Error already reported by flushPendingWrites
        return null;
      }

      const now = Date.now();
      const savedLayerA: LayerAState = saveAsNeutral
        ? { ...DEFAULT_LAYER_A }
        : quantizeLayerA(state.layerA);

      const rawFR = state.activeIem.rawFR;
      const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
      const effectiveMode: ConsolidationMode = effectiveLayerB.some(
        (f) => f.enabled && Math.abs(f.gain) > 1e-9,
      )
        ? state.consolidationMode
        : 'tasteOnly';
      const consolidated = consolidatePEQ({
        joint,
        layer0Filters,
        layerA: savedLayerA,
        layerBFilters: effectiveLayerB,
        freqs: DSP_FREQS,
        mode: effectiveMode,
        constraints: state.exportConstraints,
        sampleRate: sr,
      });

      const peqSnapshot: ConfirmedPEQSnapshot = {
        mode: consolidated.mode,
        filters: consolidated.filters.map((f) => ({ ...f })),
        preampDb: consolidated.preampDb,
        sampleRate: sr,
        solverVersion: consolidated.allocationStrategy === 'joint'
          ? PEQ_CONSOLIDATOR_VERSION + '-joint' : PEQ_CONSOLIDATOR_VERSION,
        bandCount: consolidated.bandCount,
        headroomWarning: consolidated.headroomWarning,
        rmseDb: consolidated.rmseDb,
        maxErrorDb: consolidated.maxErrorDb,
      };

      const iemId =
        state.activeIem.id ??
        `iem-${(state.activeIem.name.trim() || 'tanpa-nama')
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'default'}`;

      const record: SessionRecord = {
        sessionId: `sess-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        iemId,
        rigType: state.activeIem.rigType,
        rawFR: serializeFRCurve(rawFR),
        layer0Filters: layer0Filters.map((f) => ({ ...f })),
        layerA: savedLayerA,
        layerB: effectiveLayerB.map((f) => ({
          ...f,
          ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
        })),
        tunedAtLayerA: state.tunedAtLayerA ? quantizeLayerA(state.tunedAtLayerA) : null,
        // Metadata only — NEVER enters My Sound, Auto-Preamp, or PEQ consolidation
        listeningTrimDb: sanitizeListeningTrimDb(state.activeIem.listeningTrimDb),
        targetId: activeTargetRef.isPlaceholder ? null : activeTargetRef.id,
        targetChecksum: activeTargetChecksum,
        startingTarget: structuredClone(state.activeIem.startingTarget),
        startingMode: state.activeIem.startingMode,
        startingMySoundCount: state.activeIem.startingMySoundCount,
        qualityWeight,
        blindVerified,
        consolidatedBandCount: consolidated.bandCount,
        consolidatedPreampDb: consolidated.preampDb,
        peqSnapshot,
        confirmedAt: now,
      };

      try {
        await saveConfirmedSessionTx(
          record,
          state.activeIem.id && saveAsNeutral
            ? { resetIemId: state.activeIem.id, resetDraftLayerA: DEFAULT_LAYER_A }
            : undefined,
        );
      } catch (err) {
        reportStorageError('sesi disahkan', err);
        return null;
      }

      dispatch({ type: 'ADD_SESSION_LOCAL', session: record, resetLayerA: saveAsNeutral });
      const nextCount = state.sessions.length + 1;
      showToast(t.confirmSheet.savedToast(nextCount));
      void mirrorDatabaseToNativeStorage();
      return record;
    },
    [
      flushPendingWrites,
      state.activeIem,
      state.layerA,
      effectiveLayerB,
      state.tunedAtLayerA,
      state.consolidationMode,
      state.exportConstraints,
      state.sessions.length,
      joint,
      layer0Filters,
      activeTargetRef,
      activeTargetChecksum,
      showToast,
      reportStorageError,
      t,
    engineRef, dispatch,
  ],
  );

  const exportBackup = useCallback(async () => {
    try {
      await flushPendingWrites();
      const backup = await exportBackupPayload(getDefaultDatabase());
      showToast(exportMessage(await downloadBackupJson(backup), locale));
    } catch (err) {
      reportStorageError('eksport backup JSON', err);
    }
  }, [flushPendingWrites, showToast, reportStorageError, locale]);

  const applyBackupRestore = useCallback(
    async (backup: BijakLarasBackup, mode: RestoreMode) => {
      try {
        playbackFocusSeqRef.current++;
        await flushPendingWrites();
        sweepGenRef.current?.stop();
        engineRef.current?.pause();
        void abandonNativeAudioFocus();
        engineRef.current?.setRefinementHeadroomLock(false);
        engineRef.current?.releaseTunedSweepLock(false);
        dispatch({ type: 'SET_PLAYING', isPlaying: false });
        const summary = await restoreUserBackup(getDefaultDatabase(), backup, mode);
        await hydrateFromDb();
        void mirrorDatabaseToNativeStorage();
        showToast(t.settingsSheet.restoreSuccessToast(mode, summary.iemCount, summary.sessionCount));
        return summary;
      } catch (err) {
        reportStorageError('pemulihan backup JSON', err);
        throw err;
      }
    },
    [flushPendingWrites, hydrateFromDb, showToast, reportStorageError, t, engineRef, dispatch, playbackFocusSeqRef, sweepGenRef],
  );

  const resetAllAppData = useCallback(async () => {
    try {
      playbackFocusSeqRef.current++;
      await flushPendingWrites();
      sweepGenRef.current?.stop();
      engineRef.current?.pause();
      void abandonNativeAudioFocus();
      engineRef.current?.setRefinementHeadroomLock(false);
      engineRef.current?.releaseTunedSweepLock(false);
      dispatch({ type: 'SET_PLAYING', isPlaying: false });
      trackLoadSeqRef.current++;
      clearSmartLoopCache();
      setListeningSet(null);
      setRankedBusy(false);
      // Clear the recovery copy before wiping the primary store: if deletion fails the
      // user keeps their data instead of silently losing it at the next launch.
      await clearNativeDatabaseMirror();
      await resetAllData(getDefaultDatabase());
      await clearPersistedReferenceTrack();
      await hydrateFromDb();
      showToast(t.settingsSheet.resetDoneToast);
    } catch (err) {
      reportStorageError('penetapan semula data lokal', err);
      throw err;
    }
  }, [flushPendingWrites, hydrateFromDb, showToast, reportStorageError, t, engineRef, dispatch, playbackFocusSeqRef, sweepGenRef, trackLoadSeqRef, setListeningSet, setRankedBusy]);

  return {
    saveConfirmedSession,
    exportBackup,
    applyBackupRestore,
    resetAllAppData,
  };
}
