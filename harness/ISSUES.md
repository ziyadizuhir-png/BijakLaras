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

## I-003 — Single 824 kB entry chunk

- Status: OBSERVED
- Priority: P3
- Area: build output
- Evidence: `dist/assets/index-*.js` = 824.0 kB raw / 247–253 kB gzip, rollup warning
  `>500 kB`. Start-up on this host: DCL 690 ms median, 5 requests, 265 kB transferred.
- Policy: not a defect. Only worth acting on in Stage 5 with a measured before/after
  start-up improvement and no change in first-paint behaviour or offline precache
  correctness.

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
