# Patch 9.4 — dependency security

Baseline: integration squash a7dcc1b089fef0057fba37dcd858c64dee5db554. Node 24.24.0/npm 11.21.3 locally; Android CI uses Node 22. Findings are a snapshot of npm's advisory database at validation time.

## Baseline and upstream evidence

Full npm audit: 7 affected dependency entries (2 critical, 5 moderate). Production-only audit: 0.
- Vitest / @vitest/mocker: [GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9), [GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8).
- Tinypool: [GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3), [GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr).
- Glob / minimatch: [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), [GHSA-ph72-6qx5-m2gq](https://github.com/advisories/GHSA-ph72-6qx5-m2gq), [GHSA-w4g8-mp59-hhc3](https://github.com/advisories/GHSA-w4g8-mp59-hhc3), [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4).

The npm resolver proposed Vitest 5.1.2 and a vite-plugin-pwa downgrade. Instead examined package metadata for Vitest 4.1.12 (Vite 6/7/8 peer compatibility, Node 22 supported). It includes the patched mocker and no longer depends on tinypool. Compared Workbox 7.4.1's actual get-file-details.js implementation; it calls globSync with cwd/follow/ignore. The affected glob 11.1.0 has no safe in-major update in registry metadata. A scoped override to glob 15.0.21 (minimatch 11.0.33, Node 22 supported) is outside Workbox's declared glob ^11 range, so verify the concrete file discovery behavior. Remove the override once upstream declares a patched dependency.

## Implementation

- Pin Vitest 4.1.12 (from 3.2.7). No tests, test configuration, runtime sources, production package versions, Vite/React/Capacitor or vite-plugin-pwa versions changed.
- Scope glob 15.0.21 override to workbox-build only; keep Capacitor's already-patched subtree. Regenerate package-lock with normal npm install, not audit fix --force.
- npm ci succeeds. 36 lock entries had version/placement changes; all non-dev package entries are exactly identical (apart from root dev metadata). New URLs use the public npm registry.

## Validation

- Full npm audit and npm audit --omit=dev: 0 known vulnerabilities at check time.
- Typecheck and Vitest 4.1.12: 478/478 tests in the same 76 files, no test changes in 9.4.
- PWA build, Android-target build (no sw.js), and Capacitor sync pass.
- PWA before/after: 16 precache entries, all URL/revision pairs identical; every cached file exists and its bytes match the baseline. Generated service worker differs in ordering only (the existing workbox runtime matches). Main bundle remains 849.73 kB minified and 255.41 kB gzip. Performance changes deferred to 9.5.
- Actual hosted Android APK validation follows via main-targeting PR #18. No release or signing changes. Physical-device offline upgrade remains unverified; audit zero is not a claim of zero security risk.
