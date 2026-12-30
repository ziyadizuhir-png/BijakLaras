import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/index.tsx';
import { isNativePlatform, shareTextFileNatively } from '../native/platform.ts';
import { clearDiagnosticLog, getDiagnosticReport } from './log.ts';

type Snapshot = Parameters<typeof getDiagnosticReport>[0];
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
      if (isNativePlatform()) {
        // Only share on explicit user interaction.
        const shared = await shareTextFileNatively(filename, json, 'Bijak Laras · Bug log');
        if (!shared) setMessage(en ? 'Sharing unavailable. Try Copy log.' : 'Kongsi gagal. Cuba Salin log.');
      } else {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url; a.download = filename; a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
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
