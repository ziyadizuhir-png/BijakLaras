import { analyzeTrackLoudness, computeAudioSpectrumWeights } from './math.ts';
import { buildCrossfadedStereoLoop, type LoopWindow, type SmartLoopWindows } from './smartLoopMath.ts';

export function prepareClip(ctx: AudioContext, audio: AudioBuffer, win: LoopWindow, grid: Float64Array) {
  const channels = Array.from({length: audio.numberOfChannels}, (_, i) => audio.getChannelData(i));
  const sliced = buildCrossfadedStereoLoop(channels, audio.sampleRate, win.startSec, win.endSec, 18);
  const buffer = ctx.createBuffer(sliced.length, sliced[0]!.length, audio.sampleRate);
  sliced.forEach((pcm, i) => buffer.getChannelData(i).set(pcm));
  const weights = computeAudioSpectrumWeights(channels, audio.sampleRate, grid, win.startSec, win.endSec);
  return { ...win, buffer, weights };
}

export function prepareTrack(ctx: AudioContext, audio: AudioBuffer, windows: SmartLoopWindows, grid: Float64Array) {
  const channels = Array.from({length: audio.numberOfChannels}, (_, i) => audio.getChannelData(i));
  const {trimDb, peakDb} = analyzeTrackLoudness(channels);
  const clips = {
    full: prepareClip(ctx, audio, windows.full, grid),
    bass: prepareClip(ctx, audio, windows.bass, grid),
    vocal: prepareClip(ctx, audio, windows.vocal, grid),
    treble: prepareClip(ctx, audio, windows.treble, grid),
  };
  return { clips, trimDb, peakDb, durationSec: audio.duration, sampleRate: audio.sampleRate };
}

export type PreparedTrack = ReturnType<typeof prepareTrack>;
