import { useEffect, useState } from 'react';
import { checkRender } from '../audio/offlineCheck.ts';
import { auditSerialized } from '../dsp/exportAudit.ts';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';

export function ActiveAudit() {
  const {state, consolidationResult, captureActivePEQ} = useAppStore();
  const en = useI18n().locale === 'en';
  const {activeBranch, sampleRate, initialized, usingWorklet} = state.engineStatus;
  const [status,setStatus] = useState('');
  useEffect(() => {
    setStatus('');
    if (!initialized || activeBranch !== 'preview10Band') return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const live = captureActivePEQ();
      if (!live || live.rate !== sampleRate) {
        setStatus(en ? 'Waiting for audio' : 'Menunggu audio');
        return;
      }
      try {
        let max = 0;
        // The measured FFT already includes the captured preamp. Compare it
        // with the files once, without adding another copy of the preamp.
        await checkRender(live.rate,live.worklet,[],live.filters,(hz,actual) => {
          const {txt,poweramp} = auditSerialized(consolidationResult,hz,actual,0,live.rate);
          max = Math.max(max,txt.error.max,poweramp.error.max);
        },live.preampDb);
        if (!cancelled) setStatus((max <= .05 ? '✓' : '⚠') + ' TXT / Poweramp · Δ Max ' +
          (max>0 && max<.001 ? max.toExponential(2) : max.toFixed(3)) + ' dB');
      } catch {
        if (!cancelled) setStatus(en ? 'Audit failed' : 'Audit gagal');
      }
    },350);
    return () => { cancelled = true; window.clearTimeout(timer); };
  },[activeBranch,initialized,sampleRate,usingWorklet,state.isPlaying,consolidationResult,captureActivePEQ,en]);

  return <div role="status" className="text-xs text-[var(--color-text-muted)]">
    {!initialized ? (en ? 'Start playback for auto audit' : 'Mainkan audio untuk audit automatik')
      : activeBranch !== 'preview10Band' ? (en ? 'Reference' : 'Rujukan') + ' · ' + activeBranch
      : <><p>{en?'Export files':'Fail eksport'} · {sampleRate} Hz · {status || '…'}</p>
        <p>{en ? 'Offline PEQ + preamp vs file values. Measure the player separately.'
          : 'PEQ + preamp luar talian lawan nilai fail. Ukur pemain secara berasingan.'}
          {' · 20 Hz–'}{Math.min(16,sampleRate*.00049)} kHz · ≤ 0.05 dB</p></>}
  </div>;
}
