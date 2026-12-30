---
name: diagnostics-qa
description: Triage bugs using local exported logs, regression tests, data safety, privacy and real-device validation.
---
# Diagnostics and QA
Inspect src/diagnostics/log.ts, DiagnosticPanel.tsx and emitted event callsites. Ask for JSON exported from Settings > Diagnostics if no useful reproduction evidence.
- Match build code and SHA; walk timestamps from app start, route, focus request/result/callback, context, play/pause, lifecycle and interruption. Identify first divergence, not just toast. Unknown evidence stays unknown.
- Keep 180-event bounded local store, allowlisted fields and no track names, paths, stack strings, credentials, profile data, device ID or automatic transmission. Add safe structured fields only when useful. Export/copy/clear explicitly.
- Reproduce and add failing regression first. Run typecheck, Vitest, web and Android builds. Validate backup restore, legacy schemas, interrupted playback, data persistence and export. Test storage blocked/corrupted and bounded diagnostics.
- Report actual counts, source SHA and reproduction steps. Distinguish mock, numeric, browser and physical Android tests. A green build does not prove physical audio behavior.
- Beta 5: verify one committed seek per drag and no extra FFT on prepared rank changes. Report cache bytes separately from device RAM.
