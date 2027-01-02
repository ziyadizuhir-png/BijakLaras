# Patch 9.8 · Final validation · 2 January 2027

Release candidate for [PR #18](https://github.com/ziyadizuhir-png/BijakLaras/pull/18). Integration baseline f0bf7f32156a1a34ee967294ef72bbd421e56491 matched the verified GitHub tree. Stage 1–8 history is preserved below. Stage 9 PRs #19–#28 were verified merged before this patch.

## Changes and evidence

- 9.0–9.2 checked shelf Q and slope semantics, refined peak estimation for overlapping bands and corrected fixed-slope error estimates. See [research](STAGE-9-RESEARCH.md).
- 9.3–9.4 added bounded recovery for pending writes and updated development tooling. See [persistence](STAGE-9.3-PERSISTENCE.md) and [security](STAGE-9.4-SECURITY.md).
- 9.5–9.7 split sheet chunks, introduced ESLint and fixed two reference-track rejection paths. [Performance measurements](9.5/MEASUREMENTS-AFTER.md) are host-specific.
- 9.8 reproduced four failures with simulated Capacitor storage before fixing them. A delayed older import replaced the latest one, a reset was undone by a delayed write, a failed same-name replacement could corrupt prior loop metadata, and a repeated clock value reused the active destination. Serialize mutations, keep the previous file separate, and guard delayed analysis by load and edit sequence. Five new tests include the store-level stale continuation.

## Final local checks

Clean npm ci, typecheck, lint (0 errors, 10 existing Fast Refresh warnings), 485 tests across 78 files, full and production npm audits (0 known findings), both Vite builds and cap sync passed. The Android assets have no service worker. PWA entry 755.78 kB (233.87 kB gzip) vs 849.73 kB before 9.5. The chunk size warning remains. Android entry 754.67 kB (233.46 kB gzip).

- Headless Chromium 143 at 360×780: installed the generated service worker locally, confirmed control, reloaded offline, opened Settings, Peak & Dip and confirmation without page errors. Precache includes 20 entries. No Pages deployment.
- OfflineAudioContext IIRFilterNode.getFrequencyResponse vs cascadeMagnitudeDb on the 48 PPO grid below Nyquist at 32, 44.1, 48 and 96 kHz. Sections (type, Hz, dB, Q) were LSC 85/4/0.71, PK 2000/2/0.8, PK 6450/−5/6 and HSC 4800/3/0.71. Maximum difference below 0.000003 dB and post-preamp sampled peak below −0.610 dB on this fixture only. This does not bound transient peaks or external player behavior.

## Release and remaining checks

Owner authorized main merge conditional on passing checks. Verify exact integration head in PR #18 Android CI, then the permanent signer, package and published assets on the main run. GitHub Actions and Releases are authoritative for post-commit status. No signing, workflow, schema or DSP changes in 9.8.

Physical upgrade, focus, DAC/Bluetooth transitions and third-party PEQ playback still need hardware. The storage queue is in-memory and cannot ensure durability after forced process termination. Recheck the scoped Workbox glob override on upgrades. For rollback use a reviewed revert and a higher Android version code with the same certificate.

---

## Historical Stage 8 report (superseded by 9.8)

# Stage 8 validation · 2 January 2027

The owner requested direct completion in ChatGPT after the Hermes interruption. The original workspace was unavailable. A clean source archive of `1e0c978e44f2ef29ba6f0d23adb2bb54547648a6` matched the GitHub tree `fb786d8019e1f88cf3232073d27ecd51d55c11dd` by git write-tree. Stage 8 changes documentation and tracking only.

## Cumulative review

| Stage | PR | Result |
| --- | --- | --- |
| 1 | [#5](https://github.com/ziyadizuhir-png/BijakLaras/pull/5) | Baseline recorded, 375 tests in 66 files |
| 2 | [#7](https://github.com/ziyadizuhir-png/BijakLaras/pull/7) | Audit and prioritized queue |
| 3 | [#9](https://github.com/ziyadizuhir-png/BijakLaras/pull/9) | 14 fixes recorded for persistence, playback and session reliability |
| 4 | [#12](https://github.com/ziyadizuhir-png/BijakLaras/pull/12) | Preamp, Nyquist, Joint Fit reporting and FR parsing |
| 5 | [#13](https://github.com/ziyadizuhir-png/BijakLaras/pull/13) | Concurrent graph initialization and four touch controls |
| 6 | [#14](https://github.com/ziyadizuhir-png/BijakLaras/pull/14) | Shelf peak search and 38 regression tests |
| 7 | [#16](https://github.com/ziyadizuhir-png/BijakLaras/pull/16) | Two more shelf cases, per-channel sweep level and write completion before PWA activation |
| 8 | [Release checks](https://github.com/ziyadizuhir-png/BijakLaras/pulls?q=is%3Apr+head%3Astage%2F8-release) | Clean local validation and review handoff |

Baseline `093cb7ad` to Stage 7 adds 92 net tests. Stage 6 synthetic checks reported 164 → 0 exceedances in 2,592 cases. Stage 7 subsequently found and fixed two additional 32 kHz shelf cases outside that set. The tests do not establish a universal headroom guarantee. See [measurements](RESULTS.md) and [issue history](ISSUES.md).

## Fresh local results

Linux, Node 24.24.0, npm 11.21.3, JDK 21. Clean install, typecheck and all 467 tests in 76 files passed. Includes 19 database/backup, 14 backup stress, 6 native mirror and 10 release version tests. No personal backup was used.

- Web build passed, 16 precache entries (932.76 KiB).
- Android Vite build and Capacitor sync passed. The Android entry chunk was 847.30 kB (254.60 kB gzip). The >500 kB warning remains. No startup improvement claimed.
- npm audit --omit=dev reported zero findings. Full audit reported 2 critical and 5 moderate in development tooling. Track S6-04 separately and validate upgrades before changing the lockfile.
- S6-03 remains a compatibility decision for imported shelf Q values. Retain old presets. Test imported high-Q shelves and external players separately.

## Release decision

Ready for review. Check the [final PR](https://github.com/ziyadizuhir-png/BijakLaras/pulls?q=is%3Apr+head%3Amaintenance%2Fharness-v1+base%3Amain) for the live CI result and exact merge candidate. Local Android SDK unavailable. The main-targeting PR workflow runs Gradle assembleRelease and verifies the disposable signer, package my.bijaklaras.app, version name and code. Only a main build checks the permanent signing identity and publishes. Owner approval required before main merge.

Before rollout, verify an in-place upgrade with backed-up data, restore, rapid play/pause, DAC disconnect, audio focus, channel selection at low volume, PEQ export and external player playback on hardware. For rollback, revert the relevant PR in a reviewed branch and retain signing identity and increasing versionCode. Do not overwrite prior releases.
