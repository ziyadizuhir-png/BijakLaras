import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { RigType } from '../types/index.ts';
import { BijakLarasAudioEngine, BijakLarasSweepGenerator } from '../audio/index.ts';
import { setSetting, SETTING_KEYS } from '../db/index.ts';
import { releaseFocusWhenIdle } from './playbackFocus.ts';
import { abandonNativeAudioFocus } from '../native/index.ts';
import type { Action, ActiveSheet, NewIemWizardPreset, RigMySoundInfo, AppState } from './appTypes.ts';
import { computeRigMySoundInfo } from './profileMath.ts';

export function useNavigation({
  rankedBusy,
  trackLoadSeqRef,
  setRankedBusy,
  state,
  engineRef,
  dispatch,
  playbackFocusSeqRef,
  sweepGenRef,
  setSaveAsNeutralChoice,
  reportStorageError,
  setNewIemWizardPreset,
}: {
  rankedBusy: boolean;
  trackLoadSeqRef: RefObject<number>;
  setRankedBusy: Dispatch<SetStateAction<boolean>>;
  state: AppState;
  engineRef: RefObject<BijakLarasAudioEngine | null>;
  dispatch: Dispatch<Action>;
  playbackFocusSeqRef: RefObject<number>;
  sweepGenRef: RefObject<BijakLarasSweepGenerator | null>;
  setSaveAsNeutralChoice: Dispatch<SetStateAction<boolean>>;
  reportStorageError: (actionLabel: string, err: unknown) => void;
  setNewIemWizardPreset: Dispatch<SetStateAction<NewIemWizardPreset | null>>;
}) {

  const setActiveSheet = useCallback(
    (sheet: ActiveSheet) => {
      if (rankedBusy && sheet !== 'none') {
        trackLoadSeqRef.current++;
        setRankedBusy(false);
      }
      if (sheet === 'peakDip' && state.activeSheet !== 'peakDip') {
        // Safety: always reset sweep level offset to 0 dB whenever a new Peak & Dip session begins
        engineRef.current?.resetSweepTrimOffset();
        dispatch({ type: 'SET_SWEEP_OFFSET_DB', offsetDb: 0 });
      }
      if (state.activeSheet === 'peakDip' && sheet !== 'peakDip') {
        playbackFocusSeqRef.current++;
        sweepGenRef.current?.stop();
        if (engineRef.current) {
          engineRef.current.setRefinementHeadroomLock(false);
          engineRef.current.releaseTunedSweepLock(true);
          dispatch({ type: 'SYNC_ENGINE_STATUS', status: engineRef.current.getStatus() });
        }
        dispatch({ type: 'RELEASE_SWEEP_LOCK' });
        // The sweep owned the focus request. Closing the sheet without handing it
        // back leaves Android ducking other media until the app exits.
        releaseFocusWhenIdle({
          musicPlaying: Boolean(engineRef.current?.getStatus().isPlaying),
          abandon: abandonNativeAudioFocus,
        });
      }
      if (state.activeSheet === 'confirm' && sheet !== 'confirm') {
        setSaveAsNeutralChoice(false);
        dispatch({ type: 'SET_AUDITION_MODE', mode: 'tuned' });
      }
      dispatch({ type: 'SET_SHEET', sheet });
    },
    [state.activeSheet, rankedBusy, trackLoadSeqRef, setRankedBusy, engineRef, dispatch, playbackFocusSeqRef, sweepGenRef, setSaveAsNeutralChoice],
  );

  const setActiveMySoundRig = useCallback(
    (rigType: RigType) => {
      dispatch({ type: 'SET_MY_SOUND_RIG', rigType });
      void setSetting(SETTING_KEYS.ACTIVE_MY_SOUND_RIG, rigType).catch((err) =>
        reportStorageError('pilihan rig My Sound', err),
      );
    },
    [reportStorageError, dispatch],
  );

  const getMySoundForRig = useCallback(
    (rigType: RigType): RigMySoundInfo => {
      const sr = engineRef.current?.getStatus().sampleRate ?? 48000;
      return computeRigMySoundInfo(state.sessions, state.targetRegistry, rigType, sr);
    },
    [state.sessions, state.targetRegistry, engineRef],
  );

  const openNewIemWizard = useCallback((preset?: NewIemWizardPreset) => {
    setNewIemWizardPreset(
      preset ?? {
        rigType: state.activeIem.rigType,
        startingMode: 'ief2025',
      },
    );
    dispatch({ type: 'SET_TAB', tab: 'iem' });
  }, [state.activeIem.rigType, dispatch, setNewIemWizardPreset]);

  const clearNewIemWizardPreset = useCallback(() => {
    setNewIemWizardPreset(null);
  }, [setNewIemWizardPreset]);

  return {
    setActiveSheet,
    setActiveMySoundRig,
    getMySoundForRig,
    openNewIemWizard,
    clearNewIemWizardPreset,
  };
}
