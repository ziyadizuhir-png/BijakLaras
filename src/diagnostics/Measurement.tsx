import { useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { checkMeasurement } from '../dsp/measurementCheck.ts';
import type { PEQFilter } from '../types/index.ts';

export function Measurement({rate,filters,preset}:{rate:number;filters:PEQFilter[];preset?:string}) {
  const en=useI18n().locale==='en';
  const [off,setOff]=useState<File>();
  const [on,setOn]=useState<File>();
  const [busy,setBusy]=useState(false);
  const [report,setReport]=useState<ReturnType<typeof checkMeasurement> | 'error'>();
  async function compare(){
    if(!off || !on) return;
    setBusy(true);
    try {
      setReport(checkMeasurement(await off.text(),await on.text(),rate,filters));
    } catch {
      setReport('error');
    } finally {
      setBusy(false);
    }
  }
  return <details className="space-y-2">
    <summary className="min-h-11 py-3 cursor-pointer">{en?'Compare physical measurements':'Bandingkan ukuran fizikal'}</summary>
    <p>{en?'Use the same fixture, device, rate and volume. Import two external FR files (Hz, dB). Shape only, aligned at 1 kHz.':
      'Gunakan kedudukan IEM, peranti, kadar sampel dan volume sama. Import dua fail FR luar (Hz, dB). Bentuk sahaja, diselaras pada 1 kHz.'}</p>
    <p>{rate} Hz · {filters.filter(f=>f.enabled && f.gain!==0).length} {en?'active filters':'filter aktif'}</p>
    {preset && <pre className="overflow-x-auto text-[10px] select-text">{preset}</pre>}
    {(['OFF','ON'] as const).map(mode=><label className="block" key={mode}>EQ {mode}
      <input type="file" accept=".txt,.csv" className="block min-h-11 w-full" disabled={busy}
        onChange={e=>{setReport(undefined);(mode==='ON'?setOn:setOff)(e.target.files?.[0]);}}/>
    </label>)}
    <button type="button" className="min-h-11 px-4 rounded-full bg-[var(--color-surface-2)] disabled:opacity-50"
      disabled={!off || !on || busy} onClick={compare}>{en?'Compare':'Bandingkan'}</button>
    {report==='error'?<p role="alert">{en?'Check the FR files and coverage.':'Semak fail FR dan liputan frekuensi.'}</p>:
      report && <p role="status">{Math.round(report.low)}–{Math.round(report.high)} Hz · 48 PPO<br/>
        RMS {report.rms.toFixed(3)} · P95 {report.p95.toFixed(3)} dB<br/>
        Max {report.max.toFixed(3)} dB @ {Math.round(report.worstHz)} Hz</p>}
  </details>;
}
