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
