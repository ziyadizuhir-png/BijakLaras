# Smart Loop beta

Tap the player title and pick two or three local audio files together. One file keeps the original player, including Android reference-track restore. Multiple files are session-only. A relaunch restores the previous single reference on Android. The beta does not overwrite it.

- Choose Full, Bass, Vocal or Treble. Each category starts at #1 and remembers its last rank. The small track counter shows file order, independent of rank.
- Full selects a roughly 12-second balanced excerpt. Whole track plays the current song from the start. Tap Excerpt to return. The arrows move an excerpt by four seconds for that song and category. Manual shifts do not change the original ranking.
- Ranking uses each file's strongest window from the existing FFT analysis. For Full, average the geometric mean of the three simultaneous frame scores over a window. Ties preserve picker order. These are spectral heuristics. Vocals can be confused with instruments. No source separation or perceptual validation is implied.
- Files are decoded sequentially. Import prepares all four crossfaded excerpts and their spectrum weights per song. Rank changes reuse these buffers. Whole-track playback and manual shifts read the file again. Open Loaded tracks to see the set and select a song. Keep the volume low when comparing different masters. Track normalization still follows Settings.
- In Peak & Dip, use the guided marker button in ascending frequency order, or use the existing individual controls. Undo removes the highest step. The guided final marker stops the tone. Verify the result with the existing neighbor comparison and music controls.

## Review before merge

On Android, check multi-select with local FLAC and MP3 files, repeated rank changes during playback, preserved slider positions, lock screen, DAC unplug, incoming call, Bluetooth loss and app resume. Verify single-track restore, blind test restoration, settings, backup and PEQ export with a test profile. Do not replace the installed app with a differently signed build.
