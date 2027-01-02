// Patch 9.5 — exact per-module rendered bytes for the entry chunk.
// Runs the real vite config with an instrumentation plugin (out of tree: no
// product config change) and reports, for each output chunk, the minified
// rendered length of every module Rollup emitted.
//
// usage: node harness/9.5/module-bytes.mjs [out.json]
import { build } from 'vite';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const outPath = process.argv[2];

/** Collect { chunk, modules: [{id, renderedLength, originalLength}] }. */
function capturePlugin() {
  return {
    name: 'harness-capture-module-bytes',
    apply: 'build',
    generateBundle(_opts, bundle) {
      const chunks = [];
      for (const [file, item] of Object.entries(bundle)) {
        if (item.type !== 'chunk') continue;
        const mods = Object.entries(item.modules ?? {})
          .map(([id, m]) => ({
            id,
            renderedLength: m.renderedLength ?? 0,
            originalLength: m.originalLength ?? 0,
            removed: m.removedExports ?? [],
            renderedExports: m.renderedExports ?? [],
          }))
          .sort((a, b) => b.renderedLength - a.renderedLength);
        chunks.push({ file, bytes: item.code.length, moduleCount: mods.length, modules: mods });
      }
      chunks.sort((a, b) => b.bytes - a.bytes);
      globalThis.__HARNESS_CHUNKS__ = chunks;
    },
  };
}

const result = await build({
  root,
  logLevel: 'error',
  build: { write: false, minify: 'esbuild', sourcemap: false, outDir: 'dist-bytes-probe' },
  plugins: [capturePlugin()],
});

const chunks = globalThis.__HARNESS_CHUNKS__ ?? [];
const pkgOf = (id) => {
  const norm = id.replace(/\\/g, '/');
  if (norm.includes('/node_modules/')) {
    const a = norm.split('/node_modules/').pop().split('/');
    return a[0].startsWith('@') ? `${a[0]}/${a[1]}` : a[0];
  }
  const m = norm.match(/\/src\/([^/]+)/);
  return m ? `src/${m[1]}` : 'other';
};

const report = { chunks: [] };
for (const c of chunks) {
  const byPkg = new Map();
  const byFile = [];
  for (const m of c.modules) {
    const p = pkgOf(m.id);
    byPkg.set(p, (byPkg.get(p) ?? 0) + m.renderedLength);
    byFile.push({ id: m.id.replace(root + '/', ''), bytes: m.renderedLength });
  }
  byFile.sort((a, b) => b.bytes - a.bytes);
  report.chunks.push({
    file: c.file,
    bytes: c.bytes,
    moduleCount: c.moduleCount,
    byPackage: [...byPkg.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ pkg: k, bytes: v })),
    topModules: byFile.slice(0, 40),
  });
}

const json = JSON.stringify(report, null, 2);
if (outPath) writeFileSync(outPath, json);
else console.log(json);
