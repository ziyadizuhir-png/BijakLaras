import { AccuracyPanel } from './AccuracyPanel.tsx';
import { useAppStore } from '../store/appStore.tsx';
import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { downloadTextFile, exportMessage } from '../utils/fileExport.ts';
import { clearDiagnosticLog, getDiagnosticReport } from './log.ts';

type Snapshot = Parameters<typeof getDiagnosticReport>[0];

function FitAccuracy() {
  const {consolidationResult: fit} = useAppStore();
  const en = useI18n().locale === 'en';
  const {erb} = fit;
  if (!erb) return null;
  return <details className="text-xs leading-relaxed text-[var(--color-text-muted)] tabular-nums">
    <summary className="min-h-11 py-3 cursor-pointer">
      {en ? 'PEQ fit by auditory band' : 'Padanan PEQ mengikut jalur pendengaran'} · {fit.bandCount}/{fit.maxBands}
    </summary>
    <p>{en ? 'Predicted error vs current EQ target, before preamp.' :
      'Anggaran ralat berbanding sasaran EQ semasa, sebelum preamp.'}</p>
    <p>{en ? 'Physical RMSE (grid)' : 'RMSE fizikal (grid)'} · {fit.rmseDb.toFixed(3)} dB</p>
    <p>{en ? 'Perceptual RMSE (ERB)' : 'RMSE persepsi (ERB)'} · {erb.rmseDb.toFixed(3)} dB</p>
    {Math.abs(erb.worstDb) >= 0.0005 && <p>{en ? 'Worst ERB band' : 'Jalur ERB paling tersasar'} ·{' '}
      {Math.round(erb.lowHz)}–{Math.round(erb.highHz)} Hz · {erb.worstDb > 0 ? '+' : ''}{erb.worstDb.toFixed(3)} dB</p>}
    <p>{en ? 'ERB averages signed errors within each band. This is not an ear measurement.' :
      'ERB mempuratakan ralat bertanda dalam setiap jalur. Ini anggaran digital, bukan ukuran telinga.'}</p>
  </details>;
}

export function DiagnosticPanel({ open, snapshot }: { open: boolean; snapshot: Snapshot }) {
  const { locale } = useI18n();
  const en = locale === 'en';
  const [summary, setSummary] = useState(() => getDiagnosticReport());
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setSummary(getDiagnosticReport());
      setMessage('');
    }
  }, [open]);
  const content = () => JSON.stringify(getDiagnosticReport(snapshot), null, 2);
  const exportLog = async () => {
    setBusy(true);
    try {
      const filename = 'bijak-laras-bug-log-' + Date.now() + '.json';
      const json = content();
      setMessage(exportMessage(await downloadTextFile(filename, json), locale));
    } catch {
      setMessage(en ? 'Could not export. Try Copy log.' : 'Eksport gagal. Cuba Salin log.');
    } finally {
      setSummary(getDiagnosticReport());
      setBusy(false);
    }
  };
  const copyLog = async () => {
    try {
      await navigator.clipboard.writeText(content());
      setMessage(en ? 'Log copied.' : 'Log disalin.');
    } catch {
      setMessage(en ? 'Copy unavailable. Use Export log.' : 'Gagal salin. Guna Eksport log.');
    }
  };
  const button = 'min-h-[44px] rounded-full px-4 bg-[var(--color-surface-2)] border border-[var(--color-border-hairline)] text-[12.5px] font-medium text-[var(--color-paper)] disabled:opacity-50';
  return (
    <section className="space-y-2.5 pt-2 border-t border-[var(--color-border-hairline)]">
      <h2 className="bl-mono-label">{en ? 'Diagnostics' : 'Diagnostik'}</h2>
      {open && <FitAccuracy />}
      {open && <AccuracyPanel />}
      <div className="rounded-[22px] border border-[var(--color-border-hairline)] bg-[var(--color-surface-1)] p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-[14px]">{en ? 'Bug log' : 'Log masalah'}</span>
          <span className="font-mono text-[11px] text-[var(--color-text-muted)]">{summary.entries.length} {en ? 'events' : 'peristiwa'}</span>
        </div>
        <p className="text-[12px] text-[var(--color-text-muted)] leading-relaxed">
          {en ? 'Recent playback, output, audio focus and app errors. Stored only on this device. No song names or profiles.' : 'Rekod main balik, output, audio focus dan ralat app. Disimpan pada peranti sahaja. Tiada nama lagu atau profil.'}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className={button} disabled={busy} onClick={() => void exportLog()}>{en ? 'Export log' : 'Eksport log'}</button>
          <button type="button" className={button} onClick={() => void copyLog()}>{en ? 'Copy log' : 'Salin log'}</button>
        </div>
        <details className="text-[12px] text-[var(--color-text-muted)]" onToggle={() => setSummary(getDiagnosticReport())}>
          <summary className="cursor-pointer">{en ? 'Recent events' : 'Peristiwa terkini'}</summary>
          <p className="font-mono text-[10px] break-all pt-2">v{summary.appVersion} · {summary.build}</p>
          {summary.entries.slice(-8).reverse().map((row, i) => <div key={row.at + '-' + i} className="font-mono text-[10px] break-words py-1">{new Date(row.at).toLocaleTimeString()} · {row.event}
            {row.data.ms !== undefined && ' · '+row.data.ms.toFixed(1)+' ms'}
            {row.data.hit !== undefined && (row.data.hit ? ' · HIT' : ' · MISS')}
            {row.data.bytes !== undefined && ' · '+(row.data.bytes/1048576).toFixed(1)+' MiB'}
          </div>)}
          <button type="button" className="min-h-[44px] underline" onClick={() => {
            if (!window.confirm(en ? 'Clear the local diagnostic log?' : 'Padam log diagnostik tempatan?')) return;
            clearDiagnosticLog(); setSummary(getDiagnosticReport());
          }}>{en ? 'Clear log' : 'Padam log'}</button>
        </details>
        {message && <p role="status" className="text-[12px] text-[var(--color-text-primary)]">{message}</p>}
      </div>
    </section>
  );
}
