#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
BsonLens 桌面入口 (pywebview + WebView2)

复用现有本地 HTTP 桥接与前端资源, 仅增加一个原生桌面窗口:
  1. 后台启动 mongo_query_server.Handler (127.0.0.1, 固定端口以保持 localStorage 同源)
  2. 使用系统 WebView2 创建窗口并加载本地页面
  3. 连接配置与 WebView2 数据写入 %LOCALAPPDATA%\\BsonLens
"""
import argparse
import ctypes
import json
import logging
import os
import shutil
import sys
import threading
import urllib.request
from logging.handlers import RotatingFileHandler
from urllib.parse import parse_qsl, urlencode, urlparse, urlsplit, urlunsplit

from app_version import APP_VERSION

APP_NAME = "BsonLens"
LEGACY_APP_NAME = "MongoStudio"
DEFAULT_PORT = 18765
PORT_SPAN = 6
HERE = os.path.dirname(os.path.abspath(__file__))


def _migrate_legacy_profiles(base, path):
    """从旧版本数据目录迁移非空连接配置, 避免升级后丢失连接。"""
    legacy = os.path.join(base, LEGACY_APP_NAME, "connections.json")
    if not os.path.isfile(legacy):
        return
    try:
        with open(legacy, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        profiles = data.get("profiles") if isinstance(data, dict) else data
        if isinstance(profiles, list) and profiles:
            os.makedirs(path, exist_ok=True)
            shutil.copy2(legacy, os.path.join(path, "connections.json"))
    except (OSError, ValueError, TypeError):
        pass


def _data_dir():
    base = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), "AppData", "Local")
    path = os.path.join(base, APP_NAME)
    if not os.path.exists(path):
        _migrate_legacy_profiles(base, path)
    os.makedirs(path, exist_ok=True)
    return path


def _setup_logging(data_dir):
    log_path = os.path.join(data_dir, "bsonlens.log")
    handler = RotatingFileHandler(log_path, maxBytes=1024 * 1024, backupCount=2, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    return log_path


def _message_box(text, title="BsonLens"):
    try:
        ctypes.windll.user32.MessageBoxW(0, str(text), str(title), 0x10)
    except Exception:
        pass


def _enable_dpi_awareness():
    """避免 Windows 缩放时 WebView2 按逻辑像素放大而退化为单列布局。"""
    try:
        ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        return
    except Exception:
        pass
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
        return
    except Exception:
        pass
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


# 标题栏配色随应用内主题切换(与 assets/css/theme.css 的 --bg / --text / --border 对齐)
TITLEBAR_THEMES = {
    "dark": {"dark": True, "caption": "#0b1016", "text": "#e2eaf3", "border": "#223247"},
    "light": {"dark": False, "caption": "#f4f6fa", "text": "#1c2733", "border": "#d6dfeb"},
    "midnight": {"dark": True, "caption": "#05070a", "text": "#e6edf5", "border": "#1c2532"},
    "sepia": {"dark": False, "caption": "#f3ead8", "text": "#3b3223", "border": "#dbcbaa"},
}
DEFAULT_TITLEBAR_THEME = "dark"


def _colorref(hex_color):
    """#rrggbb -> Win32 COLORREF (0x00BBGGRR)。"""
    h = str(hex_color or "").lstrip("#")
    if len(h) != 6:
        return 0
    try:
        r = int(h[0:2], 16)
        g = int(h[2:4], 16)
        b = int(h[4:6], 16)
    except ValueError:
        return 0
    return r | (g << 8) | (b << 16)


def _dwm_set(hwnd, attr, value):
    try:
        val = ctypes.c_uint32(int(value) & 0xFFFFFFFF)
        res = ctypes.windll.dwmapi.DwmSetWindowAttribute(
            ctypes.c_void_p(int(hwnd)), ctypes.c_uint(int(attr)), ctypes.byref(val), ctypes.sizeof(val)
        )
        return res == 0
    except Exception:
        return False


def _refresh_native_frame(hwnd):
    """通知 DWM/窗口管理器重绘非客户区(标题栏), 主题切换立即生效。"""
    try:
        SWP_NOSIZE = 0x0001
        SWP_NOMOVE = 0x0002
        SWP_NOZORDER = 0x0004
        SWP_NOACTIVATE = 0x0010
        SWP_FRAMECHANGED = 0x0020
        ctypes.windll.user32.SetWindowPos(
            ctypes.c_void_p(int(hwnd)), None, 0, 0, 0, 0,
            SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        )
    except Exception:
        pass


def _apply_titlebar_theme(hwnd, theme):
    """按应用内主题着色原生标题栏: 深/浅控件样式 + 标题底色/文字色/边框色。"""
    if not hwnd:
        return False
    spec = TITLEBAR_THEMES.get(theme) or TITLEBAR_THEMES[DEFAULT_TITLEBAR_THEME]
    dark = 1 if spec["dark"] else 0
    ok = _dwm_set(hwnd, 20, dark)  # DWMWA_USE_IMMERSIVE_DARK_MODE
    _dwm_set(hwnd, 19, dark)       # Win10 1809/1903 早期属性号
    _dwm_set(hwnd, 33, 2)          # DWMWA_WINDOW_CORNER_PREFERENCE: 圆角
    _dwm_set(hwnd, 38, 1)          # DWMWA_SYSTEMBACKDROP_TYPE: 关闭 Mica, 使用纯色标题栏
    _dwm_set(hwnd, 35, _colorref(spec["caption"]))  # DWMWA_CAPTION_COLOR
    _dwm_set(hwnd, 36, _colorref(spec["text"]))     # DWMWA_TEXT_COLOR
    _dwm_set(hwnd, 34, _colorref(spec["border"]))   # DWMWA_BORDER_COLOR
    _refresh_native_frame(hwnd)
    return ok


def _window_geometry(css_width, css_height):
    """按逻辑(CSS)像素计算初始窗口大小, 并限制在当前屏幕范围内。"""
    scale = 1.0
    sw_css = sh_css = 0
    try:
        user32 = ctypes.windll.user32
        scale = max(1.0, float(user32.GetDpiForSystem()) / 96.0)
        sw_css = int(user32.GetSystemMetrics(0) / scale)
        sh_css = int(user32.GetSystemMetrics(1) / scale)
    except Exception:
        pass
    width = int(css_width)
    height = int(css_height)
    if sw_css > 0 and sh_css > 0:
        width = min(width, max(960, sw_css - 40))
        height = min(height, max(640, sh_css - 80))
    return width, height, scale


def _prepare_profiles_file(data_dir):
    """连接配置放到用户目录; 首次运行自动导入旧版项目目录的 connections.json。"""
    configured = os.environ.get("MQS_PROFILES_FILE")
    if configured:
        parent = os.path.dirname(os.path.abspath(configured))
        os.makedirs(parent, exist_ok=True)
        return configured, False

    target = os.path.join(data_dir, "connections.json")
    imported = False
    if not os.path.exists(target):
        candidates = []
        if getattr(sys, "frozen", False):
            candidates.append(os.path.join(os.path.dirname(sys.executable), "connections.json"))
            meipass = getattr(sys, "_MEIPASS", None)
            if meipass:
                candidates.append(os.path.join(meipass, "connections.json"))
        else:
            candidates.append(os.path.join(HERE, "connections.json"))
        for src in candidates:
            if os.path.isfile(src) and os.path.abspath(src) != os.path.abspath(target):
                shutil.copy2(src, target)
                imported = True
                break
    os.environ["MQS_PROFILES_FILE"] = target
    return target, imported


def _probe_existing(port, profiles_file):
    url = "http://127.0.0.1:%d/api/health" % port
    try:
        with urllib.request.urlopen(url, timeout=0.6) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        same_file = os.path.normcase(os.path.abspath(str(data.get("profiles_file") or ""))) == os.path.normcase(os.path.abspath(profiles_file))
        same_version = str(data.get("app_version") or "") == APP_VERSION
        if data.get("ok") and data.get("mode") == "pymongo-direct" and same_file and same_version:
            return True
    except Exception:
        pass
    return False


def _start_server(port_start):
    from mongo_query_server import Handler
    from http.server import ThreadingHTTPServer

    class DesktopHTTPServer(ThreadingHTTPServer):
        daemon_threads = True
        allow_reuse_address = False
        allow_reuse_port = False

    last_error = None
    for port in range(port_start, port_start + PORT_SPAN):
        try:
            httpd = DesktopHTTPServer(("127.0.0.1", port), Handler)
            return httpd, port
        except OSError as ex:
            last_error = ex
    raise RuntimeError("端口 %d..%d 均不可用: %s" % (port_start, port_start + PORT_SPAN - 1, last_error))


def _validate_url(url):
    parsed = urlparse(url)
    return parsed.scheme in ("http", "https") and parsed.hostname in ("127.0.0.1", "localhost", "::1")


def _desktop_url(url):
    """给桌面入口加载的地址追加 desktop=1 标识, 供前端隐藏本地服务配置区。"""
    parts = urlsplit(url)
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "desktop"]
    query.append(("desktop", "1"))
    return urlunsplit((parts.scheme, parts.netloc, parts.path or "/", urlencode(query), parts.fragment))


class DesktopApi:
    """暴露给前端的最小桌面能力：应用内更新启动后安全关闭当前窗口、同步原生标题栏主题。"""

    def __init__(self):
        self._window = None
        self._closing = False
        self._hwnd = 0
        self._titlebar_theme = DEFAULT_TITLEBAR_THEME

    def attach(self, window):
        self._window = window

    def _resolve_hwnd(self):
        if self._hwnd:
            return self._hwnd
        window = self._window
        if window is None:
            return 0
        try:
            native = window.native
            if native is not None:
                self._hwnd = int(native.Handle.ToInt32())
        except Exception:
            self._hwnd = 0
        return self._hwnd

    def apply_theme(self, theme=None):
        if theme is not None:
            self._titlebar_theme = theme
        hwnd = self._resolve_hwnd()
        if not hwnd:
            return False
        return _apply_titlebar_theme(hwnd, self._titlebar_theme)

    def set_window_theme(self, theme):
        """前端调用: 将原生标题栏着色为当前页面主题(dark/light/midnight/sepia)。"""
        name = str(theme or "").strip().lower()
        if name not in TITLEBAR_THEMES:
            name = DEFAULT_TITLEBAR_THEME
        return self.apply_theme(name)

    def close_for_update(self):
        if self._closing:
            return True
        self._closing = True
        window = self._window
        if window is None:
            return False

        def _close():
            try:
                window.destroy()
            except Exception:
                logging.getLogger("bsonlens_desktop").exception("failed to close window for update")

        threading.Timer(0.35, _close).start()
        return True


def main(argv=None):
    ap = argparse.ArgumentParser(description="BsonLens desktop client")
    ap.add_argument("--port", type=int, default=int(os.environ.get("MQS_DESKTOP_PORT", str(DEFAULT_PORT))))
    ap.add_argument("--url", default="", help="直接加载已运行的本机 BsonLens 地址")
    ap.add_argument("--debug", action="store_true", help="启用 WebView2 调试模式")
    args = ap.parse_args(argv)

    _enable_dpi_awareness()
    data_dir = _data_dir()
    log_path = _setup_logging(data_dir)
    log = logging.getLogger("bsonlens_desktop")
    log.info("starting: version=%s frozen=%s python=%s data_dir=%s", APP_VERSION, getattr(sys, "frozen", False), sys.executable, data_dir)

    httpd = None
    spawned = False
    try:
        profiles_file, imported = _prepare_profiles_file(data_dir)
        log.info("profiles: %s (imported=%s)", profiles_file, imported)
        if args.url:
            url = args.url
            if not _validate_url(url):
                raise ValueError("仅允许加载本机地址")
            url = _desktop_url(url)
        elif _probe_existing(args.port, profiles_file):
            url = _desktop_url("http://127.0.0.1:%d/" % args.port)
            log.info("reusing running BsonLens desktop instance: %s", url)
        else:
            httpd, port = _start_server(args.port)
            spawned = True
            url = _desktop_url("http://127.0.0.1:%d/" % port)
            thread = threading.Thread(target=httpd.serve_forever, name="mongo-studio-http", daemon=True)
            thread.start()
            log.info("local bridge started: %s", url)

        # 确保 mongo_engine 已按当前环境变量加载, 便于日志记录实际配置路径
        import mongo_engine as engine
        log.info("engine profiles_file=%s crypto=%s", engine.PROFILES_FILE, engine.crypto_method())

        import webview
        webview_dir = os.path.join(data_dir, "WebView2")
        os.makedirs(webview_dir, exist_ok=True)
        win_w, win_h, dpi_scale = _window_geometry(1440, 900)
        log.info("window geometry: %dx%d (dpi_scale=%.2f)", win_w, win_h, dpi_scale)
        desktop_api = DesktopApi()
        window = webview.create_window(
            "BsonLens %s" % APP_VERSION,
            url,
            width=win_w,
            height=win_h,
            min_size=(1000, 650),
            resizable=True,
            text_select=True,
            zoomable=False,
            background_color="#0f172a",
            js_api=desktop_api,
        )
        desktop_api.attach(window)

        def _on_window_started():
            # 窗口显示后拿到原生句柄, 应用初始标题栏主题并接管 pywebview 的系统主题监听
            try:
                window.events.shown.wait(15)
            except Exception:
                pass
            try:
                native = window.native
                if native is not None and hasattr(native, "update_title_bar_theme"):
                    # 系统深浅色变化时仍按应用内主题着色, 避免被 pywebview 覆写回系统色
                    native.update_title_bar_theme = lambda: desktop_api.apply_theme()
            except Exception:
                log.exception("failed to hook native title bar theme")
            try:
                desktop_api.apply_theme()
            except Exception:
                log.exception("failed to apply initial title bar theme")

        def _reapply_titlebar(*_args):
            try:
                if desktop_api._hwnd:
                    desktop_api.apply_theme()
            except Exception:
                pass

        try:
            window.events.restored += _reapply_titlebar
            window.events.maximized += _reapply_titlebar
        except Exception:
            pass

        icon_path = os.path.join(HERE, "assets", "app.ico")
        webview.start(
            func=_on_window_started,
            gui="edgechromium",
            debug=args.debug,
            private_mode=False,
            storage_path=webview_dir,
            icon=icon_path if os.path.isfile(icon_path) else None,
        )
        log.info("window closed")
    except Exception as ex:  # noqa: BLE001
        log.exception("desktop startup failed: %s", ex)
        _message_box("BsonLens 启动失败：%s\n\n日志：%s\n如提示 WebView2 相关错误，请安装 Microsoft Edge WebView2 Runtime。" % (ex, log_path))
        return 1
    finally:
        if spawned and httpd is not None:
            try:
                httpd.shutdown()
                httpd.server_close()
            except Exception:
                log.exception("failed to stop local bridge")
    return 0


if __name__ == "__main__":
    sys.exit(main())