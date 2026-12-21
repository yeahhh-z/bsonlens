#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
BsonLens - 本地桥接服务 (pymongo 直连版)

职责:
  1. 静态托管同目录的 index.html 与 assets/ (带 ETag/304 缓存协商)
  2. /api/connections* 多连接配置管理 (密码由 Windows DPAPI 加密保存在本机 connections.json)
  3. /api/connect /api/meta /api/schema: 登录连接、读取数据库/集合、采样生成动态字段字典
  4. /api/query: 通用查询/聚合/读写操作 (find/count/distinct/top/pipeline/insert/replace/update/delete/get_doc)

约束:
  - 只监听 127.0.0.1; 跨域仅放行 file:// (Origin: null) 与本机回环地址
  - 写操作/任意聚合阶段已放开, 请仅连接你信任的 MongoDB 并谨慎操作
"""
import argparse
import json
import os
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
ASSETS_DIR = os.path.realpath(os.path.join(HERE, "assets"))
INDEX_NAME = "index.html"
MAX_BODY = 8 * 1024 * 1024

import app_update
import mongo_engine as engine
from app_version import APP_VERSION

ALLOWED_ORIGIN_RE = __import__("re").compile(r"^(null|https?://(?:127\.0\.0\.1|localhost)(?::\d+)?)$")

MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".map": "application/json; charset=utf-8",
}


def _health_payload():
    try:
        import pymongo
        ver = pymongo.version
    except Exception:
        ver = None
    return {
        "ok": True,
        "version": "3.0",
        "app_version": APP_VERSION,
        "mode": "pymongo-direct",
        "pymongo": ver,
        "crypto": engine.crypto_method(),
        "profiles_file": engine.PROFILES_FILE,
        "index_found": os.path.isfile(os.path.join(HERE, INDEX_NAME)),
        "assets_found": os.path.isdir(ASSETS_DIR),
        "python": sys.executable,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "BsonLens/" + APP_VERSION
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # noqa: A003
        pass

    def _origin(self):
        return self.headers.get("Origin")

    def _origin_allowed(self):
        origin = self._origin()
        return (not origin) or bool(ALLOWED_ORIGIN_RE.match(origin))

    def _cors_headers(self):
        origin = self._origin()
        if origin and ALLOWED_ORIGIN_RE.match(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _serve_file(self, full_path):
        try:
            st = os.stat(full_path)
        except OSError:
            self._send_json(404, {"ok": False, "kind": "NOT-FOUND", "message": "not found"})
            return
        etag = 'W/"%d-%d"' % (st.st_mtime_ns, st.st_size)
        ext = os.path.splitext(full_path)[1].lower()
        ctype = MIME.get(ext, "application/octet-stream")
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        try:
            with open(full_path, "rb") as fh:
                body = fh.read()
        except OSError:
            self._send_json(404, {"ok": False, "kind": "NOT-FOUND", "message": "not found"})
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.send_header("ETag", etag)
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            raise engine.BadRequest("请求体为空或过大（上限 %d MB）" % (MAX_BODY // (1024 * 1024)))
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as ex:
            raise engine.BadRequest("JSON 解析失败：%s" % ex)
        if not isinstance(body, dict):
            raise engine.BadRequest("请求体必须是 JSON 对象")
        return body

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)
        qs = parse_qs(parsed.query)
        if path in ("/", "/index.html"):
            self._serve_file(os.path.join(HERE, INDEX_NAME))
            return
        if path == "/mongo_query_studio.html":
            self.send_response(302)
            self.send_header("Location", "/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/favicon.ico":
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path.startswith("/assets/"):
            full = os.path.realpath(os.path.join(HERE, path.lstrip("/")))
            if not full.startswith(ASSETS_DIR + os.sep):
                self._send_json(403, {"ok": False, "kind": "FORBIDDEN", "message": "forbidden"})
                return
            self._serve_file(full)
            return
        if path == "/api/health":
            self._send_json(200, _health_payload())
            return
        if path == "/api/connections":
            try:
                res = engine.list_profiles()
            except Exception as ex:  # noqa: BLE001
                res = {"ok": False, "kind": "SERVER-ERROR", "message": "读取连接配置失败：%s" % ex}
            self._send_json(200, res)
            return
        if path == "/api/meta":
            conn = (qs.get("conn") or [""])[0]
            try:
                res = engine.get_meta(conn)
            except Exception as ex:  # noqa: BLE001
                res = {"ok": False, "kind": "SERVER-ERROR", "message": "桥接服务内部错误：%s" % ex}
            self._send_json(200, res)
            return
        if path == "/api/schema":
            conn = (qs.get("conn") or [""])[0]
            db = (qs.get("db") or [""])[0]
            col = (qs.get("col") or [""])[0]
            sample = (qs.get("sample") or [str(engine.DEFAULT_SAMPLE)])[0]
            try:
                res = engine.get_schema(conn, db, col, sample)
            except Exception as ex:  # noqa: BLE001
                res = {"ok": False, "kind": "SERVER-ERROR", "message": "字段读取失败：%s" % ex}
            self._send_json(200, res)
            return
        if path == "/api/update/info":
            try:
                res = app_update.get_update_info()
            except Exception as ex:  # noqa: BLE001
                res = {"ok": False, "kind": "SERVER-ERROR", "message": "读取更新信息失败：%s" % ex}
            self._send_json(200, res)
            return
        if path == "/api/update/check":
            force = (qs.get("force") or ["0"])[0].strip().lower() in ("1", "true", "yes")
            try:
                res = app_update.check_update(force=force)
            except Exception as ex:  # noqa: BLE001
                res = {"ok": False, "kind": "SERVER-ERROR", "message": "检查更新失败：%s" % ex}
            self._send_json(200, res)
            return
        if path == "/api/update/status":
            try:
                res = {
                    "ok": True,
                    "current_version": APP_VERSION,
                    "download": app_update.get_download_state(),
                    "install": app_update.get_install_context(),
                }
            except Exception as ex:  # noqa: BLE001
                res = {"ok": False, "kind": "SERVER-ERROR", "message": "读取更新状态失败：%s" % ex}
            self._send_json(200, res)
            return
        self._send_json(404, {"ok": False, "kind": "NOT-FOUND", "message": "not found"})

    def _handle_post(self):
        path = urlparse(self.path).path
        if not self._origin_allowed():
            self._send_json(403, {"ok": False, "kind": "FORBIDDEN", "message": "仅允许本机页面访问桥接服务"})
            return
        try:
            if path == "/api/connections/save":
                body = self._read_json_body()
                res = engine.save_profile(body)
            elif path == "/api/connections/delete":
                body = self._read_json_body()
                res = engine.delete_profile(body.get("id"))
            elif path == "/api/connect":
                body = self._read_json_body()
                res = engine.connect_profile(body.get("id"), body.get("password"))
            elif path == "/api/query":
                body = self._read_json_body()
                res = engine.handle_query(body)
            elif path == "/api/query/cancel":
                body = self._read_json_body()
                res = engine.cancel_request(body.get("request_id"))
            elif path == "/api/update/download":
                body = self._read_json_body()
                res = app_update.start_download(body.get("version"))
            elif path == "/api/update/install":
                body = self._read_json_body()
                res = app_update.start_install(body.get("version"))
            elif path == "/api/update/open-release":
                body = self._read_json_body()
                res = app_update.open_release_page(body.get("version"))
            else:
                self._send_json(404, {"ok": False, "kind": "NOT-FOUND", "message": "not found"})
                return
        except app_update.UpdateError as ex:
            self._send_json(400, {"ok": False, "kind": ex.kind, "message": ex.message})
            return
        except engine.EngineError as ex:
            self._send_json(400, {"ok": False, "kind": ex.kind, "message": ex.message})
            return
        except Exception as ex:  # noqa: BLE001
            res = {"ok": False, "kind": "SERVER-ERROR", "message": "桥接服务内部错误：%s" % ex}
        self._send_json(200, res)

    def do_POST(self):
        self._handle_post()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self._cors_headers()
        self.end_headers()


def main():
    ap = argparse.ArgumentParser(description="BsonLens local bridge server v3 (pymongo direct)")
    ap.add_argument("--port", type=int, default=int(os.environ.get("MQS_PORT", "8765")))
    ap.add_argument("--open", action="store_true", help="start and open the browser")
    args = ap.parse_args()

    httpd = None
    port = None
    for p in range(args.port, args.port + 6):
        try:
            httpd = ThreadingHTTPServer(("127.0.0.1", p), Handler)
            port = p
            break
        except OSError:
            continue
    if httpd is None:
        print("[ERROR] no free port in %d..%d" % (args.port, args.port + 5))
        sys.exit(1)

    url = "http://127.0.0.1:%d/" % port
    print("BsonLens v3 : " + url)
    print("root            : " + HERE)
    print("profiles        : " + engine.PROFILES_FILE)
    print("password crypto : " + engine.crypto_method())
    print("Press Ctrl+C to stop.")
    if args.open:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()