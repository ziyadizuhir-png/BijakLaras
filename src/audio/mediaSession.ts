/**
 * MediaSession & iOS AudioSession bridge for Web Audio API playback.
 *
 * Why a silent `<audio>` anchor is used alongside Web Audio API:
 *  - Mobile OS lock-screen controls (Android media notification, iOS Control Center) and
 *    hardware play/pause buttons require an active HTMLMediaElement session.
 *  - Routing Web Audio through `MediaStreamAudioDestinationNode` would add noticeable A/B
 *    switching latency, whereas playing a tiny silent PCM WAV anchor alongside the direct
 *    `AudioContext.destination` output keeps A/B latency near zero.
 *  - On iOS Safari (16.4+), setting `navigator.audioSession.type = 'playback'` prevents
 *    the hardware ring/silent switch from muting playback.
 *
 * Concept inspired by modernGraphTool's MediaSessionBridge (MIT License).
 */

import { Capacitor } from '@capacitor/core';

export interface MediaSessionHandlers {
  currentPosition?: () => number;
  play: () => void;
  pause: () => void;
  stop?: () => void;
  seekTo: (timeSec: number) => void;
}

export interface MediaSessionPosition {
  duration: number;
  position: number;
}

const DEFAULT_ANCHOR_LOOP_SEC = 10;
const ANCHOR_SAMPLE_RATE = 8000;
const MAX_TIMELINE_SECONDS = 3600;
const TIMELINE_SLACK_SECONDS = 1;
const DRIFT_TOLERANCE_SECONDS = 0.35;

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max);
}

/**
 * Builds a valid silent 8-bit unsigned PCM mono WAV ArrayBuffer in memory
 * (zero network requests or shipped audio assets).
 * Pure function — directly unit-testable in Node/Vitest.
 */
export function buildSilentWavBuffer(
  seconds: number,
  sampleRate: number = ANCHOR_SAMPLE_RATE,
): ArrayBuffer {
  const safeSec = Math.max(1, Math.min(seconds, MAX_TIMELINE_SECONDS + TIMELINE_SLACK_SECONDS));
  const safeRate = Math.max(1000, Math.round(sampleRate));
  const samples = Math.ceil(safeSec * safeRate);
  const buf = new ArrayBuffer(44 + samples);
  const view = new DataView(buf);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, safeRate, true);
  view.setUint32(28, safeRate, true); // byte rate (8-bit mono = rate * 1)
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, samples, true);
  // 8-bit PCM is unsigned; 128 represents digital silence (0.0).
  new Uint8Array(buf, 44).fill(128);

  return buf;
}

function createSilentWavUrl(seconds: number): string | null {
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  const buf = buildSilentWavBuffer(seconds, ANCHOR_SAMPLE_RATE);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

function resolveAppArtwork(): MediaImage[] {
  if (typeof document === 'undefined') return [];
  const icon =
    document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]') ??
    document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  return icon?.href ? [{ src: icon.href, sizes: '192x192', type: 'image/png' }] : [];
}

export class MediaSessionBridge {
  // Native AudioGuard owns Android focus. A second, silent HTML player
  // can compete for it in WebView. Keep the anchor on browsers and iOS.
  private readonly nativeAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  private readonly handlers: MediaSessionHandlers;
  private anchor: HTMLAudioElement | null = null;
  private anchorUrl: string | null = null;
  private anchorSeconds = 0;
  private handlersInstalled = false;
  private metadataKey = '';
  private suppressAnchorPause = false;
  private currentTimeline: MediaSessionPosition | null = null;

  constructor(handlers: MediaSessionHandlers) {
    this.handlers = handlers;
  }

  private getSession(): MediaSession | null {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return null;
    }
    return navigator.mediaSession ?? null;
  }

  /**
   * Notifies OS that playback has started. Call inside user gesture when possible.
   */
  public playing(): void {
    if (!this.nativeAndroid && typeof navigator !== 'undefined') {
      const audioSession = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
      if (audioSession) {
        try {
          audioSession.type = 'playback';
        } catch {
          // Ignore read-only or unsupported audioSession implementations
        }
      }
    }

    const anchor = this.ensureAnchor();
    if (anchor) {
      try {
        const playPromise = anchor.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => {
            // Autoplay restriction without user activation; Web Audio playback still proceeds
          });
        }
      } catch {
        // Ignore play errors in restricted environments
      }
    }

    const session = this.getSession();
    if (!session) return;
    this.installHandlers(session);
    try {
      session.playbackState = 'playing';
    } catch {
      // Ignore
    }
  }

  public paused(): void {
    if (this.anchor && !this.anchor.paused) {
      this.suppressAnchorPause = true;
      try {
        this.anchor.pause();
      } catch {
        // Ignore
      } finally {
        this.suppressAnchorPause = false;
      }
    }

    const session = this.getSession();
    if (session && this.handlersInstalled) {
      try {
        session.playbackState = 'paused';
      } catch {
        // Ignore
      }
    }
  }

  public setMetadata(title: string, artist: string = 'Bijak Laras'): void {
    const session = this.getSession();
    if (!session || typeof MediaMetadata === 'undefined') return;
    const cleanTitle = title.trim() || 'Bijak Laras';
    const cleanArtist = artist.trim() || 'Bijak Laras';
    const key = `${cleanTitle}\n${cleanArtist}`;
    if (key === this.metadataKey) return;
    this.metadataKey = key;

    try {
      session.metadata = new MediaMetadata({
        title: cleanTitle,
        artist: cleanArtist,
        album: 'Bijak Laras',
        artwork: resolveAppArtwork(),
      });
    } catch {
      // Ignore unsupported MediaMetadata constructor errors
    }
  }

  public setPosition(pos: MediaSessionPosition | null): void {
    const timeline =
      pos &&
      Number.isFinite(pos.duration) &&
      pos.duration > 0 &&
      pos.duration <= MAX_TIMELINE_SECONDS
        ? {
            duration: pos.duration,
            position: clamp(Number.isFinite(pos.position) ? pos.position : 0, 0, pos.duration),
          }
        : null;

    this.currentTimeline = timeline;

    const anchor = this.ensureAnchor();
    if (anchor) {
      const targetLen = timeline
        ? Math.ceil(timeline.duration + TIMELINE_SLACK_SECONDS)
        : DEFAULT_ANCHOR_LOOP_SEC;
      this.setAnchorLength(targetLen);
      // Bijak Laras loops music continuously in Web Audio; keep the silent anchor
      // looping forever so reaching track duration never triggers a spurious pause.
      anchor.loop = true;
      if (timeline && Math.abs(anchor.currentTime - timeline.position) > DRIFT_TOLERANCE_SECONDS) {
        try {
          anchor.currentTime = timeline.position;
        } catch {
          // Ignore seek errors before metadata is ready
        }
      }
    }

    const session = this.getSession();
    if (!session) return;

    this.setAction(
      session,
      'seekto',
      timeline
        ? (details) => {
            if (typeof details.seekTime === 'number' && this.currentTimeline) {
              this.handlers.seekTo(clamp(details.seekTime, 0, this.currentTimeline.duration));
            }
          }
        : null,
    );
    this.setAction(
      session,
      'seekbackward',
      timeline
        ? (details) => {
            if (!this.currentTimeline) return;
            const base = this.anchor?.currentTime ?? this.handlers.currentPosition?.() ?? this.currentTimeline.position;
            this.handlers.seekTo(
              clamp(base - (details.seekOffset ?? 10), 0, this.currentTimeline.duration),
            );
          }
        : null,
    );
    this.setAction(
      session,
      'seekforward',
      timeline
        ? (details) => {
            if (!this.currentTimeline) return;
            const base = this.anchor?.currentTime ?? this.handlers.currentPosition?.() ?? this.currentTimeline.position;
            this.handlers.seekTo(
              clamp(base + (details.seekOffset ?? 10), 0, this.currentTimeline.duration),
            );
          }
        : null,
    );

    if (typeof session.setPositionState === 'function') {
      try {
        if (timeline) {
          session.setPositionState({
            duration: timeline.duration,
            position: timeline.position,
            playbackRate: 1,
          });
        } else {
          session.setPositionState();
        }
      } catch {
        // Ignore browser rejections of setPositionState
      }
    }
  }

  public dispose(): void {
    this.paused();
    const session = this.getSession();
    if (session && this.handlersInstalled) {
      const actions: MediaSessionAction[] = [
        'play',
        'pause',
        'stop',
        'seekto',
        'seekbackward',
        'seekforward',
      ];
      for (const action of actions) {
        this.setAction(session, action, null);
      }
      try {
        session.playbackState = 'none';
      } catch {
        // Ignore
      }
      this.handlersInstalled = false;
    }

    if (this.anchor) {
      this.anchor.removeEventListener('pause', this.handleAnchorPause);
      try {
        this.anchor.removeAttribute('src');
        this.anchor.load();
      } catch {
        // Ignore
      }
      this.anchor = null;
    }

    if (this.anchorUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(this.anchorUrl);
      this.anchorUrl = null;
    }
    this.anchorSeconds = 0;
    this.metadataKey = '';
    this.currentTimeline = null;
  }

  private readonly handleAnchorPause = (): void => {
    if (this.suppressAnchorPause) return;
    if (this.anchor && this.anchor.paused && !this.anchor.ended) {
      this.handlers.pause();
    }
  };

  private ensureAnchor(): HTMLAudioElement | null {
    if (this.nativeAndroid || typeof Audio === 'undefined') {
      return null;
    }
    if (!this.anchor) {
      const anchor = new Audio();
      anchor.loop = true;
      anchor.preload = 'auto';
      anchor.addEventListener('pause', this.handleAnchorPause);
      this.anchor = anchor;
      this.setAnchorLength(DEFAULT_ANCHOR_LOOP_SEC);
    }
    return this.anchor;
  }

  private setAnchorLength(seconds: number): void {
    if (!this.anchor || seconds === this.anchorSeconds) return;
    const nextUrl = createSilentWavUrl(seconds);
    if (!nextUrl) return;

    const wasPlaying = !this.anchor.paused;
    const oldUrl = this.anchorUrl;
    this.anchorUrl = nextUrl;
    this.anchorSeconds = seconds;

    this.suppressAnchorPause = true;
    try {
      this.anchor.src = nextUrl;
      if (wasPlaying) {
        const p = this.anchor.play();
        if (p && typeof p.catch === 'function') {
          p.catch(() => {});
        }
      }
    } finally {
      this.suppressAnchorPause = false;
    }

    if (oldUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(oldUrl);
    }
  }

  private setAction(
    session: MediaSession,
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null,
  ): void {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // Unsupported MediaSessionAction on this browser
    }
  }

  private installHandlers(session: MediaSession): void {
    if (this.handlersInstalled) return;
    this.handlersInstalled = true;
    this.setAction(session, 'play', () => this.handlers.play());
    this.setAction(session, 'pause', () => this.handlers.pause());
    this.setAction(session, 'stop', () => {
      if (this.handlers.stop) {
        this.handlers.stop();
      } else {
        this.handlers.pause();
      }
    });
  }
}
