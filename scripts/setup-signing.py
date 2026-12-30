#!/usr/bin/env python3
"""Run interactively on the owner's computer. Never prints private key or passwords."""
import base64
import getpass
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

REPO = "ziyadizuhir-png/BijakLaras"
ALIAS = "bijaklaras"
PIN = "ANDROID_SIGNING_SHA256"
NAMES = {"ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"}
KEY = Path.home() / ".bijak-laras" / "signing" / "bijak-laras-release.jks"


def gh(*args, data=None):
    return subprocess.run(
        ["gh", *args, "--repo", REPO], input=data, stdout=subprocess.PIPE,
        check=True,
    ).stdout


def main():
    if not sys.stdin.isatty():
        raise SystemExit("Run in your own interactive terminal.")
    for program in ("keytool", "gh"):
        if not shutil.which(program):
            raise SystemExit(f"Install {program} and retry.")
    subprocess.run(["gh", "auth", "status"], check=True)
    names = {s["name"] for s in json.loads(gh("secret", "list", "--json", "name"))}
    variables = {v["name"]: v["value"] for v in json.loads(gh("variable", "list", "--json", "name,value"))}
    pin = variables.get(PIN, "").lower().replace(":", "").strip()
    if pin and (len(pin) != 64 or any(c not in "0123456789abcdef" for c in pin)):
        raise SystemExit("Invalid existing certificate fingerprint. Investigate before proceeding.")
    if (pin or names & NAMES) and not KEY.is_file():
        raise SystemExit(f"Existing signing setup found. Restore the original key to {KEY}. Never generate a replacement.")
    if names & NAMES and not pin:
        raise SystemExit("Existing signing secrets have no pinned fingerprint. Verify the original certificate before proceeding.")
    print(f"Repository: {REPO}\nKey file: {KEY}")
    password = getpass.getpass("Keystore password (at least 16 characters): ")
    if len(password) < 16:
        raise SystemExit("Choose a longer password.")
    if getpass.getpass("Confirm password: ") != password:
        raise SystemExit("Passwords do not match.")
    env = {**os.environ, "BIJAK_KEY_PASS": password}
    auth = ["-keystore", str(KEY), "-storetype", "JKS", "-storepass:env", "BIJAK_KEY_PASS", "-alias", ALIAS]
    if not KEY.exists():
        KEY.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.umask(0o077)
        subprocess.run(["keytool", "-genkeypair", *auth, "-keypass:env", "BIJAK_KEY_PASS",
                        "-keyalg", "RSA", "-keysize", "4096", "-validity", "36500",
                        "-dname", "CN=Bijak Laras"], env=env, check=True)
    cert = subprocess.run(["keytool", "-exportcert", *auth], env=env, capture_output=True, check=True).stdout
    fingerprint = hashlib.sha256(cert).hexdigest()
    if pin and pin != fingerprint:
        raise SystemExit("Certificate mismatch. Existing GitHub secrets have not been changed.")
    print(f"Public certificate SHA-256: {fingerprint}")
    print("Back up the encrypted JKS file and save the password in your password manager.")
    print("This setup uses the same password for the keystore and its one signing key.")
    if input("Upload signing credentials securely to this repository? [y/N] ").lower().strip() != "y":
        raise SystemExit("Keystore retained. Run this script again when ready.")
    if not pin:
        gh("variable", "set", PIN, "--body", fingerprint)
    values = {
        "ANDROID_KEYSTORE_BASE64": base64.b64encode(KEY.read_bytes()),
        "ANDROID_KEYSTORE_PASSWORD": password.encode(),
        "ANDROID_KEY_ALIAS": ALIAS.encode(),
        "ANDROID_KEY_PASSWORD": password.encode(),
    }
    for name, value in values.items():
        gh("secret", "set", name, data=value)
        print(f"Configured {name}")
    print("Signing credentials configured. Keep your original keystore and password safe.")


if __name__ == "__main__":
    try:
        main()
    except (subprocess.CalledProcessError, OSError):
        raise SystemExit("Setup failed. Check authentication and your keystore/password. No password was printed.")
