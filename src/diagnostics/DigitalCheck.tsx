import { useState } from 'react';
import { checkRender } from '../audio/offlineCheck.ts';
import { digitalResponse, MAX_CAPTURE_BYTES } from '../dsp/digitalResponse.ts';
import { useI18n } from '../i18n/index.tsx';
import type { PEQFilter } from '../types/index.ts';

type Report = Pick<ReturnType<typeof digitalResponse>,'rms'|'max'|'worstHz'> | 'busy' | 'failed';
type Preset = {rate:number; filters:PEQFilter[]; preampDb:number};

const errorDb = (v:number)=>v>0 && v<.0001 ? v.toExponential(2) : v.toFixed(4);

function Reading({report}:{report?:Report}) {
  const en = useI18n().locale==='en';
  if (!report) return en?'Unverified':'Belum disahkan';
  if (report==='failed') return en?'Check failed':'Ujian gagal';
  if (report==='busy') return '…';
  return <span className={report.max>.05?'text-[var(--color-caution)]':''}>
    RMS {errorDb(report.rms)} · Max {errorDb(report.max)} dB @ {Math.round(report.worstHz)} Hz
  </span>;
}

function External({engine,rate,filters,preampDb}:Preset & {engine:string}) {
  const en = useI18n().locale==='en';
  const [report,setReport] = useState<Report>();
  async function load(file?:File) {
    if (!file) return setReport(undefined);
    setReport('busy');
    try {
      if (file.size>MAX_CAPTURE_BYTES) throw new Error('Capture too large');
      setReport(digitalResponse(await file.text(),rate,filters,preampDb));
    } catch {
      setReport('failed');
    }
  }
  return <div>
    <label className="block">{engine}
      <input type="file" accept=".txt,.csv" className="block min-h-11 w-full"
        disabled={report==='busy'} onChange={e=>void load(e.target.files?.[0])} />
    </label>
    <p role="status">{report==='failed'
      ? (en?'Check sample rate, stereo columns, frequency range and file size.'
        :'Semak kadar sampel, lajur stereo, julat frekuensi dan saiz fail.')
      : <Reading report={report}/>}</p>
  </div>;
}

export function DigitalCheck(preset:Preset) {
  const {rate,filters,preampDb} = preset;
  const en = useI18n().locale==='en';
  const [reports,setReports] = useState<Report[]>([]);
  async function run() {
    setReports(['busy','busy']);
    const next:Report[] = [];
    // Bound memory on mobile. An unavailable Worklet must not skip the IIR test.
    for (const worklet of [true,false]) {
      try {
        next.push(await checkRender(rate,worklet,[],filters,undefined,preampDb));
      } catch {
        next.push('failed');
      }
    }
    setReports(next);
  }
  return <details className="space-y-2 break-words">
    <summary className="min-h-11 py-3 cursor-pointer">{en?'Compare digital engines':'Bandingkan enjin digital'}</summary>
    <p>{rate} Hz · 20–{Math.min(16000,rate*.49)} Hz · PEQ + preamp {preampDb.toFixed(2)} dB</p>
    <p>{en?'Error vs RBJ on the channel with the largest peak error. No level alignment.'
      :'Ralat lawan RBJ pada saluran dengan ralat puncak terbesar. Tiada pelarasan aras.'}</p>
    <button type="button" disabled={reports.includes('busy')} onClick={run}
      className="min-h-11 px-3 rounded-full bg-[var(--color-surface-2)]">
      {en?'Test both offline':'Uji kedua-duanya luar talian'}
    </button>
    <div role="status">{['AudioWorklet','IIR'].map((name,i)=>
      <p key={name}>{name} · <Reading report={reports[i]}/></p>)}</div>
    <p>{en?'Import the digital response of this preset from each player. First line'
      :'Import respons digital preset ini daripada setiap pemain. Baris pertama'} <code># rate={rate}</code>
      {' · Hz, L dB, R dB · ≤ 2 MiB'}</p>
    <External engine="Equalizer APO" {...preset}/>
    <External engine="Poweramp EQ" {...preset}/>
  </details>;
}
