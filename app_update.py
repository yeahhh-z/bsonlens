#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""BsonLens 应用更新: 检查 GitHub Releases、下载并校验安装包、启动安装。

仅使用 Python 标准库; 所有更新下载均在后台线程执行, 不阻塞本地桥接服务。
正式环境只信任 GitHub 官方仓库的 HTTPS 资源; MQS_UPDATE_API_BASE 仅用于本地测试。
"""
import copy
import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime, timezone

from app_version import APP_REPO, APP_VERSION

LOG = logging.getLogger("bsonlens_update")

DEFAULT_API_BASE = "https://api.github.com"
DEFAULT_TIMEOUT = 6
CHECK_TTL = 600
ERROR_TTL = 30
MAX_API_BYTES = 2 * 1024 * 1024
MAX_MANIFEST_BYTES = 256 * 1024
MAX_INSTALLER_BYTES = 300 * 1024 * 1024
MANIFEST_ASSET_NAME = "BsonLens-Update.json"
APP_UNINSTALL_KEY = "{60BE30BC-0BFA-4DC6-8304-33BB53CBC1C2}_is1"

_VERSION_RE = re.compile(
    r"^[vV]?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$"
)
_EXE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+\.exe$", re.I)
_SHA256_RE = re.compile(r"^[0-9a-fA-F]{64}$")


class UpdateError(Exception):
    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind
        self.message = message


def _utc_now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _api_base():
    return (os.environ.get("MQS_UPDATE_API_BASE") or DEFAULT_API_BASE).strip().rstrip("/")


def _repo():
    return (os.environ.get("MQS_UPDATE_REPO") or APP_REPO).strip().strip("/")


def _release_page_url():
    return "https://github.com/%s/releases" % _repo()


def _is_test_transport():
    return _api_base() != DEFAULT_API_BASE


def _is_allowed_url(url):
    if not isinstance(url, str) or not url or any(ch.isspace() for ch in url):
        return False
    try:
        parsed = urllib.parse.urlparse(url)
        host = (parsed.hostname or "").lower()
    except ValueError:
        return False
    if parsed.scheme == "https" and host in (
        "api.github.com",
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    ):
        return True
    if _is_test_transport() and parsed.scheme == "http" and host in ("127.0.0.1", "localhost"):
        return True
    return False


def parse_version(value):
    """解析 vX.Y.Z[-pre] 版本号, 返回 (core_tuple, prerelease_or_None), 非法返回 None。"""
    if not isinstance(value, str):
        return None
    match = _VERSION_RE.match(value.strip())
    if not match:
        return None
    core = tuple(int(part) for part in match.groups()[:3])
    prerelease = match.group(4)
    return core, prerelease


def _compare_prerelease(a, b):
    if a == b:
        return 0
    if a is None:
        return 1
    if b is None:
        return -1
    pa = a.split(".")
    pb = b.split(".")
    for ia, ib in zip(pa, pb):
        if ia == ib:
            continue
        na = int(ia) if ia.isdigit() else None
        nb = int(ib) if ib.isdigit() else None
        if na is not None and nb is not None:
            return -1 if na < nb else 1
        if na is not None:
            return -1
        if nb is not None:
            return 1
        return -1 if ia < ib else 1
    if len(pa) == len(pb):
        return 0
    return -1 if len(pa) < len(pb) else 1


def compare_versions(a, b):
    """SemVer 风格比较; 返回值 -1 / 0 / 1, 非法版本号抛出 ValueError。"""
    pa = parse_version(a)
    pb = parse_version(b)
    if pa is None or pb is None:
        raise ValueError("invalid version")
    if pa[0] != pb[0]:
        return -1 if pa[0] < pb[0] else 1
    return _compare_prerelease(pa[1], pb[1])


def _http_get_bytes(url, timeout=DEFAULT_TIMEOUT, max_bytes=MAX_API_BYTES):
    if not _is_allowed_url(url):
        raise UpdateError("INVALID-SOURCE", "更新源地址不受信任，已取消访问")
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "BsonLens/%s" % APP_VERSION,
            "Accept": "application/vnd.github+json, application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as resp:
            final_url = resp.geturl()
            if not _is_allowed_url(final_url):
                raise UpdateError("INVALID-SOURCE", "更新服务器重定向到不受信任的地址")
            raw = resp.read(max_bytes + 1)
            if len(raw) > max_bytes:
                raise UpdateError("RESPONSE-TOO-LARGE", "更新服务器响应内容过大")
            return raw
    except UpdateError:
        raise
    except urllib.error.HTTPError as ex:
        code = getattr(ex, "code", 0)
        try:
            ex.close()
        except Exception:
            pass
        if code == 404:
            raise UpdateError("HTTP-404", "未找到更新发布页（HTTP 404），请确认仓库已发布 Release")
        if code == 403:
            raise UpdateError("HTTP-403", "更新服务暂时限流或拒绝访问（HTTP 403），请稍后重试或手动下载")
        raise UpdateError("HTTP-ERROR", "更新服务器返回错误（HTTP %s）" % code)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError):
        raise UpdateError("NETWORK", "无法连接更新服务器，请检查网络或代理设置（内网环境可手动下载安装包）")


def _http_get_json(url, timeout=DEFAULT_TIMEOUT, max_bytes=MAX_API_BYTES):
    raw = _http_get_bytes(url, timeout=timeout, max_bytes=max_bytes)
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise UpdateError("BAD-RESPONSE", "更新服务器返回的数据格式异常")


def _safe_exe_name(name):
    return isinstance(name, str) and name == os.path.basename(name) and bool(_EXE_NAME_RE.match(name))


def _localappdata():
    return os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local")


def _is_within(path, parent):
    try:
        norm_path = os.path.normcase(os.path.abspath(path))
        norm_parent = os.path.normcase(os.path.abspath(parent))
        return norm_path == norm_parent or norm_path.startswith(norm_parent + os.sep)
    except Exception:
        return False


def _registry_install_mode(app_dir):
    try:
        import winreg
    except Exception:
        return None
    norm = os.path.normcase(os.path.abspath(app_dir))
    locations = [
        ("installed-user", winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        ("installed-all", winreg.HKEY_LOCAL_MACHINE, r"Software\Microsoft\Windows\CurrentVersion\Uninstall"),
        ("installed-all", winreg.HKEY_LOCAL_MACHINE, r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
    ]
    for mode, root, subkey in locations:
        try:
            with winreg.OpenKey(root, subkey + "\\" + APP_UNINSTALL_KEY) as key:
                try:
                    location, _ = winreg.QueryValueEx(key, "InstallLocation")
                except OSError:
                    location = ""
            if location and os.path.normcase(os.path.abspath(str(location).rstrip("\\/"))) == norm:
                return mode
        except OSError:
            continue
    return None


def get_install_context():
    """识别当前运行方式, 决定是否支持应用内静默升级。"""
    ctx = {
        "mode": "source",
        "mode_label": "源码/浏览器模式",
        "install_dir": "",
        "exe_path": "",
        "auto_install_supported": False,
        "reason": "当前通过源码或本地服务运行，不支持应用内自动安装；请下载安装包后手动运行。",
    }
    if not getattr(sys, "frozen", False):
        return ctx

    exe_path = os.path.abspath(sys.executable)
    app_dir = os.path.dirname(exe_path)
    ctx["install_dir"] = app_dir
    ctx["exe_path"] = exe_path
    try:
        names = os.listdir(app_dir)
    except OSError:
        names = []
    has_uninstaller = any(re.match(r"^unins\d+\.exe$", name, re.I) for name in names)

    if not has_uninstaller:
        ctx.update({
            "mode": "portable",
            "mode_label": "便携版",
            "auto_install_supported": False,
            "reason": "当前为便携版，程序运行中无法覆盖自身文件；请下载便携包后退出并手动替换，或运行安装程序覆盖安装。",
        })
        return ctx

    mode = _registry_install_mode(app_dir)
    if mode is None:
        if _is_within(app_dir, _localappdata()) or os.access(app_dir, os.W_OK):
            mode = "installed-user"
        else:
            mode = "installed-all"

    if mode == "installed-user":
        ctx.update({
            "mode": "installed-user",
            "mode_label": "当前用户安装",
            "auto_install_supported": True,
            "reason": "",
        })
    else:
        ctx.update({
            "mode": "installed-all",
            "mode_label": "所有用户安装",
            "auto_install_supported": True,
            "reason": "当前为所有用户安装，安装更新时 Windows 可能弹出管理员权限（UAC）确认，请在弹窗中允许。",
        })
    return ctx


def _updates_dir():
    override = os.environ.get("MQS_UPDATE_DIR")
    if override:
        return os.path.abspath(override)
    return os.path.join(_localappdata(), "BsonLens", "updates")


def _sha256_file(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(128 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _validate_manifest(release, manifest, assets):
    if not isinstance(manifest, dict):
        raise UpdateError("BAD-MANIFEST", "更新清单格式错误")
    version = str(manifest.get("version") or "").strip()
    tag = str(release.get("tag_name") or "").strip()
    if parse_version(version) is None or parse_version(tag) is None:
        raise UpdateError("BAD-MANIFEST", "更新版本号格式错误")
    if compare_versions(version, tag) != 0:
        raise UpdateError("BAD-MANIFEST", "更新清单版本号与 Release 标签不一致")

    installer = manifest.get("installer")
    if not isinstance(installer, dict):
        raise UpdateError("BAD-MANIFEST", "更新清单缺少安装包信息")
    name = installer.get("name")
    size = installer.get("size")
    sha256 = installer.get("sha256")
    if not _safe_exe_name(name):
        raise UpdateError("BAD-MANIFEST", "安装包文件名不合法")
    if isinstance(size, bool) or not isinstance(size, int) or size <= 0 or size > MAX_INSTALLER_BYTES:
        raise UpdateError("BAD-MANIFEST", "安装包大小不合法")
    if not isinstance(sha256, str) or not _SHA256_RE.match(sha256):
        raise UpdateError("BAD-MANIFEST", "安装包 SHA-256 格式不合法")
    sha256 = sha256.lower()

    asset_by_name = {}
    for item in assets:
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            asset_by_name[item["name"]] = item
    asset = asset_by_name.get(name)
    if not asset:
        raise UpdateError("BAD-MANIFEST", "Release 中缺少清单声明的安装包资产")
    asset_size = asset.get("size")
    if isinstance(asset_size, int) and not isinstance(asset_size, bool) and asset_size != size:
        raise UpdateError("BAD-MANIFEST", "Release 资产大小与清单不一致")
    digest = asset.get("digest")
    if isinstance(digest, str) and digest.lower().startswith("sha256:"):
        if digest.split(":", 1)[1].strip().lower() != sha256:
            raise UpdateError("BAD-MANIFEST", "Release 资产摘要与清单不一致")
    download_url = asset.get("browser_download_url")
    if not _is_allowed_url(download_url):
        raise UpdateError("BAD-MANIFEST", "安装包下载地址不受信任")

    html_url = release.get("html_url")
    if not _is_allowed_url(html_url):
        html_url = "https://github.com/%s/releases/tag/%s" % (
            _repo(),
            urllib.parse.quote(tag, safe=""),
        )
    notes = release.get("body")
    if not isinstance(notes, str) or not notes.strip():
        notes = manifest.get("notes") if isinstance(manifest.get("notes"), str) else ""
    return {
        "version": version,
        "tag": tag,
        "name": str(release.get("name") or tag).strip(),
        "notes": notes[:6000],
        "published_at": str(release.get("published_at") or ""),
        "html_url": html_url,
        "installer": {
            "name": name,
            "size": size,
            "sha256": sha256,
            "url": download_url,
        },
    }


def _public_release(candidate):
    return {
        "version": candidate["version"],
        "tag": candidate["tag"],
        "name": candidate["name"],
        "notes": candidate["notes"],
        "published_at": candidate["published_at"],
        "html_url": candidate["html_url"],
        "installer": {
            "name": candidate["installer"]["name"],
            "size": candidate["installer"]["size"],
            "sha256": candidate["installer"]["sha256"],
        },
    }


def _perform_check():
    current = APP_VERSION
    if parse_version(current) is None:
        raise UpdateError("BAD-VERSION", "当前应用版本号格式无效：%s" % current)
    releases_url = "%s/repos/%s/releases?per_page=20" % (_api_base(), _repo())
    releases = _http_get_json(releases_url)
    if not isinstance(releases, list):
        raise UpdateError("BAD-RESPONSE", "更新服务返回的发布列表格式异常")

    best = None
    last_error = None
    for release in releases:
        if not isinstance(release, dict) or release.get("draft") or release.get("prerelease"):
            continue
        tag = str(release.get("tag_name") or "").strip()
        if parse_version(tag) is None:
            continue
        try:
            if compare_versions(tag, current) <= 0:
                continue
        except ValueError:
            continue
        assets = release.get("assets") if isinstance(release.get("assets"), list) else []
        manifest_asset = None
        for asset in assets:
            if isinstance(asset, dict) and str(asset.get("name") or "").lower() == MANIFEST_ASSET_NAME.lower():
                manifest_asset = asset
                break
        if manifest_asset is None:
            # 旧版本 Release 没有更新清单，直接跳过，避免误把旧包当成新版本。
            continue
        try:
            manifest = _http_get_json(
                manifest_asset.get("browser_download_url"),
                timeout=DEFAULT_TIMEOUT,
                max_bytes=MAX_MANIFEST_BYTES,
            )
            candidate = _validate_manifest(release, manifest, assets)
            if compare_versions(candidate["version"], current) <= 0:
                continue
        except UpdateError as ex:
            last_error = ex
            continue

        if best is None or compare_versions(candidate["version"], best["version"]) > 0:
            best = candidate

    if best is None:
        if last_error is not None:
            raise last_error
        return {
            "ok": True,
            "current_version": current,
            "has_update": False,
            "latest_version": current,
            "release": None,
        }, None
    return {
        "ok": True,
        "current_version": current,
        "has_update": True,
        "latest_version": best["version"],
        "release": _public_release(best),
    }, best


_check_lock = threading.Lock()
_check_cache = {"at": 0.0, "result": None}
_last_success = None
_last_candidate = None


def check_update(force=False):
    """检查更新; 结果缓存 CHECK_TTL 秒, 失败缓存 ERROR_TTL 秒, 内网失败返回 ok=False 而不抛异常。"""
    global _last_success, _last_candidate
    now = time.time()
    with _check_lock:
        cached = _check_cache["result"]
        if not force and cached is not None:
            ttl = CHECK_TTL if cached.get("ok") else ERROR_TTL
            if now - _check_cache["at"] < ttl:
                result = copy.deepcopy(cached)
                result["cached"] = True
                result["install"] = get_install_context()
                return result

        candidate = None
        try:
            result, candidate = _perform_check()
        except UpdateError as ex:
            result = {
                "ok": False,
                "kind": ex.kind,
                "message": ex.message,
                "current_version": APP_VERSION,
                "has_update": False,
                "latest_version": "",
                "release": None,
            }
        except Exception as ex:  # noqa: BLE001
            LOG.exception("update check failed")
            result = {
                "ok": False,
                "kind": "SERVER-ERROR",
                "message": "检查更新失败：%s" % ex,
                "current_version": APP_VERSION,
                "has_update": False,
                "latest_version": "",
                "release": None,
            }

        result["cached"] = False
        result["checked_at"] = _utc_now_iso()
        result["install"] = get_install_context()
        result["release_page_url"] = _release_page_url()
        _check_cache["at"] = now
        _check_cache["result"] = copy.deepcopy(result)
        if result.get("ok"):
            _last_success = copy.deepcopy(result)
            _last_candidate = copy.deepcopy(candidate) if candidate else None
        return copy.deepcopy(result)


_download_lock = threading.Lock()
_download_thread = None
_ready_installer = None
_download_state = {
    "state": "idle",
    "version": "",
    "filename": "",
    "bytes": 0,
    "total": 0,
    "percent": 0,
    "message": "",
    "error": "",
    "updated_at": "",
}


def _set_download_state(**kwargs):
    with _download_lock:
        _download_state.update(kwargs)
        _download_state["updated_at"] = _utc_now_iso()


def get_download_state():
    with _download_lock:
        return copy.deepcopy(_download_state)


def get_update_info():
    with _check_lock:
        last_check = copy.deepcopy(_last_success) if _last_success else None
    return {
        "ok": True,
        "current_version": APP_VERSION,
        "install": get_install_context(),
        "last_check": last_check,
        "download": get_download_state(),
        "release_page_url": _release_page_url(),
    }


def _verify_download(path, size, sha256):
    try:
        if not os.path.isfile(path) or os.path.getsize(path) != size:
            return False
        return _sha256_file(path).lower() == sha256.lower()
    except OSError:
        return False


def _download_worker(candidate):
    global _download_thread, _ready_installer
    installer = candidate["installer"]
    version = candidate["version"]
    filename = installer["name"]
    size = installer["size"]
    sha256 = installer["sha256"].lower()
    url = installer["url"]
    updates_dir = _updates_dir()
    final_path = os.path.join(updates_dir, filename)
    part_path = final_path + ".part"
    try:
        os.makedirs(updates_dir, exist_ok=True)
        if os.path.isfile(final_path):
            _set_download_state(state="verifying", percent=100, message="正在校验已有的安装包…")
            if _verify_download(final_path, size, sha256):
                with _download_lock:
                    _ready_installer = {
                        "version": version,
                        "path": final_path,
                        "filename": filename,
                        "size": size,
                        "sha256": sha256,
                    }
                _set_download_state(state="ready", percent=100, message="安装包已下载并通过 SHA-256 校验")
                return
            try:
                os.remove(final_path)
            except OSError:
                pass

        if not _is_allowed_url(url):
            raise UpdateError("INVALID-SOURCE", "安装包下载地址不受信任")
        request = urllib.request.Request(
            url,
            headers={"User-Agent": "BsonLens/%s" % APP_VERSION, "Accept": "application/octet-stream"},
        )
        _set_download_state(bytes=0, total=size, percent=0, message="正在连接更新服务器…")
        hasher = hashlib.sha256()
        got = 0
        last_report = 0.0
        try:
            resp = urllib.request.urlopen(request, timeout=20)
        except urllib.error.HTTPError as ex:
            code = getattr(ex, "code", 0)
            try:
                ex.close()
            except Exception:
                pass
            raise UpdateError("HTTP-ERROR", "下载安装包失败（HTTP %s）" % code)
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            raise UpdateError("NETWORK", "下载安装包失败：无法连接更新服务器")
        with resp:
            final_url = resp.geturl()
            if not _is_allowed_url(final_url):
                raise UpdateError("INVALID-SOURCE", "安装包下载地址重定向到不受信任的站点")
            with open(part_path, "wb") as fh:
                while True:
                    chunk = resp.read(64 * 1024)
                    if not chunk:
                        break
                    got += len(chunk)
                    if got > size:
                        raise UpdateError("SIZE-MISMATCH", "安装包大小与发布清单不一致，已取消下载")
                    fh.write(chunk)
                    hasher.update(chunk)
                    now = time.monotonic()
                    if now - last_report >= 0.12 or got == size:
                        last_report = now
                        percent = round(min(100.0, got * 100.0 / size), 1) if size else 0
                        _set_download_state(
                            state="downloading",
                            bytes=got,
                            total=size,
                            percent=percent,
                            message="正在下载更新…",
                        )
        if got != size:
            raise UpdateError("SIZE-MISMATCH", "安装包大小与发布清单不一致，已取消安装")
        _set_download_state(state="verifying", bytes=got, total=size, percent=100, message="正在校验安装包 SHA-256…")
        digest = hasher.hexdigest().lower()
        if digest != sha256:
            raise UpdateError("CHECKSUM-MISMATCH", "安装包 SHA-256 校验失败，已删除下载文件，请重试")
        os.replace(part_path, final_path)
        with _download_lock:
            _ready_installer = {
                "version": version,
                "path": final_path,
                "filename": filename,
                "size": size,
                "sha256": sha256,
            }
        _set_download_state(state="ready", bytes=got, total=size, percent=100, message="安装包已下载并通过 SHA-256 校验")
    except UpdateError as ex:
        LOG.warning("update download failed: %s", ex.message)
        try:
            if os.path.exists(part_path):
                os.remove(part_path)
        except OSError:
            pass
        _set_download_state(state="error", error=ex.message, message=ex.message)
    except Exception as ex:  # noqa: BLE001
        LOG.exception("update download failed")
        try:
            if os.path.exists(part_path):
                os.remove(part_path)
        except OSError:
            pass
        _set_download_state(state="error", error="下载更新失败：%s" % ex, message="下载更新失败：%s" % ex)
    finally:
        with _download_lock:
            _download_thread = None


def start_download(version):
    global _download_thread
    if not isinstance(version, str) or parse_version(version) is None:
        return {"ok": False, "kind": "BAD-REQUEST", "message": "版本号无效"}
    with _check_lock:
        candidate = copy.deepcopy(_last_candidate)
    if not candidate or candidate.get("version") != version:
        return {"ok": False, "kind": "NO-UPDATE", "message": "请先检查更新，确认有新版本后再下载"}
    installer = candidate.get("installer") or {}
    if not installer.get("url") or not _safe_exe_name(installer.get("name")):
        return {"ok": False, "kind": "BAD-MANIFEST", "message": "更新信息不完整，请重新检查更新"}

    with _download_lock:
        if _download_thread is not None and _download_thread.is_alive():
            if _download_state.get("version") == version:
                return {"ok": True, "download": copy.deepcopy(_download_state)}
            return {"ok": False, "kind": "BUSY", "message": "已有其他版本的更新正在下载，请稍候"}
        if _ready_installer and _ready_installer.get("version") == version:
            path = _ready_installer.get("path")
            if path and os.path.isfile(path):
                _download_state.update(state="ready", error="", message="安装包已下载并通过 SHA-256 校验")
                return {"ok": True, "download": copy.deepcopy(_download_state)}
        _download_state.update({
            "state": "downloading",
            "version": version,
            "filename": installer["name"],
            "bytes": 0,
            "total": installer["size"],
            "percent": 0,
            "message": "准备下载更新…",
            "error": "",
            "updated_at": _utc_now_iso(),
        })
        thread = threading.Thread(target=_download_worker, args=(candidate,), name="bsonlens-update-download", daemon=True)
        _download_thread = thread
        thread.start()
        return {"ok": True, "download": copy.deepcopy(_download_state)}


def _batch_escape(path):
    return path.replace("%", "%%")


def _build_installer_helper(installer_path, ctx, helper_path):
    args = [
        "/VERYSILENT",
        "/SUPPRESSMSGBOXES",
        "/NORESTART",
        "/CLOSEAPPLICATIONS",
        "/RELAUNCH=1",
    ]
    if ctx.get("mode") == "installed-user":
        args.append("/CURRENTUSER")
    elif ctx.get("mode") == "installed-all":
        args.append("/ALLUSERS")
    else:
        return False
    installer_line = '"%s" %s' % (_batch_escape(installer_path), " ".join(args))
    script = (
        "@echo off\r\n"
        "setlocal\r\n"
        "ping 127.0.0.1 -n 3 >nul\r\n"
        'start "" %s\r\n'
        'del "%%~f0" >nul 2>nul\r\n'
        "exit /b 0\r\n"
    ) % installer_line
    try:
        encoding = "mbcs" if os.name == "nt" else "utf-8"
        try:
            with open(helper_path, "w", encoding=encoding, newline="") as fh:
                fh.write(script)
        except UnicodeEncodeError:
            with open(helper_path, "w", encoding="utf-8", newline="") as fh:
                fh.write(script)
        return True
    except OSError:
        return False


def start_install(version):
    global _ready_installer
    if not isinstance(version, str) or parse_version(version) is None:
        return {"ok": False, "kind": "BAD-REQUEST", "message": "版本号无效"}
    with _download_lock:
        ready = copy.deepcopy(_ready_installer)
        state = copy.deepcopy(_download_state)
    if not ready or ready.get("version") != version or state.get("state") not in ("ready", "installing"):
        return {"ok": False, "kind": "NOT-READY", "message": "请先下载更新并等待校验完成"}

    ctx = get_install_context()
    if not ctx.get("auto_install_supported"):
        return {"ok": False, "kind": "UNSUPPORTED", "message": ctx.get("reason") or "当前运行方式不支持应用内安装更新"}

    installer_path = ready.get("path") or ""
    if not _verify_download(installer_path, ready.get("size"), ready.get("sha256")):
        with _download_lock:
            if _ready_installer and _ready_installer.get("version") == version:
                _ready_installer = None
        _set_download_state(state="error", error="安装包文件已变化或校验失败，请重新下载", message="安装包文件已变化或校验失败，请重新下载")
        return {"ok": False, "kind": "CHECKSUM-MISMATCH", "message": "安装包文件已变化或校验失败，请重新下载"}

    helper_path = os.path.join(os.path.dirname(installer_path), "apply_update.cmd")
    if not _build_installer_helper(installer_path, ctx, helper_path):
        return {"ok": False, "kind": "HELPER-FAILED", "message": "无法创建更新启动脚本，请检查更新目录写入权限"}

    creationflags = 0
    if os.name == "nt":
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    try:
        subprocess.Popen(
            [os.environ.get("COMSPEC") or "cmd.exe", "/d", "/c", helper_path],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            creationflags=creationflags,
        )
    except OSError as ex:
        return {"ok": False, "kind": "LAUNCH-FAILED", "message": "无法启动安装程序：%s" % ex}

    with _download_lock:
        _download_state.update({
            "state": "installing",
            "message": "正在启动安装程序，BsonLens 即将退出并自动重启…",
            "error": "",
            "updated_at": _utc_now_iso(),
        })
    LOG.info("update installer scheduled: version=%s mode=%s", version, ctx.get("mode"))
    return {
        "ok": True,
        "mode": ctx.get("mode"),
        "message": "安装程序即将启动，BsonLens 将退出并在安装完成后自动重启。",
    }


def open_release_page(version=None):
    url = _release_page_url()
    with _check_lock:
        last = copy.deepcopy(_last_success) if _last_success else None
    if last and isinstance(last.get("release"), dict):
        release = last["release"]
        if version is None or release.get("version") == version:
            html_url = release.get("html_url")
            if _is_allowed_url(html_url):
                url = html_url
    try:
        opened = webbrowser.open(url)
        return {"ok": bool(opened), "url": url, "message": "已打开下载页面" if opened else "未能自动打开浏览器，请手动访问 Releases 页面"}
    except Exception as ex:  # noqa: BLE001
        return {"ok": False, "kind": "OPEN-FAILED", "message": "打开下载页面失败：%s" % ex}