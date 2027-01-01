# BIJAK LARAS — AUTONOMOUS ENGINEERING HARNESS

Repo: https://github.com/ziyadizuhir-png/BijakLaras
Base: main
Integration: maintenance/harness-v1

MISSION

Autonomously audit, reproduce and squash bugs,
optimize performance and improve BijakLaras
where necessary without breaking existing features.

Read AGENTS.md, AGENT.md, latest README,
relevant .agents/skills/, actual source code,
existing tests and recent commits before working.

Preserve existing architecture, technology stack,
DSP methodology, UI identity, data compatibility,
audio safety and APK signing.

No Kotlin/Rust migration, unnecessary rewrites,
speculative optimization or feature removal.
Do not modify pwa or native beta branches.

Fix what is broken.
Optimize what is inefficient.
Preserve what already works.

STAGES AND MODELS

1. DeepSeek V4.1 Flash 1214
   Baseline, repository inventory, tests,
   builds and performance benchmarks.

2. GPT-6.2 Sol (High)
   Comprehensive source audit, root cause
   analysis, regression risks and patch queue.

3. DeepSeek V4 Pro
   General bug squashing, React state, database,
   persistence, Android lifecycle and playback.

4. GPT-6.2 Sol (High)
   DSP, AutoEQ, RBJ, Joint Fit, consolidation,
   audio engine, Peak/Dip, sweep, Blind A/B,
   Smart Loop, My Sound, preference learning,
   graph, preview and export accuracy.

5. DeepSeek V4 Pro
   Evidence-based performance optimization,
   memory management, conservative refactoring,
   UI/UX and accessibility improvements.

6. DeepSeek V4.1 Flash 1214
   Regression tests, stress tests, simulation,
   compatibility and end-to-end validation.

7. GPT-6.2 Sol (High)
   Independent cumulative diff review,
   resolve remaining bugs and regressions.

8. DeepSeek V4.1 Flash 1214
   Final tests, Android build, CI verification,
   documentation and final production PR.

Reserve GPT-6.3 Astra for unresolved complex
mathematical or engineering problems only.

ENGINEERING RULES

Reproduce -> Root cause -> Regression test ->
Minimal fix -> Validate -> Review -> Commit.

Work autonomously within each assigned stage.
Prioritize critical bugs.
Use small reversible patches.
Benchmark before and after optimization.
Never weaken tests or fabricate results.
Distinguish simulated and physical device tests.
Avoid unnecessary token consumption.

GIT RULES — MANDATORY

Create integration branch from latest main.

Every stage MUST:
1. Create its own branch from integration.
2. Complete assigned engineering tasks.
3. Run applicable tests and builds.
4. Commit and push changes.
5. Open a dedicated GitHub Pull Request.
6. Review diff and verify applicable checks.
7. Squash merge validated PR into integration.
8. Verify remote checkpoint.
9. Update persistent progress.

Never bypass branch protection.
Never force-push.
Never merge into main automatically.

After Stage 8, create final PR from integration
to main and wait for owner approval.

PERSISTENT MEMORY

Maintain these files inside the working branch:

harness/MASTER.md — save this complete prompt
harness/STATE.json — current stage and progress
harness/ISSUES.md — findings and resolutions
harness/RESULTS.md — tests and benchmarks
harness/HANDOFF.md — next agent instructions

Commit progress before every model switch.
Resume existing progress without restarting.

MANDATORY MODEL SWITCH

Complete only the assigned stage.

Whenever a different model is required,
save progress, verify the GitHub checkpoint,
then STOP and display:

STAGE COMPLETED:
BUGS FIXED:
TEST RESULTS:
COMMIT SHA:
PULL REQUEST:
MERGE STATUS:
NEXT MODEL:
NEXT TASK:
EXACT CONTINUATION COMMAND:

WAITING FOR OWNER TO SWITCH MODEL.

Do not continue until the owner switches models.
Never pretend to switch models automatically.

If blocked, preserve progress and report
the exact blocker.

INITIAL EXECUTION

Current model: DeepSeek V4.1 Flash 1214.

Initialize Harness if absent.
Otherwise resume existing progress.

Execute Stage 1 immediately.
Do actual work, not just recommendations.
