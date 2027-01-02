# Stage 10.0 checkpoint: supplementary research only

**STOP. Owner review required. No merge, release or implementation authorized.**

- Workspace branch `stage/10.0-baseline` → `main`; [PR #30](https://github.com/ziyadizuhir-png/BijakLaras/pull/30) was open and unmerged at intake, head `e7637aae9767dc366ba6be2f6cb95e98b8cc4547`, base `e119e1ddb04b6a071e01c5a49e3854234d24f9f3`. These are anchors, not a claim that this supplement is published. Derive its SHA from Git and verify the live PR separately.
- [Baseline](BASELINE.md): original 485/485, then 48/48 focused tests and two matched 96-case passes on the same application tree. No new production code, tests, data, dependencies, workflow or signing changes. Only the four Markdown files in this directory are in scope.
- [Research](RESEARCH.md): previous Mornye and Jadoo-DSP analysis plus seven pinned references. Four fork tips were ancestors of the corresponding parent tips. No external implementation imported. Preserve the existing solver choices, local bands, protected bus and focus guards. Fix profile validity before using coarse grids; 14 stress projections violated Q, not 14 current exports.
- [Revised sequence](ROADMAP.md): 10.1–4 numerical and audio invariants, 10.5–8 constraints/export/fit and optional editor, 10.9 repeatability, 10.10–11 optional learning, 10.12 validation. No 10.1 work started.
- Open evidence: physical routes and clocks, transient/true peaks, phone load, actual player and firmware response, repeated listener results, full IEC table verification. No external control or device writes.

## Recovery without repeating the audit

1. Check `git status -sb`, `git log -2 --oneline`, then fetch and compare local HEAD, `git ls-remote origin refs/heads/stage/10.0-baseline refs/heads/main` and the live PR head/base/state. Preserve an unpushed local supplement. Never overwrite a diverged remote. If already merged, use a fresh supplementary branch from updated main for any outstanding documentation.
2. Before publication verify `git diff --check origin/main...HEAD` and `git diff --name-only origin/main...HEAD` (exactly these four documents). Verify remote SHA and CI separately. A previous green build is not CI evidence for a new SHA.
3. Re-read the project contract and relevant skills. Only on separate approval start with the 10.1 controls, on the then-approved base. Retain existing behavior if the proposed benefit is not demonstrated.
