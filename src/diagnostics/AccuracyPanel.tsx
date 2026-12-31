import { useAppStore } from '../store/appStore.tsx';
import { getNativePlatformName, isNativePlatform } from '../native/platform.ts';
import { useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { benchmarkFilters } from '../dsp/accuracy.ts';
import { Measurement } from './Measurement.tsx';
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
    <Measurement key={rate} rate={rate} filters={benchmarkFilters()}
      preset={formatAutoEqPEQ({filters:benchmarkFilters(),preampDb:-4})}/>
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
