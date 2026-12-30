import { recordDiagnostic } from '../diagnostics/log.ts';
/**
 * Browser integration helper for local FFT Smart Loop analysis:
 *  - Uses audio content fingerprint (start/mid/end PCM samples + duration) as cache key.
 *  - Runs FFT analysis in a dedicated Web Worker so UI stays responsive at 60 fps,
 *    with automatic main-thread fallback if Worker is unavailable.
 */

import {
  analyzeSmartLoopsFromMono,
  computeAudioContentFingerprint,
  downmixToMono,
  type SmartLoopAnalysisResult,
  type SmartLoopOptions,
} from './smartLoopMath.ts';
import type {
  SmartLoopWorkerError,
  SmartLoopWorkerRequest,
  SmartLoopWorkerResponse,
} from './smartLoopWorker.ts';

const MAX_CACHE_ENTRIES = 8;
const smartLoopCache = new Map<string, SmartLoopAnalysisResult>();

function runWorkerAnalysis(
  mono: Float32Array,
  sampleRate: number,
  options: SmartLoopOptions,
): Promise<SmartLoopAnalysisResult> {
  return new Promise<SmartLoopAnalysisResult>((resolve, reject) => {
    const worker = new Worker(new URL('./smartLoopWorker.ts', import.meta.url), {
      type: 'module',
    });

    const cleanup = () => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };

    worker.onmessage = (event: MessageEvent<SmartLoopWorkerResponse | SmartLoopWorkerError>) => {
      const msg = event.data;
      cleanup();
      if (msg && msg.ok) {
        resolve(msg.result);
      } else {
        reject(new Error(msg?.error ?? 'Smart Loop worker failed'));
      }
    };

    worker.onerror = (err) => {
      cleanup();
      reject(new Error(err.message || 'Smart Loop worker error'));
    };

    // Copy mono into a transferable buffer so the caller's AudioBuffer remains untouched
    const transferableMono = new Float32Array(mono);
    const req: SmartLoopWorkerRequest = {
      mono: transferableMono,
      sampleRate,
      options,
    };
    worker.postMessage(req, [transferableMono.buffer]);
  });
}

/**
 * Analyzes an AudioBuffer once per audio content fingerprint (cached in memory) and returns
 * seamless ~12-second loop windows for 'full', 'bass', 'vocal', and 'treble'.
 */
export async function analyzeAudioBufferSmartLoops(
  buffer: AudioBuffer,
  _trackName: string,
  options: SmartLoopOptions = {},
): Promise<SmartLoopAnalysisResult> {
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  const started = performance.now();
  const fingerprint = computeAudioContentFingerprint(channels, buffer.sampleRate);
  const cached = smartLoopCache.get(fingerprint);
  if (cached) {
    recordDiagnostic('loop.scan', {hit:true, ms:performance.now()-started});
    return cached;
  }

  const mono = downmixToMono(channels);
  let result: SmartLoopAnalysisResult;

  if (typeof Worker !== 'undefined') {
    try {
      result = await runWorkerAnalysis(mono, buffer.sampleRate, options);
    } catch {
      // Graceful fallback if worker instantiation is blocked by environment/CSP
      result = analyzeSmartLoopsFromMono(mono, buffer.sampleRate, options);
    }
  } else {
    result = analyzeSmartLoopsFromMono(mono, buffer.sampleRate, options);
  }

  if (smartLoopCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = smartLoopCache.keys().next().value;
    if (oldestKey !== undefined) {
      smartLoopCache.delete(oldestKey);
    }
  }
  recordDiagnostic('loop.scan', {hit:false, ms:performance.now()-started});
  smartLoopCache.set(fingerprint, result);

  return result;
}

export function clearSmartLoopCache(): void {
  smartLoopCache.clear();
}
