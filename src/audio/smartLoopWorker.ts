/**
 * Dedicated Web Worker for off-main-thread FFT Smart Loop analysis.
 * Keeps UI interactions and audio sliders smooth at 60 fps while analyzing local tracks.
 */

import {
  analyzeSmartLoopsFromMono,
  type SmartLoopAnalysisResult,
  type SmartLoopOptions,
} from './smartLoopMath.ts';

export interface SmartLoopWorkerRequest {
  mono: Float32Array;
  sampleRate: number;
  options: SmartLoopOptions;
}

export interface SmartLoopWorkerResponse {
  ok: true;
  result: SmartLoopAnalysisResult;
}

export interface SmartLoopWorkerError {
  ok: false;
  error: string;
}

self.onmessage = (event: MessageEvent<SmartLoopWorkerRequest>) => {
  try {
    const { mono, sampleRate, options } = event.data;
    const result = analyzeSmartLoopsFromMono(mono, sampleRate, options);
    const payload: SmartLoopWorkerResponse = { ok: true, result };
    self.postMessage(payload);
  } catch (err) {
    const payload: SmartLoopWorkerError = {
      ok: false,
      error: err instanceof Error ? err.message : 'Smart Loop FFT worker error',
    };
    self.postMessage(payload);
  }
};
