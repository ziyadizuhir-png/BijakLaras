// Patch 9.5 — startup profile probe.
// Reports what the browser actually had to do before the Tune screen painted:
// module count, parse/compile time, and the long tasks during startup.
// usage: harness/9.5/startup-profile.js  (paste into the page, or via CDP)
(() => {
  const nav = performance.getEntriesByType('navigation')[0];
  const res = performance.getEntriesByType('resource');
  const js = res.filter((r) => r.name.endsWith('.js'));
  return {
    ttfb: Math.round(nav.responseStart),
    dcl: Math.round(nav.domContentLoadedEventEnd),
    load: Math.round(nav.loadEventEnd),
    fcp: (() => {
      const p = performance.getEntriesByName('first-contentful-paint')[0];
      return p ? Math.round(p.startTime) : null;
    })(),
    jsRequests: js.map((r) => ({
      name: r.name.split('/').pop(),
      transferKB: +(r.transferSize / 1024).toFixed(1),
      decodedKB: +(r.decodedBodySize / 1024).toFixed(1),
    })),
    totalDecodedKB: +(js.reduce((a, r) => a + r.decodedBodySize, 0) / 1024).toFixed(1),
    longTasks: (window.__longTasks ?? []).length,
    domNodes: document.querySelectorAll('*').length,
    heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
  };
})();
