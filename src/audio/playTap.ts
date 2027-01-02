/**
 * Resolves what a Play/Pause tap should do.
 *
 * Music playback is asynchronous: the tap awaits the native focus grant and the
 * AudioContext, and React state only flips once `engine.play()` resolves. Deciding
 * from rendered `isPlaying` alone means two quick taps both read "not playing",
 * so the second tap starts playback again instead of cancelling it and the player
 * ends up running while the user expected silence.
 */
export type PlayTapAction = 'pause' | 'cancelPendingPlay' | 'play';

export function resolvePlayTap(input: { isPlaying: boolean; playPending: boolean }): PlayTapAction {
  if (input.isPlaying) return 'pause';
  if (input.playPending) return 'cancelPendingPlay';
  return 'play';
}
