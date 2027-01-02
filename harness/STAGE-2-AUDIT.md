# Stage 2 audit — baseline `2d262be`

Product tree is unchanged from `093cb7a`. No fixes are part of this stage. **Reproduced** means a synthetic probe or mock demonstrated the symptom; **source** means the path was traced but needs a red regression. No physical Android or listening validation.

## Stage 3 patch queue (in order)

| Priority | Evidence and root cause | Regression gate / compatibility risk |
|---|---|---|
| P1 | **Reproduced:** empty Replace resurrects the old Android mirror. `appStore.tsx:1181,2794` hydrates before refreshing the mirror; `storageMirror.ts:70–138` also swallows deletion errors and permits overlapping delete/write. | Empty Replace followed by cold start, failed deletion, delayed write spanning Reset. Preserve genuine eviction recovery. Review local candidates `64b12f3`, `f0594ae` together. |
| P1 | **Reproduced:** confirmed Peak & Dip uses scaled gains (`appStore.tsx:2723`), but backup validates them like drafts (`backup.ts:260`). Exported −1 dB peak sessions fail import at 0% and 50%, pass at 100%; one session can block mirror recovery. | Round trip all strengths; keep draft bounds and reject invalid signed gains. Candidate `069c095`. |
| P1 | **Reproduced (I-001):** trim writes leave `updatedAt` unchanged; Merge lets incoming ties win (`repositories.ts:105`, `backup.ts:500`). Local −40 dB became −2 dB. | Preserve local trim on ties, keep Replace semantics, explicitly test newer incoming records. Candidate `9c980d9`. |
| P1 | **Source:** PWA activates the worker even after flush rejects (`usePwaStatus.ts:149–157`). Debouncers clear refs before commit, so flush can miss in-flight edits (`appStore.tsx:1139–1178,1492–1550`). The same paths miss mirror refresh and cannot retry failed writes. | Hold/reject writes: no reload before durable commit or after failure; retry without overwriting newer data; recover draft and trim from native mirror. Applies to audited tree, not necessarily deployed `pwa`. |
| P1 | **Source:** closing Peak & Dip bypasses focus release (`appStore.tsx:1631,1662`, `audioGuard.ts:67`). | Close both after grant and with a pending grant; silence, one release, fresh request next Play. Confirm competing media on hardware. |
| P2 | **Source:** `audioEngine.ts:384–454` exposes context before worklet/graph readiness; a second Play can silently no-op. Store branches on rendered `isPlaying`, so a second tap cannot cancel pending Play (`appStore.tsx:2328–2359`). | Deferred worklet/focus; both unlocks wait for wiring, disposal cancels stale completion, two taps leave silence, third starts exactly once. Candidate `c361678` covers graph readiness, not tap intent. |
| P2 | **Source:** same-extension reference-track import overwrites the prior file; failed append can delete it while metadata still points at it (`referenceTrackStore.ts:66–125`). | Simulate append failure and concurrent imports. Prior complete copy stays readable until new metadata commits. |
| P2 | **Reproduced (I-002):** import rewrites `jm1` to `ief2025`; three-slider synthetic session loses exclusion marker. v3 migration has the same rewrite (`backup.ts:315`, `database.ts:178`, `mysound.ts:275`). | Persisted v2 and JSON fixtures; assert actual My Sound membership, active IEM behavior and round-trip. Do not infer provenance for records that already lost the marker. |
| P2 | **Source:** arbitrary restored `activeMySoundRig` passes through unchecked and may break My Sound render (`repositories.ts:234`, `MySoundScreen.tsx:61`). | Unknown and null setting through restore/render; keep valid selected rig. Candidate `01c274c`. |

Before using any old branch diff, replay its regression on integration. Other local candidates: reject duplicate backup keys (`064a9e8`), reject internally conflicting explicit rig tags without requiring tags on old backups (`3dd4641`), ensure latest FR read wins and save waits (`2dcb08b`). These are not merged.

## Stage 4 DSP queue

- **P1 reproduced:** At 32 kHz a 20 kHz, +8 dB, Q=8 peak exported with −1.0 dB preamp; renderer clamps center to 15,840 Hz, yielding +7 dB after preamp. Headroom scan skips the requested out-of-band center and misses the effective one (`biquad.ts:45–55,192–237`, `consolidator.ts:903`). Test independent realized-cascade scans at 32/44.1/48/96 kHz, retaining intended 0.5 dB margin, and explicitly define exported Fc policy. This is numerical evidence, not observed device clipping.
- **P2 reproduced:** at 32 kHz, a 12 kHz peak yields the same computed boost at 20 kHz; evaluator accepts mirrored bins (`biquad.ts:142`, `peqAudit.ts:7`, `PersonalPEQCard.tsx:268`). Exclude invalid bins from audit/graph; define testable Wavelet fixed-bin policy and retain standard-rate behavior.
- **P2 source:** Joint Fit scores `intent.total` but the card compares against existing Layer 0+A+B (`consolidator.ts:817`, `intended.ts:17`, `PersonalPEQCard.tsx:232`). Separate solver error against intended target from serialization error against realized cascade. Use non-flat intent and identity Layer 0 to distinguish.
- Re-evaluate prior FR delimiter/overflow and non-finite grid boundary fixes (`1af9b89`, `1f879a2`) with supported formats, phase columns, legacy imports and bounded termination.

## Stages 5–6 follow-ups

- PWA one-shot install event survives dismissal; an update failure can show “up to date” (`usePwaStatus.ts:163–210`). Check dismissal, offline rejection and a worker still installing. Shared sheet close is 40×40 CSS px vs the project’s 44×44 minimum (`BottomSheet.tsx:115`). Measure at 360×640 and verify focus return.
- Sweep baseline timeout: retain all sample finiteness, RMS, peak, fade and repeatability checks; replace per-sample matcher overhead with one aggregate assertion rather than raising timeouts (`d06c448` candidate). Measure in isolation and in full suite.
- No code splitting recommendation without measured launch improvement and offline precache parity. No evidence here for device focus routes, physical clipping, APK signing or third-party player interoperability.
