# Stage 6 — Regression and Stress Testing

Owner model: DeepSeek V4.1 Flash 1214. Branch `stage/6-validation`, cut from
`maintenance/harness-v1` @ `4cbc5d5409826b614359cb51698e867f0f0a1775`.

## Recovery note

The previous chat was interrupted. Recovery found:

- No Stage 6 branch existed on the remote — `origin` had stages 1–5 only.
- A local branch `stage/6-validation` existed at `4cbc5d5` with **zero commits**, and a
  prunable worktree registration for it; it was created but never used.
- No Stage 6 harness documentation, no Stage 6 tests, no uncommitted Stage 6 tree.

Stage 6 therefore restarted from the verified integration head. Stages 1–5 were **not**
re-run as work; they were re-verified only as a baseline gate.

## Probe scripts in this directory

These are the throwaway measurement scripts used to derive the findings. They are kept
for provenance and are **not** part of the committed test suite (they are large sweeps
that would add minutes to `npm test`). The permanent, bounded regressions live in
`src/dsp/__tests__/stage6_*.test.ts` and `src/db/__tests__/stage6_*.test.ts`.

To run one, copy it into `src/__probe__/` (it uses `../dsp/...` relative imports) and
invoke `npx vitest run src/__probe__/<name>`.
