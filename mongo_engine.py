#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
BsonLens 后端引擎:
  - 多连接配置持久化 (connections.json), 密码使用 Windows DPAPI 本机用户加密
  - pymongo 直连 MongoDB, 支持认证/TLS/副本集等 URI 参数
  - 登录后自动采样集合文档, 生成动态字段字典 (非写死)
  - 查询 (find/count/distinct/top/pipeline) 与读写操作 (insert/replace/update/delete/get_doc)
"""
import base64
import copy
import ctypes
import hashlib
import json
import os
import re
import threading
import time
import uuid
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote

try:
    from pymongo import MongoClient
    from pymongo.errors import (
        AutoReconnect, CollectionInvalid, ConfigurationError,
        ConnectionFailure, DocumentTooLarge, DuplicateKeyError, ExecutionTimeout,
        InvalidName, OperationFailure, PyMongoError, ServerSelectionTimeoutError,
        WriteError,
    )
    from bson import Binary, Decimal128, ObjectId, Regex
    from bson import json_util
    from bson.json_util import RELAXED_JSON_OPTIONS
except ImportError as ex:  # pragma: no cover
    raise ImportError("缺少 pymongo, 请先安装: python -m pip install pymongo") from ex

HERE = os.path.dirname(os.path.abspath(__file__))
PROFILES_FILE = os.environ.get("MQS_PROFILES_FILE") or os.path.join(HERE, "connections.json")
BJ_OFFSET = timedelta(hours=8)
MAX_LIMIT = 1000
MAX_SAMPLE = 1000
DEFAULT_SAMPLE = 200
MAX_QUERY_MS = 30000
MAX_PIPELINE_MS = 60000
MAX_TIMEOUT_MS = 86400 * 1000
MAX_DISTINCT = 5000

_LOCK = threading.RLock()
_CLIENTS = {}       # profile_id -> {"fp": str, "client": MongoClient}
_EPHEMERAL = {}     # profile_id -> plain password (未勾选记住密码时仅保存在进程内存)
_ACTIVE_REQUESTS = {}  # request_id -> {"client", "comment", "conn", "op", "started"}
READ_OPS = ("find", "count", "distinct", "top", "pipeline", "explain")


class EngineError(Exception):
    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind
        self.message = message


class BadRequest(EngineError):
    def __init__(self, message):
        super().__init__("BAD-REQUEST", message)


# ---------------- Windows DPAPI 加密 ----------------
class _DATA_BLOB(ctypes.Structure):
    _fields_ = [("cbData", ctypes.c_ulong), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _win_libs():
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    crypt32.CryptProtectData.argtypes = [
        ctypes.POINTER(_DATA_BLOB), ctypes.c_wchar_p, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(_DATA_BLOB),
    ]
    crypt32.CryptProtectData.restype = ctypes.c_int
    crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(_DATA_BLOB), ctypes.c_void_p, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(_DATA_BLOB),
    ]
    crypt32.CryptUnprotectData.restype = ctypes.c_int
    return crypt32, kernel32


def _make_blob(raw):
    buf = ctypes.create_string_buffer(raw, len(raw))
    return _DATA_BLOB(len(raw), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), buf


def encrypt_secret(text):
    if not text:
        return ""
    if os.name != "nt":
        raise RuntimeError("DPAPI 仅支持 Windows")
    crypt32, kernel32 = _win_libs()
    in_blob, _buf = _make_blob(text.encode("utf-8"))
    out_blob = _DATA_BLOB()
    ok = crypt32.CryptProtectData(
        ctypes.byref(in_blob), "MongoStudio", None, None, None, 0, ctypes.byref(out_blob)
    )
    if not ok:
        raise OSError(ctypes.get_last_error(), "CryptProtectData 失败")
    try:
        raw = ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        kernel32.LocalFree(ctypes.cast(out_blob.pbData, ctypes.c_void_p))
    return "dpapi:" + base64.b64encode(raw).decode("ascii")


def decrypt_secret(token):
    if not token:
        return ""
    if token.startswith("dpapi:"):
        if os.name != "nt":
            raise RuntimeError("DPAPI 仅支持 Windows")
        crypt32, kernel32 = _win_libs()
        raw = base64.b64decode(token[len("dpapi:"):])
        in_blob, _buf = _make_blob(raw)
        out_blob = _DATA_BLOB()
        ok = crypt32.CryptUnprotectData(
            ctypes.byref(in_blob), None, None, None, None, 0, ctypes.byref(out_blob)
        )
        if not ok:
            raise OSError(ctypes.get_last_error(), "CryptUnprotectData 失败")
        try:
            plain = ctypes.string_at(out_blob.pbData, out_blob.cbData)
        finally:
            kernel32.LocalFree(ctypes.cast(out_blob.pbData, ctypes.c_void_p))
        return plain.decode("utf-8")
    # 兼容极早期未加密标记（不应该出现在新配置）
    if token.startswith("b64:"):
        return base64.b64decode(token[4:]).decode("utf-8")
    return ""


def crypto_method():
    return "Windows DPAPI" if os.name == "nt" else "unavailable"


# ---------------- 连接配置持久化 ----------------
def _now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _default_profiles():
    return []


def _load_store():
    if not os.path.isfile(PROFILES_FILE):
        data = {"version": 1, "profiles": _default_profiles()}
        _write_store(data)
        return data
    try:
        with open(PROFILES_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (IOError, ValueError):
        return {"version": 1, "profiles": []}
    if not isinstance(data, dict) or not isinstance(data.get("profiles"), list):
        return {"version": 1, "profiles": []}
    return data


def _write_store(data):
    tmp = PROFILES_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, PROFILES_FILE)


def _find_profile(store, profile_id):
    for p in store.get("profiles", []):
        if p.get("id") == profile_id:
            return p
    return None


def _sanitize_profile(p):
    return {
        "id": p.get("id"),
        "name": p.get("name") or "未命名连接",
        "uri": p.get("uri") or "",
        "username": p.get("username") or "",
        "auth_source": p.get("auth_source") or "",
        "database": p.get("database") or "",
        "collection": p.get("collection") or "",
        "tls": bool(p.get("tls")),
        "direct": bool(p.get("direct", True)),
        "remember_password": bool(p.get("remember_password", True)),
        "has_password": bool(p.get("password_enc")),
        "has_session_password": bool(_EPHEMERAL.get(p.get("id"))),
        "created_at": p.get("created_at") or "",
        "updated_at": p.get("updated_at") or "",
    }


def list_profiles():
    with _LOCK:
        store = _load_store()
        return {"ok": True, "data": {"connections": [_sanitize_profile(p) for p in store["profiles"]],
                                     "profiles_file": PROFILES_FILE,
                                     "crypto": crypto_method()}}


def _split_uri_credentials(uri):
    """把 mongodb://user:pass@host 里的账号密码拆出来, 避免明文密码留在 uri 字段。"""
    m = re.match(r"^(mongodb(?:\+srv)?://)([^/?#]+)@(.+)$", uri)
    if not m:
        return uri, "", ""
    scheme, userinfo, rest = m.group(1), m.group(2), m.group(3)
    user, pwd = "", ""
    if ":" in userinfo:
        u, p = userinfo.split(":", 1)
        user, pwd = unquote(u), unquote(p)
    else:
        user = unquote(userinfo)
    return scheme + rest, user, pwd


def _close_client(profile_id):
    with _LOCK:
        entry = _CLIENTS.pop(profile_id, None)
        if entry:
            try:
                entry["client"].close()
            except Exception:
                pass


def _resolve_password(profile, provided=None):
    pid = profile.get("id")
    if provided is not None and str(provided) != "":
        return str(provided)
    enc = profile.get("password_enc") or ""
    if enc:
        try:
            return decrypt_secret(enc)
        except Exception as ex:
            raise EngineError("AUTH-FAILED", "已保存的密码无法解密（可能更换了 Windows 用户），请重新输入密码。%s" % ex)
    if pid in _EPHEMERAL:
        return _EPHEMERAL[pid]
    return None


def _build_client(profile, password):
    uri = (profile.get("uri") or "").strip() or "mongodb://127.0.0.1:27017"
    if not uri.startswith(("mongodb://", "mongodb+srv://")):
        uri = "mongodb://" + uri
    kwargs = {
        "serverSelectionTimeoutMS": 6000,
        "connectTimeoutMS": 6000,
        # 查询超时由每次请求的 maxTimeMS 控制（0 表示无限制），不设置固定 socketTimeoutMS，
        # 避免客户端 60 秒 socket 超时截断长查询或无限制查询。
        "retryWrites": False,
        "appname": "BsonLens",
    }
    username = (profile.get("username") or "").strip()
    if username:
        kwargs["username"] = username
        kwargs["password"] = password or ""
        if profile.get("auth_source"):
            kwargs["authSource"] = profile["auth_source"]
    if profile.get("tls"):
        kwargs["tls"] = True
    if profile.get("direct") and not uri.startswith("mongodb+srv://"):
        kwargs["directConnection"] = True
    return MongoClient(uri, **kwargs)


def _fp(profile, password):
    raw = "|".join([
        profile.get("uri") or "", profile.get("username") or "", profile.get("auth_source") or "",
        str(bool(profile.get("tls"))), str(bool(profile.get("direct"))),
        hashlib.sha256((password or "").encode("utf-8")).hexdigest(),
        profile.get("updated_at") or "",
    ])
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _timeout_seconds_text(timeout_ms):
    if timeout_ms % 1000 == 0:
        return str(timeout_ms // 1000)
    return ("%.3f" % (timeout_ms / 1000.0)).rstrip("0").rstrip(".")


def _resolve_timeout_ms(payload, default_ms, label):
    """解析请求中的 timeout_ms: 缺省用默认值, 0 表示无限制, 正数上限 MAX_TIMEOUT_MS。"""
    raw = payload.get("timeout_ms")
    if raw is None:
        return int(default_ms)
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise BadRequest("%s超时时间格式无效" % label)
    if isinstance(raw, float):
        if not raw.is_integer():
            raise BadRequest("%s超时时间必须是整数毫秒" % label)
        raw = int(raw)
    raw = int(raw)
    if raw < 0 or raw > MAX_TIMEOUT_MS:
        raise BadRequest("%s超时时间必须在 0（无限制）到 %d 秒之间" % (
            label, MAX_TIMEOUT_MS // 1000))
    return raw


def _classify_error(ex, timeout_ms=None):
    if isinstance(ex, (ServerSelectionTimeoutError, ConnectionFailure, AutoReconnect)):
        return "CONNECTION-FAILED", "无法连接 MongoDB：%s" % str(ex)[:500]
    msg_low = str(ex).lower()
    if getattr(ex, "code", None) == 18 or "authentication failed" in msg_low or "auth failed" in msg_low:
        return "AUTH-FAILED", "MongoDB 认证失败，请检查用户名、密码与 authSource：%s" % str(ex)[:400]
    if isinstance(ex, ExecutionTimeout) or getattr(ex, "code", None) == 50 or "time limit" in str(ex).lower():
        if timeout_ms is not None and timeout_ms <= 0:
            return "TIMEOUT", "操作超时（当前超时设置为无限制，服务端返回超时），请缩小查询范围或检查聚合阶段中的 maxTimeMS：%s" % str(ex)[:300]
        if timeout_ms is not None:
            return "TIMEOUT", "操作超时（超过 %s 秒限制），请缩小查询范围或增加索引/过滤条件：%s" % (
                _timeout_seconds_text(timeout_ms), str(ex)[:300])
        return "TIMEOUT", "操作超时（服务端返回超时），请缩小查询范围或增加索引/过滤条件：%s" % str(ex)[:300]
    if isinstance(ex, (DuplicateKeyError, WriteError, DocumentTooLarge, CollectionInvalid, InvalidName)):
        return "WRITE-ERROR", "写操作失败：%s" % str(ex)[:500]
    if isinstance(ex, ConfigurationError):
        return "BAD-REQUEST", "连接参数有误：%s" % str(ex)[:500]
    if isinstance(ex, OperationFailure):
        return "MONGO-ERROR", "MongoDB 返回错误：%s" % str(ex)[:500]
    if isinstance(ex, PyMongoError):
        return "MONGO-ERROR", "MongoDB 操作失败：%s" % str(ex)[:500]
    return "SERVER-ERROR", str(ex)[:500]


def _err(ex, op=None, elapsed_ms=0, timeout_ms=None):
    kind, msg = _classify_error(ex, timeout_ms)
    out = {"ok": False, "kind": kind, "message": msg, "elapsed_ms": elapsed_ms}
    if op:
        out["op"] = op
    return out


def _ensure_client(profile_id, password=None):
    """获取/建立已 ping 的缓存客户端; 返回 (client, err_dict)。"""
    with _LOCK:
        store = _load_store()
        profile = _find_profile(store, profile_id)
        if not profile:
            return None, {"ok": False, "kind": "PROFILE-NOT-FOUND", "message": "未找到连接配置：%s" % profile_id}
        try:
            pwd = _resolve_password(profile, password)
        except EngineError as ex:
            return None, {"ok": False, "kind": ex.kind, "message": ex.message}
        fp = _fp(profile, pwd)
        cached = _CLIENTS.get(profile_id)
        if cached and cached.get("fp") == fp:
            try:
                cached["client"].admin.command("ping")
                return cached["client"], None
            except Exception:
                _CLIENTS.pop(profile_id, None)
                try:
                    cached["client"].close()
                except Exception:
                    pass
        client = None
        try:
            client = _build_client(profile, pwd)
            client.admin.command("ping")
            _CLIENTS[profile_id] = {"fp": fp, "client": client}
            if password is not None and str(password) != "" and not profile.get("password_enc"):
                _EPHEMERAL[profile_id] = str(password)
            return client, None
        except Exception as ex:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass
            err = _err(ex)
            if err["kind"] == "AUTH-FAILED":
                err["kind"] = "AUTH-FAILED"
                err["message"] = "MongoDB 登录失败：请检查用户名/密码/authSource（或点击连接配置输入密码）。\n" + err["message"]
            elif err["kind"] == "CONNECTION-FAILED":
                err["message"] = "MongoDB 连接失败：请检查地址、端口、网络/VPN 或 TLS 配置。\n" + err["message"]
            return None, err


def _save_profile_unlocked(payload):
    if not isinstance(payload, dict):
        raise BadRequest("请求体必须是 JSON 对象")
    name = str(payload.get("name") or "").strip()
    if not name:
        raise BadRequest("连接名称不能为空")
    uri_in = str(payload.get("uri") or "").strip()
    if not uri_in:
        raise BadRequest("MongoDB 地址不能为空（例如 127.0.0.1:27017 或 mongodb://host:27017）")
    uri, emb_user, emb_pwd = _split_uri_credentials(uri_in)
    if not uri.startswith(("mongodb://", "mongodb+srv://")):
        uri = "mongodb://" + uri
    username = str(payload.get("username") or "").strip() or emb_user
    password_raw = payload.get("password")
    password = None if password_raw is None else str(password_raw)
    if (password is None or password == "") and emb_pwd:
        password = emb_pwd
    remember = bool(payload.get("remember_password", True))
    store = _load_store()
    existing = _find_profile(store, str(payload.get("id") or "")) if payload.get("id") else None
    profile_id = existing["id"] if existing else ("conn-" + uuid.uuid4().hex[:10])
    password_enc = existing.get("password_enc", "") if existing else ""
    if password is not None and password != "":
        if remember:
            try:
                password_enc = encrypt_secret(password)
            except Exception as ex:
                raise EngineError("ENV", "密码加密失败：%s" % ex)
            _EPHEMERAL.pop(profile_id, None)
        else:
            password_enc = ""
            _EPHEMERAL[profile_id] = password
    elif not remember:
        password_enc = ""
        _EPHEMERAL.pop(profile_id, None)
    now = _now_str()
    profile = {
        "id": profile_id,
        "name": name[:80],
        "uri": uri,
        "username": username,
        "password_enc": password_enc,
        "auth_source": str(payload.get("auth_source") or "").strip(),
        "database": str(payload.get("database") or "").strip(),
        "collection": str(payload.get("collection") or "").strip(),
        "tls": bool(payload.get("tls")),
        "direct": bool(payload.get("direct", True)),
        "remember_password": remember,
        "created_at": existing.get("created_at") if existing else now,
        "updated_at": now,
    }
    if existing:
        existing.clear()
        existing.update(profile)
    else:
        store["profiles"].append(profile)
    _write_store(store)
    _close_client(profile_id)
    return {"ok": True, "data": {"connection": _sanitize_profile(profile)}}


def save_profile(payload):
    with _LOCK:
        try:
            return _save_profile_unlocked(payload)
        except EngineError as ex:
            return {"ok": False, "kind": ex.kind, "message": ex.message}


def delete_profile(profile_id):
    with _LOCK:
        store = _load_store()
        prof = _find_profile(store, str(profile_id or ""))
        if not prof:
            return {"ok": False, "kind": "PROFILE-NOT-FOUND", "message": "未找到连接配置"}
        store["profiles"] = [p for p in store["profiles"] if p.get("id") != prof["id"]]
        _write_store(store)
        _close_client(prof["id"])
        _EPHEMERAL.pop(prof["id"], None)
        return {"ok": True, "data": {"deleted": prof["id"]}}


# ---------------- 元数据 / 字段采样 ----------------
def _list_collections_info(client, profile):
    try:
        dbs = client.list_database_names()
    except Exception:
        dbs = []
    preferred = profile.get("database") or ""
    if preferred and preferred not in dbs:
        dbs.insert(0, preferred)
    # 系统库放后面
    sys_dbs = {"admin", "local", "config"}
    dbs = sorted(set(dbs), key=lambda n: (1 if n in sys_dbs else 0, 0 if n == preferred else 1, n.lower()))
    out = []
    for dbname in dbs:
        cols = []
        try:
            names = client[dbname].list_collection_names()
        except Exception:
            names = []
        if preferred == dbname and profile.get("collection") and profile["collection"] not in names:
            names = list(names) + [profile["collection"]]
        for cname in sorted(names):
            if not cname or cname.startswith("system."):
                continue
            info = {"name": cname, "estimated_docs": None, "indexes": []}
            try:
                col = client[dbname][cname]
                try:
                    info["estimated_docs"] = col.estimated_document_count(maxTimeMS=5000)
                except Exception:
                    info["estimated_docs"] = None
                try:
                    for ix_name, ix in col.index_information().items():
                        keys = [k for k, _ in ix.get("key", [])]
                        info["indexes"].append({"name": ix_name, "keys": keys, "unique": bool(ix.get("unique"))})
                except Exception:
                    pass
            except Exception:
                pass
            cols.append(info)
        out.append({"name": dbname, "collections": cols})
    return out


def connect_profile(profile_id, password=None):
    client, err = _ensure_client(str(profile_id or ""), password)
    if err:
        return err
    profile = _find_profile(_load_store(), str(profile_id))
    try:
        info = client.server_info()
        version = info.get("version")
    except Exception:
        version = None
    try:
        databases = _list_collections_info(client, profile)
    except Exception as ex:
        return _err(ex, "connect", 0)
    return {
        "ok": True,
        "op": "connect",
        "data": {
            "server": version or "?",
            "databases": databases,
            "crypto": crypto_method(),
        },
    }


def get_meta(profile_id):
    profile = _find_profile(_load_store(), str(profile_id or ""))
    if not profile:
        return {"ok": False, "kind": "PROFILE-NOT-FOUND", "message": "未找到连接配置"}
    client, err = _ensure_client(profile["id"])
    if err:
        return err
    try:
        version = client.server_info().get("version")
    except Exception:
        version = "?"
    try:
        databases = _list_collections_info(client, profile)
    except Exception as ex:
        return _err(ex, "meta", 0)
    return {"ok": True, "op": "meta", "data": {"server": version, "databases": databases}}


def _bson_type(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, int):
        return "int"
    if isinstance(v, float):
        return "double"
    if isinstance(v, Decimal128):
        return "decimal"
    if isinstance(v, str):
        return "string"
    if isinstance(v, datetime):
        return "date"
    if isinstance(v, ObjectId):
        return "objectId"
    if isinstance(v, dict):
        return "object"
    if isinstance(v, (list, tuple)):
        return "array"
    if isinstance(v, (bytes, bytearray, Binary)):
        return "binData"
    if isinstance(v, Regex):
        return "regex"
    return type(v).__name__


def _primary_type(types):
    non_null = [t for t in types if t not in ("null", "undefined")]
    if not non_null:
        return "null"
    if len(non_null) == 1:
        return non_null[0]
    # 保留最主要类型: date/string 等按出现; 混合显示 mixed
    return "mixed"


def _sample_docs(col, sample_size):
    cursor = col.find({}).sort([("_id", -1)]).limit(sample_size).max_time_ms(8000)
    try:
        return list(cursor)
    except PyMongoError:
        return list(col.find({}).limit(sample_size).max_time_ms(8000))


def get_schema(profile_id, database, collection, sample=200):
    database = str(database or "").strip()
    collection = str(collection or "").strip()
    if not database or not collection:
        return {"ok": False, "kind": "BAD-REQUEST", "message": "请选择数据库和集合"}
    if any(ch in database + collection for ch in ("\x00", "$")) or "/" in collection:
        return {"ok": False, "kind": "BAD-REQUEST", "message": "数据库或集合名称不合法"}
    try:
        sample_size = int(sample)
    except (TypeError, ValueError):
        sample_size = DEFAULT_SAMPLE
    sample_size = max(10, min(MAX_SAMPLE, sample_size))
    client, err = _ensure_client(str(profile_id or ""))
    if err:
        return err
    started = time.time()
    try:
        col = client[database][collection]
        indexes = []
        index_fields = []
        try:
            for ix_name, ix in col.index_information().items():
                keys = [k for k, _ in ix.get("key", [])]
                indexes.append({"name": ix_name, "keys": keys, "unique": bool(ix.get("unique"))})
                for k in keys:
                    if k not in index_fields:
                        index_fields.append(k)
        except Exception:
            pass
        docs = _sample_docs(col, sample_size)
        stats = OrderedDict()

        def add_value(path, val):
            st = stats.get(path)
            if st is None:
                st = {
                    "count": 0, "types": set(), "str_count": 0,
                    "str_total": 0, "str_max": 0,
                }
                stats[path] = st
            st["count"] += 1
            t = _bson_type(val)
            st["types"].add(t)
            if isinstance(val, str):
                n = len(val)
                st["str_count"] += 1
                st["str_total"] += n
                if n > st["str_max"]:
                    st["str_max"] = n

        def walk(prefix, val, depth):
            if prefix:
                add_value(prefix, val)
            if isinstance(val, dict) and depth < 2:
                for k, v in val.items():
                    p = ("%s.%s" % (prefix, k)) if prefix else str(k)
                    walk(p, v, depth + 1)

        for doc in docs:
            if isinstance(doc, dict):
                for k, v in doc.items():
                    walk(str(k), v, 1)

        names = [n for n in stats.keys() if n != "_id"]
        if "_id" in stats:
            names.append("_id")
        for k in index_fields:
            if k not in stats:
                st = stats.setdefault(k, {
                    "count": 0, "types": {"unknown"}, "str_count": 0,
                    "str_total": 0, "str_max": 0,
                })
                names.append(k)
        if "_id" not in names and "_id_" in [ix.get("name") for ix in indexes]:
            names.append("_id")
            stats["_id"] = {"count": 0, "types": {"objectId"}, "str_count": 0,
                            "str_total": 0, "str_max": 0}
        indexed_set = set(index_fields)
        fields = []
        date_fields = []
        large_fields = []
        for name in names[:400]:
            st = stats.get(name)
            if not st:
                continue
            types = sorted(st["types"])
            primary = _primary_type(types)
            is_top = "." not in name
            is_date = is_top and "date" in st["types"]
            is_large = False
            if is_top and st["str_count"] > 0:
                avg_len = st["str_total"] / st["str_count"]
                is_large = avg_len >= 200 or st["str_max"] >= 1000
            if is_date:
                date_fields.append(name)
            if is_large:
                large_fields.append(name)
            fields.append({
                "name": name,
                "type": primary,
                "types": types,
                "count": st["count"],
                "indexed": name in indexed_set,
                "is_date": is_date,
                "large": is_large,
            })
        suggested_time = date_fields[0] if date_fields else ""
        try:
            est = col.estimated_document_count(maxTimeMS=5000)
        except Exception:
            est = None
        elapsed_ms = int((time.time() - started) * 1000)
        return {
            "ok": True,
            "op": "schema",
            "elapsed_ms": elapsed_ms,
            "data": {
                "database": database,
                "collection": collection,
                "sampled": len(docs),
                "sample_requested": sample_size,
                "estimated_docs": est,
                "fields": fields,
                "date_fields": date_fields,
                "suggested_time_field": suggested_time,
                "large_fields": large_fields,
                "indexes": indexes,
            },
        }
    except Exception as ex:
        return _err(ex, "schema", int((time.time() - started) * 1000))


# ---------------- JSON 序列化 / 解析 ----------------
def _jsonable(v):
    if v is None or isinstance(v, (str, bool, int, float)):
        return v
    if isinstance(v, datetime):
        if v.tzinfo is not None:
            v = v.astimezone(timezone.utc).replace(tzinfo=None)
        if v.microsecond:
            return v.strftime("%Y-%m-%d %H:%M:%S.%f")
        return v.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(v, ObjectId):
        return str(v)
    if isinstance(v, Decimal128):
        return str(v.to_decimal())
    if isinstance(v, Binary):
        return base64.b64encode(bytes(v)).decode("ascii")
    if isinstance(v, (bytes, bytearray)):
        return base64.b64encode(bytes(v)).decode("ascii")
    if isinstance(v, Regex):
        return str(v.pattern)
    if isinstance(v, dict):
        return {str(k): _jsonable(val) for k, val in v.items()}
    if isinstance(v, (list, tuple)):
        return [_jsonable(x) for x in v]
    return str(v)


def _ext_id(v):
    return json_util.dumps(v, json_options=RELAXED_JSON_OPTIONS, ensure_ascii=False)


def _parse_ext_id(text):
    if text is None:
        raise BadRequest("缺少文档 _id")
    try:
        if isinstance(text, str):
            return json_util.loads(text)
        return json_util.loads(json.dumps(text, ensure_ascii=False))
    except Exception as ex:
        raise BadRequest("文档 _id 格式无效：%s" % ex)


def _parse_document(raw, allow_list=False):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError as ex:
            raise BadRequest("文档 JSON 解析失败：%s" % ex)
    def conv(obj):
        try:
            return json_util.loads(json.dumps(obj, ensure_ascii=False))
        except Exception as ex:
            raise BadRequest("Extended JSON 解析失败：%s" % ex)
    if isinstance(raw, list):
        if not allow_list:
            raise BadRequest("这里需要单个 JSON 对象")
        if not raw or any(not isinstance(x, dict) for x in raw):
            raise BadRequest("文档数组不能为空，且每个元素必须是 JSON 对象")
        return [conv(x) for x in raw]
    if not isinstance(raw, dict):
        raise BadRequest("文档必须是 JSON 对象")
    return conv(raw)


# ---------------- 时间窗与过滤条件 ----------------
def _parse_local(s):
    txt = str(s or "").strip().replace("T", " ")
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(txt, fmt)
        except ValueError:
            pass
    return None


def _fmt_local(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _resolve_window(payload):
    win = payload.get("window")
    if not win:
        return None
    if not isinstance(win, dict):
        raise BadRequest("window 必须是 JSON 对象")
    mode = str(win.get("mode") or "none").strip().lower()
    if mode in ("", "none", "off"):
        return None
    time_field = str(payload.get("time_field") or "").strip()
    if not time_field:
        raise BadRequest("启用时间窗时必须指定时间字段（time_field），或选择不使用时间窗")
    if "\x00" in time_field or time_field.startswith("$"):
        raise BadRequest("时间字段名称不合法")
    if mode == "relative":
        val = str(win.get("value") or "1h").strip()
        m = re.match(r"^(\d+)\s*([smhd])$", val)
        if not m:
            raise BadRequest("时间窗格式应为 30m / 1h / 24h / 7d 这类相对窗口")
        n = int(m.group(1))
        delta = timedelta(seconds=n * {"s": 1, "m": 60, "h": 3600, "d": 86400}[m.group(2)])
        if delta <= timedelta(0):
            raise BadRequest("时间窗必须大于 0")
        end_utc = datetime.now(timezone.utc).replace(tzinfo=None)
        start_utc = end_utc - delta
        return {
            "time_field": time_field,
            "start": start_utc,
            "end": end_utc,
            "since_local": _fmt_local(start_utc + BJ_OFFSET),
            "until_local": _fmt_local(end_utc + BJ_OFFSET),
        }
    if mode == "absolute":
        since_local = _parse_local(win.get("since"))
        until_local = _parse_local(win.get("until"))
        if since_local is None or until_local is None:
            raise BadRequest("自定义时间窗需要 YYYY-MM-DD HH:MM[:SS] 格式的开始与结束时间")
        if since_local >= until_local:
            raise BadRequest("开始时间必须早于结束时间")
        return {
            "time_field": time_field,
            "start": since_local - BJ_OFFSET,
            "end": until_local - BJ_OFFSET,
            "since_local": _fmt_local(since_local),
            "until_local": _fmt_local(until_local),
        }
    raise BadRequest("不支持的时间窗模式：%s" % mode)


def _validate_filter(flt):
    if flt is None:
        return {}
    if not isinstance(flt, dict):
        raise BadRequest("filter 必须是 JSON 对象")
    try:
        json.dumps(flt, ensure_ascii=False)
    except (TypeError, ValueError) as ex:
        raise BadRequest("filter 含无法序列化的值：%s" % ex)
    return flt


def _effective_filter(flt, window):
    flt = _validate_filter(flt)
    if not window:
        return copy.deepcopy(flt)
    cond = {window["time_field"]: {"$gte": window["start"], "$lt": window["end"]}}
    if not flt:
        return cond
    return {"$and": [flt, cond]}


def _window_text(window):
    if not window:
        return "未启用时间窗（全集合范围）"
    return "本地 %s ~ %s ｜ 时间字段 %s（按北京时间 UTC+8 换算 UTC 查询）" % (
        window["since_local"], window["until_local"], window["time_field"])


def _echo(window, eff_filter, stages=None, notes=None):
    echo = {
        "window": _window_text(window),
        "filter": _jsonable(eff_filter) if eff_filter else None,
        "notes": notes or [],
    }
    if stages is not None:
        echo["stages"] = _jsonable(stages)
    return echo


# ---------------- 查询与读写 ----------------
def _chunks_detail(window, rows=None, count=None, elapsed_ms=0):
    since = window["since_local"] if window else "全集合"
    until = window["until_local"] if window else "全集合"
    item = {"index": 1, "since": since, "until": until, "elapsed_ms": elapsed_ms}
    if rows is not None:
        item["rows"] = rows
    if count is not None:
        item["count"] = count
    return [item]


def _base_response(op, data, rows, elapsed_ms, echo, ids=None, **extra):
    out = {
        "ok": True,
        "op": op,
        "data": data,
        "rows": rows,
        "elapsed_ms": elapsed_ms,
        "split": False,
        "chunk_total": 1,
        "chunks": [],
        "echo": echo,
        "early_stop": False,
    }
    if ids is not None:
        out["ids"] = ids
    out.update(extra)
    return out


def _validate_collection_name(db, col):
    if not db or not col:
        raise BadRequest("请选择数据库和集合")
    if any(ch in db + col for ch in ("\x00", "$")) or "/" in col:
        raise BadRequest("数据库或集合名称不合法")


def _validate_field_name(name, label="字段"):
    name = str(name or "").strip()
    if not name or "\x00" in name or "$" in name:
        raise BadRequest("%s名称不合法：%r" % (label, name))
    return name


def _clean_request_id(value):
    raw = str(value or "").strip()
    if not raw:
        return ""
    cleaned = "".join(ch for ch in raw if ch.isalnum() or ch in "_.-")
    return cleaned[:80]


def cancel_request(request_id):
    """尽力取消正在 MongoDB 服务端执行的查询（依赖 currentOp/killOp 权限与 comment 标记）。"""
    rid = _clean_request_id(request_id)
    if not rid:
        return {"ok": False, "cancelled": False, "message": "缺少 request_id"}
    with _LOCK:
        info = _ACTIVE_REQUESTS.get(rid)
    if not info:
        return {"ok": True, "cancelled": False, "message": "请求已结束或尚未开始"}
    comment = info.get("comment")
    client = info.get("client")
    killed = []
    found = 0
    try:
        ops = client.admin.command("currentOp", active=True)
    except Exception as ex:  # noqa: BLE001
        return {"ok": True, "cancelled": False, "message": "无法读取 currentOp：%s" % ex}
    for item in (ops.get("inprog") or []):
        cmd = item.get("command") if isinstance(item, dict) else None
        raw_comment = cmd.get("comment") if isinstance(cmd, dict) else None
        if isinstance(raw_comment, bytes):
            raw_comment = raw_comment.decode("utf-8", "ignore")
        if raw_comment != comment:
            continue
        opid = item.get("opid")
        if opid is None:
            continue
        found += 1
        try:
            client.admin.command("killOp", op=opid)
            killed.append(opid)
        except Exception:  # noqa: BLE001
            pass
    if killed:
        return {
            "ok": True, "cancelled": True, "killed": killed,
            "message": "已向 MongoDB 发送终止请求（opid: %s）" % ", ".join(str(x) for x in killed),
        }
    if found:
        return {
            "ok": True, "cancelled": True, "killed": [],
            "message": "已匹配到活动操作，但无权终止（killOp 未成功）",
        }
    return {
        "ok": True, "cancelled": False, "killed": [],
        "message": "服务端未找到仍在运行的操作（可能已结束或尚未下发）",
    }


def _projection_from_omit(payload):
    omit_fields = payload.get("omit_fields") or []
    projection = None
    if isinstance(omit_fields, list) and omit_fields:
        projection = {}
        for f in omit_fields:
            fn = str(f or "").strip()
            if fn and "\x00" not in fn and "$" not in fn:
                projection[fn] = 0
        if not projection:
            projection = None
    return projection


def _explain_metrics(raw):
    execution = raw.get("executionStats") or {}
    planner = raw.get("queryPlanner") or {}
    stages = []
    index_names = []
    scans = [0]

    def visit(plan):
        if not isinstance(plan, dict):
            return
        stage = plan.get("stage")
        if stage:
            stages.append(str(stage))
            if stage == "COLLSCAN":
                scans[0] += 1
            elif stage == "IXSCAN":
                name = plan.get("indexName") or plan.get("keyPattern")
                if name is not None:
                    index_names.append(str(name))
            elif stage in ("IDHACK", "COUNT_SCAN", "DISTINCT_SCAN"):
                name = plan.get("indexName") or ("_id_" if stage == "IDHACK" else "index")
                index_names.append(str(name))
        child = plan.get("inputStage")
        if isinstance(child, dict):
            visit(child)
        children = plan.get("inputStages")
        if isinstance(children, list):
            for c in children:
                visit(c)
        shards = plan.get("shards")
        if isinstance(shards, list):
            for sh in shards:
                if isinstance(sh, dict):
                    visit(sh.get("winningPlan") or sh.get("plan") or {})

    visit(planner.get("winningPlan") or {})
    if not stages and isinstance(execution.get("executionStages"), dict):
        visit(execution.get("executionStages"))
    used_index = bool(index_names)
    return {
        "docsExamined": int(execution.get("totalDocsExamined") or 0),
        "keysExamined": int(execution.get("totalKeysExamined") or 0),
        "nReturned": int(execution.get("nReturned") or 0),
        "executionTimeMillis": int(execution.get("executionTimeMillis") or 0),
        "indexNames": index_names,
        "usedIndex": used_index,
        "isCollectionScan": scans[0] > 0,
        "stages": stages,
        "planSummary": " → ".join(stages),
    }


def handle_query(payload):
    started = time.time()
    if not isinstance(payload, dict):
        return {"ok": False, "kind": "BAD-REQUEST", "message": "请求体必须是 JSON 对象"}
    op = str(payload.get("op") or "").strip()
    supported = ("find", "count", "distinct", "top", "pipeline", "explain",
                 "insert", "replace", "update", "delete", "get_doc")
    if op not in supported:
        return {"ok": False, "kind": "BAD-REQUEST", "message": "不支持的 op: %r" % op}
    conn_id = str(payload.get("conn") or "").strip()
    if not conn_id:
        return {"ok": False, "kind": "BAD-REQUEST", "message": "缺少连接 ID（请先在左侧登录连接）"}
    database = str(payload.get("database") or "").strip()
    collection = str(payload.get("collection") or "").strip()
    try:
        _validate_collection_name(database, collection)
    except EngineError as ex:
        return {"ok": False, "kind": ex.kind, "message": ex.message}
    profile = _find_profile(_load_store(), conn_id)
    if not profile:
        return {"ok": False, "kind": "PROFILE-NOT-FOUND", "message": "未找到连接配置：%s" % conn_id}
    client, err = _ensure_client(conn_id)
    if err:
        return err
    col = client[database][collection]
    request_id = _clean_request_id(payload.get("request_id"))
    comment = ("mqs:" + request_id) if request_id else None
    registered = False
    if op in READ_OPS and request_id:
        with _LOCK:
            _ACTIVE_REQUESTS[request_id] = {
                "client": client,
                "comment": comment,
                "conn": conn_id,
                "op": op,
                "started": started,
            }
        registered = True
    timeout_ms = None
    try:
        if op in ("insert", "replace", "update", "delete", "get_doc"):
            write_mode = str(payload.get("write_mode") or "safe").strip().lower()
            if op in ("insert", "replace", "update", "delete") and write_mode == "readonly":
                return {
                    "ok": False,
                    "kind": "READONLY",
                    "message": "当前连接处于只读锁定模式，后端已拒绝写入操作；请先在顶栏切换写入安全模式。",
                }
            return _handle_write(op, col, payload, started)
        window = _resolve_window(payload)
        eff_filter = _effective_filter(payload.get("filter"), window)
        echo = _echo(window, eff_filter)
        if op in ("find", "count", "distinct", "top", "explain"):
            timeout_ms = _resolve_timeout_ms(payload, MAX_QUERY_MS, "普通查询")
        elif op == "pipeline":
            timeout_ms = _resolve_timeout_ms(payload, MAX_PIPELINE_MS, "聚合管道")

        if op == "explain":
            limit = payload.get("limit", 50)
            skip = payload.get("skip", 0)
            try:
                limit = int(limit)
                skip = int(skip)
            except (TypeError, ValueError):
                raise BadRequest("limit/skip 必须是整数")
            if limit < 1 or limit > MAX_LIMIT:
                raise BadRequest("limit 必须在 1~%d 之间" % MAX_LIMIT)
            if skip < 0:
                raise BadRequest("skip 必须是非负整数")
            sort_field = str(payload.get("sort") or "_id").strip() or "_id"
            sort_field = _validate_field_name(sort_field, "排序字段")
            asc = bool(payload.get("asc"))
            projection = _projection_from_omit(payload)
            cmd = {
                "find": collection,
                "filter": eff_filter,
                "sort": {sort_field: 1 if asc else -1},
            }
            if projection:
                cmd["projection"] = projection
            if skip:
                cmd["skip"] = skip
            if limit:
                cmd["limit"] = limit
            if comment:
                cmd["comment"] = comment
            if timeout_ms and timeout_ms > 0:
                cmd["maxTimeMS"] = timeout_ms
            t0 = time.time()
            raw = client[database].command({"explain": cmd, "verbosity": "executionStats"})
            elapsed = int((time.time() - t0) * 1000)
            metrics = _explain_metrics(raw)
            return _base_response(op, metrics, 0, elapsed, echo)

        if op == "find":
            limit = payload.get("limit", 50)
            skip = payload.get("skip", 0)
            try:
                limit = int(limit)
                skip = int(skip)
            except (TypeError, ValueError):
                raise BadRequest("limit/skip 必须是整数")
            if limit < 1 or limit > MAX_LIMIT:
                raise BadRequest("limit 必须在 1~%d 之间" % MAX_LIMIT)
            if skip < 0:
                raise BadRequest("skip 必须是非负整数")
            sort_field = str(payload.get("sort") or "_id").strip() or "_id"
            sort_field = _validate_field_name(sort_field, "排序字段")
            asc = bool(payload.get("asc"))
            projection = _projection_from_omit(payload)
            t0 = time.time()
            cursor = col.find(eff_filter, projection)
            if comment:
                cursor = cursor.comment(comment)
            cursor = cursor.sort([(sort_field, 1 if asc else -1)])
            if skip:
                cursor = cursor.skip(skip)
            cursor = cursor.limit(limit)
            if timeout_ms and timeout_ms > 0:
                cursor = cursor.max_time_ms(timeout_ms)
            docs = list(cursor)
            elapsed = int((time.time() - t0) * 1000)
            data = [_jsonable(d) for d in docs]
            ids = [_ext_id(d.get("_id")) if isinstance(d, dict) and "_id" in d else None for d in docs]
            out = _base_response(op, data, len(data), elapsed, echo, ids=ids,
                                 skip=skip, limit=limit)
            out["chunks"] = _chunks_detail(window, rows=len(data), elapsed_ms=elapsed)
            return out

        if op == "count":
            t0 = time.time()
            count_kwargs = {}
            if timeout_ms and timeout_ms > 0:
                count_kwargs["maxTimeMS"] = timeout_ms
            if comment:
                count_kwargs["comment"] = comment
            n = col.count_documents(eff_filter, **count_kwargs)
            elapsed = int((time.time() - t0) * 1000)
            out = _base_response(op, [], 0, elapsed, echo, count=int(n))
            out["chunks"] = _chunks_detail(window, count=int(n), elapsed_ms=elapsed)
            return out

        if op == "distinct":
            field = _validate_field_name(payload.get("field") or "_id", "去重字段")
            t0 = time.time()
            distinct_kwargs = {}
            if timeout_ms and timeout_ms > 0:
                distinct_kwargs["maxTimeMS"] = timeout_ms
            if comment:
                distinct_kwargs["comment"] = comment
            vals = col.distinct(field, eff_filter, **distinct_kwargs)
            elapsed = int((time.time() - t0) * 1000)
            truncated = len(vals) > MAX_DISTINCT
            if truncated:
                vals = vals[:MAX_DISTINCT]
            data = [_jsonable(v) for v in vals]
            out = _base_response(op, data, 0, elapsed, echo, values=len(data), truncated=truncated)
            if truncated:
                echo["notes"].append("去重取值超过 %d 个，已截断展示" % MAX_DISTINCT)
            return out

        if op == "top":
            field = _validate_field_name(payload.get("field") or "_id", "分组字段")
            try:
                top_limit = int(payload.get("limit", 10))
            except (TypeError, ValueError):
                top_limit = 10
            top_limit = max(1, min(200, top_limit))
            t0 = time.time()
            stages = [
                {"$match": eff_filter},
                {"$group": {"_id": "$" + field, "n": {"$sum": 1}}},
                {"$sort": {"n": -1, "_id": 1}},
                {"$limit": top_limit},
            ]
            agg_kwargs = {"allowDiskUse": True}
            if timeout_ms and timeout_ms > 0:
                agg_kwargs["maxTimeMS"] = timeout_ms
            if comment:
                agg_kwargs["comment"] = comment
            rows = [_jsonable(r) for r in col.aggregate(stages, **agg_kwargs)]
            elapsed = int((time.time() - t0) * 1000)
            echo = _echo(window, eff_filter, stages=stages)
            out = _base_response(op, rows, len(rows), elapsed, echo)
            out["chunks"] = _chunks_detail(window, rows=len(rows), elapsed_ms=elapsed)
            return out

        if op == "pipeline":
            stages = payload.get("stages")
            if not isinstance(stages, list) or not stages:
                raise BadRequest("聚合管道至少需要一个阶段")
            for st in stages:
                if not isinstance(st, dict) or len(st) != 1:
                    raise BadRequest("每个阶段必须是非空 JSON 对象，且只包含一个顶层阶段键")
            stages = copy.deepcopy(stages)
            if eff_filter:
                first = stages[0]
                if "$match" in first:
                    existing = first.get("$match")
                    if isinstance(existing, dict) and existing:
                        first["$match"] = {"$and": [existing, eff_filter]}
                    else:
                        first["$match"] = eff_filter
                else:
                    stages.insert(0, {"$match": eff_filter})
            t0 = time.time()
            agg_kwargs = {"allowDiskUse": True}
            if timeout_ms and timeout_ms > 0:
                agg_kwargs["maxTimeMS"] = timeout_ms
            if comment:
                agg_kwargs["comment"] = comment
            cursor = col.aggregate(stages, **agg_kwargs)
            raw_rows = list(cursor)
            elapsed = int((time.time() - t0) * 1000)
            data = [_jsonable(r) for r in raw_rows]
            echo = _echo(window, eff_filter, stages=stages,
                         notes=["聚合管道直接执行；阶段与算子不受只读白名单限制，请谨慎使用 $out/$merge 等写入阶段"])
            out = _base_response(op, data, len(data), elapsed, echo)
            out["chunks"] = _chunks_detail(window, rows=len(data), elapsed_ms=elapsed)
            return out

        raise BadRequest("不支持的 op: %s" % op)
    except EngineError as ex:
        return {"ok": False, "kind": ex.kind, "message": ex.message,
                "elapsed_ms": int((time.time() - started) * 1000)}
    except Exception as ex:
        return _err(ex, op, int((time.time() - started) * 1000), timeout_ms)
    finally:
        if registered:
            with _LOCK:
                _ACTIVE_REQUESTS.pop(request_id, None)


def _handle_write(op, col, payload, started):
    if op == "get_doc":
        id_val = _parse_ext_id(payload.get("id"))
        doc = col.find_one({"_id": id_val})
        if doc is None:
            raise EngineError("MONGO-ERROR", "文档不存在或已被删除")
        text = json_util.dumps(doc, indent=2, ensure_ascii=False, json_options=RELAXED_JSON_OPTIONS)
        elapsed = int((time.time() - started) * 1000)
        return {"ok": True, "op": op, "doc_json": text, "elapsed_ms": elapsed}

    if op == "insert":
        raw = payload.get("document") if "document" in payload else payload.get("documents")
        allow_list = "documents" in payload and payload.get("document") is None
        doc = _parse_document(raw, allow_list=allow_list or isinstance(raw, list))
        t0 = time.time()
        if isinstance(doc, list):
            res = col.insert_many(doc)
            ids = [_ext_id(x) for x in (res.inserted_ids or [])]
            count = len(ids)
        else:
            res = col.insert_one(doc)
            ids = [_ext_id(res.inserted_id)]
            count = 1
        elapsed = int((time.time() - t0) * 1000)
        return {"ok": True, "op": op, "inserted_count": count, "ids": ids,
                "elapsed_ms": elapsed, "data": [], "rows": 0}

    if op == "replace":
        id_val = _parse_ext_id(payload.get("id"))
        doc = _parse_document(payload.get("document"), allow_list=False)
        if "_id" in doc and doc["_id"] != id_val:
            raise BadRequest("不能修改文档的 _id")
        doc.setdefault("_id", id_val)
        t0 = time.time()
        res = col.replace_one({"_id": id_val}, doc)
        elapsed = int((time.time() - t0) * 1000)
        if res.matched_count == 0:
            raise EngineError("MONGO-ERROR", "未找到要更新的文档")
        return {"ok": True, "op": op, "matched_count": res.matched_count,
                "modified_count": res.modified_count, "elapsed_ms": elapsed,
                "data": [], "rows": 0}

    if op == "update":
        id_val = _parse_ext_id(payload.get("id"))
        upd = _parse_document(payload.get("update") or payload.get("document"), allow_list=False)
        t0 = time.time()
        res = col.update_one({"_id": id_val}, upd)
        elapsed = int((time.time() - t0) * 1000)
        if res.matched_count == 0:
            raise EngineError("MONGO-ERROR", "未找到要更新的文档")
        return {"ok": True, "op": op, "matched_count": res.matched_count,
                "modified_count": res.modified_count, "elapsed_ms": elapsed,
                "data": [], "rows": 0}

    if op == "delete":
        raw_ids = payload.get("ids")
        if raw_ids is None and "id" in payload:
            raw_ids = [payload.get("id")]
        if not isinstance(raw_ids, list) or not raw_ids:
            raise BadRequest("缺少要删除的文档 _id")
        ids = [_parse_ext_id(x) for x in raw_ids]
        t0 = time.time()
        res = col.delete_many({"_id": {"$in": ids}})
        elapsed = int((time.time() - t0) * 1000)
        return {"ok": True, "op": op, "deleted_count": res.deleted_count,
                "elapsed_ms": elapsed, "data": [], "rows": 0}

    raise BadRequest("不支持的写操作：%s" % op)