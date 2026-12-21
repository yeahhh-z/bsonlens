#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""BsonLens 版本单一来源: 仓库根目录 VERSION 文件。"""
import os
import sys

APP_NAME = "BsonLens"
APP_REPO = "yeahhh-z/bsonlens"


def _read_version():
    candidates = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(os.path.join(meipass, "VERSION"))
    here = os.path.dirname(os.path.abspath(__file__))
    candidates.append(os.path.join(here, "VERSION"))
    for path in candidates:
        try:
            with open(path, "r", encoding="utf-8") as fh:
                value = fh.read().strip()
            if value:
                return value
        except OSError:
            continue
    return "0.0.0-dev"


APP_VERSION = _read_version()