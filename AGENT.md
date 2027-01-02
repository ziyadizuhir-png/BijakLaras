# Bijak Laras — engineering contract

This is the canonical project brief for human and AI contributors. AGENTS.md forwards here. Read the relevant repository skills before changing code. The running implementation and tests are authoritative for existing behavior; report contradictions instead of restoring obsolete designs.

## Product

Bijak Laras is a local-first, smartphone-first IEM preference-tuning app, available as a PWA and Capacitor 8 Android APK. Soundprint / Quiet Precision: simple visible controls, precise hidden engineering. Inspired by Jobs-era product discipline and subtle Nothing-style visual rhythm, never a copy of another product.

- Listen first, show measurements later. The main Tune screen has three controls: Bass, Vocal, Treble. Do not restore legacy four-slider UI or add a graphic EQ drawer.
- Current reference: user-provided final IEF Preference 2025, isolated by BK-5128 and IEC-711. OTHER needs a valid matching reference. Do not treat legacy JM-1 sessions as current reference sessions.
- Layer 0 = device/reference correction; Layer A = preference; Layer B = local post-EQ Peak & Dip. Keep the layers separate in state, backup, statistics, and workflow. Combine only where required for active audio and PEQ fitting.
- Per-IEM export immediately, with actual hardware constraints (1–10 bands). My Sound is a coverage-aware multi-IEM preference estimate, not a measurement of individual anatomy.
- Preserve existing UI, database, backup compatibility, DSP, track playback, and every working feature unless the owner explicitly requests change. Do not make unsolicited algorithm changes.

## Platform branches

- `main` is the primary Android APK development and release branch. APK features, fixes and experiments target it through reviewed PRs as appropriate.
- `pwa` preserves the independent PWA v2.4 source baseline. Keep its public GitHub Pages URL and existing user data. Android changes do not flow into it automatically.
- Deploy the PWA only by deliberate manual dispatch of the Pages workflow from `main`. The workflow checks out `pwa`, including its own package.json, tests and lockfile. Main pushes do not publish the web application.
- Backport shared fixes deliberately. Do not merge whole APK feature branches into `pwa` by default. The same WebView frontend technology can be retained in Android; platform separation does not require a rewrite or unsafe storage migration.
- Future Rust/DSP or Android-native changes require their own implementation and verification. Keep the Android application ID and official signing intact.

## Non-negotiable technical guarantees

- React 19 / Vite / strict TypeScript / Tailwind 4. DSP math in `src/dsp` remains pure, no DOM or audio engine dependencies. Real-time audio in `src/audio`; Java/Capacitor coordination in `src/native` and `android`.
- 48 PPO log grid (20 Hz–20 kHz); preserve measured coverage and rig metadata. Layer 0 uses midband median alignment (200–3,000 Hz), full correction below 5 kHz, transition 5–5.5 kHz, conservative broad high-frequency fit, taper to zero weight at 10 kHz. Inspect actual constants in autoeq.ts. Never fabricate/reference-cross rigs, overfit deep nulls, or claim exact personal HpTF from a coupler.
- Current Hibrid C Layer A: Bass LS 85 Hz, Q .707, −6..+5 dB; Vocal PK 2 kHz, Q .8, ±3.5 dB; Treble HS 4.8 kHz, Q .707, −5..+6 dB. Keep historical v1_4slider reconstruction intact. Labels/version changes are NOT schema changes.
- Music and all test tones use the same active EQ bus, including consolidated preview, preamp, and limiter. Monitor volume, loudness matching and listeningTrimDb never enter exported EQ or My Sound.
- Preserve asymmetric peak cut/dip boost safety, repeatability and reseat guidance, stale detection and overlap warnings. Do not silently flatten natural HRTF features or deep acoustic nulls.
- Preview, graph and exported PEQ must describe the same realized filter cascade and preamp with hardware quantization. Maximum 10 filters; preserve existing formats and target provenance.
- Blind A/B is optional verification, not a penalty or confidence weight on ordinary sessions. Preserve randomization, no-difference choice, fair loudness, audition timing and catch-trial safeguards. Force Auto loudness matching throughout Blind A/B and ABX; restore the prior mode on completion, skip or sheet close without modifying the manual trim. Do not silently alter preference from a blind test.
- Separate calibrated listening-level claims from digital dBFS. Do not increase sweep level or bypass limiter/route/focus guards for convenience.
- Local-first, no telemetry; diagnostic JSON uses a bounded 180-event allowlist without tracks, filenames, profiles, secret keys, raw stack strings or device IDs. Export/share only on user action. Keep IndexedDB and filesystem mirror compatibility; no destructive migrations.
- Android app ID `my.bijaklaras.app`, signing certificate and keystore must remain intact. Never expose a secret. See docs/ANDROID-SIGNING.md.
- User-visible Android release version follows its workflow run number as major.minor (run 15 = v1.5, 16 = v1.6, 20 = v2.0); use it consistently for APK filename, Android versionName, in-app label and release title/tag. Android versionCode continues increasing internally and remains in technical diagnostics only; never put it in a release title or filename. PWA/local version follows package.json. Do not change DSP/schema version to rename a release. Publish signed APK directly in Releases, including stable BijakLaras.apk. No ZIP-only distribution.

## Workflow

1. Inspect latest main SHA, status, actual source and existing tests before editing. Reproduce bugs from evidence/logs; no speculative fixes or broad rewrites.
2. Choose the relevant skills below. Use actual upstream source, exact paths/commit IDs and peer-reviewed/primary literature when researching; mark experiments and uncertainty. Research recommendations are not approval to implement.
3. Implement the smallest justified change; preserve working behavior, backups, package ID and signing. Add regression coverage. Verify BM/EN parity, mobile layout and PWA/Android paths where affected.
4. Run npm ci (clean install), npm run lint, npm run typecheck, npm test, npm run build and npm run build:android as appropriate. For Android verify cap sync, actual signed CI build and published Release when requested. Never label simulated/host results as on-device proof.
5. When changing native reference tracks, test overlapping imports, same-name replacements, failed writes and reset ordering. Keep loop edits tied to the active import.
6. Report changes, exact SHA, actual test counts, failures, limits and physical-device checks still needed. Do not claim implementation for proposed features. Avoid merging unrelated work; respect owner approval and no force-pushes.

## Repository skills

Read the complete SKILL.md at the relevant path before working. These are portable project-local instructions; they do not require an external plugin.

| Skill | Use |
|---|---|
| [.agents/skills/dsp-hptf/SKILL.md](.agents/skills/dsp-hptf/SKILL.md) | target, FR, HpTF, EQ math, export, My Sound |
| [.agents/skills/audio-research/SKILL.md](.agents/skills/audio-research/SKILL.md) | blind/adaptive tuning, loudness, tone and sweep research |
| [.agents/skills/android-audio/SKILL.md](.agents/skills/android-audio/SKILL.md) | Capacitor, playback, audio focus, routes, performance |
| [.agents/skills/ui-ux/SKILL.md](.agents/skills/ui-ux/SKILL.md) | Soundprint design, responsive/mobile interaction |
| [.agents/skills/diagnostics-qa/SKILL.md](.agents/skills/diagnostics-qa/SKILL.md) | logs, privacy, reproduction, regression/backup testing |
| [.agents/skills/release/SKILL.md](.agents/skills/release/SKILL.md) | versions, signing, CI, APK publish |

Read README.md for public usage and docs/ANDROID-SIGNING.md for release procedures. Inspect source rather than copying numbers from historical instructions.

## Beta 5 regression checks
Keep Smooth export and the input to confidence-dampened AutoEQ aligned. Compare Raw and Realized separately. Exercise three imports, repeated category/rank switches, drag release, cancellation, cache timing and JSON restore. Use synthetic audio and keep owner backups out of Git.
