// Patch 9.5 — bundle composition analysis.
// Maps every production module to the chunk it lands in, then aggregates bytes
// per package. Answers "what is actually inside the 849 kB entry chunk" with
// numbers instead of guesses. Read-only: emits JSON to stdout.
//
// usage: node harness/9.5/analyze-bundle.mjs [dist-dir]
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const dist = resolve(process.argv[2] ?? 'dist');
const assetDir = join(dist, 'assets');

const files = await readdir(assetDir);
const metas = files.filter((f) => f.endsWith('.js') && f.includes('-') && f.endsWith('.js.map') === false);

/** Pull the last `//# debugId` or use the module graph from the .map. */
async function modulesOf(file) {
  const mapPath = join(assetDir, `${file}.map`);
  try {
    const raw = await readFile(mapPath, 'utf8');
    const map = JSON.parse(raw);
    return map.sources ?? [];
  } catch {
    return null; // no sourcemap in this build
  }
}

const pkgOf = (src) => {
  if (src.includes('/node_modules/')) {
    const after = src.split('/node_modules/').pop();
    // scoped package: @scope/name
    const parts = after.split('/');
    return parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
  }
  const m = src.match(/\/src\/([^/]+)/);
  return m ? `src/${m[1]}` : 'other';
};

const out = { dist, chunks: [], note: null };
let anyMap = false;

for (const f of files.filter((x) => x.endsWith('.js'))) {
  const bytes = (await readFile(join(assetDir, f))).length;
  const mods = await modulesOf(f);
  if (mods) anyMap = true;
  const byPkg = new Map();
  for (const m of mods ?? []) {
    const p = pkgOf(m);
    byPkg.set(p, (byPkg.get(p) ?? 0) + 1);
  }
  out.chunks.push({
    file: f,
    bytes,
    kib: +(bytes / 1024).toFixed(1),
    moduleCount: mods ? mods.length : null,
    modulesByPackage: [...byPkg.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v]),
    modules: mods,
  });
}

out.chunks.sort((a, b) => b.bytes - a.bytes);
if (!anyMap) {
  out.note = 'No sourcemaps in this build — set build.sourcemap=true for module attribution, or rely on kib only.';
}
console.log(JSON.stringify(out, null, 2));
