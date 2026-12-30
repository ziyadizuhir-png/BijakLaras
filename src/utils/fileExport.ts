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

import { isNativePlatform, shareTextFileNatively } from '../native/index.ts';

/**
 * Triggers a local UTF-8 text file download on Web/PWA, or opens the native Android
 * Share Sheet (for direct handoff to Wavelet / Poweramp EQ / Qudelix / Drive) when running
 * inside Capacitor Android.
 */
export function downloadTextFile(filename: string, content: string): void {
  if (isNativePlatform()) {
    void shareTextFileNatively(filename, content, filename).then((handled) => {
      if (!handled) {
        triggerBrowserTextDownload(filename, content);
      }
    });
    return;
  }

  triggerBrowserTextDownload(filename, content);
}

function triggerBrowserTextDownload(filename: string, content: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return;
  }

  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}
