import { Measurement } from '../diagnostics/Measurement.tsx';
import { checkMusicPath } from '../audio/musicCheck.ts';
import { useState } from 'react';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { checkRender } from '../audio/offlineCheck.ts';
import { layerAToFilters } from '../dsp/layerA.ts';
import type { PEQFilter } from '../types/index.ts';

export function RenderCheck({tonal,local,rate,worklet}: {
  tonal:PEQFilter[]; local:PEQFilter[]; rate:number; worklet:boolean;
}) {
  const en = useI18n().locale === 'en';
  const [busy,setBusy] = useState(false);
  const [result,setResult] = useState<Awaited<ReturnType<typeof checkRender>> | 'failed'>();
  async function run() {
    setBusy(true);
    setResult(undefined);
    try {
      setResult(await checkRender(rate,worklet,tonal,local));
    } catch {
      setResult('failed');
    } finally {
      setBusy(false);
    }
  }
  return <div className="text-xs space-y-1 break-words">
    <button type="button" disabled={busy} className="min-h-11 px-3 rounded-full bg-[var(--color-surface-2)]"
      onClick={run}>{busy ? '…' : en ? 'Check filters offline' : 'Uji filter luar talian'}</button>
    <p>{worklet?'Worklet':'IIR'} · {rate} Hz · 20 Hz–{Math.min(16,rate*.00049)} kHz</p>
    {result === 'failed' ? <p role="alert">{en?'Render failed':'Ujian render gagal'}</p> :
      result && <div role="status">
        <p>Max {result.max.toExponential(2)} dB @ {Math.round(result.worstHz)} Hz</p>
        <p>RMS {result.rms.toExponential(2)} · P95 {result.p95.toExponential(2)} dB</p>
        <svg viewBox="0 0 300 60" role="img" aria-label={en?"Render minus RBJ":"Render tolak RBJ"}>
          <rect y="10" width="300" height="40" fill="var(--color-verified)" opacity=".1" />
          <polyline fill="none" stroke="currentColor" points={Array.from(result.delta,(d,i)=>
            [300*Math.log(result.hz[i]!/20)/Math.log(800),30-100*d].join(",")).join(" ")} />
        </svg>
        <p>Δ dB · ±0.2 · log Hz</p>
      </div>}
  </div>;
}

export function RenderReport() {
  const {state,layer0Filters,effectiveLayerB} = useAppStore();
  const en = useI18n().locale === 'en';
  const s = state.engineStatus;
  const tonal = [...layer0Filters,...layerAToFilters(state.layerA)];
  const worklet = !s.initialized || s.usingWorklet;
  return <details className="text-xs text-[var(--color-text-muted)] space-y-2">
    <summary className="min-h-11 py-3 cursor-pointer">{en?'Full tuning vs RBJ':'Talaan penuh lawan RBJ'}</summary>
    <p>{en?'Digital filters only, before playback gains and limiter.':'Filter digital sahaja, sebelum gain main balik dan limiter.'}</p>
    <RenderCheck key={JSON.stringify([tonal,effectiveLayerB,s.sampleRate,worklet])}
      tonal={tonal} local={effectiveLayerB} rate={s.sampleRate} worklet={worklet} />
    <Measurement key={JSON.stringify([s.sampleRate,tonal,effectiveLayerB])}
      rate={s.sampleRate} filters={[...tonal,...effectiveLayerB]} />
    {s.initialized && <MusicCheck />}
    {s.initialized && <p>{en?'Live path':'Laluan aktif'} · {s.activeBranch} · dB<br/>
      Preamp {s.activePreampDb?.toFixed(2)} · Makeup {s.musicMakeupDb?.toFixed(2)} ·
      A/B {s.abMatchDb.toFixed(2)} · Limiter {s.limiterReductionDb?.toFixed(2)}</p>}
  </details>;
}

function MusicCheck() {
  const {captureMusicPath} = useAppStore();
  const en = useI18n().locale === 'en';
  const [report,setReport] = useState<Awaited<ReturnType<typeof checkMusicPath>>|'busy'|'failed'>();
  async function run() {
    const path = captureMusicPath();
    if (!path) return setReport('failed');
    setReport('busy');
    try {
      setReport(await checkMusicPath(path));
    } catch {
      setReport('failed');
    }
  }
  return <div>
    <button type="button" className="min-h-11 px-3 rounded-full bg-[var(--color-surface-2)]"
      disabled={report==='busy'} onClick={run}>{en?'Check music path offline':'Uji laluan muzik luar talian'}</button>
    {report==='failed' ? <p role="alert">{en?'Check failed. Check playback and volume.':'Ujian gagal. Semak main balik dan volume.'}</p> :
      report==='busy' ? '…' : report && <div role="status">
        <p>{en?'Snapshot':'Semasa ujian'} · {report.branch} · Gain {report.expectedGain.toFixed(2)} dB</p>
        <p>{en?'Max error before limiter':'Ralat maks sebelum limiter'} {report.max.toExponential(2)} dB</p>
        {report.ceilingExceeded && <p role="alert">{en?'Output exceeded ceiling':'Output melebihi had'}</p>}
        <p>{en?'1 kHz peak before → after protection':'Puncak 1 kHz sebelum → selepas perlindungan'} {report.before.toFixed(2)} → {report.after.toFixed(2)} dBFS</p>
      </div>}
  </div>;
}
