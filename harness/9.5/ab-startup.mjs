// Interleaved A/B startup benchmark: alternates builds per trial so machine
// drift cannot favour either side. Usage: node harness/9.5/ab-startup.mjs
const BUILDS = {
  before: 'http://127.0.0.1:4417/BijakLaras/',
  after: 'http://127.0.0.1:4420/BijakLaras/',
};
const TRIALS = 7;

async function main() {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  // Never let a service worker or HTTP cache blur the cold-start signal.
  await ctx.route('**/sw.js', (r) => r.abort());
  await ctx.route('**/workbox-*.js', (r) => r.abort());
  const page = await ctx.newPage();
  const out = { before: [], after: [] };
  for (let i = 0; i < TRIALS; i++) {
    for (const name of ['before', 'after']) {
      await page.goto('about:blank');
      await page.goto(`${BUILDS[name]}?ab=${i}-${Date.now()}`, { waitUntil: 'load' });
      await page.waitForTimeout(2600);
      const m = await page.evaluate(() => {
        const n = performance.getEntriesByType('navigation')[0];
        const f = performance.getEntriesByName('first-contentful-paint')[0];
        const res = performance.getEntriesByType('resource').filter((x) => x.name.endsWith('.js'));
        const entry = res.find((x) => /\/index-[^/]+\.js$/.test(x.name));
        return {
          dcl: Math.round(n.domContentLoadedEventEnd),
          fcp: f ? Math.round(f.startTime) : null,
          entryGzipKB: entry ? Math.round(entry.encodedBodySize / 1024) : null,
          jsFiles: res.length,
        };
      });
      out[name].push(m);
    }
  }
  await browser.close();
  const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  for (const k of ['before', 'after']) {
    const d = out[k];
    console.log(`${k}: dcl median=${med(d.map((x) => x.dcl))} fcp median=${med(d.map((x) => x.fcp))} entryGzipKB=${med(d.map((x) => x.entryGzipKB))} jsFiles=${med(d.map((x) => x.jsFiles))}`);
    console.log(`  runs: ${JSON.stringify(d)}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
