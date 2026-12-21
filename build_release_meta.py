#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""生成 BsonLens 发布资产: 便携 zip、SHA256SUMS.txt 与 BsonLens-Update.json 更新清单。"""
import datetime
import hashlib
import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
VERSION_FILE = os.path.join(ROOT, "VERSION")
DIST_DIR = os.path.join(ROOT, "dist", "BsonLens")
RELEASE_DIR = os.path.join(ROOT, "release")
ZIP_NAME = "BsonLens_Windows_x64.zip"
SUMS_NAME = "SHA256SUMS.txt"
MANIFEST_NAME = "BsonLens-Update.json"
EXCLUDED_NAMES = {"connections.json", "connections.json.tmp"}


def read_version():
    with open(VERSION_FILE, "r", encoding="utf-8") as fh:
        version = fh.read().strip()
    if not re.match(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$", version):
        raise SystemExit("VERSION 格式无效: %r" % version)
    return version


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def verify_bundled_version(version):
    candidates = [
        os.path.join(DIST_DIR, "_internal", "VERSION"),
        os.path.join(DIST_DIR, "VERSION"),
    ]
    found = None
    for path in candidates:
        if os.path.isfile(path):
            with open(path, "r", encoding="utf-8") as fh:
                found = fh.read().strip()
            break
    if found is None:
        raise SystemExit("未找到打包后的 VERSION 文件，请先重新运行 build_desktop.bat")
    if found != version:
        raise SystemExit("打包内 VERSION=%r 与仓库 VERSION=%r 不一致，请重新运行 build_desktop.bat" % (found, version))


def make_zip(zip_path):
    tmp_path = zip_path + ".tmp"
    if os.path.exists(tmp_path):
        os.remove(tmp_path)
    with zipfile.ZipFile(tmp_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        entries = []
        for base, dirs, files in os.walk(DIST_DIR):
            dirs[:] = sorted(d for d in dirs if d != "__pycache__")
            for name in sorted(files):
                if name in EXCLUDED_NAMES or name.lower().endswith(".log"):
                    continue
                full = os.path.join(base, name)
                rel = os.path.relpath(full, DIST_DIR)
                entries.append((full, rel.replace(os.sep, "/")))
        for full, arcname in entries:
            zf.write(full, arcname)
    os.replace(tmp_path, zip_path)


def main():
    version = read_version()
    exe_path = os.path.join(DIST_DIR, "BsonLens.exe")
    if not os.path.isfile(exe_path):
        raise SystemExit("dist\\BsonLens\\BsonLens.exe 不存在，请先运行 build_desktop.bat")
    verify_bundled_version(version)
    os.makedirs(RELEASE_DIR, exist_ok=True)

    setup_name = "BsonLens-Setup-%s-x64.exe" % version
    setup_path = os.path.join(RELEASE_DIR, setup_name)
    if not os.path.isfile(setup_path):
        raise SystemExit("安装程序不存在: %s（请先运行 build_installer.bat）" % setup_path)

    zip_path = os.path.join(RELEASE_DIR, ZIP_NAME)
    make_zip(zip_path)

    setup_sha = sha256_file(setup_path)
    zip_sha = sha256_file(zip_path)
    setup_size = os.path.getsize(setup_path)
    zip_size = os.path.getsize(zip_path)

    sums_path = os.path.join(RELEASE_DIR, SUMS_NAME)
    with open(sums_path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("%s  %s\n" % (setup_sha, setup_name))
        fh.write("%s  %s\n" % (zip_sha, ZIP_NAME))
    sums_sha = sha256_file(sums_path)

    manifest = {
        "name": "BsonLens",
        "version": version,
        "tag": "v" + version,
        "installer": {
            "name": setup_name,
            "size": setup_size,
            "sha256": setup_sha,
        },
        "portable": {
            "name": ZIP_NAME,
            "size": zip_size,
            "sha256": zip_sha,
        },
        "sha256sums": {
            "name": SUMS_NAME,
            "sha256": sums_sha,
        },
        "generated_at": datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
    }
    manifest_path = os.path.join(RELEASE_DIR, MANIFEST_NAME)
    with open(manifest_path, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
        fh.write("\n")

    print("Release metadata generated for BsonLens %s" % version)
    print("  %s  %d bytes  %s" % (setup_name, setup_size, setup_sha))
    print("  %s  %d bytes  %s" % (ZIP_NAME, zip_size, zip_sha))
    print("  %s" % sums_path)
    print("  %s" % manifest_path)
    return 0


if __name__ == "__main__":
    sys.exit(main())