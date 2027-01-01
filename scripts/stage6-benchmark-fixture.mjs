// Stage 6 — generate a synthetic backup file for scripts/benchmark-autoeq.mjs.
//
// The benchmark script needs real backup JSON, but no personal profile data may leave the
// machine. This writes deterministic synthetic IEMs (identical every run) so the Stage 6
// performance numbers are reproducible and contain no user data.
//
// Usage: node scripts/stage6-benchmark-fixture.mjs /tmp/stage6-bench.json
import { writeFile } from 'node:fs/promises';
import { createServer, createLogger } from 'vite';

const outputPath = process.argv[2] ?? '/tmp/stage6-bench.json';

const customLogger = createLogger();
customLogger.info = (message) => console.error(message);
const vite = await createServer({ customLogger, server: { middlewareMode: true, hmr: false }, appType: 'custom' });

try {
  const { serializeFRCurve } = await vite.ssrLoadModule('/src/db/serialization.ts');
  const { createLogGrid } = await vite.ssrLoadModule('/src/dsp/index.ts');

  const now = 1_700_000_000_000;
  const iems = [];
  for (const [index, rigType] of ['BK-5128', 'IEC-711'].entries()) {
    for (let variant = 0; variant < 3; variant++) {
      const freqs = createLogGrid();
      const spl = new Float64Array(freqs.length);
      for (let i = 0; i < freqs.length; i++) {
        const hz = freqs[i];
        // Deterministic, non-flat, and distinct per variant: bass shelf, presence dip, peak.
        spl[i] = (3 - variant) * Math.tanh(Math.log2(hz / 120) / 1.5)
          - (2.5 - variant * 0.4) * Math.exp(-Math.pow(Math.log2(hz / 2800) / 0.5, 2))
          + (variant + 1) * 1.5 * Math.exp(-Math.pow(Math.log2(hz / 6000) / 0.35, 2))
          + 0.3 * Math.sin(Math.log2(hz / 100) * 3);
      }
      const raw = {
        freqs, spl, ppo: 48, rigType,
        sourceName: `Stage 6 synthetic ${rigType} #${variant}`,
        normalizedAtHz: 1000, extrapolatedLow: false, extrapolatedHigh: false,
      };
      iems.push({
        id: `stage6-synthetic-${rigType}-${variant}`,
        name: `Stage 6 Synthetic ${rigType} ${variant}`,
        rigType,
        notes: 'Synthetic Stage 6 benchmark fixture — no personal data',
        rawFR: serializeFRCurve(raw),
        layer0Filters: [],
        draftLayerA: { bass: 0, vocal: 0, treble: 0 },
        draftLayerB: [],
        tunedAtLayerA: null,
        listeningTrimDb: 0,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  const payload = {
    app: 'bijak-laras',
    schemaVersion: 1,
    exportedAt: new Date(now).toISOString(),
    data: { iems, sessions: [], customTargets: [], settings: [] },
  };
  await writeFile(outputPath, JSON.stringify(payload, null, 2));
  console.error(`wrote ${iems.length} synthetic IEMs to ${outputPath}`);
} finally {
  await vite.close();
}
