import { recordDiagnostic } from '../diagnostics/log.ts';
/**
 * Safe Capacitor native platform bridge for Bijak Laras.
 *
 * STRICT WEB/PWA SAFETY GUARANTEE:
 * Every native plugin call is guarded behind `isNativePlatform()`.
 * When running in a web browser or GitHub Pages PWA, zero native calls execute
 * and existing web fallbacks run untouched.
 */

import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { Share } from '@capacitor/share';
import { StatusBar, Style } from '@capacitor/status-bar';
import { KeepAwake } from '@capacitor-community/keep-awake';

export function isNativePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function getNativePlatformName(): string {
  try {
    return Capacitor.getPlatform();
  } catch {
    return 'web';
  }
}

/**
 * Configures Space Graphite dark status bar on native Android/iOS.
 * No-op on web/PWA.
 */
export async function configureNativeStatusBar(): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    await StatusBar.setStyle({ style: Style.Dark });
    if (getNativePlatformName() === 'android') {
      await StatusBar.setBackgroundColor({ color: '#141416' });
      await StatusBar.setOverlaysWebView({ overlay: false });
    }
  } catch {
    // Non-fatal on devices/emulators that restrict StatusBar API
  }
}

/**
 * Triggers a crisp tactile detent haptic on neutral `0.0 dB` slider snap.
 * Uses native Capacitor Haptics on Android/iOS and falls back to Web Vibration API on PWA.
 */
export function triggerDetentHaptic(): void {
  if (isNativePlatform()) {
    void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {
      // Ignore devices without haptic motor
    });
    return;
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(8);
    }
  } catch {
    // Ignore unsupported vibration environments
  }
}

/**
 * Prevents the Android screen from dimming/sleeping during active Peak & Dip sweeps.
 * No-op on web/PWA.
 */
export async function setNativeKeepAwake(enabled: boolean): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    if (enabled) {
      await KeepAwake.keepAwake();
    } else {
      await KeepAwake.allowSleep();
    }
  } catch {
    // Ignore KeepAwake failures gracefully
  }
}

/**
 * Shares a UTF-8 text file (PEQ .txt, Wavelet GraphicEQ, or Backup .json) via the
 * Android native Share Sheet by writing it to Capacitor Cache and invoking `@capacitor/share`.
 * Returns `true` if handled natively; returns `false` on web/PWA so browser download runs instead.
 */
export async function shareTextFileNatively(
  filename: string,
  content: string,
  title?: string,
): Promise<boolean> {
  if (!isNativePlatform()) return false;
  try {
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `exports/${safeName}`;
    await Filesystem.writeFile({
      path,
      data: content,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
      recursive: true,
    });
    const { uri } = await Filesystem.getUri({
      path,
      directory: Directory.Cache,
    });
    await Share.share({
      title: title ?? safeName,
      url: uri,
      dialogTitle: title ?? safeName,
    });
    return true;
  } catch {
    return false;
  }
}

export interface NativeLifecycleHandlers {
  /** Called when Android hardware Back button is pressed. Return `true` if handled internally. */
  onBackButton: () => boolean;
  /** Called when app moves to background (`isActive === false`). */
  onAppBackground: () => void;
}

/**
 * Registers Capacitor App lifecycle listeners (hardware Back button + background pause/flush).
 * Returns an async cleanup function. No-op on web/PWA.
 */
export function registerNativeLifecycle(handlers: NativeLifecycleHandlers): () => void {
  if (!isNativePlatform()) {
    return () => {};
  }

  let disposed = false;
  const handles: Array<{ remove: () => Promise<void> }> = [];

  void CapApp.addListener('backButton', () => {
    const handled = handlers.onBackButton();
    if (!handled) {
      void CapApp.minimizeApp().catch(() => {
        void CapApp.exitApp();
      });
    }
  }).then((h) => {
    if (disposed) {
      void h.remove();
    } else {
      handles.push(h);
    }
  });

  void CapApp.addListener('appStateChange', ({ isActive }) => {
    recordDiagnostic('app.lifecycle', { state: isActive ? 'active' : 'background' });
    if (!isActive) {
      handlers.onAppBackground();
    }
  }).then((h) => {
    if (disposed) {
      void h.remove();
    } else {
      handles.push(h);
    }
  });

  return () => {
    disposed = true;
    for (const h of handles) {
      void h.remove();
    }
    handles.length = 0;
  };
}
