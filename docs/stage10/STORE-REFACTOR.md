# Store modularization — handoff

Base: `90e605557c85f2c0caf96900030f071c3596751e` (Batch 10A, draft PR #31). The refactor deliberately builds on that commit to preserve its focus and route fixes. Review this branch separately from 10A. Retarget to the updated `main` after 10A is accepted and reconcile any changes to its head first. Do not treat this refactor as closing the outstanding 10A acceptance gates.

## Structure

The provider and public `useAppStore()` API remain in `src/store/appStore.tsx` (3,068 → 387 lines, measured with wc -l). All shared engine/generator instances, dispatch, write barriers, generation counters and other refs are still owned by the single provider.

| Module | Responsibility |
| --- | --- |
| appTypes, appState | Public types, internal action union, initial state and local export constraints |
| appReducer | Existing reducer, including layer snapshots, volume isolation and routing flags |
| profileMath | Legacy Layer A normalization, reference registry, My Sound and Layer 0 fitting |
| storageErrors, usePersistence, usePersistSettings | Error formatting, write queue/retry/barrier, hydration and settings sync |
| useIemProfiles, useNavigation | IEM and target CRUD, profile selection and sheet/wizard actions |
| useReferenceRestore, usePlayback, useTransportStops | Persisted reference restoration, ranked tracks, playback, seek, loops and stops |
| useAudioGuard, useAudioLifecycle | Native interruptions and route notifications, media controls, polling and teardown |
| useSweepLifecycle, useSweep | Sweep subscriptions, keep-awake and sweep controls |
| useTuningPreview, useSyncRouting, useTuningActions | Derived preview, routing effect, layer edits and tuning controls |
| useSessionExport | Confirmed session, export, backup/restore and reset |

The provider calls extracted hooks in the original order, including hydration, reference restoration, EQ routing, draft persistence and media/cleanup effects. Stable dependencies (refs and React setters/dispatch) were made explicit across hook boundaries. Cleanup intentionally reads current mutable handles rather than mount-time snapshots. Pure reducer callbacks and algorithms were relocated without modifying their bodies.

## Verification

- Before: `npm ci`, typecheck, 624 tests in 81 files, lint (0 errors / 10 existing React Fast Refresh warnings).
- R1: typecheck and store-focused tests; coverage added for monitoring trim isolation, repeated sweep lock and stale error handling.
- R2: typecheck, 26 store-focused tests in 6 files and lint.
- R3: 27 store-focused tests in 6 files, including stable callback identity and no redundant audio subscription/cleanup on tuning updates.
- Final: typecheck, 628 tests in 82 files, lint (0 errors / same 10 warnings), web build, Android web-asset build and `git diff --check` passed. Vite still reports a large chunk advisory; this is a maintenance refactor, without a claimed runtime, bundle-size or audio-quality improvement.
- An isolated AST comparison flattened the extracted hooks in provider order. All 127 original provider statements matched in token order except 182 explicitly appended stable hook dependencies; no original dependency was removed or reordered. This is a structural check, not an on-device audio measurement.
- No dependencies, DSP formulas, storage schema, native code, package identity, signing, PWA or release changes.

Physical Android/DAC behavior remains unverified. The Android workflow triggers on PRs to main; a stacked PR targeting the 10A branch will need that CI after retargeting.
