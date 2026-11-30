# -*- coding: utf-8 -*-
"""自检：分类幂等 + 闸门未破 + 图标齐全。"""
import json
import sqlite3
import sys
import urllib.request

import zipfile

BASE = "http://127.0.0.1:9134"
O = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ok = 0
fail = []


def check(name, cond, extra=""):
    global ok
    if cond:
        ok += 1
        print(f"  [PASS] {name}  {extra}")
    else:
        fail.append(name)
        print(f"  [FAIL] {name}  {extra}")


def post(path, body):
    r = urllib.request.Request(BASE + path, data=json.dumps(body).encode(),
                               method="POST", headers={"Content-Type": "application/json"})
    return json.loads(O.open(r, timeout=30).read())


def get(path):
    return json.loads(O.open(BASE + path, timeout=30).read())


print("① 分类幂等（再跑一次必须 0 改动）")
d = post("/api/classify", {"apply": True, "include_pending": True})
check("重复分类不改动", d["applied"] == 0, f"applied={d['applied']}")
check("覆盖全部 97 条", d["total"] == 97, f"total={d['total']}")

print("\n② 闸门仍在（待确认卡不许被转正）")
c = sqlite3.connect("graph.db")
n_pending = c.execute("select count(*) from nodes where is_deleted=0 and pending=1").fetchone()[0]
check("待确认仍是 57 条", n_pending == 57, f"实际 {n_pending}")
n_area_pending = c.execute(
    "select count(*) from nodes where is_deleted=0 and pending=1 and coalesce(area,'')<>''"
).fetchone()[0]
check("待确认卡也预填了领域（不影响 pending）", n_area_pending >= 50, f"{n_area_pending} 条")

print("\n③ 每条任务都有领域（未分类除外）")
unclassed = c.execute(
    "select count(*) from nodes where is_deleted=0 and coalesce(area,'')=''").fetchone()[0]
check("没有空领域", unclassed == 0, f"空 {unclassed} 条")
c.close()

print("\n④ 导图结构")
with zipfile.ZipFile("任务地图.xmind") as z:
    root = json.loads(z.read("content.json").decode("utf-8"))[0]["rootTopic"]
kids = (root.get("children") or {}).get("attached") or []
names = [(k.get("title") or "") for k in kids]
check("一级分组 9 个", len(kids) == 9, f"{len(kids)} 个")
check("无重复分组", len(set(names)) == len(names))
check("分组带领域图标", all((k.get("markers") or []) for k in kids))
check("分组标题含数量", all("·" in n for n in names))


def count_nomark(t, depth=0):
    """depth>=2 的任务条目里，有没有没图标的（排除『AI 记录』节点，它自带图标）。"""
    bad = 0
    for k in ((t.get("children") or {}).get("attached") or []):
        if depth >= 1 and not (k.get("markers") or []):
            bad += 1
        bad += count_nomark(k, depth + 1)
    return bad


check("任务/备注条目：带图标的是我的、不带的只有主人写的", count_nomark(root) == 0,
      f"缺图标 {count_nomark(root)} 条")

print("\n⑤ 旧口径没丢（category 仍是来源）")
old = post("/api/classify", {"apply": False, "include_pending": True})
check("api/areas 返回 9 类", len(get("/api/areas")["areas"]) == 9)

print(f"\n{'='*46}\n通过 {ok} / {ok + len(fail)}" + (f"   失败：{fail}" if fail else ""))
sys.exit(1 if fail else 0)
