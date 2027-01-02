# BijakLaras — Harness Issues

Status legend: `OBSERVED` (evidence recorded, root cause not yet proven), `VERIFIED`
(reproduced + root cause proven), `FIXED` (patch merged with regression test),
`REJECTED` (investigated, not a defect), `BLOCKED` (cannot be exercised on this host).

Stage 1 recorded observations only. No product code was changed in Stage 1 or 2. See [Stage 2 audit and prioritized patch queue](STAGE-2-AUDIT.md) for updated evidence on I-001/I-002 and new findings.

---

## I-001 — Merge restore can undo a local mute (monitoring trim)

- Status: FIXED (Stage 3, PR #9) — re-derived on the integration head as S3-06, regression
  test `src/db/__tests__/db_and_backup.test.ts` ("merge ... tied IEM")
- Priority: P1 (data integrity / user-visible level change)
- Area: `src/db/backup.ts` merge path
- Evidence: `updateIEMListeningTrim()` writes `listeningTrimDb` without advancing
  `updatedAt`. The merge branch uses `incoming.updatedAt >= existing.updatedAt`, so a
  backup taken *before* the mute wins the tie and restores the pre-mute level
  (reproduced: expected −40 dB, received −2 dB). Explicit `replace` correctly restores
  the incoming level.
- Regression test to add first: merge a pre-mute payload over a muted local IEM, assert
  the local trim survives; assert `replace` still honours the payload.
- Resolution: the Stage 3 fix keeps the local trim on a tie, lets a strictly newer record
  win, and leaves `replace` honouring the payload. The scratch branch `fix/reliability-093cb7a`
  is superseded.

## I-002 — JM-1 provenance is erased during migration

- Status: FIXED (Stage 3, PR #9) — verified and fixed as S3-13
- Priority: P2 (My Sound accuracy over historical data)
- Area: `src/dsp/mysound.ts::isLegacyJm1Session` vs `src/db/database.ts` upgrade,
  `src/db/backup.ts` record coercion
- Evidence: `isLegacyJm1Session()` excludes sessions by `startingMode === 'jm1'` **or**
  `layerA.schema === 'v1_4slider'`. The Dexie v3 upgrade rewrites every `'jm1'` value to
  `'ief2025'`, and backup import coerces `'jm1'` to `'ief2025'` as well. After either
  path, a legacy session is identifiable only through the `v1_4slider` marker, so a
  legacy session whose Layer A was already three-slider (or whose markers differ) can
  silently enter the IEF 2025 average that the README promises to protect.
- Required before any change: build a fixture that survives migration and prove the
  exclusion is actually lost on real persisted data, and prove no currently-excluded
  session becomes excluded/included in a way that changes existing user profiles.
- Candidate fix direction: preserve provenance (e.g. keep a `legacyJm1` flag written
  during upgrade) rather than relying on a coincidental marker.

## I-003 — Single large entry chunk

- Status: FIXED (Patch 9.5, PR #24, merged ecdd10b)
- Priority: P3
- Area: build output
- Evidence: `dist/assets/index-*.js` was 824–850 kB raw / 247–255 kB gzip, rollup warning
  `>500 kB`. Start-up on this host: DCL 690 ms median, 5 requests, 265 kB transferred.
- Resolution: split the three bottom sheets (ConfirmPreview, Peak and Dip, Settings)
  into lazy chunks while keeping them always-mounted. Entry 849.73 -> 755.35 kB
  (gzip 255.41 -> 233.85 kB); DCL 630.5 -> 591 ms, FCP 758 -> 678 ms; no first-open or
  first-switch regression; 20 precache entries incl. all sheet chunks (offline
  verified). Gating sheets to mount only when open, and splitting the two screens, were
  both measured and rejected (each caused a ~330 ms first-interaction regression). Full
  before/after in `harness/9.5/MEASUREMENTS-AFTER.md`.

## I-004 — Lint/static analysis is absent

- Status: OBSERVED
- Priority: P3
- Evidence: no ESLint config in the repository; `tsconfig.json` is strict with
  `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`,
  `noFallthroughCasesInSwitch`, and `npm run typecheck` is part of both CI workflows.
  Only one `as any`/`@ts-ignore` style suppression exists in `src/`.
- Policy: adding a linter would add a dependency and a new CI gate. Not authorized
  without owner approval; recorded only.

## I-005 — Android APK assembly cannot be verified here

- Status: BLOCKED (environment)
- Area: `.github/workflows/android-apk.yml`, `android/`
- Evidence: no JDK, no Android SDK, no device. `cap:sync` inputs are checked by the
  vite Android build; `gradlew assembleRelease` and `apksigner verify` must run in CI.
- Consequence: every Android/audio claim in later stages is limited to what unit tests
  and the browser can prove. Release signing must be verified by the workflow, never
  asserted from this host.

## I-006 — L-BFGS-B research benchmark not runnable here

- Status: BLOCKED (environment)
- Evidence: `scripts/benchmark-lbfgsb.mjs` requires Python `numpy`/`scipy`; neither is
  installed. It is an offline research comparison, not a shipping code path.

---

## Confirmed healthy (no action)

- Baseline: 66 test files / 375 tests green, typecheck clean, web + Android-target builds
  green, 0 production dependency vulnerabilities.
- `deploy.yml` builds the `pwa` branch on `workflow_dispatch` only, so harness work on
  `main`-derived branches cannot affect the live PWA.

---

## Stage 3 — fixed on `stage/3-bugs`

Every entry below was red-first: the regression test failed on the integration head
`ed93ee6` before the patch. Commit hashes are on `stage/3-bugs`.

| ID | Issue | Root cause & fix | Commit |
| --- | --- | --- | --- |
| S3-01 | Restoring a backup containing a confirmed Peak & Dip session aborted at 0 %/50 % strength | Confirmed sessions persist `scaleLayerBFilters()` output, so a −1 dB peak at 50 % is stored as −0.5 dB; import re-validated it against draft bounds. Added a `source` argument: sessions may hold exact signed tenths below 1 dB with the filter's own direction, and zero gain must be disabled. Drafts keep strict bounds. | `ac53737` |
| S3-02 | An intentional empty Replace resurrected the deleted IEM at the next cold start | `restoreBackup()` cleared IndexedDB but left the `Directory.Data` mirror, and `hydrateFromDb()` recovered from the mirror *during* the restore. Mirror recovery now runs only at startup; `restoreUserBackup()` deletes the mirror before an empty replace; `Reset All Data` deletes before wiping the DB. | `1f31bb7` |
| S3-03 | A failed mirror deletion silently lost all user data at the next launch | `clearNativeDatabaseMirror()` swallowed every error (`catch {}`) while the caller destroyed the primary store. Deletion failures now propagate, and Reset stops before wiping. | `1f31bb7` |
| S3-04 | A slow mirror write could re-create a deleted mirror after Reset | Saves and deletions both used the same path with no ordering. All mirror mutations now share one promise chain, so a write cannot land after a clear. | `1f31bb7` |
| S3-05 | A restored/corrupt `activeMySoundRig` was cast unchecked and indexed the target registry | `getSetting()` now validates that key with the existing `isValidRigType()` and returns the caller's fallback; valid selections are unchanged. | `42e1a31` |
| S3-06 | Merge restore unmuted a locally muted IEM (I-001) | Trim writes leave `updatedAt` unchanged, so a pre-mute backup won the `>=` tie. Ties now keep the local trim; a strictly newer record still wins, `replace` still honours the payload. | `cef93e9` |
| S3-07 | A quota/private-mode write failure discarded the user's last draft with no retry | `flushPendingWrites()` cleared the queue refs before awaiting IndexedDB. `drainPendingWrites()` restores drained items when the commit rejects, never overwriting a newer pending edit. | `ea9db22` |
| S3-08 | PWA update reloaded after a failed flush, losing the edit and the error banner | The catch block proceeded to `skipWaiting()`. `runServiceWorkerUpdate()` blocks activation, keeps the banner, and shows `updateBlockedToast`. | `ea9db22` |
| S3-09 | “Already up to date” was shown when the update check itself failed | The catch branch showed `upToDateToast`; a worker still `installing` also counted as current. Failures now show `updateCheckFailedToast`, and an in-flight install is not reported as current. | `ea9db22` |
| S3-10 | Install button became a permanent no-op after a dismissed prompt | `beforeinstallprompt` is single-use; the event was kept when `outcome !== 'accepted'`, leaving `canInstall` true. The event is now always dropped after one attempt. | `ea9db22` |
| S3-11 | Closing Peak & Dip left Android audio focus held | The sheet's exit path stopped the sweep but never released the focus it had requested, leaving other media ducked. Focus is released when music is not also playing. | `d628d0c` |
| S3-12 | Importing a new reference track could destroy the previous one | Chunks were written straight into `active_track.<ext>`, truncating the working file, then the old path was deleted *before* the metadata commit. New imports write to a unique `incoming_<ts>.<ext>`, commit metadata, then delete the old path; failures remove only the partial file. | `428cf68` |
| S3-13 | Restored backups silently re-admitted legacy JM-1 curves into IEF 2025 My Sound (I-002) | Both the v3 migration and the backup validator rewrote `startingMode: 'jm1'` → `'ief2025'`, but `isLegacyJm1Session()` reads that field for exclusion. Sessions now keep the marker (the active draft is still normalised). | `5000813` |
| S3-14 | Two quick Play taps could leave playback running when the user wanted silence | `togglePlayPause` branched on rendered `isPlaying`, which only flips after `engine.play()` resolves. `resolvePlayTap()` adds a pending-play state so the second tap cancels through the existing focus sequence. | `d0f8745` |

### Deliberately not changed in Stage 3

- `audioEngine.play()` still resolves once the context exists; the graph-ready and
  second-unlock concerns from the audit remain open for Stage 5.
- PWA/native debounce still cannot retry after a hard failure beyond one restored
  attempt; a durable retry queue is a design change, not a bug fix.
- No DSP code was touched (Stage 4).
## Stage 5 — resolved

| ID | Issue | Fix |
| --- | --- | --- |
| S5-01 | `ensureContext()` assigned `this.ctx` before worklet/rack wiring, so a second Play racing the first init returned a half-built graph and silently no-op'd | Check `initPromise` before `this.ctx`; concurrent callers await full wiring. Red-first regression in `audio_engine_integrity.test.ts`. |
| S5-02 | Four 40×40 icon controls below the project's 44px touch-target minimum (sheet close, header gear, IEM add, IEM detail chevron) | Enlarged to 44×44 (`h-11 w-11`); glyphs unchanged. |

Still open: I-003 (entry-bundle split) — no measured start-up evidence, deferred to Stage 6.

---

## Stage 6 — regression and stress testing

### S6-01 — Auto-preamp under-reads shelf peaks (headroom handed back)

- Status: FIXED (Stage 6, this branch)
- Priority: P1 (output could exceed 0 dBFS and clip)
- Area: `src/dsp/biquad.ts::computeFilterChainAutoPreamp`
- Evidence (pre-fix, re-derived on `4cbc5d5`): the peak search evaluated the 20–20000 Hz
  analysis grid plus each band's exact centre. Two shelf geometries defeat that:
  - a **low shelf at 20 Hz** reaches its full gain only at DC. `LSC fc=20 gain=12 q=0.707`
    measures 12.0 dB at 1 Hz but only 6.0 dB at fc, so the search saw 6.0 dB and returned
    −6.5 dB preamp; the true post-preamp peak was **+4.60 dB**.
  - a **high-Q shelf near Nyquist** peaks between fc and Nyquist, not at fc.
    `HSC fc=16000 gain=6 q=18` at 44.1 kHz measured 25.1 dB but the search returned
    −18 dB; post-preamp peak **+1.12 dB**.
- Scope before the fix: 164 of the 2592 stress-matrix combinations (re-measured on the
  untouched `4cbc5d5` tree with the same dense probe) exceeded 0 dBFS after preamp; a
  further 571 landed between −0.5 dB and 0 dB. The *shipped* AutoEQ/consolidation path never reached one in 480 randomized
  full-pipeline runs (the consolidator pins shelf Q to the RBJ neutral slope, and its
  grids start at 20 Hz), so this was a latent defect reachable through **imported
  presets** and any future filter editor, not a defect users hit today.
- Fix: keep the existing methodology and margin; only extend the sampled set the same
  analytic evaluation runs over — probe both open ends of the digital band (1–15 Hz,
  0.9–0.999·Nyquist) and, for shelves above the neutral slope, sweep the span from
  fc/2 to Nyquist. The probes can only raise the detected peak, so they never return
  margin. Step rounding (`floorToStep`) is unchanged.
- After: 0 of 2592 combinations exceed 0 dBFS. Cost on a 10-band chain with neutral
  shelves is unchanged in practice (789 µs → 1.3 ms measured; the previous function was
  already 2.68 ms/call on the same chain because it evaluates a second cascade).
- Regression test: `src/dsp/__tests__/stage6_numerical_stress.test.ts`
  ("keeps the post-preamp absolute level below 0 dBFS for every stress filter").

### S6-02 — Residual 0.5 dB margin shortfall for extreme shelves

- Status: OBSERVED (documented, not a defect in shipped output)
- Priority: P4
- Area: same as S6-01
- Evidence: after S6-01, 34 of the 2592 combinations (re-measured) still land above
  −0.5 dB, all of them shelves with Q ≥ 8 at |gain| ≥ 6; the worst is −0.292 dB. (A
  further 246 combinations end at exactly −0.500 dB, which is the floor to `floorToStep`
  precision, not a shortfall.) Absolute clipping is prevented; only the nominal margin is
  consumed, because the discrete probe grid can still step over a lobe narrower than
  ~1/24 octave.
- Why not fixed: closing it needs a root-finding pass (or a Q-proportional probe count),
  which is a change to the preamp's cost profile rather than a correctness fix. The
  shipped pipeline never produces these filters.

### S6-03 — Newly added: shelf Q / gain envelope is not constrained at import

- Status: OBSERVED
- Priority: P2
- Area: `src/dsp/consolidator.ts` `EXPORT_HARDWARE_PRESETS`, `src/dsp/exportAudit.ts`
- Evidence: `standard10` allows shelf Q up to 10 and `protocolMicro8` up to 10; the
  consolidator itself only ever emits shelf Q ≈ 0.707–0.71 (pinned to the RBJ neutral
  slope). An imported TXT/Poweramp preset can therefore carry shelf Q far outside what
  the app would ever generate, and that is what made S6-01 reachable.
- Suggested direction: clamp/normalise shelf Q when reading an exported preset, or
  reject shelf Q > 1 at import, matching the consolidator's own envelope.

### S6-04 — Dependency findings: 2 critical, 5 moderate, all dev-tooling

- Status: OBSERVED (no safe in-major fix)
- Priority: P2
- Area: `package.json` devDependencies
- Evidence (`npm audit`, this host):
  - **vitest 3.2.7** — critical (tinypool prototype-pollution → RCE; @vitest/mocker path
    traversal) and moderate (mock-redirect file read, manual-mock code injection).
    Latest 3.x is 3.2.7; the fix requires **vitest 5.1.2** (major).
  - **vite-plugin-pwa 2.0.0** → workbox-build 7.4.1 → glob 11.1.0 / minimatch 10.2.6 —
    moderate (glob AbortSignal bypass, minimatch ReDoS). Latest 2.x is 2.0.0; `npm audit`
    proposes **vite-plugin-pwa 1.1.0**, i.e. a *downgrade* across a major and therefore
    not an acceptable fix.
  - **@capacitor/cli 8.7.2** → rimraf 6.1.7 → glob 15.0.20 → minimatch 11.0.31 — moderate.
    Same glob/minimatch advisories.
- Production dependencies: **0 vulnerabilities** (`npm audit --omit=dev`).
- Why not fixed here: all paths require a major upgrade of a build/test tool, which is a
  dependency-policy decision outside the Stage 6 mandate ("do not weaken tests"). The
  risk is limited to developer machines and CI (no vulnerable package is shipped in the
  PWA bundle). Recorded for Stage 8 release verification.

### Stage 6 — verified healthy

- Full suite green after the S6-01 fix: 74 test files / 435 tests, typecheck clean.
- `npm audit --omit=dev`: 0 vulnerabilities.
- Backup round-trip is a fixed point: export → validate → restore → re-export is equal
  modulo `exportedAt`; restore is idempotent; a rejected payload never mutates the target.
- End-to-end path (CSV text → parse → target → AutoEQ → Layer A/B → consolidate →
  quantize → TXT/Poweramp/Wavelet export) is deterministic across repeats, legal for
  every hardware preset, and byte-identical after a backup/restore cycle.
- AutoEQ refinement improves every one of 24 synthetic benchmark cases with no band
  growth (avg RMS 0.741 → 0.737 dB); no regression in the benchmark script's own guard.
- Performance on synthetic 48 kHz input: `fitAutoEQ` median 190 ms, `baselineOnly`
  104 ms, `consolidatePEQ` < 0.1 ms, `quantizePEQForHardware` 0.6 ms,
  `cascadeMagnitudeDb` 0.21 ms, `computeFilterChainAutoPreamp` 0.49 ms,
  `fitResidual` 1.5 ms (medians; p95 is dominated by first-call JIT).

## Stage 7 — independent review

- **S7-01 FIXED:** Two 32 kHz Q10 low shelves (15,836 Hz / −10 dB and 20 kHz / +12 dB) exceeded 0 dB after preamp at the Stage 6 checkpoint. Pole-local refinement evaluates the whole cascade in three bounded passes; direct coefficient scans verify both cases retain approximately 0.5 dB headroom. This is not a proof for arbitrary cascades. S6-02 is addressed for these fixtures only; S6-03 remains an import-compatibility decision, not grounds to silently change saved presets.
- **S7-02 FIXED:** Selecting one sweep channel could raise its digital level by approximately 3 dB for a mono oscillator or 6 dB for correlated stereo noise. Independent channel gains retain the previous Both level for sine, warble and noise. Mocked Web Audio graph tests verify routing; actual device levels are unverified.
- **S7-03 FIXED:** A PWA update could activate while an already-started debounced IndexedDB write was unresolved. Timer and explicit flush now share a barrier. Four store-level cases verify rejection blocks activation and retry persists the latest draft or trim.
- **S6-04 carried forward:** Existing audit evidence: zero production findings; two critical and five moderate in development tooling. No dependency or lockfile changes in Stage 7.

### 9.1 — S6-02 follow-up
Fixed the two overlapping-filter cases from STAGE-9-RESEARCH.md. At 32 kHz, varying first type PK/LSC/HSC and Q 0.8/1/2/8/10, second PK Q10 at 15840−4i Hz (i=0..23), both +10 dB, the 360-case 0.4 Hz scan had worst residual −0.5000 dB after refinement. This finite sweep does not bound arbitrary cascades or time-domain peaks. Additional cost up to 51 cascade samples per eligible band.

### 9.2 — S6-03 clarified
readExports verifies internally serialized PEQ. No arbitrary TXT/Poweramp importer was found in that path. Keep Q unchanged and explain slope S in both locales. Fixed the diagnostic sampling error for a 15840 Hz HSC, +10 dB Q10 at 32 kHz. Fixed-slope mismatch estimated 17.988 → 19.331 dB vs 19.337 dB on a 0.4 Hz grid. This measures the effect of replacing Q, not the error of the exported preset. Actual external player support remains unverified.

### 9.3 — write recovery
Fixed silent acknowledgment of deleted/missing IEM rows, failure to retry transient autosave errors, and native background mirroring after failed flush. Two automatic retries (1s/2s) preserve the newest in-memory queued edit and do not replay already committed trim/draft updates. Persistent storage failure and abrupt OS process death remain real limitations. See STAGE-9.3-PERSISTENCE.md.

### 9.4 — S6-04 resolved for current audit
Dependency audit now reports 0 full and 0 production findings. Pin Vitest 4.1.12 and scope glob 15.0.21 to Workbox; no runtime package changes. Tests, both web builds and precache parity pass. The scoped override crosses Workbox's glob major range and requires rechecking on future Workbox updates. See STAGE-9.4-SECURITY.md for advisories and verification.

### 9.6 — lint baseline and the unhandled reference-track write

- **9.6-01 FIXED:** `loadAudioFile` left the `persistReferenceTrack` promise without a rejection handler on its stale-sequence and no-buffer exit paths. A failing native write therefore produced an unhandled rejection with no user-facing error. Fixed by attaching `.catch` immediately and reporting through `reportStorageError`. Covered by `src/store/__tests__/referenceTrackPersist.test.ts`, which fails without the fix.
- **9.6-02 FIXED (latent):** the value memo read `captureActivePEQ` without listing it as a dependency; `ConfirmPreviewSheet` omitted `setSaveAsNeutralChoice`. Both are referentially stable (`useCallback(..., [])` and a `useState` setter), so there was no live stale-closure failure — the fix is correctness, not a behaviour change.
- **9.6-03 ACCEPTED DEBT:** 10 `react-refresh/only-export-components` warnings remain, in files exported from the store and feature modules. They are a Fast Refresh ergonomics signal, not a defect. Suppressing them globally or splitting files purely to silence them would be the kind of unrequested rewrite the contract forbids, so they stay as warnings and the rule is not disabled.
- **9.6-04 KEPT ON PURPOSE:** five unreferenced value exports remain after the dead-code scan — `CIRCULAR_UNVERIFIED_WEIGHT_FACTOR` (`src/dsp/mysound.ts`), `DOUBLE_BOOST_AIR_THRESHOLD_DB` (`src/dsp/layerB.ts`), `SKIPPED_SAVE_WEIGHT` (`src/audio/blindAB.ts`), `deleteSetting` and `listSessionsByIEM` (`src/db/repositories.ts`). They look like documented DSP policy constants, and deleting them is a judgement call about intent rather than mechanical cleanup. Left for 9.7 to decide with the DSP context in hand.
- **9.6-05 OPEN (unchanged):** Android on-device verification is still blocked on this host (no JDK, Android SDK or device). Android confidence rests on `npm run cap:sync` succeeding and the synced WebView assets being consistent, plus PR #18's `build-apk` workflow passing at `f1435e7`.


## Patch 9.7 — independent audit

- **FIXED:** A rejected reference-track write still escaped through the promise returned by `.then` after successful Smart Loop analysis. Both buffer paths now consume the handled promise.
- **VERIFIED:** Headroom and export fixture tests, mocked routing and blind-test coverage, IndexedDB backup/restore and retry tests, and all three lazy sheets in the generated precache.
- **OPEN:** Concurrent native track replacement and same-name loop metadata ordering were not fault-injected; no universal headroom guarantee or new browser startup measurement.
- **DEVICE-TEST-REQUIRED:** Physical Android routing, focus, DAC reconnect, listening levels, and third-party PEQ interpretation.

## Patch 9.8 — final validation

Fixed concurrent native replacement, reset ordering, duplicate clock destinations and stale loop writes. Device-only routing, DAC and player checks remain open. See [final report](FINAL_REPORT.md).
