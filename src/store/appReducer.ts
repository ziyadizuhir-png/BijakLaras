import type { LayerBFilter } from '../types/index.ts';
import { editLayerBFilter, computeBaseResponseAcrossBand, computeBaseResponseAtFc, DEFAULT_LAYER_A, quantizeBaseDb, quantizeLayerA, sanitizeExportConstraints } from '../dsp/index.ts';
import { clampSweepOffsetDb, MANUAL_MATCH_MAX_DB, MANUAL_MATCH_MIN_DB, masterDbToSlider, sliderToMasterDb } from '../audio/index.ts';
import { sanitizeListeningTrimDb, type IEMRecord } from '../db/index.ts';
import type { AppState, Action } from './appTypes.ts';
import { DEFAULT_MASTER_VOLUME_NORM, EMPTY_ACTIVE_IEM } from './appState.ts';
import { normalizeActiveDraftLayerA } from './profileMath.ts';

function patchActiveIemInList(
  iems: IEMRecord[],
  activeId: string | null,
  patch: Partial<IEMRecord>,
): IEMRecord[] {
  if (!activeId) return iems;
  return iems.map((item) => (item.id === activeId ? { ...item, ...patch } : item));
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'HYDRATE_SUCCESS':
      return {
        ...state,
        isHydrated: true,
        storageWarning: null,
        iems: action.iems,
        sessions: action.sessions,
        customTargetRecords: action.customTargets,
        targetRegistry: action.targetRegistry,
        activeIem: action.activeIem,
        layer0Filters: action.layer0Filters,
        layerA: action.layerA,
        layerB: action.layerB,
        tunedAtLayerA: action.tunedAtLayerA,
        masterVolumeNorm: action.masterVolumeNorm,
        trackNormalizeEnabled: action.trackNormalizeEnabled,
        sweepOffsetDb: action.sweepOffsetDb,
        activeMySoundRig: action.activeMySoundRig,
        auditionMode: 'tuned',
        layerBBypassed: false,
        preview10Band: true,
      };
    case 'HYDRATE_FALLBACK':
      return {
        ...state,
        isHydrated: true,
        storageWarning: action.warning,
      };
    case 'SET_TAB':
      return { ...state, activeTab: action.tab };
    case 'SET_SHEET':
      if (action.sheet === 'none' || action.sheet === 'peakDip') {
        return { ...state, activeSheet: action.sheet, auditionMode: 'tuned', layerBBypassed: false,
          preview10Band: true, consolidationMode: 'full' };
      }
      return { ...state, activeSheet: action.sheet };
    case 'SET_MY_SOUND_RIG':
      return { ...state, activeMySoundRig: action.rigType };
    case 'SET_IEMS_AND_SESSIONS':
      return { ...state, iems: action.iems, sessions: action.sessions };
    case 'LOAD_ACTIVE_IEM_RECORD': {
      const trimDb = sanitizeListeningTrimDb(action.record.listeningTrimDb);
      return {
        ...state,
        activeIem: {
          id: action.record.id,
          name: action.record.name,
          rigType: action.record.rigType,
          notes: action.record.notes,
          rawFR: action.rawFR,
          listeningTrimDb: trimDb,
          startingTarget: action.record.startingTarget,
          startingMode: action.record.startingMode ?? 'ief2025',
          startingMySoundCount: action.record.startingMySoundCount ?? 0,
        },
        layer0Filters: action.layer0Filters,
        layerA: normalizeActiveDraftLayerA(action.record.draftLayerA),
        layerB: action.record.draftLayerB.map((f) => ({
          ...f,
          ...(f.tunedAtLayerA ? { tunedAtLayerA: quantizeLayerA(f.tunedAtLayerA) } : {}),
        })),
        layerBStrengthPct: 100,
        tunedAtLayerA: action.record.tunedAtLayerA ? quantizeLayerA(action.record.tunedAtLayerA) : null,
        masterVolumeNorm: masterDbToSlider(trimDb),
        auditionMode: 'tuned',
        layerBBypassed: false,
        preview10Band: true,
        consolidationMode: 'full',
      };
    }
    case 'CLEAR_ACTIVE_IEM':
      return {
        ...state,
        activeIem: EMPTY_ACTIVE_IEM,
        layer0Filters: [],
        layerA: DEFAULT_LAYER_A,
        layerB: [],
        layerBStrengthPct: 100,
        tunedAtLayerA: null,
        masterVolumeNorm: DEFAULT_MASTER_VOLUME_NORM,
        auditionMode: 'tuned',
        layerBBypassed: false,
        preview10Band: true,
      };
    case 'SET_CUSTOM_TARGETS': {
      const refitted = action.refitted;
      return {
        ...state,
        customTargetRecords: action.records,
        targetRegistry: action.registry,
        layer0Filters: refitted ? refitted.layer0Filters : state.layer0Filters,
        activeIem: refitted
          ? {
              ...state.activeIem,
              startingTarget: refitted.startingTarget,
              startingMode: refitted.startingMode,
              startingMySoundCount: refitted.startingMySoundCount,
            }
          : state.activeIem,
        iems: refitted
          ? patchActiveIemInList(state.iems, state.activeIem.id, {
              layer0Filters: refitted.layer0Filters,
              targetId: refitted.targetId,
              targetChecksum: refitted.targetChecksum,
              startingTarget: refitted.startingTarget,
              startingMode: refitted.startingMode,
              startingMySoundCount: refitted.startingMySoundCount,
            })
          : state.iems,
      };
    }
    case 'SET_LAYER_A_FIELD': {
      const next = quantizeLayerA({
        bass: state.layerA.bass,
        vocal: state.layerA.vocal,
        treble: state.layerA.treble,
        [action.key]: action.value,
      });
      return {
        ...state,
        preview10Band: true, consolidationMode: 'full', layerBBypassed: false, auditionMode: 'tuned',
        layerA: next,
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          draftLayerA: next,
          updatedAt: Date.now(),
        }),
      };
    }
    case 'RESET_LAYER_A':
      return {
        ...state,
        preview10Band: true, consolidationMode: 'full', layerBBypassed: false, auditionMode: 'tuned',
        layerA: DEFAULT_LAYER_A,
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          draftLayerA: DEFAULT_LAYER_A,
          updatedAt: Date.now(),
        }),
      };
    case 'ADD_LAYER_B': {
      const currentSnap = quantizeLayerA(state.layerA);
      const baseDb =
        action.filter.tunedBaseDbAtFc !== undefined && Number.isFinite(action.filter.tunedBaseDbAtFc)
          ? quantizeBaseDb(action.filter.tunedBaseDbAtFc)
          : computeBaseResponseAtFc(
              state.layer0Filters,
              currentSnap,
              action.filter.fc,
              state.engineStatus.sampleRate,
            );
      const baseBand =
        action.filter.tunedBaseBandDb ??
        computeBaseResponseAcrossBand(
          state.layer0Filters,
          currentSnap,
          action.filter.fc,
          action.filter.q,
          state.engineStatus.sampleRate,
        );
      // Stamp tunedAtLayerA, tunedBaseDbAtFc & tunedBaseBandDb ONLY on the newly created filter
      const stampedFilter: LayerBFilter = {
        ...action.filter,
        tunedAtLayerA: action.filter.tunedAtLayerA
          ? quantizeLayerA(action.filter.tunedAtLayerA)
          : currentSnap,
        tunedBaseDbAtFc: baseDb,
        tunedBaseBandDb: baseBand,
      };
      const nextLayerB = [...state.layerB, stampedFilter];
      const nextTopSnap = state.tunedAtLayerA ? quantizeLayerA(state.tunedAtLayerA) : currentSnap;
      return {
        ...state,
        layerB: nextLayerB,
        tunedAtLayerA: nextTopSnap,
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          draftLayerB: nextLayerB,
          tunedAtLayerA: nextTopSnap,
          updatedAt: Date.now(),
        }),
      };
    }
    case 'UPDATE_LAYER_B': {
      // Editing gain/Q/fc does NOT automatically mark the filter as hearing-reviewed;
      // stale snapshots stay intact until explicit confirmation (`MARK_LAYER_B_REVIEWED`).
      const nextLayerB = state.layerB.map((f) => {
        if (f.id !== action.id) return f;
        return editLayerBFilter(f, action.patch);
      });
      return {
        ...state,
        layerB: nextLayerB,
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          draftLayerB: nextLayerB,
          updatedAt: Date.now(),
        }),
      };
    }
    case 'TOGGLE_LAYER_B': {
      const nextLayerB = state.layerB.map((f) =>
        f.id === action.id ? { ...f, enabled: !f.enabled } : f,
      );
      return {
        ...state,
        layerB: nextLayerB,
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          draftLayerB: nextLayerB,
          updatedAt: Date.now(),
        }),
      };
    }
    case 'DELETE_LAYER_B': {
      const nextLayerB = state.layerB.filter((f) => f.id !== action.id);
      const nextSnap = nextLayerB.length === 0 ? null : state.tunedAtLayerA;
      return {
        ...state,
        layerB: nextLayerB,
        tunedAtLayerA: nextSnap,
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          draftLayerB: nextLayerB,
          tunedAtLayerA: nextSnap,
          updatedAt: Date.now(),
        }),
      };
    }
    case 'MARK_LAYER_B_REVIEWED': {
      const currentSnap = quantizeLayerA(state.layerA);
      const targetId = action.id;
      const nextLayerB = state.layerB.map((f) =>
        targetId === undefined || f.id === targetId
          ? {
              ...f,
              tunedAtLayerA: currentSnap,
              tunedBaseDbAtFc: computeBaseResponseAtFc(
                state.layer0Filters,
                currentSnap,
                f.fc,
                state.engineStatus.sampleRate,
              ),
              tunedBaseBandDb: computeBaseResponseAcrossBand(
                state.layer0Filters,
                currentSnap,
                f.fc,
                f.q,
                state.engineStatus.sampleRate,
              ),
            }
          : f,
      );
      const nextTopSnap = targetId === undefined ? currentSnap : state.tunedAtLayerA;
      return {
        ...state,
        layerB: nextLayerB,
        tunedAtLayerA: nextTopSnap,
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          draftLayerB: nextLayerB,
          tunedAtLayerA: nextTopSnap,
        }),
      };
    }
    case 'SET_AUDITION_MODE':
      return { ...state, auditionMode: action.mode };
    case 'SET_LAYER_B_BYPASSED':
      return {
        ...state,
        layerBBypassed: action.bypassed,
        // Manual changes outside Peak & Dip clear any pending sweep restore
        ...(state.activeSheet !== 'peakDip' ? { sweepLockRestore: null } : {}),
      };
    case 'SET_PREVIEW_10_BAND':
      return {
        ...state,
        preview10Band: action.enabled,
        layerBBypassed: action.enabled ? false : state.layerBBypassed,
        ...(state.activeSheet !== 'peakDip' ? { sweepLockRestore: null } : {}),
      };
    case 'SET_LAYER_B_STRENGTH': {
      const clamped = Number.isFinite(action.pct)
        ? Math.min(100, Math.max(0, Math.round(action.pct)))
        : 100;
      return { ...state, layerBStrengthPct: clamped };
    }
    case 'SET_LOUDNESS_MATCH_MODE':
      return { ...state, loudnessMatchMode: action.mode };
    case 'SET_MANUAL_MATCH_DB': {
      const clamped = Number.isFinite(action.db)
        ? Math.round(Math.min(MANUAL_MATCH_MAX_DB, Math.max(MANUAL_MATCH_MIN_DB, action.db)) * 10) / 10
        : 0;
      return { ...state, manualMatchDb: Object.is(clamped, -0) ? 0 : clamped };
    }
    case 'ENGAGE_SWEEP_LOCK':
      return {
        ...state,
        sweepLockRestore:
          state.sweepLockRestore ?? {
            preview10Band: state.preview10Band,
            layerBBypassed: state.layerBBypassed,
          },
        auditionMode: 'tuned',
        preview10Band: true, consolidationMode: 'full',
        layerBBypassed: false,
      };
    case 'RELEASE_SWEEP_LOCK': {
      const prev = state.sweepLockRestore;
      return {
        ...state,
        sweepLockRestore: null,
        preview10Band: prev ? prev.preview10Band : state.preview10Band,
        layerBBypassed: prev ? prev.layerBBypassed : false,
      };
    }
    case 'SET_CONSOLIDATION_MODE':
      return { ...state, consolidationMode: action.mode };
    case 'SET_EXPORT_CONSTRAINTS':
      return {
        ...state,
        exportConstraints: sanitizeExportConstraints(action.constraints),
      };
    case 'SET_MASTER_VOLUME_NORM': {
      // Strictly isolated engine-only volume update: does NOT touch updatedAt, Layer A/B, or stale flags
      const clamped = Math.max(0, Math.min(1, action.norm01));
      const trimDb = sanitizeListeningTrimDb(sliderToMasterDb(clamped));
      return {
        ...state,
        masterVolumeNorm: clamped,
        activeIem: {
          ...state.activeIem,
          listeningTrimDb: trimDb,
        },
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          listeningTrimDb: trimDb,
        }),
      };
    }
    case 'SET_SWEEP_OFFSET_DB':
      return { ...state, sweepOffsetDb: clampSweepOffsetDb(action.offsetDb) };
    case 'SET_TRACK_NORMALIZE':
      return { ...state, trackNormalizeEnabled: action.enabled };
    case 'SET_LOOP_PRESET':
      return { ...state, activeLoopPreset: action.preset };
    case 'SET_LOOP_WINDOWS':
      return { ...state, loopWindows: action.windows, loopAnalyzing: action.analyzing };
    case 'SET_TRACK':
      return {
        ...state,
        track: action.track,
        currentTimeSec: 0,
        activeLoopPreset: 'full',
        loopWindows: {
          full: { startSec: 0, endSec: action.track.durationSec },
          bass: { startSec: 0, endSec: action.track.durationSec },
          vocal: { startSec: 0, endSec: action.track.durationSec },
          treble: { startSec: 0, endSec: action.track.durationSec },
        },
        loopAnalyzing: true,
        errorMessage: null,
      };
    case 'SET_PLAYING':
      return { ...state, isPlaying: action.isPlaying };
    case 'SET_CURRENT_TIME':
      return { ...state, currentTimeSec: action.sec };
    case 'SYNC_ENGINE_STATUS':
      return { ...state, engineStatus: action.status };
    case 'SET_NATIVE_AUDIO_ROUTE':
      return { ...state, nativeAudioRoute: action.route };
    case 'ADD_SESSION_LOCAL': {
      const nextLayerA = action.resetLayerA ? DEFAULT_LAYER_A : state.layerA;
      return {
        ...state,
        layerA: nextLayerA,
        sessions: [action.session, ...state.sessions.filter((s) => s.sessionId !== action.session.sessionId)],
        iems: patchActiveIemInList(state.iems, state.activeIem.id, {
          draftLayerA: nextLayerA,
          updatedAt: Date.now(),
        }),
      };
    }
    case 'REMOVE_SESSION_LOCAL':
      return {
        ...state,
        sessions: state.sessions.filter((s) => s.sessionId !== action.sessionId),
      };
    case 'SET_ERROR':
      return { ...state, errorMessage: action.message };
    case 'CLEAR_ERROR_IF_MATCH':
      return state.errorMessage === action.message ? { ...state, errorMessage: null } : state;
    case 'SET_TOAST':
      return { ...state, toastMessage: action.message };
  }
}
