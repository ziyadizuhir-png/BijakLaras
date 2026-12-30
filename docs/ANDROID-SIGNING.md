# Permanent Android signing

Run the setup once on the owner's own computer with Python 3, JDK (keytool) and GitHub CLI installed.

1. Run `gh auth login` and select your GitHub account.
2. From the repository run `python scripts/setup-signing.py` (Windows) or `python3 scripts/setup-signing.py` (macOS/Linux).
3. Choose and confirm a strong keystore password in the terminal. Keep it in your password manager.
4. Back up the encrypted key located at `~/.bijak-laras/signing/bijak-laras-release.jks` (Windows: under your user directory). The script never replaces it.
5. Confirm the upload. Four encrypted repository secrets and a public certificate fingerprint variable are configured through GitHub CLI. Never put the key or passwords into Git or chat.
6. Once this change is merged into main, the Android APK workflow builds a permanent-signed release on each main push. Manual workflow dispatch on main works too. Each new workflow run increases versionCode. A re-run of the same run uses the same versionCode.
7. Download the direct versioned APK from GitHub Releases, or use https://github.com/ziyadizuhir-png/BijakLaras/releases/latest/download/BijakLaras.apk. No ZIP is required. The workflow verifies the signer fingerprint, package ID, versionName and versionCode before publishing. Pull requests build with disposable keys for validation only; those APKs are not distributed.

## Release naming

Android CI resolves its public version from the workflow run number (15 = 1.5, 16 = 1.6, 20 = 2.0), via scripts/release-version.mjs --android-run. The same value becomes Android versionName, the WebView app version label, APK filename and Release title; versionCode continues monotonic internally for installation and diagnostics. Local/PWA builds use package.json; keep package-lock root metadata aligned. For example release tag android-v1.6; assets: BijakLaras-v1.6.apk, BijakLaras.apk (stable link), checksums only. Previously signed APKs remain unchanged. The signing verification report stays in CI logs; no public signature.txt asset. Never replace a previous published signed asset. Do not change signing identity to rename a version.

For the first migration, export and verify a JSON backup in Bijak Laras before uninstalling anything. If Android rejects the new APK due to a certificate mismatch, uninstall the old debug app only after checking the backup, install the signed APK, and restore the backup. Keep the backup until your data has been checked. Subsequent APK updates use the same package ID and signing certificate, with increasing versionCode. Do not lose the signing key or change its certificate fingerprint.

Official references: https://developer.android.com/studio/publish/app-signing and https://cli.github.com/manual/gh_secret_set.
