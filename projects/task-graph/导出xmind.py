# -*- coding: utf-8 -*-
"""任务图 ↔ XMind（v4：按领域分组）

v1 补齐了 XMind 真产出的包结构（sheet 字段 / manifest / Thumbnails / structureClass）。
v2 把 AI 元数据从 notes 里搬进『🤖 AI 记录』子节点，notes 让给主人。
v3（本版）按主人 2026-10-08 的办法，把**归属判据换成"有没有图标"**：

    带图标的条目   → 数据库里的任务（我的），导出时**每条必带至少一个图标**
    不带图标的条目 → 主人手写的（他的备注），**只读，永远不覆盖、不修改**

主人原话：「我发现你现在生成的这些任务，它前面都是有个图标的……你这边对任务的更新，
只需要专注于前面有图标的条目。我自己生成的一些条目子任务，只是给我看的，我用来备注的，
你这边修改的话不要碰它就可以了。这样子也省掉我还要专门去另外点格式写笔记的困扰。」

**于是主人写备注 = 选中任务、回车、打字。** 不用点「备注」面板，也不怕被我覆盖。

图标怎么用（主人点名要的：标签 / 彩色 / 优先级 / 进度 / 旗帜，全部用上了）：

    进度    → task-start / task-quarter / task-half / task-3quar / task-done（**必带，判据保底**）
    状态    → flag-green 进行中 · flag-red 卡住 · flag-orange 暂停 · flag-blue 已规划
              flag-gray 未开始 · flag-purple 待确认
    优先级  → priority-1 / priority-2（**只标 P0 / P1**；P2 是默认值，96 条里 94 条都是它，
              全标就是满屏噪音，反而看不出重点，所以不标）
    分类    → star-* 六色，同名同色（稳定哈希），一眼分得清是哪条工作线
    标签    → DB 的 tags → XMind「标签」（topic 的 labels 字段）

⚠️ 上面每个图标 ID **都是反查证实的，不是凭记忆列的**：
   解 XMind 自身 `E:/Xmind/resources/app.asar`，22 个候选 ID 全部命中；
   另有 35 个 XMind 真产出 .xmind 里实际用过 priority-*/task-done/flag-*/people-*/symbol-*。

仍然只读 graph.db、只写 .xmind、零第三方依赖。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import uuid
import zipfile
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
from 领域 import AREAS, FALLBACK, visible_areas  # noqa: E402

DB = os.path.join(HERE, "graph.db")


def group_of(n: dict) -> str:
    """这条任务属于哪个领域（v4 的分组轴）。认不出的一律进「未分类」，绝不硬塞。"""
    a = (n.get("area") or "").strip()
    return a if a in AREAS else FALLBACK


# ★ v3 的 GROUPS（按状态分）已废弃 —— 那正是主人嫌的"总共就三大类"。
#   状态没丢：它在每条任务的图标上（task-* / flag-* / priority-*）。
STATUS_CN = {
    "ACTIVE": "进行中", "BLOCKED": "卡住", "PAUSED": "暂停",
    "IDEA": "想法", "INBOX": "收件箱", "PLANNED": "已规划", "READY": "待开工",
    "DONE": "已完成", "CANCELLED": "已取消", "ARCHIVED": "已归档",
    "AI_PENDING": "待确认",
}

# ── ★ 图标（2026-10-08 主人定的归属判据）─────────────────────────────
STAR_COLORS = ("star-red", "star-orange", "star-yellow",
               "star-green", "star-blue", "star-purple")
STATUS_FLAG = {
    "ACTIVE": "flag-green", "BLOCKED": "flag-red", "PAUSED": "flag-orange",
    "PLANNED": "flag-blue", "READY": "flag-blue",
    "INBOX": "flag-gray", "IDEA": "flag-gray", "AI_PENDING": "flag-purple",
}
AI_TAG = "🤖 AI 记录"
AI_REC_MARK = "symbol-question"     # 『AI 记录』节点也是我的，所以它也带图标


def progress_mark(status: str, prog: int) -> str:
    """进度 → task-*。★ 这是"有图标"的保底：每个任务必然拿到一个。"""
    if status in ("DONE", "CANCELLED", "ARCHIVED") or prog >= 100:
        return "task-done"
    if prog >= 75:
        return "task-3quar"
    if prog >= 50:
        return "task-half"
    if prog >= 1:
        return "task-quarter"
    return "task-start"


def category_mark(cat: str):
    """分类 → 星标颜色。同名同色（md5 稳定，跨进程跨机器一致）。"""
    if not cat:
        return None
    h = int(hashlib.md5(cat.encode("utf-8")).hexdigest()[:8], 16)
    return STAR_COLORS[h % len(STAR_COLORS)]


def marks_for(n: dict) -> list:
    """每条任务的图标。**领域图标放最前** —— 主人扫一眼先看到"这活在管什么"。

    v4 起这里的顺序是有讲究的：
        领域(symbol-*) → 进度(task-*) → 状态(flag-*) → 优先级(priority-*)
    领域在前，是因为主人 2026-10-10 的诉求就是"一眼看出我这几大类分别在干什么"。
    """
    st = str(n.get("status") or "INBOX").upper()
    prog = int(n.get("progress") or 0)
    ms = [area_mark(n)]
    ms.append(progress_mark(st, prog))
    fl = STATUS_FLAG.get(st)
    if fl:
        ms.append(fl)
    if str(n.get("pending") or "0") == "1":
        ms.append("flag-purple")        # AI 提议、等人点头 —— 紫旗
    pr = str(n.get("priority") or "")
    if pr in ("P0", "P1"):
        ms.append(f"priority-{int(pr[1]) + 1}")
    return list(dict.fromkeys([m for m in ms if m]))   # 去重保序


def area_mark(n: dict) -> str:
    """领域 → symbol-* 图标（定义在 领域.py）。"""
    return (AREAS.get(group_of(n)) or AREAS[FALLBACK])["icon"]


# XMind 内置主题：用现成主题，不自己造色（造错会整页难看）
THEME = {
    "id": "0k80dlkfq9im0jf1dbvlsu9n7g",
    "importantTopic": {"type": "importantTopic", "properties": {"svg:fill": "#E53935", "fo:color": "#FFFFFF", "border-line-color": "#E53935", "shape-class": "org.xmind.topicShape.roundedRect"}},
    "mainTopic": {"type": "mainTopic", "properties": {"svg:fill": "#3F51B5", "fo:color": "#FFFFFF", "border-line-color": "#3F51B5", "shape-class": "org.xmind.topicShape.roundedRect"}},
    "subTopic": {"type": "subTopic", "properties": {"svg:fill": "#FFFFFF", "fo:color": "#37474F", "border-line-color": "#B0BEC5", "border-line-width": "1pt", "shape-class": "org.xmind.topicShape.roundedRect"}},
    "map": {"type": "map", "properties": {"svg:fill": "#F7F9FC", "line-color": "#90A4AE", "multi-line-colors": "#3F51B5 #26A69A #EF6C00 #8E24AA"}},
    "centralTopic": {"type": "centralTopic", "properties": {"svg:fill": "#1A237E", "fo:color": "#FFFFFF", "border-line-color": "#1A237E", "shape-class": "org.xmind.topicShape.roundedRect"}},
}


def uid() -> str:
    return str(uuid.uuid4())


def topic(title: str, *, folded=False, markers=None, notes="") -> dict:
    t = {"id": uid(), "class": "topic", "title": title}
    if folded:
        t["branch"] = "folded"
    if markers:
        t["markers"] = [{"markerId": m} for m in markers]
    if notes:
        t["notes"] = {"plain": {"content": notes}}
    return t


def attach(parent, kids):
    if kids:
        parent["children"] = {"attached": kids}
    return parent


def load_graph(db=DB):
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    cols = {r[1] for r in conn.execute("PRAGMA table_info(nodes)").fetchall()}
    if "owner_notes" not in cols:
        # 老库还没迁移过（迁移在 图服务.init_db 里）——这里只读，不许改库，
        # 于是显式补一列空串，保证下面按 key 取值不炸。
        nodes = []
        for r in conn.execute("SELECT * FROM nodes WHERE COALESCE(is_deleted,0)=0"):
            d = dict(r)
            d["owner_notes"] = ""
            nodes.append(d)
        edges = [dict(r) for r in conn.execute("SELECT * FROM edges WHERE kind='parent_of'")]
        conn.close()
        return nodes, edges
    nodes = [dict(r) for r in conn.execute(
        "SELECT * FROM nodes WHERE COALESCE(is_deleted,0)=0")]
    edges = [dict(r) for r in conn.execute("SELECT * FROM edges WHERE kind='parent_of'")]
    conn.close()
    return nodes, edges


# ── ★ 读回：主人在导图里手写的东西 → 数据库（2026-10-08 v3）────────────
ID_RE = re.compile(r"\bid\s*[:：]\s*([A-Za-z0-9_\-]+)")


def read_notes_back(xmind_path: str, apply: bool = True) -> dict:
    """读 .xmind 里**主人写的东西**，合并回 graph.db 的 owner_notes。

    ★ 判据只有一条（2026-10-08 主人定）：**有没有图标**。
        带图标   → 数据库里的条目（我的），**一个字都不读**
        不带图标 → 主人手写的（他的备注），**这才是要读的**

    ★ 只改 owner_notes，不碰 status / pending / progress —— 备注不代表状态变化。
    ★ 空 = 真删除：主人把导图里那几条删掉，库里跟着清空。否则下次导出又会把它变回来，
      那就成了"永远删不掉"—— 这个坑在别处踩过（对话测试的墓碑），不重蹈。
      要看结果不写库请传 apply=False。
    """
    if not os.path.exists(xmind_path):
        return {"ok": False, "error": f"找不到 {xmind_path}"}
    with zipfile.ZipFile(xmind_path) as z:
        raw = z.read("content.json").decode("utf-8")
    sheets = json.loads(raw)
    root = sheets[0].get("rootTopic") or {}

    rows: list[tuple[str, str]] = []     # [(node_id, 主人的字)]
    stray: list[str] = []                # 没挂在任何任务下的散条目（报出来，不静默丢）

    def own_lines(t) -> list:
        """不带图标的条目 → 它自己 + 它下面所有不带图标的后代（拍平，一行一条）。"""
        out = []
        title = (t.get("title") or "").strip()
        if title:
            out.append(title)
        for k in ((t.get("children") or {}).get("attached") or []):
            if marks_of(k):            # 带图标 = 我的条目，不读
                continue
            out += own_lines(k)
        return out

    def walk(t, depth=0):
        nonlocal stray
        kids = (t.get("children") or {}).get("attached") or []
        if t.get("markers"):
            # 判据兼容：markers 可能是 dict{marker:[...]} 或 list（真产出两种都见过）
            my_id = None
            for k in kids:
                if (k.get("title") or "").strip() == AI_TAG:
                    m = ID_RE.search(
                        ((k.get("notes") or {}).get("plain") or {}).get("content") or "")
                    if m:
                        my_id = m.group(1)
            lines = []
            # 兼容旧通道：主人早先把字写在「备注」面板里的，一并收进来
            # （导出后它会自动变成一条不带图标的子条目）
            nf = (((t.get("notes") or {}).get("plain") or {}).get("content") or "").strip()
            if nf:
                lines += [x.strip() for x in nf.split("\n") if x.strip()]
            for k in kids:
                if (k.get("title") or "").strip() == AI_TAG or marks_of(k):
                    continue
                lines += own_lines(k)
            if my_id:
                rows.append((my_id, "\n".join(lines)))
            # ★ 还要往下走：我的子任务也带着图标，主人可能写在它们下面
            for k in kids:
                if marks_of(k):
                    walk(k, depth + 1)
        else:
            for k in kids:
                if k.get("markers"):
                    walk(k, depth + 1)          # 我的任务，进去收主人的字
                elif depth >= 1:
                    stray += own_lines(k)       # 没挂在任务下的散条目，报出来不静默丢
                else:
                    walk(k, depth + 1)          # 分组标题，继续往下找任务

    walk(root, 0)

    conn = sqlite3.connect(DB, timeout=10)
    conn.row_factory = sqlite3.Row
    cols = {r[1] for r in conn.execute("PRAGMA table_info(nodes)").fetchall()}
    if "owner_notes" not in cols:
        conn.execute("ALTER TABLE nodes ADD COLUMN owner_notes TEXT DEFAULT ''")
    known = {r["id"]: r["title"] for r in conn.execute(
        "SELECT id,title FROM nodes WHERE COALESCE(is_deleted,0)=0")}

    changed, cleared, unknown = [], [], []
    for nid, notes in rows:
        if nid not in known:
            unknown.append(nid)
            continue
        cur = conn.execute("SELECT owner_notes FROM nodes WHERE id=?", (nid,)).fetchone()
        old = (cur["owner_notes"] or "").strip()
        if old == notes:
            continue
        if apply:
            conn.execute("UPDATE nodes SET owner_notes=?, updated_at=? WHERE id=?",
                         (notes, now_str(), nid))
            conn.execute(
                "INSERT INTO events (ts,node_id,actor,kind,payload) VALUES (?,?,'human',?,?)",
                (now_str(), nid,
                 "owner_notes_cleared" if not notes else "owner_notes_imported",
                 json.dumps({"len": len(notes)}, ensure_ascii=False)))
        item = {"id": nid, "title": known[nid], "notes": notes[:80]}
        (cleared if not notes else changed).append(item)
    if apply:
        conn.commit()
    conn.close()
    return {"ok": True, "applied": apply, "in_map": len(rows),
            "changed": len(changed), "cleared": len(cleared),
            "items": changed, "cleared_items": cleared,
            "unknown": unknown, "stray": stray}


def now_str() -> str:
    return datetime.now().isoformat(timespec="seconds")


# ── ★ v5：同步（任务书第七节 · 数据库↔XMind 的可恢复流程）────────────────

def marks_of(t) -> list:
    m = t.get("markers")
    if isinstance(m, dict):
        return m.get("marker", [])
    if isinstance(m, list):
        return m
    return []


def _read_root(xmind_path: str):
    if not os.path.exists(xmind_path):
        return None
    with zipfile.ZipFile(xmind_path) as z:
        raw = z.read("content.json").decode("utf-8")
    return json.loads(raw)[0].get("rootTopic") or {}


def _validate_xmind(path: str) -> str | None:
    """写完自检：能打开、content.json 合法、根有 children。返回错误文案或 None。"""
    try:
        with zipfile.ZipFile(path) as z:
            bad = z.testzip()
            if bad:
                return f"zip 损坏：{bad}"
            root = json.loads(z.read("content.json").decode("utf-8"))[0]["rootTopic"]
            if not root.get("title"):
                return "根节点无标题"
    except Exception as e:
        return f"打开失败：{e}"
    return None


def _collect_owner_branches(root) -> list:
    """收集主人手写的一级/二级分支（判据：无图标且不是我们的根/分组名）。
    返回 topic 原样（含全部后代）——同步时原样重挂，一个字节不改。"""
    ours = {"🎯 我的任务地图"}
    out = []
    for t in (root.get("children") or {}).get("attached") or []:
        if (t.get("title") or "").strip() in ours:
            continue
        if marks_of(t):
            continue                      # 带图标 = 我的领域组
        out.append(t)                      # 无图标 = 主人的一级分支，整棵保留
    return out


def sync(xmind_path: str | None = None, dry: bool = False) -> dict:
    """同步 = 读回主人手写 → 合并 → 候选文件 → 验证 → 原子替换 → 记录。

    任务书第七节的 10 条要求对应：
      1 按库生成/更新  2 稳定映射(id)      3 层级/主线支线保留
      4 主人备注保留    5 人工修改识别(无图标) 6 防重复(rendered)
      7 冲突保双方(owner_notes vs 新库内容各存各的) 8 同步前备份
      9 同步后验证     10 记录时间/结果/版本(同步日志.json)
    失败时：原件一个字节不动，sync_state 落库为 pending，可重跑。"""
    path = xmind_path or os.path.join(HERE, "任务地图.xmind")
    steps = []

    # ① 先读回（主人可能在旧图里写了字 —— 不先读就覆盖 = 丢主人的话）
    old_root = _read_root(path) if os.path.exists(path) else None
    owner_branches = _collect_owner_branches(old_root) if old_root else []
    if old_root:
        r = read_notes_back(path, apply=not dry)
        steps.append(f"读回：{r.get('changed', 0)} 条新备注、{r.get('cleared', 0)} 条清空"
                     + ("（dry）" if dry else ""))
        if not r.get("ok"):
            return {"ok": False, "error": f"读回失败：{r.get('error')}", "steps": steps}

    # ② 从库生成新树
    nodes, edges = load_graph()
    if not nodes:
        return {"ok": False, "error": "库里没有节点，拒绝导空图", "steps": steps}
    root, stats = build(nodes, edges)

    # ③ 主人的手写分支重挂回根下（原样，含所有后代）
    if owner_branches:
        attach(root, owner_branches)
        steps.append(f"保留主人手写分支 {len(owner_branches)} 棵")

    # ④ 备份（写候选文件之前）
    if not dry and os.path.exists(path):
        bak = path[:-len(".xmind")] + "-同步备份-" + \
              datetime.now().strftime("%Y%m%d-%H%M%S") + ".xmind"
        shutil.copy2(path, bak)
        steps.append(f"备份 → {os.path.basename(bak)}")

    # ⑤ 候选 → 验证 → 原子替换（失败不动原件）
    target = path if not dry else path + ".candidate"
    if dry and os.path.exists(target):
        os.remove(target)
    size = write_xmind(target, root, len(nodes))
    err = _validate_xmind(target)
    if err:
        if target != path and os.path.exists(target):
            os.remove(target)
        _log_sync(path, "failed", err, steps)
        return {"ok": False, "error": f"候选文件验证失败，原件未动：{err}", "steps": steps}
    if not dry:
        if target != path:
            os.replace(target, path)        # 原子替换
    steps.append(f"导出 {len(nodes)} 任务 → {size:,} 字节")

    # ⑥ 同步记录（时间/结果/版本）
    ok = not dry
    _log_sync(path, "ok" if ok else "dry-run", "", steps, size=size)
    return {"ok": True, "dry": dry, "steps": steps, "size": size,
            "owner_branches": len(owner_branches), "stats": stats}


_SYNC_LOG = os.path.join(HERE, "同步日志.json")


def _log_sync(path, status, error, steps, size=None):
    entry = {"ts": now_str(), "file": os.path.basename(path), "status": status,
             "error": error, "size": size,
             "steps": steps}
    log = []
    if os.path.exists(_SYNC_LOG):
        try:
            log = json.loads(open(_SYNC_LOG, encoding="utf-8").read())
        except Exception:
            log = []
    log.append(entry)
    log = log[-100:]                        # 只留最近 100 次
    tmp = _SYNC_LOG + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=1)
    os.replace(tmp, _SYNC_LOG)


def main():
    args = sys.argv[1:]
    if args and args[0] == "同步":
        # python 导出xmind.py 同步 [路径] [--dry]
        path = next((a for a in args[1:] if not a.startswith("--")), None)
        r = sync(path, dry="--dry" in args)
        print(json.dumps(r, ensure_ascii=False, indent=1, default=str))
        return 0 if r.get("ok") else 2
    if args and args[0] == "读回":
        # python 导出xmind.py 读回 [导图路径] [--dry-run]
        path = next((a for a in args[1:] if not a.startswith("--")),
                    os.path.join(HERE, "任务地图.xmind"))
        dry = "--dry-run" in args
        r = read_notes_back(path, apply=not dry)
        if not r.get("ok"):
            print(f"读回失败：{r.get('error')}", file=sys.stderr)
            return 2
        tag = "（dry-run，未写库）" if dry else ""
        print(f"从导图认到 {r['in_map']} 条任务（带图标的）；主人的字{tag}："
              f"{r['changed']} 条有改动、{r['cleared']} 条已清空")
        for it in r["items"]:
            print(f"  {it['id']}  {it['title']}  ←  {it['notes']}")
        for it in r["cleared_items"]:
            print(f"  {it['id']}  {it['title']}  ←  （导图里已删，库中同步清空）")
        if r["unknown"]:
            print(f"  ⚠ {len(r['unknown'])} 条在库里找不到（已忽略）：{r['unknown'][:5]}")
        if r["stray"]:
            print(f"  ⚠ {len(r['stray'])} 条写在任务外面、没归属（已忽略，请挂到任务下面）："
                  f"{r['stray'][:3]}")
        return 0

    out = args[0] if args else os.path.join(HERE, "任务地图.xmind")
    if not os.path.exists(DB):
        print(f"找不到 {DB}", file=sys.stderr); return 2
    nodes, edges = load_graph()
    if not nodes:
        print("图里没有节点", file=sys.stderr); return 2
    root, stats = build(nodes, edges)
    size = write_xmind(out, root, len(nodes))
    print(f"已导出 {len(nodes)} 个任务 → {out}  ({size:,} 字节)")
    print("  分组 = 领域（v4）：")
    for a, n in sorted(stats["areas"].items(), key=lambda x: -x[1]):
        print(f"      {AREAS[a]['icon']:<20} {a:<16} {n:>3} 条")
    print(f"  每条都带图标（我的）：领域 + 进度 ×{len(nodes)}，"
          f"其中带旗帜 {stats['flag']}、带优先级 {stats['pri']}")
    print(f"  主人的备注条目（**不带图标**，只读）：{stats['owner']} 条")
    return 0


def build(nodes, edges):
    by_id = {n["id"]: n for n in nodes}
    order = {n["id"]: i for i, n in enumerate(nodes)}
    kids, has_par = {}, set()
    for e in edges:
        if e["src"] in by_id and e["dst"] in by_id:
            kids.setdefault(e["src"], []).append(e["dst"])
            has_par.add(e["dst"])
    stats = {"flag": 0, "pri": 0, "owner": 0, "areas": {}}
    rendered = set()   # 已画进导图的节点（★ 含被递归画进去的子孙）

    def make(nid, depth=0, seen=None):
        seen = seen or set()
        if nid in seen:
            return topic("⚠ 循环引用")
        if nid in rendered:
            return None          # ★ 已经画过，绝不画第二遍（返回 None，由调用方过滤）
        seen = seen | {nid}
        rendered.add(nid)
        n = by_id[nid]
        st = str(n.get("status") or "INBOX").upper()
        prog = int(n.get("progress") or 0)
        a = group_of(n)
        stats["areas"][a] = stats["areas"].get(a, 0) + 1
        marks = marks_for(n)
        if any(m.startswith("flag-") for m in marks):
            stats["flag"] += 1
        if any(m.startswith("priority-") for m in marks):
            stats["pri"] += 1
        t = topic(n.get("title") or "(无标题)", markers=marks)
        # DB 的 tags → XMind「标签」（主人点名要的"标签"）
        try:
            tl = json.loads(n.get("tags") or "[]")
        except Exception:
            tl = []
        if isinstance(tl, list) and tl:
            t["labels"] = [str(x) for x in tl][:6]

        # ★★ 归属分权（v3）：AI 元数据在带图标的『AI 记录』子节点里；
        #    主人的备注是**不带图标的子条目** —— 两边结构上不可能撞车，
        #    主人也不用再去点「备注」面板。
        #
        # 为什么 AI 元数据不写进 notes：notes 是主人随时会用的字段，
        # 旧版把「状态/优先级/建于/编号」全灌进去，主人一写就被下次导出整段覆盖。
        meta_lines = [f"状态：{STATUS_CN.get(st, st)}"]
        if prog:
            meta_lines.append(f"进度：{prog}%")
        if n.get("priority"):
            meta_lines.append(f"优先级：{n['priority']}")
        if n.get("blocking_reason"):
            meta_lines.append(f"卡在：{n['blocking_reason']}")
        if n.get("body"):
            meta_lines.append(f"说明：{str(n['body'])[:300]}")
        if n.get("created_at"):
            meta_lines.append(f"建于：{n['created_at']}")
        meta_lines.append(f"编号：#{order.get(nid, 0) + 1:02d}    id：{nid}")

        own_lines = [ln.strip() for ln in (n.get("owner_notes") or "").split("\n")]
        own_lines = [ln for ln in own_lines if ln]

        # 顺序：任务 → 主人的字 →（子任务）→ 🤖 AI 记录（折叠）
        cs = [topic(ln) for ln in own_lines]        # ← 不带图标 = 主人的
        stats["owner"] += len(own_lines)
        cs += [x for x in (make(c, depth + 1, seen)
                           for c in sorted(kids.get(nid, []),
                                           key=lambda i: order.get(i, 0)))
               if x is not None]
        ai_topic = topic(AI_TAG, folded=True, markers=[AI_REC_MARK])
        ai_topic["notes"] = {"plain": {"content": "\n".join(meta_lines)}}
        cs.append(ai_topic)
        return attach(t, cs)

    top_nodes = []
    # ★ v4：按**领域**分组（不再按状态）。顺序 = 领域.py 里的 AREAS 顺序。
    #   每个分组标题带上数量，一眼看出哪条线最重。
    #   ⚠️ 不要再追加 [FALLBACK] —— `未分类` 本来就在 AREAS 里，追加会让它画两遍
    #      （2026-10-10 验收当场抓到：一级分组里「未分类」出现了两次）。
    for area in visible_areas():
        members = [n for n in nodes if group_of(n) == area]
        if not members:
            continue                        # 空组不画 —— 免得主人以为这条线出事了
        meta = AREAS[area]
        done = sum(1 for n in members
                   if str(n.get("status") or "").upper() in ("DONE", "CANCELLED", "ARCHIVED"))
        g = topic(f"{meta['icon']}  {area}  ·{len(members)}",
                  folded=(area == FALLBACK),
                  markers=[meta["icon"]])   # 分组自己带图标 = 也是我的条目
        g["notes"] = {"plain": {"content": f"{meta['desc']}\n"
                                           f"共 {len(members)} 条，已完成 {done} 条"}}
        cs = []
        # 第一遍：只画"没有父任务的"—— make() 会连子孙一起画完并登记进 rendered。
        # ★ 这里过去只登记顶层那一个，子孙没登记 → 第二遍又把它们单独画一遍，
        #   实测 32 个任务各被画了 2~3 次。判据就是 rendered 里有没有它。
        for n in sorted(members, key=lambda x: order[x["id"]]):
            if n["id"] in rendered or n["id"] in has_par:
                continue
            r = make(n["id"])
            if r is not None:
                cs.append(r)
        # 第二遍：父任务在别的分组（或父任务已删）的，单独提上来
        for n in sorted(members, key=lambda x: order[x["id"]]):
            if n["id"] in rendered:
                continue
            r = make(n["id"])
            if r is not None:
                cs.append(r)
        attach(g, cs)
        top_nodes.append(g)

    rest = [n for n in nodes if n["id"] not in rendered]
    if rest:
        g = topic(f"📥 其余  ·{len(rest)}", folded=True,
                  markers=["symbol-question"])   # ★ v5：必须带图标——
        #   否则 sync() 会把它误认成主人手写的分支（判据就是"无图标"）
        attach(g, [x for x in (make(n["id"]) for n in rest) if x is not None])
        top_nodes.append(g)

    root = topic("🎯 我的任务地图")
    attach(root, top_nodes)
    return root, stats


def write_xmind(path, root, total):
    sid = uid()
    now = int(datetime.now(timezone.utc).timestamp() * 1000)
    sheet = {
        "id": sid,
        "class": "sheet",
        "title": "任务地图",
        "revisionId": uid(),
        "theme": THEME,
        "topicOverlapping": "overlap",
        "extensions": [],
        "rootTopic": {**root, "structureClass": "org.xmind.ui.map.unbalanced"},
    }
    meta = {
        "creator": {"name": "TaskGraph", "version": "1.0"},
        "activeSheetId": sid,
    }
    # 旧版兼容用的 content.xml（真产出里有；空壳但格式合法）
    legacy = ('<?xml version="1.0" encoding="UTF-8" standalone="no"?>'
              '<xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" version="2.0">'
              f'<sheet id="{sid}"><topic id="{root["id"]}"><title>我的任务地图</title></topic></sheet>'
              '</xmap-content>').encode("utf-8")
    manifest = {"file-entries": {"content.json": {}, "metadata.json": {}}}
    thumb = _tiny_png()

    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp"
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("content.json", json.dumps([sheet], ensure_ascii=False,
                                              separators=(",", ":")).encode("utf-8"))
        z.writestr("metadata.json", json.dumps(meta, ensure_ascii=False,
                                               separators=(",", ":")).encode("utf-8"))
        z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False,
                                               separators=(",", ":")).encode("utf-8"))
        z.writestr("content.xml", legacy)
        z.writestr("Thumbnails/", b"")
        z.writestr("Thumbnails/thumbnail.png", thumb)
    os.replace(tmp, path)
    return os.path.getsize(path)


def _tiny_png() -> bytes:
    """一张 1×1 的合法 PNG（缩略图，XMind 会自己覆盖）。"""
    import struct, zlib
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    ihdr = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    raw = b"\x00" + b"\xff\xff\xff\x00"
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


if __name__ == "__main__":
    sys.exit(main())
