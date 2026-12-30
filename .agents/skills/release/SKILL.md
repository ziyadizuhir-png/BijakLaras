---
name: release
description: Prepare Android APK versions, permanent signing, GitHub Actions and direct release artifacts safely.
---
# Release
Read docs/ANDROID-SIGNING.md and .github/workflows/android-apk.yml. Confirm current main and latest successful release. No forced updates.
- package.json is single SemVer source; package-lock root metadata matches. User-facing v1.3 means package 1.3.0, APK versionName 1.3. Patch versions retain patch digits (1.3.1). Only change product version with owner-approved release; every CI run increments Android versionCode independently.
- Do not change applicationId, signing certificate or backup schemas just to rename a version. Use existing encrypted secrets; never print or commit private signing information. PR builds use disposable credentials only.
- Run npm ci, typecheck, tests, PWA and Android build; CI checks actual APK package name, versionCode, versionName and pinned certificate. Publish only verified main artifact. Use tag android-v<version>-build<code>, title Bijak Laras v<version> · Build <code>, versioned BijakLaras-v<version>.apk and stable BijakLaras.apk plus checksum. Keep signature verification in CI logs; do not publish signature.txt. Retain versioned releases; no ZIP required.
- Check publishing workflow and release output before promising download. Same package/cert and increasing code enable in-place installation; do not claim phone install tested until verified.
