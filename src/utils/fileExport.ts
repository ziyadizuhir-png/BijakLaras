import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Browser clipboard & text file download helpers with mobile/iOS Safari fallbacks.
 */

/**
 * Copies plain text to clipboard using Clipboard API when available,
 * falling back to an offscreen textarea + execCommand('copy') for mobile/non-HTTPS contexts.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea fallback
    }
  }

  if (typeof document === 'undefined') {
    return false;
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

type Status = 'downloads' | 'saved' | 'cancelled' | 'browser' | 'failed';
const exportsBridge = registerPlugin<{
  save(options: { filename: string; content: string }): Promise<{ status: 'downloads' | 'saved' | 'cancelled' }>;
}>('ExportFiles');

export function exportMessage(status: Status, locale: string): string {
  const en = locale === 'en';
  switch (status) {
    case 'downloads': return en ? 'Saved to Downloads/BijakLaras' : 'Disimpan dalam Downloads/BijakLaras';
    case 'saved': return en ? 'File saved.' : 'Fail disimpan.';
    case 'browser': return en ? 'Download started.' : 'Muat turun dimulakan.';
    case 'cancelled': return en ? 'Export cancelled.' : 'Eksport dibatalkan.';
    default: return en ? 'Could not save file. Check storage.' : 'Gagal menyimpan fail. Semak storan.';
  }
}

export async function downloadTextFile(filename: string, content: string): Promise<Status> {
  try {
    if (Capacitor.getPlatform() === 'android') {
      return (await exportsBridge.save({ filename, content })).status;
    }
    const type = filename.endsWith('.json') ? 'application/json' : 'text/plain;charset=utf-8';
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    try {
      link.href = url;
      link.download = filename;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      return 'browser';
    } finally {
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  } catch {
    return 'failed';
  }
}
