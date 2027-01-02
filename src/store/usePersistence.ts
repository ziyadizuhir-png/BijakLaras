import { useCallback, useEffect, type Dispatch, type RefObject } from 'react';
import type { LayerAState, LayerBFilter, PEQFilter, RigType } from '../types/index.ts';
import {
  DEFAULT_LAYER_A,
  getTargetReferenceForRig,
  quantizeLayerA,
  type StartingBaseMode,
} from '../dsp/index.ts';
import { BijakLarasAudioEngine, clampSweepOffsetDb, masterDbToSlider } from '../audio/index.ts';
import {
  computeTargetChecksum,
  deserializeFRCurve,
  getDefaultDatabase,
  getSetting,
  listCustomTargets,
  listIEMs,
  listSessions,
  sanitizeListeningTrimDb,
  SETTING_KEYS,
  updateIEMDraft,
  updateIEMListeningTrim,
} from '../db/index.ts';
import { recoverDatabaseFromNativeMirrorIfEmpty } from '../native/index.ts';
import type { Action } from './appTypes.ts';
import { DEFAULT_MASTER_VOLUME_NORM, WRITE_RETRY_DELAYS_MS, EMPTY_ACTIVE_IEM } from './appState.ts';
import {
  normalizeActiveDraftLayerA,
  buildRegistryFromCustomTargets,
  computeRigMySoundInfo,
  computeLayer0ForFR,
} from './profileMath.ts';
import { formatStorageWriteError } from './storageErrors.ts';

export function usePersistence({
  dispatch,
  draftDirtyRef,
  trimDirtyRef,
  draftTimerRef,
  trimTimerRef,
  writeRetryTimerRef,
  writeBarrierRef,
  writeRetryCountRef,
  pendingDraftRef,
  pendingTrimRef,
  pendingWriteErrorRef,
  writeMountedRef,
  engineRef,
}: {
  dispatch: Dispatch<Action>;
  draftDirtyRef: RefObject<boolean>;
  trimDirtyRef: RefObject<boolean>;
  draftTimerRef: RefObject<number | null>;
  trimTimerRef: RefObject<number | null>;
  writeRetryTimerRef: RefObject<number | null>;
  writeBarrierRef: RefObject<Promise<void> | null>;
  writeRetryCountRef: RefObject<number>;
  pendingDraftRef: RefObject<Map<string, { layer0Filters: PEQFilter[]; draftLayerA: LayerAState; draftLayerB: LayerBFilter[]; tunedAtLayerA: LayerAState | null; }>>;
  pendingTrimRef: RefObject<Map<string, { trimDb: number; }>>;
  pendingWriteErrorRef: RefObject<string | null>;
  writeMountedRef: RefObject<boolean>;
  engineRef: RefObject<BijakLarasAudioEngine | null>;
}) {

  const reportStorageError = useCallback((actionLabel: string, err: unknown) => {
    dispatch({ type: 'SET_ERROR', message: formatStorageWriteError(actionLabel, err) });
  }, [dispatch]);

  const flushPendingWrites = useCallback((automaticRetry = false): Promise<void> => {
    draftDirtyRef.current = false;
    trimDirtyRef.current = false;

    if (draftTimerRef.current !== null) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    if (trimTimerRef.current !== null) {
      window.clearTimeout(trimTimerRef.current);
      trimTimerRef.current = null;
    }

    if (writeRetryTimerRef.current !== null) {
      window.clearTimeout(writeRetryTimerRef.current);
      writeRetryTimerRef.current = null;
    }
    if (writeBarrierRef.current) return writeBarrierRef.current;

    // A fresh edit or explicit flush starts a new bounded retry sequence.
    if (!automaticRetry) writeRetryCountRef.current = 0;

    const drafts = pendingDraftRef.current;
    const trims = pendingTrimRef.current;
    const persist = async <T,>(queue: Map<string, T>, id: string, edit: T, write: () => Promise<void>, label: string) => {
      try {
        await write();
        // Do not remove a newer edit that arrived during this write.
        if (queue.get(id) === edit) queue.delete(id);
      } catch (err) {
        const message = formatStorageWriteError(label, err);
        pendingWriteErrorRef.current = message;
        dispatch({ type: 'SET_ERROR', message });
        throw err;
      }
    };
    // Timers and explicit flushes share the same result, including any failure.
    const barrier = Promise.resolve().then(async () => {
      try {
        while (drafts.size || trims.size) {
          const results = await Promise.allSettled([
            ...Array.from(drafts, ([id, draft]) =>
              persist(drafts, id, draft, () => updateIEMDraft(id, draft), 'draf IEM')),
            ...Array.from(trims, ([id, trim]) =>
              persist(trims, id, trim, () => updateIEMListeningTrim(id, trim.trimDb), 'paras kelantangan IEM')),
          ]);
          const failure = results.find((result) => result.status === 'rejected');
          if (failure) throw failure.reason;
        }
        if (pendingWriteErrorRef.current !== null) {
          dispatch({ type: 'CLEAR_ERROR_IF_MATCH', message: pendingWriteErrorRef.current });
          pendingWriteErrorRef.current = null;
        }
        writeRetryCountRef.current = 0;
      } catch (err) {
        // Reject this attempt immediately (including explicit save/update barriers).
        // Retain the latest queued edits and retry later, without an infinite loop.
        const delay = WRITE_RETRY_DELAYS_MS[writeRetryCountRef.current];
        if (writeMountedRef.current && delay !== undefined) {
          writeRetryCountRef.current++;
          writeRetryTimerRef.current = window.setTimeout(() => {
            writeRetryTimerRef.current = null;
            void flushPendingWrites(true).catch(() => { /* Already reported. */ });
          }, delay);
        }
        throw err;
      } finally {
        writeBarrierRef.current = null;
      }
    });
    writeBarrierRef.current = barrier;
    return barrier;
  }, [dispatch, draftDirtyRef, trimDirtyRef, draftTimerRef, trimTimerRef, writeRetryTimerRef, writeBarrierRef, writeRetryCountRef, pendingDraftRef, pendingTrimRef, pendingWriteErrorRef, writeMountedRef]);

  const hydrateFromDb = useCallback(async (startup = false) => {
    try {
      const db = getDefaultDatabase();
      // Android WebView can evict IndexedDB; recover from the Directory.Data mirror
      // only at startup, so an intentional empty restore is never undone by hydration.
      if (startup) await recoverDatabaseFromNativeMirrorIfEmpty(db);

      const [iems, sessions, customTargets, activeIemId, trackNorm, sweepOffset, mySoundRig] =
        await Promise.all([
          listIEMs(db),
          listSessions(undefined, db),
          listCustomTargets(db),
          getSetting<string | null>(SETTING_KEYS.ACTIVE_IEM_ID, null, db),
          getSetting<boolean>(SETTING_KEYS.TRACK_NORMALIZE_ENABLED, true, db),
          getSetting<number>(SETTING_KEYS.SWEEP_OFFSET_DB, 0, db),
          getSetting<RigType>(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, 'BK-5128', db),
        ]);

      const targetRegistry = buildRegistryFromCustomTargets(customTargets);
      const selected =
        (activeIemId ? iems.find((i) => i.id === activeIemId) : undefined) ?? iems[0] ?? null;

      if (selected) {
        const rawFR = deserializeFRCurve(selected.rawFR);
        const targetRef = getTargetReferenceForRig(targetRegistry, selected.rigType);
        const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
        const currentChecksum = targetRef.isPlaceholder
          ? null
          : computeTargetChecksum(targetRef.curve, targetRef.targetKind);

        // Reuse saved Layer 0 if target checksum still matches, else refit cleanly and persist
        let l0 = selected.layer0Filters;
        let effectiveStartMode: StartingBaseMode = selected.startingMode ?? 'ief2025';
        let usedMySoundCount = selected.startingMySoundCount ?? 0;
        let hydratedIems = iems;
        if (selected.targetChecksum !== currentChecksum) {
          const rigMySound =
            effectiveStartMode === 'mySound'
              ? computeRigMySoundInfo(sessions, targetRegistry, selected.rigType, sr, selected.draftLayerB).result
              : null;
          const fitted = computeLayer0ForFR(rawFR, targetRef, sr, {
            startingMode: effectiveStartMode,
            mySoundResult: rigMySound,
          });
          l0 = fitted.filters;
          effectiveStartMode = fitted.effectiveStartMode;
          usedMySoundCount = fitted.usedMySoundIemCount;
          hydratedIems = iems.map((item) =>
            item.id === selected.id
              ? {
                  ...item,
                  layer0Filters: l0,
                  targetId: fitted.targetId,
                  targetChecksum: fitted.targetChecksum,
                  startingTarget: fitted.startingTarget,
                  startingMode: fitted.effectiveStartMode,
                  startingMySoundCount: fitted.usedMySoundIemCount,
                }
              : item,
          );
          try {
            await updateIEMDraft(selected.id, {
              layer0Filters: l0,
              targetId: fitted.targetId,
              targetChecksum: fitted.targetChecksum,
              startingTarget: fitted.startingTarget,
              startingMode: fitted.effectiveStartMode,
              startingMySoundCount: fitted.usedMySoundIemCount,
            });
          } catch {
            // Non-blocking persistence on bootstrap
          }
        }

        const trimDb = sanitizeListeningTrimDb(selected.listeningTrimDb);
        dispatch({
          type: 'HYDRATE_SUCCESS',
          iems: hydratedIems,
          sessions,
          customTargets,
          targetRegistry,
          activeIem: {
            id: selected.id,
            name: selected.name,
            rigType: selected.rigType,
            notes: selected.notes,
            rawFR,
            listeningTrimDb: trimDb,
            startingTarget: hydratedIems.find(item => item.id === selected.id)?.startingTarget,
            startingMode: effectiveStartMode,
            startingMySoundCount: usedMySoundCount,
          },
          layer0Filters: l0,
          layerA: normalizeActiveDraftLayerA(selected.draftLayerA),
          layerB: selected.draftLayerB.map((f) => ({
            ...f,
            ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
          })),
          tunedAtLayerA: selected.tunedAtLayerA ? quantizeLayerA(selected.tunedAtLayerA) : null,
          masterVolumeNorm: masterDbToSlider(trimDb),
          trackNormalizeEnabled: Boolean(trackNorm),
          sweepOffsetDb: clampSweepOffsetDb(sweepOffset),
          activeMySoundRig: mySoundRig,
        });
      } else {
        dispatch({
          type: 'HYDRATE_SUCCESS',
          iems,
          sessions,
          customTargets,
          targetRegistry,
          activeIem: EMPTY_ACTIVE_IEM,
          layer0Filters: [],
          layerA: DEFAULT_LAYER_A,
          layerB: [],
          tunedAtLayerA: null,
          masterVolumeNorm: DEFAULT_MASTER_VOLUME_NORM,
          trackNormalizeEnabled: Boolean(trackNorm),
          sweepOffsetDb: clampSweepOffsetDb(sweepOffset),
          activeMySoundRig: mySoundRig,
        });
      }
    } catch {
      dispatch({
        type: 'HYDRATE_FALLBACK',
        warning:
          'Storan IndexedDB tidak dapat dicapai pada pelayar ini. Aplikasi berjalan dalam memori sementara.',
      });
    }
  }, [dispatch, engineRef]);

  // Hydrate once on mount
  useEffect(() => {
    void hydrateFromDb(true);
  }, [hydrateFromDb]);

  return {
    reportStorageError,
    flushPendingWrites,
    hydrateFromDb,
  };
}
