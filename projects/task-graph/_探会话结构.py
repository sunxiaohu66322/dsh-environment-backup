# -*- coding: utf-8 -*-
"""探一份真实会话文件的结构 —— 观察者要靠它，所以先看清字段，不靠猜。"""
import json, os, sys

P = r"I:\DSHHome\storages\session_projcache\sessions"
fn = sys.argv[1] if len(sys.argv) > 1 else None
if not fn:
    fs = sorted((os.path.join(P, f) for f in os.listdir(P) if f.endswith(".json")),
                key=os.path.getmtime, reverse=True)
    fn = fs[0]
print("文件:", os.path.basename(fn), f"{os.path.getsize(fn):,}B")
doc = json.load(open(fn, encoding="utf-8"))

print("\n顶层键:", list(doc.keys()) if isinstance(doc, dict) else type(doc))
rec = doc.get("record") if isinstance(doc, dict) else None
if rec:
    print("record 键:", list(rec.keys()))
    print("  identity:", json.dumps(rec.get("identity"), ensure_ascii=False)[:300])
    rows = rec.get("rows") or {}
    print("  rows 的键:", list(rows.keys()))
    for k, v in rows.items():
        val = v.get("val") if isinstance(v, dict) else v
        s = json.dumps(val, ensure_ascii=False)
        print(f"    [{k}] {s[:260]}")
