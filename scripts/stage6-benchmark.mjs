// Stage 6 — performance benchmarks for the hot DSP paths.
//
// Measures the operations a tuning session actually performs, on synthetic input, so the
// numbers contain no personal profile data and are reproducible run to run. Reports
// median and p95 wall time per call over a warm-up + measured loop.
//
// Usage: node scripts/stage6-benchmark.mjs
// Output: one JSON object per line (JSONL) plus a human-readable summary on stderr.
import { createServer, createLogger } from 'vite';

const customLogger = createLogger();
customLogger.info = (message) => console.error(message);
const vite = await createServer({ customLogger, server: { middlewareMode: true, hmr: false }, appType: 'custom' });

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length * 0.5)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  return { median, p95, min: sorted[0], max: sorted[sorted.length - 1], n: sorted.length };
}

function bench(label, fn, iterations = 30) {
  // Warm up so JIT and module caches are not charged to the first measured call.
  for (let i = 0; i < 3; i++) fn();
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  const s = stats(samples);
  console.log(JSON.stringify({ benchmark: label, ...s }));
  console.error(`${label}: median=${s.median.toFixed(2)}ms p95=${s.p95.toFixed(2)}ms (n=${s.n})`);
  return s;
}

try {
  const dsp = await vite.ssrLoadModule('/src/dsp/index.ts');
  const { fitResidual } = await vite.ssrLoadModule('/src/dsp/residual.ts');
  const {
    consolidatePEQ,
    createLayerBFilter,
    createLogGrid,
    fitAutoEQ,
    getDefaultTargetForRig,
    quantizePEQForHardware,
    resolveBaseTarget,
    cascadeMagnitudeDb,
    computeFilterChainAutoPreamp,
  } = dsp;

  const sampleRate = 48000;
  const rigType = 'BK-5128';
  const target = resolveBaseTarget(getDefaultTargetForRig(rigType), undefined, sampleRate);
  const freqs = createLogGrid();
  const spl = new Float64Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const hz = freqs[i];
    spl[i] = 3 * Math.tanh(Math.log2(hz / 120) / 1.5)
      - 2.5 * Math.exp(-Math.pow(Math.log2(hz / 2800) / 0.5, 2))
      + 2 * Math.exp(-Math.pow(Math.log2(hz / 6000) / 0.35, 2));
  }
  const raw = { freqs, spl, ppo: 48, rigType, sourceName: 'Stage 6 synthetic', normalizedAtHz: 1000, extrapolatedLow: false, extrapolatedHigh: false };

  const layer0 = fitAutoEQ(raw, target, { sampleRate });
  console.error(`fitAutoEQ produced ${layer0.length} bands`);

  bench('fitAutoEQ@48k', () => fitAutoEQ(raw, target, { sampleRate }), 10);
  bench('fitAutoEQ.baselineOnly@48k', () => fitAutoEQ(raw, target, { sampleRate, baselineOnly: true }), 10);

  const layerB = [
    createLayerBFilter('peak', 3100, 0, { id: 'b1', gain: -5, q: 6 }),
    createLayerBFilter('dip', 6800, 1, { id: 'b2', gain: 2, q: 3 }),
  ];
  const layerA = { bass: 2, vocal: -1, treble: 1.5 };
  bench('consolidatePEQ@48k', () => consolidatePEQ({
    layer0Filters: layer0, layerA, layerBFilters: layerB, freqs, mode: 'full', sampleRate,
  }), 30);

  const consolidated = consolidatePEQ({ layer0Filters: layer0, layerA, layerBFilters: layerB, freqs, mode: 'full', sampleRate });
  bench('quantizePEQForHardware@48k', () => quantizePEQForHardware(consolidated, freqs, {}, sampleRate), 30);
  bench('cascadeMagnitudeDb 10 bands', () => cascadeMagnitudeDb(consolidated.filters, freqs, sampleRate), 50);
  bench('computeFilterChainAutoPreamp 10 bands', () => computeFilterChainAutoPreamp(consolidated.filters, freqs, sampleRate), 50);
  bench('fitResidual', () => fitResidual(raw, target, consolidated.filters, sampleRate), 20);
} finally {
  await vite.close();
}
