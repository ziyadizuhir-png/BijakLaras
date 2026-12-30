---
name: release
description: Prepare Android APK versions, permanent signing, GitHub Actions and direct release artifacts safely.
---
# Release
Read docs/ANDROID-SIGNING.md and .github/workflows/android-apk.yml. Confirm current main and latest successful release. No forced updates.
- Official Android CI derives its readable version from workflow run number (run 15 -> v1.5, run 16 -> v1.6, run 20 -> v2.0), using scripts/release-version.mjs --android-run. Keep the same name in the manifest, WebView UI, filename and Release. The internal Android versionCode still increments on each run; never surface it in the public release title or filename. package.json and matching package-lock root remain the local/PWA SemVer source.
- Do not change applicationId, signing certificate or backup schemas just to rename a version. Use existing encrypted secrets; never print or commit private signing information. PR builds use disposable credentials only.
- Run npm ci, typecheck, tests, PWA and Android build; CI checks actual APK package name, versionCode, versionName and pinned certificate. Publish only verified main artifact. Use tag android-v<version>, title Bijak Laras v<version>, versioned BijakLaras-v<version>.apk and stable BijakLaras.apk plus checksum. Keep signature verification in CI logs; do not publish signature.txt. Retain versioned releases; no ZIP required.
- Check publishing workflow and release output before promising download. Same package/cert and increasing code enable in-place installation; do not claim phone install tested until verified.
