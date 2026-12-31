import { useMemo } from 'react';
import { useAppStore } from '../store/appStore.tsx';
import { useI18n } from '../i18n/index.tsx';
import { DEFAULT_DF_MODIFIER, getTargetReferenceForRig, resolveBaseTarget } from '../dsp/index.ts';
import { fitResidual } from '../dsp/residual.ts';

export function FitReport() {
  const { state, layer0Filters } = useAppStore();
  const en = useI18n().locale === 'en';
  const {rawFR,rigType,startingMode} = state.activeIem;
  const rate = state.engineStatus.sampleRate;
  const ref = getTargetReferenceForRig(state.targetRegistry,rigType);
  const rows = useMemo(() => rawFR && !ref.isPlaceholder && startingMode === 'ief2025'
    ? fitResidual(rawFR,resolveBaseTarget(ref,DEFAULT_DF_MODIFIER,rate),layer0Filters,rate) : null,
    [rawFR,ref,rate,layer0Filters,startingMode]);
  if (!rawFR) return null;
  return <details className="text-xs text-[var(--color-text-muted)]">
    <summary className="min-h-11 py-3 cursor-pointer">{en ? 'AutoEQ residual' : 'Baki ralat AutoEQ'}</summary>
    {!rows ? <p>{en ? 'No comparable starting reference' : 'Rujukan awal tidak dapat dibandingkan'}</p> :
      <>
        <p>{ref.name} · {rate} Hz · {en ? 'Predicted before tuning' : 'Ramalan sebelum talaan'}</p>
        <p>{en ? 'Median aligned at 200–3000 Hz. Above 10 kHz is observation only.'
          : 'Median diselaras pada 200–3000 Hz. Atas 10 kHz untuk pemerhatian sahaja.'}</p>
        <p>{en ? "+ above target, − below target at the largest deviation." : "+ melebihi target, − di bawah target pada sisihan terbesar."}</p>
        <table className="w-full text-left tabular-nums my-2">
          <thead><tr><th>Hz</th><th>RMS dB<br/>{en ? 'Before → after' : 'Awal → akhir'}</th><th>Max dB @ Hz</th></tr></thead>
          <tbody>{rows.map(r=><tr key={r.low}><td>{Math.round(r.low)}–{Math.round(r.high)}</td>
            <td>{r.beforeRms.toFixed(2)} → {r.rms.toFixed(2)}</td><td>{r.signedWorst>0?"+":""}{r.signedWorst.toFixed(2)} @ {Math.round(r.worstHz)}</td></tr>)}</tbody>
        </table>
        {rows.map(r=>r.leakage && <p key={r.low}>
          {en?'EQ spill above 10 kHz in shared range':'Kesan EQ atas 10 kHz dalam julat bersama'} ·
          RMS {r.leakage.rms.toFixed(2)} · Max {r.leakage.max.toFixed(2)} dB @ {Math.round(r.leakage.worstHz)} Hz
        </p>)}
      </>}
  </details>;
}
