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

interface FocusLoss {
  requestId: number;
  focusChange: number;
  permanent: boolean;
}

interface AudioGuardPluginInterface {
  getAudioRoute(): Promise<NativeAudioRouteInfo>;
  requestAudioFocus(options: { requestId: number }): Promise<{ granted: boolean }>;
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
    listenerFunc: (event: FocusLoss) => void,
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

// One request per uninterrupted playback session. Invalidate synchronously
// before releasing, since the bridge may still have old callbacks in flight.
let nextRequestId = 0;
let active: { id: number; result: Promise<boolean> } | null = null;

export function requestNativeAudioFocus(): Promise<boolean> {
  if (!isAndroidNative()) return Promise.resolve(true);
  if (active) return active.result;
  const id = ++nextRequestId;
  const result = AudioGuard.requestAudioFocus({ requestId: id })
    .then(({ granted }) => active?.id === id && granted === true)
    .catch(() => false)
    .then((granted) => {
      if (!granted && active?.id === id) active = null;
      return granted && active?.id === id;
    });
  active = { id, result };
  return result;
}

export async function abandonNativeAudioFocus(): Promise<void> {
  if (!isAndroidNative()) return;
  active = null;
  try {
    await AudioGuard.abandonAudioFocus();
  } catch {
    // Non-fatal
  }
}

export interface AudioGuardListeners {
  onBecomingNoisy: () => void;
  onAudioFocusLost: (event: FocusLoss) => void;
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

  void AudioGuard.addListener('audioFocusLost', (event) => {
    if (disposed || !active || event.requestId !== active.id) return;
    active = null;
    listeners.onAudioFocusLost(event);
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
