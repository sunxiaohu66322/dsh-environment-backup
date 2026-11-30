#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 DSH 会话存档逐字还原被删插件源码。

做法：扫描 I:\\DSHHome-rc3\\sessions 下全部 session.v4.jsonl.zstd，
取出 write / edit 工具调用，按时间重放到目标路径，得到最终文件内容。
只读源会话，不碰任何生产目录。
"""
import io, json, os, sys, time, zstandard
from pathlib import Path

SESS = Path(sys.argv[1] if len(sys.argv) > 1 else r"I:\DSHHome-rc3\sessions")
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else r"D:\DSH_Cache\backup\tools2\session_recover")
IDX = OUT / "index.json"

TARGETS = ["dsh-call-optimize", "dsh-cognition-meter", "dsh-memhub-search", "dsh-mozhu",
           "dsh-notify", "dsh-nowindow", "dsh-taskcenter-ui", "dsh-taskgraph-focus",
           "dsh-wechat", "dsh-scene9136", "dsh-recall", "dsh-session-shift",
           "dsh-everything-search", "pojia", "dsh-qwen-bridge", "dsh-disk-guard",
           "dsh-notify-center", "dsh-api-optim"]


def which_plugin(path: str):
    low = path.lower().replace("/", "\\")
    for t in TARGETS:
        if ("\\plugins\\" + t + "\\") in low or low.rstrip("\\").endswith("\\plugins\\" + t):
            return t
    return None


def iter_events(p):
    d = zstandard.ZstdDecompressor()
    with open(p, "rb") as f:
        with d.stream_reader(f) as r:
            txt = io.TextIOWrapper(r, encoding="utf-8", errors="replace")
            for line in txt:
                line = line.strip()
                if not line:
                    continue
                try:
                    yield json.loads(line)
                except Exception:
                    continue


ops = []          # 全部读写操作
files = sorted(SESS.rglob("session.v4.jsonl.zstd"))
t0 = time.time()
for i, p in enumerate(files, 1):
    try:
        for ev in iter_events(p):
            if ev.get("type") != "tool/call":
                continue
            d = ev.get("data") or {}
            name = d.get("name") or ""
            if name not in ("write", "edit"):
                continue
            try:
                args = json.loads(d.get("arguments") or "{}")
            except Exception:
                continue
            fp = args.get("file_path") or args.get("path") or ""
            plug = which_plugin(fp)
            if not plug:
                continue
            ops.append({"plugin": plug, "path": fp, "tool": name,
                        "session": p.parent.name, "seq": ev.get("seq"),
                        "time": ev.get("time"),
                        "content": args.get("content"),
                        "old": args.get("old_string"), "new": args.get("new_string"),
                        "replace_all": args.get("replace_all", False)})
    except Exception as ex:
        print("ERR", p, ex, file=sys.stderr)
    if i % 100 == 0:
        print("扫描 %d/%d  命中 %d  用时 %.0fs" % (i, len(files), len(ops), time.time() - t0), flush=True)

print("扫描完成：文件 %d 个，命中写操作 %d 条，用时 %.0fs" % (len(files), len(ops), time.time() - t0))

# 按目标文件分组，时间序重放
ops.sort(key=lambda o: (o["time"] or 0, o["seq"] or 0))
state = {}
applied = {"write": 0, "edit_ok": 0, "edit_fail": 0}
for o in ops:
    key = o["path"]
    if o["tool"] == "write" and o["content"] is not None:
        state[key] = o["content"]
        applied["write"] += 1
    elif o["tool"] == "edit":
        cur = state.get(key)
        if cur is None or o["old"] is None:
            applied["edit_fail"] += 1
            continue
        if o["old"] in cur:
            if o["replace_all"]:
                state[key] = cur.replace(o["old"], o["new"] or "")
            else:
                state[key] = cur.replace(o["old"], o["new"] or "", 1)
            applied["edit_ok"] += 1
        else:
            applied["edit_fail"] += 1

print("重放结果:", json.dumps(applied))
OUT.mkdir(parents=True, exist_ok=True)
index = []
for path, content in state.items():
    plug = which_plugin(path)
    if not plug:
        continue
    # 只取 plugins\<name>\ 之后的部分作为相对路径
    low = path.lower().replace("/", "\\")
    marker = "\\plugins\\" + plug + "\\"
    k = low.find(marker)
    rel = path.replace("/", "\\")[k + len(marker):] if k >= 0 else Path(path).name
    dst = OUT / plug / rel
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        dst.write_text(content, encoding="utf-8", newline="")
    except Exception:
        dst.write_bytes(content.encode("utf-8", "replace"))
    index.append({"plugin": plug, "rel": rel, "bytes": len(content), "source_path": path,
                  "restored": str(dst)})

(IDX).write_text(json.dumps({"generated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                             "applied": applied, "files": index}, ensure_ascii=False, indent=1),
                 encoding="utf-8")

from collections import Counter
c = Counter(x["plugin"] for x in index)
print("\n按插件汇总：")
for k, v in sorted(c.items()):
    print("  %-26s %d 个文件" % (k, v))

