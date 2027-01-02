import { recordDiagnostic, errorKind } from '../diagnostics/log.ts';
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
  sdk?: number;
}

interface FocusLoss {
  requestId: number;
  focusChange: number;
  permanent: boolean;
}

interface AudioGuardPluginInterface {
  getAudioRoute(): Promise<NativeAudioRouteInfo>;
  requestAudioFocus(options: { requestId: number }): Promise<{ granted: boolean; status?: number }>;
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
    eventName: 'audioFocusChanged',
    listenerFunc: (event: { requestId: number; focusChange: number }) => void,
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
    const route = await AudioGuard.getAudioRoute();
    recordDiagnostic('route.initial', { route: route.route, sdk: route.sdk });
    return route;
  } catch (error) {
    recordDiagnostic('route.error', { kind: errorKind(error) });
    return null;
  }
}

// One request per uninterrupted playback session. Invalidate synchronously
// before releasing, since the bridge may still have old callbacks in flight.
let nextRequestId = 0;
let active: { id: number; result: Promise<boolean> } | null = null;

export function requestNativeAudioFocus(): Promise<boolean> {
  if (!isAndroidNative()) return Promise.resolve(true);
  if (active) { recordDiagnostic('focus.reuse', { id: active.id }); return active.result; }
  const id = ++nextRequestId;
  recordDiagnostic('focus.request', { id });
  const result = AudioGuard.requestAudioFocus({ requestId: id })
    .then(({ granted, status }) => {
      recordDiagnostic('focus.result', { id, granted, status, accepted: active?.id === id });
      if (granted === true && active === null) {
        // Release an orphaned native grant left behind after abandonNativeAudioFocus().
        // Never abandon when active !== null && active.id !== id, which belongs to a newer session.
        void AudioGuard.abandonAudioFocus().catch(() => {});
        return false;
      }
      return active?.id === id && granted === true;
    })
    .catch(error => {
      recordDiagnostic('focus.bridge_error', { id, reason: 'request', kind: errorKind(error) });
      return false;
    })
    .then((granted) => {
      if (!granted && active?.id === id) active = null;
      return granted && active?.id === id;
    });
  active = { id, result };
  return result;
}

export async function abandonNativeAudioFocus(): Promise<void> {
  if (!isAndroidNative()) return;
  recordDiagnostic('focus.release', { id: active?.id });
  active = null;
  try {
    await AudioGuard.abandonAudioFocus();
  } catch (error) {
    recordDiagnostic('focus.bridge_error', { reason: 'release', kind: errorKind(error) });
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
  let receivedLiveRoute = false;
  const handles: PluginListenerHandle[] = [];

  void getNativeAudioRoute().then((initial) => {
    // The initial snapshot is only a fallback until this subscription sees a live route.
    if (!disposed && !receivedLiveRoute && initial) {
      listeners.onRouteChanged(initial);
    }
  });

  void AudioGuard.addListener('audioBecomingNoisy', () => {
    if (!disposed) { recordDiagnostic('route.noisy'); listeners.onBecomingNoisy(); }
  })
    .then((h) => {
      if (disposed) void h.remove();
      else handles.push(h);
    })
    .catch(error => recordDiagnostic('focus.bridge_error', { reason: 'subscribe', kind: errorKind(error) }));

  void AudioGuard.addListener('audioFocusChanged', (event) => {
    if (!disposed) recordDiagnostic('focus.callback', {
      id: event.requestId, change: event.focusChange, accepted: active?.id === event.requestId,
    });
  }).then(h => {
    if (disposed) void h.remove();
    else handles.push(h);
  }).catch(error => recordDiagnostic('focus.bridge_error', { reason: 'subscribe', kind: errorKind(error) }));

  void AudioGuard.addListener('audioFocusLost', (event) => {
    const accepted = !disposed && !!active && event.requestId === active.id;
    recordDiagnostic(accepted ? 'focus.loss' : 'focus.ignored', {
      id: event.requestId, change: event.focusChange, permanent: event.permanent, accepted,
    });
    if (!accepted) return;
    active = null;
    listeners.onAudioFocusLost(event);
  })
    .then((h) => {
      if (disposed) void h.remove();
      else handles.push(h);
    })
    .catch(error => recordDiagnostic('focus.bridge_error', { reason: 'subscribe', kind: errorKind(error) }));

  void AudioGuard.addListener('audioRouteChanged', (route) => {
    if (disposed || !route) return;
    receivedLiveRoute = true;
    recordDiagnostic('route.changed', { route: route.route, sdk: route.sdk });
    listeners.onRouteChanged(route);
  })
    .then((h) => {
      if (disposed) void h.remove();
      else handles.push(h);
    })
    .catch(error => recordDiagnostic('focus.bridge_error', { reason: 'subscribe', kind: errorKind(error) }));

  return () => {
    disposed = true;
    for (const h of handles) {
      void h.remove();
    }
    handles.length = 0;
  };
}
