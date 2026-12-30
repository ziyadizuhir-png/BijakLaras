/**
 * TypeScript bridge for the local Android `AudioGuard` Capacitor plugin.
 *
 * Completely dormant on Web/PWA (`isNativePlatform() === false` -> returns null / no-ops).
 */

import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { getNativePlatformName, isNativePlatform } from './platform.ts';

export type NativeAudioRouteType = 'usb' | 'wired' | 'bluetooth' | 'speaker' | 'unknown';

export interface NativeAudioRouteInfo {
  route: NativeAudioRouteType;
  label: string;
  isSpeaker: boolean;
  isBluetooth: boolean;
}

interface AudioGuardPluginInterface {
  getAudioRoute(): Promise<NativeAudioRouteInfo>;
  requestAudioFocus(): Promise<{ granted: boolean }>;
  abandonAudioFocus(): Promise<void>;
  addListener(
    eventName: 'audioBecomingNoisy',
    listenerFunc: (event: { reason: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioRouteChanged',
    listenerFunc: (event: NativeAudioRouteInfo) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'audioFocusLost',
    listenerFunc: (event: { focusChange: number; permanent: boolean }) => void,
  ): Promise<PluginListenerHandle>;
}

const AudioGuard = registerPlugin<AudioGuardPluginInterface>('AudioGuard');

function isAndroidNative(): boolean {
  return isNativePlatform() && getNativePlatformName() === 'android';
}

export async function getNativeAudioRoute(): Promise<NativeAudioRouteInfo | null> {
  if (!isAndroidNative()) return null;
  try {
    return await AudioGuard.getAudioRoute();
  } catch {
    return null;
  }
}

export async function requestNativeAudioFocus(): Promise<boolean> {
  if (!isAndroidNative()) return true;
  try {
    const res = await AudioGuard.requestAudioFocus();
    return Boolean(res?.granted);
  } catch {
    return true;
  }
}

export async function abandonNativeAudioFocus(): Promise<void> {
  if (!isAndroidNative()) return;
  try {
    await AudioGuard.abandonAudioFocus();
  } catch {
    // Non-fatal
  }
}

export interface AudioGuardListeners {
  onBecomingNoisy: () => void;
  onAudioFocusLost: () => void;
  onRouteChanged: (route: NativeAudioRouteInfo) => void;
}

/**
 * Subscribes to Android AudioGuard events and queries the initial audio output route.
 * Returns a cleanup function. Complete no-op on Web/PWA.
 */
export function subscribeNativeAudioGuard(listeners: AudioGuardListeners): () => void {
  if (!isAndroidNative()) {
    return () => {};
  }

  let disposed = false;
  const handles: PluginListenerHandle[] = [];

  void getNativeAudioRoute().then((initial) => {
    if (!disposed && initial) {
      listeners.onRouteChanged(initial);
    }
  });

  void AudioGuard.addListener('audioBecomingNoisy', () => {
    if (!disposed) listeners.onBecomingNoisy();
  })
    .then((h) => {
      if (disposed) void h.remove();
      else handles.push(h);
    })
    .catch(() => {});

  void AudioGuard.addListener('audioFocusLost', () => {
    if (!disposed) listeners.onAudioFocusLost();
  })
    .then((h) => {
      if (disposed) void h.remove();
      else handles.push(h);
    })
    .catch(() => {});

  void AudioGuard.addListener('audioRouteChanged', (route) => {
    if (!disposed && route) listeners.onRouteChanged(route);
  })
    .then((h) => {
      if (disposed) void h.remove();
      else handles.push(h);
    })
    .catch(() => {});

  return () => {
    disposed = true;
    for (const h of handles) {
      void h.remove();
    }
    handles.length = 0;
  };
}
