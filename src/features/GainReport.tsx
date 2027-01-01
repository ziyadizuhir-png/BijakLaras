import { useEffect, useMemo, useState } from 'react';
import { gainAudit } from '../audio/gainAudit.ts';
import { readExports } from '../dsp/exportAudit.ts';
import { useI18n } from '../i18n/index.tsx';
import { useAppStore } from '../store/appStore.tsx';

const db = (v:number)=>Math.abs(v)<.005 ? '0.00' : (v>0?'+':'')+v.toFixed(2);

export function GainReport() {
  const en = useI18n().locale==='en';
  const {state,consolidationResult,captureMusicPath} = useAppStore();
  const status = state.engineStatus;
  const exported = useMemo(()=>readExports(consolidationResult),[consolidationResult]);
  const [open,setOpen] = useState(false);
  const [gain,setGain] = useState<ReturnType<typeof gainAudit>>(null);
  useEffect(()=>{
    const path = open && state.isPlaying ? captureMusicPath() : null;
    setGain(path?.branch===status.activeBranch ? gainAudit(path,status.sampleRate,exported) : null);
  },[open,state.isPlaying,status,exported,captureMusicPath]);

  return <details className="text-xs text-[var(--color-text-muted)] tabular-nums"
    onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="min-h-11 py-3 cursor-pointer">{en?'Playback vs export gain':'Gain main balik dan eksport'}</summary>
    <p>Preamp · TXT {db(exported.txt.preampDb)} · Poweramp {db(exported.poweramp.preampDb)} dB</p>
    {gain ? <>
      <p>{gain.branch} · Preamp {db(gain.preamp)} · Makeup {db(gain.makeup)} · A/B {db(gain.match)} dB</p>
      <p className="text-[var(--color-paper)]">{en?'Playback gain':'Gain main balik'} {db(gain.playback)} dB
        {' · Δ TXT '}{db(gain.txtDelta)} · Δ Poweramp {db(gain.powerampDelta)} dB</p>
      <p>{en?'Gain only. EQ shape and perceived loudness can differ.'
        :'Gain sahaja. Bentuk EQ dan kelantangan yang didengar boleh berbeza.'}</p>
      <p>Track {db(gain.track)} · Master {db(gain.master)} dB</p>
      <p>{en?'Total before limiter':'Jumlah sebelum limiter'} {db(gain.total)} dB
        {' · Limiter '}{status.limiterReductionDb===undefined?'—':db(status.limiterReductionDb)} dB</p>
      <p>{en?'Only the preset preamp is exported. The limiter varies with the music.'
        :'Hanya preamp preset dieksport. Limiter berubah mengikut muzik.'}</p>
    </> : <p>{en?'Play music at nonzero volume and wait for the active path.'
      :'Mainkan muzik dengan volume di atas sifar dan tunggu laluan aktif.'}</p>}
  </details>;
}
