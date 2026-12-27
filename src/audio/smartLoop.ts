/**
 * Browser integration helper for local FFT Smart Loop analysis with in-memory caching.
 * Runs 100% on-device on decoded AudioBuffers (zero cloud uploads).
 */

import {
  analyzeSmartLoops,
  type SmartLoopAnalysisResult,
  type SmartLoopOptions,
} from './smartLoopMath.ts';

const MAX_CACHE_ENTRIES = 8;
const smartLoopCache = new Map<string, SmartLoopAnalysisResult>();

function makeTrackSignature(buffer: AudioBuffer, trackName: string): string {
  return `${trackName}|${buffer.sampleRate}|${buffer.length}|${buffer.numberOfChannels}`;
}

/**
 * Analyzes an AudioBuffer once per track signature (cached in memory) and returns
 * seamless ~12-second loop windows for 'full', 'bass', 'vocal', and 'treble'.
 * Yields a macrotask tick before heavy FFT work so UI interaction stays responsive.
 */
export async function analyzeAudioBufferSmartLoops(
  buffer: AudioBuffer,
  trackName: string,
  options: SmartLoopOptions = {},
): Promise<SmartLoopAnalysisResult> {
  const sig = makeTrackSignature(buffer, trackName);
  const cached = smartLoopCache.get(sig);
  if (cached) {
    return cached;
  }

  // Yield briefly so file-load state paints cleanly before FFT analysis
  await new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  const result = analyzeSmartLoops(channels, buffer.sampleRate, options);

  if (smartLoopCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = smartLoopCache.keys().next().value;
    if (oldestKey !== undefined) {
      smartLoopCache.delete(oldestKey);
    }
  }
  smartLoopCache.set(sig, result);

  return result;
}

export function clearSmartLoopCache(): void {
  smartLoopCache.clear();
}
