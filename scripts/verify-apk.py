"""Verify the public release identity using Android SDK Build Tools."""
import hashlib
from pathlib import Path
import argparse
import re
import ssl
import subprocess
import xml.etree.ElementTree as ET

CERT = "81e6cb4b6b866546cce738736513398d6a30e43642a6041a42b2375b889caf39"
ANDROID = "{http://schemas.android.com/apk/res/android}"
PACKAGE = "cn.shiji.journal"


def verify(apk, manifest, tools):
    node = ET.parse(manifest).getroot()
    version, code = node.get(ANDROID + "versionName"), node.get(ANDROID + "versionCode")
    if not re.fullmatch(r"(0|[1-9][0-9]{0,8})(\.(0|[1-9][0-9]{0,8})){2}", version or ""):
        raise ValueError("Invalid versionName")
    if node.get("package") != PACKAGE or apk.name != f"Shiji-{version}.apk":
        raise ValueError("Unexpected package or asset name")
    info = subprocess.check_output([tools / "aapt", "dump", "badging", apk], text=True)
    expected = f"package: name='{PACKAGE}' versionCode='{code}' versionName='{version}'"
    if not info.startswith(expected + " ") and not info.startswith(expected + "\n"):
        raise ValueError("APK manifest differs from source")
    certs = subprocess.check_output([tools / "apksigner", "verify", "--print-certs-pem", apk], text=True)
    certificates = re.findall(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", certs, re.S)
    fingerprints = {hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert)).hexdigest() for cert in certificates}
    if fingerprints != {CERT}:
        raise ValueError(f"Expected signing certificate {CERT}, found {sorted(fingerprints)}")
    subprocess.run([tools / "zipalign", "-c", "-p", "4", apk], check=True)
    print(hashlib.sha256(apk.read_bytes()).hexdigest(), apk.name)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("apk", type=Path)
    p.add_argument("manifest", type=Path)
    p.add_argument("build_tools", type=Path)
    args = p.parse_args()
    verify(args.apk, args.manifest, args.build_tools)
