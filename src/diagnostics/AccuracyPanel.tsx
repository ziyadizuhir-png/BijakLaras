import { useAppStore } from '../store/appStore.tsx';
import { getNativePlatformName, isNativePlatform } from '../native/platform.ts';
import { useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { benchmarkFilters } from '../dsp/accuracy.ts';
import { checkMeasurement } from '../dsp/measurementCheck.ts';
import { formatAutoEqPEQ } from '../dsp/formatter.ts';
import { RenderCheck } from '../features/RenderReport.tsx';

export function AccuracyPanel() {
  const en = useI18n().locale==='en';
  const [rate,setRate] = useState(48000);
  const [worklet,setWorklet] = useState(true);
  return <details className="text-xs text-[var(--color-text-muted)] space-y-3">
    <summary className="min-h-11 py-3 cursor-pointer">{en?'EQ accuracy · 7 filters':'Ketepatan EQ · 7 filter'}</summary>
    <p>Insert Deeper Audio · MassiveEQ</p>
    <DeviceCheck />
    <label>Hz <select className="min-h-11 bg-[var(--color-surface-2)]" value={rate}
      onChange={e=>setRate(Number(e.target.value))}>
      {[44100,48000,96000,192000].map(v=><option key={v}>{v}</option>)}
    </select></label>
    <label className="inline-flex items-center min-h-11 ml-3 gap-2">
      <input type="checkbox" checked={!worklet} onChange={e=>setWorklet(!e.target.checked)}/> IIR fallback
    </label>
    <RenderCheck key={rate+String(worklet)} rate={rate} worklet={worklet} tonal={benchmarkFilters()} local={[]} />
    <Measurement key={rate} rate={rate}/>
  </details>;
}

function Measurement({rate}:{rate:number}) {
  const en=useI18n().locale==='en';
  const [off,setOff]=useState<File>();
  const [on,setOn]=useState<File>();
  const [busy,setBusy]=useState(false);
  const [report,setReport]=useState<ReturnType<typeof checkMeasurement> | 'error'>();
  async function compare(){
    if(!off || !on) return;
    setBusy(true);
    try {
      setReport(checkMeasurement(await off.text(),await on.text(),rate));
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
    <pre className="overflow-x-auto text-[10px] select-text">{formatAutoEqPEQ({filters:benchmarkFilters(),preampDb:-4})}</pre>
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

function DeviceCheck() {
  const en = useI18n().locale==='en';
  const {checkDevice} = useAppStore();
  const [result,setResult] = useState<Awaited<ReturnType<typeof checkDevice>>|'busy'|'failed'>();
  const android = isNativePlatform() && getNativePlatformName()==='android';
  async function run() {
    setResult('busy');
    try {
      setResult(await checkDevice());
    } catch {
      setResult('failed');
    }
  }
  return <div>
    <p>{android?'Android WebView':'Web'} · {en?'Start playback first. Silent test at the active rate.':
      'Mainkan muzik dahulu. Ujian senyap pada kadar aktif.'}</p>
    <button className="min-h-11 px-3 rounded-full bg-[var(--color-surface-2)]" type="button"
      disabled={result==='busy'} onClick={run}>{en?'Test active DSP':'Uji DSP aktif'}</button>
    {result==='failed' ? <p role="alert">{en?'Check playback or Worklet support. No result.':
      'Semak main balik atau sokongan Worklet. Tiada keputusan.'}</p> :
      result==='busy' ? '…' : result && <p role="status">
        {result.worklet?'Worklet':'IIR'} · {result.rate} Hz · Max L {result.left.toExponential(2)} /
        R {result.right.toExponential(2)} dB
      </p>}
  </div>;
}
