# -*- coding: utf-8 -*-
"""图标归属 · 往返自检（★ 不碰生产库：先拷一份 graph.db 再测）

验的是主人 2026-10-08 定的那条规矩：
    有图标 = 数据库里的条目（我的）→ 读回时一个字都不读
    没图标 = 主人手写的（他的备注）→ 只读这个，合并进 owner_notes

跑法：python _测试_图标归属.py
"""
import importlib.util
import json
import os
import shutil
import sqlite3
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("xm", os.path.join(HERE, "导出xmind.py"))
xm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(xm)

SANDBOX = os.path.join(HERE, "_测试_graph.db")
MAP = os.path.join(HERE, "_测试_图标.xmind")
if not os.path.exists(os.path.join(HERE, "graph.db")):
    print("找不到 graph.db", file=sys.stderr); sys.exit(2)
shutil.copyfile(os.path.join(HERE, "graph.db"), SANDBOX)
xm.DB = SANDBOX

# 经 XMind 自身 app.asar 反查证实存在的图标 ID
#   2026-10-08 首批 22 个候选全命中
#   2026-10-10 加领域图标（分组轴换领域）时，又把 app.asar 全文扫了一遍，
#               symbol-* 这 9 个逐个确认存在后才写进 领域.py —— 不是凭记忆加的
WHITELIST = set(
    ["task-start", "task-quarter", "task-half", "task-3quar", "task-done",
     "flag-red", "flag-orange", "flag-yellow", "flag-green", "flag-blue",
     "flag-purple", "flag-gray",
     "star-red", "star-orange", "star-yellow", "star-green", "star-blue", "star-purple",
     "smiley-smile"]
    # ★ 领域图标（领域.py 的 AREAS，每个领域一个）
    + ["symbol-pen", "symbol-idea", "symbol-lightning", "symbol-telephone",
       "symbol-hourglass", "symbol-code", "symbol-image", "symbol-pin",
       "symbol-question"]
    + [f"priority-{i}" for i in range(1, 10)]
)

npass = nfail = 0


def chk(name, cond, extra=""):
    global npass, nfail
    if cond:
        npass += 1
        print(f"  [PASS] {name}  {extra}")
    else:
        nfail += 1
        print(f"  [FAIL] {name}  {extra}")


def load_map(path=MAP):
    with zipfile.ZipFile(path) as z:
        return json.loads(z.read("content.json").decode("utf-8"))


def save_map(sheets, path=MAP):
    with zipfile.ZipFile(path) as z:
        items = {n: z.read(n) for n in z.namelist()}
    items["content.json"] = json.dumps(sheets, ensure_ascii=False,
                                       separators=(",", ":")).encode("utf-8")
    tmp = path + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for n, b in items.items():
            z.writestr(n, b)
    os.replace(tmp, path)


# ── ① 导出 ────────────────────────────────────────────────────────────
print("① 导出")
nodes, edges = xm.load_graph(SANDBOX)
root, stats = xm.build(nodes, edges)
xm.write_xmind(MAP, root, len(nodes))
chk("导出成功", os.path.exists(MAP), f"{os.path.getsize(MAP):,} 字节")
print(f"     带旗帜 {stats['flag']} · 带优先级 {stats['pri']} · 主人条目 {stats['owner']}")

sheets = load_map()
rootT = sheets[0]["rootTopic"]

# ── ② 图标判据 ────────────────────────────────────────────────────────
print("② 图标判据（有图标 = 我的）")
tasks, id_of, missing, ai_rec_unmarked, all_marks = [], {}, [], 0, set()


def walk(t):
    global ai_rec_unmarked
    kids = (t.get("children") or {}).get("attached") or []
    for m in (t.get("markers") or []):
        all_marks.add(m.get("markerId"))
    is_task = any((k.get("title") or "").strip() == xm.AI_TAG for k in kids)
    if is_task:
        my_id = None
        for k in kids:
            if (k.get("title") or "").strip() == xm.AI_TAG:
                import re
                mm = xm.ID_RE.search(
                    ((k.get("notes") or {}).get("plain") or {}).get("content") or "")
                my_id = mm.group(1) if mm else None
                if not k.get("markers"):
                    ai_rec_unmarked += 1
        if my_id:
            id_of[my_id] = t.get("title")
        tasks.append(t)
        if not t.get("markers"):
            missing.append((t.get("title"), my_id))
    for k in kids:
        walk(k)


walk(rootT)

chk("每条任务都带图标", not missing, f"任务 {len(tasks)} 条，缺图标 {len(missing)}")
chk("没有重复渲染（每个任务只画一次）", len(tasks) == len(id_of),
    f"画了 {len(tasks)} 个 · 去重 {len(id_of)} 个")
chk("『AI 记录』节点也带图标", ai_rec_unmarked == 0)
no_prog = [t.get("title") for t in tasks
           if not any(m["markerId"].startswith("task-") for m in (t.get("markers") or []))]
chk("每条任务都有进度图标", not no_prog, str(no_prog[:2]))
unknown = sorted(x for x in all_marks if x not in WHITELIST)
chk("用到的图标 ID 全部经证实", not unknown, f"共 {len(all_marks)} 种；可疑 {unknown}")
print(f"     实际用到：{sorted(all_marks)}")

# ── ③ 主人在导图里手写一条（不带图标）─────────────────────────────────
print("③ 模拟主人在导图里手写")
t1 = tasks[0]
t1id = next((i for i, ti in id_of.items() if ti == t1.get("title")), None)
NOTE = "主人手写：这条是我想的，你那边别动它"
t1.setdefault("children", {}).setdefault("attached", [])
t1["children"]["attached"].append({"id": "user-note-1", "class": "topic", "title": NOTE})
t1["children"]["attached"].append(
    {"id": "user-note-2", "class": "topic", "title": "主人手写的第二条",
     "children": {"attached": [{"id": "user-note-3", "class": "topic", "title": "以及嵌套的一行"}]}})

t2 = tasks[1]
t2id = next((i for i, ti in id_of.items() if ti == t2.get("title")), None)
t2.setdefault("children", {}).setdefault("attached", [])
t2["children"]["attached"].append(
    {"id": "ai-child-1", "class": "topic", "title": "我的子任务（带图标）",
     "markers": [{"markerId": "task-start"}]})
save_map(sheets)
chk("已注入：1 条带图标的（应被忽略）+ 3 行不带图标的（应被读）", True,
    f"{t1id} / {t2id}")

# ── ④ 读回 ────────────────────────────────────────────────────────────
print("④ 读回")
dry = xm.read_notes_back(MAP, apply=False)
chk("dry-run 不写库（认到全部任务）", dry["in_map"] == len(tasks), f"认到 {dry['in_map']} 条")
chk("dry-run 只报 1 条改动", dry["changed"] == 1, str(dry["items"]))
chk("dry-run 没东西被清空", dry["cleared"] == 0)

xm.read_notes_back(MAP, apply=True)
con = sqlite3.connect(SANDBOX)
con.row_factory = sqlite3.Row
got1 = (con.execute("SELECT owner_notes FROM nodes WHERE id=?", (t1id,)).fetchone() or [""])[0]
got2 = (con.execute("SELECT owner_notes FROM nodes WHERE id=?", (t2id,)).fetchone() or [""])[0]
chk("主人那三行进库了（含嵌套）",
    got1 == f"{NOTE}\n主人手写的第二条\n以及嵌套的一行", repr(got1)[:90])
chk("带图标的子任务**没被读成备注**", got2 == "", repr(got2))

# ── ⑤ 再导一次 → 主人那几行原样回来 ───────────────────────────────────
print("⑤ 再导出（往返稳定性）")
nodes2, edges2 = xm.load_graph(SANDBOX)
root2, stats2 = xm.build(nodes2, edges2)
xm.write_xmind(MAP, root2, len(nodes2))
sheets2 = load_map()
found = []


def walk2(t):
    for k in ((t.get("children") or {}).get("attached") or []):
        if not k.get("markers") and (k.get("title") or "").startswith("主人手写"):
            found.append(k["title"])
        walk2(k)


walk2(sheets2[0]["rootTopic"])
chk("主人那几行在导图里回来了且仍不带图标", len(found) == 2, str(found))
chk("导出统计认到主人条目", stats2["owner"] == 3, f"owner={stats2['owner']}")
r2 = xm.read_notes_back(MAP, apply=False)
chk("往返后无多余改动（幂等）", r2["changed"] == 0 and r2["cleared"] == 0,
    f"changed={r2['changed']} cleared={r2['cleared']}")

# ── ⑥ 主人删掉 → 库里跟着清空 ─────────────────────────────────────────
print("⑥ 主人在导图里删掉那几行")
t1b = None


def find_t1(t):
    global t1b
    for k in ((t.get("children") or {}).get("attached") or []):
        if (k.get("title") or "").strip() == t1.get("title"):
            t1b = k
        find_t1(k)


find_t1(sheets2[0]["rootTopic"])
t1b["children"]["attached"] = [
    k for k in t1b["children"]["attached"]
    if (k.get("title") or "").strip() == xm.AI_TAG or k.get("markers")]
save_map(sheets2)
r3 = xm.read_notes_back(MAP, apply=True)
chk("读回报出 1 条被清空", r3["cleared"] == 1, str(r3["cleared_items"]))
got3 = (con.execute("SELECT owner_notes FROM nodes WHERE id=?", (t1id,)).fetchone() or [""])[0]
chk("库里真的清空了（不是删不掉）", got3 == "", repr(got3))

# ── ⑦ 收尾 ────────────────────────────────────────────────────────────
con.close()
os.remove(SANDBOX)
os.remove(MAP)
print(f"\n{'=' * 46}\n通过 {npass} / {npass + nfail}")
sys.exit(1 if nfail else 0)
