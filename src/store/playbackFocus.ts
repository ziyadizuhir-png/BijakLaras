/**
 * Android audio focus is held for the whole playback session, not per sound.
 * Stopping a sweep or closing Peak & Dip must hand focus back to whatever was
 * playing before — but only when nothing else in this app is still audible,
 * otherwise music would be killed along with the sweep.
 */
export interface IdleFocusReleaseDeps {
  /** True while the music engine is still rendering sound. */
  musicPlaying: boolean;
  /** Releases the native focus request. No-op on Web/PWA. */
  abandon: () => void | Promise<void>;
}

export function releaseFocusWhenIdle({ musicPlaying, abandon }: IdleFocusReleaseDeps): boolean {
  if (musicPlaying) return false;
  void abandon();
  return true;
}
