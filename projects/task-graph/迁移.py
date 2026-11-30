"""
迁移.py — 把 任务地图/任务地图.md 导进 Task Graph

这是"唯一真源"的搬家动作：老原型用 markdown 当源，这里把它读成
nodes + parent_of 边。跑完 markdown 就只是**一个视图**，不再是源。

用法:
  python 迁移.py                 # 从 ..\任务地图\任务地图.md 迁
  python 迁移.py --dry-run       # 只解析不写库
  python 迁移.py --file <路径>
"""
from __future__ import annotations

import argparse
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import importlib.util
spec = importlib.util.spec_from_file_location("graphsvc", os.path.join(HERE, "图服务.py"))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)

DEFAULT_MAP = os.path.join(os.path.dirname(HERE), "任务地图", "任务地图.md")

STATUS_MAP = {
    " ": "pending",       # [ ] 待办
    "~": "in_progress",   # [~] 进行中
    "x": "completed",     # [x] 已完成
    "!": "blocked",       # [!] 卡住
    "?": "pending",       # [?] 待定 —— 画布无此状态，落到待办并打标签
    "-": "cancelled",     # [-] 砍掉
}
MARK = re.compile(r"^\s*-\s*\[(.)\]\s*(.+?)\s*$")
HEAD = re.compile(r"^(#{2,3})\s+(.+?)\s*$")

# ### 标题里那些只是「按状态分桶」的小节，不是真任务。
# 例：### ✅ 已完成 / ### 🚧 进行中 / ### ⬜ 待办 —— 早期 markdown 用它们分组。
# 把它们变成节点会凭空多出三个假任务，还会把真任务挂到假节点下面。
# 注意：emoji 码位太散（⬜ 是 U+2B1C，不在 \u2600-\u27BF 里），
# 所以这里不列举 emoji，改成「剥掉开头所有非中英文数字的字符」再比。
BUCKET_WORDS = ("已完成", "进行中", "待办", "待办事项", "待定", "已废弃",
                "已完成项", "计划中", "未开始", "进行中项", "废弃")

def strip_lead_symbols(s: str) -> str:
    """剥掉开头所有非中英文数字的字符（emoji / 方框 / 空格 / 符号）。"""
    i = 0
    while i < len(s):
        c = s[i]
        if c.isalnum() or "\u4e00" <= c <= "\u9fff":
            break
        i += 1
    return s[i:].strip()

def is_bucket(title: str) -> bool:
    """这个标题是不是只是状态分桶（不是真任务）？"""
    body = strip_lead_symbols(title)
    return body in BUCKET_WORDS or body.rstrip("：:") in BUCKET_WORDS


def parse(path: str) -> tuple[list, list]:
    nodes, edges = [], []
    seq = [0]

    def nid() -> str:
        seq[0] += 1
        return f"m-{seq[0]:03d}"

    category = "未分类"
    h2_id = None          # 当前 ## 节点 id
    h3_id = None          # 当前 ### 节点 id
    stack = []            # [(indent, node_id)] 任务缩进栈
    h2_first = True

    with open(path, "r", encoding="utf-8") as f:
        lines = f.readlines()

    for raw in lines:
        line = raw.rstrip("\n")
        mh = HEAD.match(line)
        if mh:
            level, title = len(mh.group(1)), mh.group(2).strip()
            # 去掉标题里的 emoji 前缀，让泳道名干净些
            clean = re.sub(r"^[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\s]+", "", title).strip() or title
            if level == 2:
                category = clean
                h2_id = nid()
                nodes.append(dict(id=h2_id, title=title, category=clean, status="pending",
                                  icon="📁", body="主干", actor="human"))
                h3_id = None
                stack = []
                h2_first = False
            else:  # level == 3
                # 状态分桶标题：不建节点，只把它记录成「这里的默认状态」，
                # 下面的任务直接挂到 ## 主干上。避免凭空多出假任务。
                if is_bucket(title):
                    h3_id = None
                    stack = []
                    continue
                h3_id = nid()
                nodes.append(dict(id=h3_id, title=title, category=category, status="pending",
                                  icon="📂", body="分支", actor="human"))
                if h2_id:
                    edges.append(dict(src=h2_id, dst=h3_id, kind="parent_of"))
                stack = []
            continue

        mt = MARK.match(line)
        if mt:
            mark, text = mt.group(1), mt.group(2)
            indent = len(line) - len(line.lstrip(" "))
            status = STATUS_MAP.get(mark, "pending")
            tags = ["待定"] if mark == "?" else []
            node_id = nid()
            nodes.append(dict(id=node_id, title=text, category=category, status=status,
                              icon="❓" if mark == "?" else None,
                              body="", tags=tags, actor="human",
                              origin_turn="任务地图.md"))
            # 找父：缩进栈里第一个更浅的；没有就挂到最近的 ### 或 ##
            parent = None
            while stack and stack[-1][0] >= indent:
                stack.pop()
            if stack:
                parent = stack[-1][1]
            elif h3_id:
                parent = h3_id
            elif h2_id:
                parent = h2_id
            if parent:
                edges.append(dict(src=parent, dst=node_id, kind="parent_of"))
            stack.append((indent, node_id))
            continue

    return nodes, edges


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--file", default=DEFAULT_MAP)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--replace", action="store_true",
                    help="先清空 m-* 节点再迁（默认幂等 upsert）")
    a = ap.parse_args()

    if not os.path.exists(a.file):
        print(f"[FAIL] 找不到: {a.file}")
        return 1
    nodes, edges = parse(a.file)
    cats = {}
    for n in nodes:
        cats[n["category"]] = cats.get(n["category"], 0) + 1
    print(f"解析: {len(nodes)} 节点 / {len(edges)} 边 / {len(cats)} 条主干")
    for c, k in cats.items():
        print(f"   {c}: {k}")
    if a.dry_run:
        print("(--dry-run，未写库)")
        return 0

    g.init_db()
    conn = g.connect()
    if a.replace:
        conn.execute("DELETE FROM edges WHERE src LIKE 'm-%' OR dst LIKE 'm-%'")
        conn.execute("DELETE FROM nodes WHERE id LIKE 'm-%'")
    ins = 0
    for n in nodes:
        if conn.execute("SELECT 1 FROM nodes WHERE id=?", (n["id"],)).fetchone():
            continue
        conn.execute(
            "INSERT INTO nodes (id,title,body,status,priority,category,progress,icon,tags,"
            "pending,actor,origin_turn,created_at,updated_at,is_deleted)"
            " VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?,?,0)",
            (n["id"], n["title"], n.get("body", ""), n["status"], "P2", n["category"], 0,
             n.get("icon"), g.json.dumps(n.get("tags") or [], ensure_ascii=False),
             n.get("actor", "human"), n.get("origin_turn"), g.now(), g.now()),
        )
        ins += 1
    eins = 0
    for e in edges:
        try:
            conn.execute(
                "INSERT OR IGNORE INTO edges (id,src,dst,kind,label,note,pending,actor,created_at)"
                " VALUES (?,?,?,?,?,?,0,'human',?)",
                (g.new_id("e"), e["src"], e["dst"], e["kind"], "", "", g.now()),
            )
            eins += 1
        except Exception as ex:
            print(f"  edge skip {e}: {ex}")
    # 焦点 = 第一个进行中
    f = conn.execute("SELECT id FROM nodes WHERE status='in_progress' AND is_deleted=0"
                     " ORDER BY id LIMIT 1").fetchone()
    if f:
        conn.execute("UPDATE nodes SET is_focus=0")
        conn.execute("UPDATE nodes SET is_focus=1 WHERE id=?", (f["id"],))
    g.log_event(conn, "human", "migrated", payload={"nodes": ins, "edges": eins,
                                                    "src": a.file})
    conn.commit()
    total = conn.execute("SELECT COUNT(*) c FROM nodes WHERE is_deleted=0").fetchone()["c"]
    etotal = conn.execute("SELECT COUNT(*) c FROM edges").fetchone()["c"]
    conn.close()
    print(f"写入: +{ins} 节点 / +{eins} 边   库内共 {total} 节点 / {etotal} 边")
    if f:
        print(f"焦点: {f['id']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
