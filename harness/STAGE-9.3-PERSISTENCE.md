# Patch 9.3 — persistence recovery

Baseline: integration squash 0bc9451afde22a0b0c60f4fac5c71a301682d931.

## Research and reproduction

- [Dexie Table.update documentation](https://dexie.org/docs/Table/Table.update()) specifies that a matching key returns 1 and a missing key resolves to 0. This explained the silent acknowledgment of a vanished IEM, reproduced via fake-indexeddb at the store/PWA activation boundary for both draft and trim.
- [Dexie transaction documentation](https://dexie.org/docs/Dexie/Dexie.transaction()) confirms failure propagation rolls back the transaction. The existing backup export/restore already uses transactions across four tables. Keep them and preserve the backup schema.
- [MDN visibilitychange](https://developer.mozilla.org/en-US/docs/Web/API/Document/visibilitychange_event) explains the lifecycle boundary is best-effort. No asynchronous IndexedDB write can be guaranteed to finish if the OS kills the WebView.

## Changes

- A failed draft/trim write keeps the latest queued edit. Retry after 1s and 2s, up to two automatic attempts per edit/explicit flush sequence, only while mounted. Explicit save or PWA activation still rejects the current failed attempt. Successful writes are not replayed. Clear only the matching pending-write error when the queue is committed.
- Require an actual updated IEM row for draft, trim and transactional confirmation with reset. Missing rows reject, never recreate a partial profile. Confirmation with reset rolls back if its IEM is missing.
- Native background lifecycle no longer mirrors the database after a failed flush or creates an unhandled rejection.
- No schema, backup format, DSP or dependencies changed. Draft and trim retain independent semantics, and the latest queued edits remain in memory during an ongoing storage outage.

## Validation and limits

Five store tests reproduce failure before implementation. Seven tests added in total: transient draft/trim, bounded persistent failure, missing-row PWA block (draft/trim), partial-batch recovery, and atomic rollback. The full suite passes 478 tests in 76 files. Clean install, typecheck, PWA build and capacitor sync pass. Native background/physical eviction and application-kill behavior remain unverified. The retry queue is not a durable journal, so process death or a prolonged storage outage can still lose unsaved edits. The next legitimate edit or explicit flush can retry after the budget is exhausted.
