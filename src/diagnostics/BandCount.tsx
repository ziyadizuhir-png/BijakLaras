import { useEffect, useRef, useState } from 'react';
import { BAND_TOLERANCE_DB, type bandCountReport } from '../dsp/bandCount.ts';
import type { ConsolidatePEQInput } from '../dsp/consolidator.ts';
import { useI18n } from '../i18n/index.tsx';

export function BandCount({input}:{input:ConsolidatePEQInput}) {
  const en = useI18n().locale === 'en';
  const worker = useRef<Worker | null>(null);
  const [report,setReport] = useState<ReturnType<typeof bandCountReport> | 'busy' | 'failed'>();
  useEffect(() => () => worker.current?.terminate(), []);
  function run() {
    setReport('busy');
    const fail = () => {
      worker.current?.terminate();
      setReport('failed');
    };
    try {
      const task = new Worker(new URL('./bandCount.worker.ts', import.meta.url), {type:'module'});
      worker.current = task;
      task.onmessage = e => {
        task.terminate();
        setReport(e.data);
      };
      task.onerror = task.onmessageerror = fail;
      task.postMessage(input);
    } catch {
      fail();
    }
  }
  return <div className="my-2 tabular-nums">
    <button type="button" className="min-h-11 px-3 rounded-full bg-[var(--color-surface-2)]"
      disabled={report==='busy'} onClick={run}>
      {report==='busy' ? '…' : en ? 'Compare band limits' : 'Bandingkan had band'}
    </button>
    {report==='failed' && <p role="alert">{en?'Comparison failed':'Perbandingan gagal'}</p>}
    {typeof report==='object' && <>
      <p>{en?'Reserved for Peak/Dip':'Khas untuk Peak/Dip'} · {report.reserved}</p>
      <table className="w-full text-left">
        <thead><tr><th>{en?'Limit':'Had'}</th><th>{en?'Used':'Guna'}</th>
          <th>RMSE dB</th><th>{en?'Improvement':'Penurunan'} dB</th></tr></thead>
        <tbody>{report.rows.map(r=><tr key={r.budget}>
          <td>{r.budget}</td><td>{r.used}</td><td>{r.rms?.toFixed(3) ?? '—'}</td>
          <td>{r.improvement?.toFixed(3) ?? '—'}</td>
        </tr>)}</tbody>
      </table>
      {report.near !== undefined && <p>{en?'Smallest limit within':'Had terendah dalam'}
        {' '}{BAND_TOLERANCE_DB} dB {en?'of best RMSE':'daripada RMSE terbaik'} · {report.near}</p>}
      {(!report.rows.length || report.rows.some(r=>r.rms===null)) &&
        <p>{en?'Unavailable without a comparable fit and reserved slots.':'Perlu sasaran setara dan slot Peak/Dip yang mencukupi.'}</p>}
    </>}
  </div>;
}
