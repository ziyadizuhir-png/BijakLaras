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

The canonical product version is package.json (SemVer 1.3.0 displays as v1.3). Keep package-lock root metadata aligned. Android versionName uses the display version and versionCode stays monotonic regardless of the product name. Release tag: android-v1.3-build<code>; assets: BijakLaras-v1.3.apk, BijakLaras.apk (stable link), checksums only. The signing verification report stays in CI logs; no public signature.txt asset. Never replace a previous published signed asset. Do not change signing identity to rename a version.

For the first migration, export and verify a JSON backup in Bijak Laras before uninstalling anything. If Android rejects the new APK due to a certificate mismatch, uninstall the old debug app only after checking the backup, install the signed APK, and restore the backup. Keep the backup until your data has been checked. Subsequent APK updates use the same package ID and signing certificate, with increasing versionCode. Do not lose the signing key or change its certificate fingerprint.

Official references: https://developer.android.com/studio/publish/app-signing and https://cli.github.com/manual/gh_secret_set.
