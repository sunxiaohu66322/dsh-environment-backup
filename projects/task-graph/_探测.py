# -*- coding: utf-8 -*-
"""探 9134 健康（绕开本机代理 —— urllib 默认会吃 HTTP_PROXY）。"""
import sys
import urllib.request

o = urllib.request.build_opener(urllib.request.ProxyHandler({}))
try:
    print(o.open("http://127.0.0.1:9134/api/health", timeout=3).read().decode())
except Exception as e:
    print("ERR", e)
    sys.exit(1)
