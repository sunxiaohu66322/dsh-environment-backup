# -*- coding: utf-8 -*-
"""一次性改动：接通「AI 自动更新任务进度」这条链路（2026-10-08）

起因（现场实测，不是推断）：
    96 条任务里 progress 分布 = {0: 77, 100: 19} —— **一条中间值都没有**。
    report_progress 接口 17:33 就建好了，但**没有任何一条路能把进度写进去**：
      · 报.py 只有建卡时的 --progress（初值），没有"更新已有任务"的命令
      · 观察者.py 每分钟扫会话，但**只写 sessions 表，从不碰 nodes.progress**
    所以主人的诉求「AI 自动帮我 把这个任务的进度做调整」事实上是空的。

本次补两条路（都不引入大模型，都是事实）：
    A 子任务完成度      —— 有 parent_of 子任务的已转正卡，progress = 完成数/总数
    B 会话待办完成度    —— 卡上记着 session_id 时，用那个会话的 todos 完成度
    + 报.py --report    —— agent 主动报一笔（最准的那条，也是主路径）

闸门不变（与 report_progress 完全一致）：只写 progress，**绝不碰 status**；
只动 pending=0 的卡；每次真改动留一条 events 事件。
"""
from __future__ import annotations

import datetime
import io
import os
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
STAMP = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")


def patch(name: str, pairs: list) -> None:
    p = os.path.join(HERE, name)
    with open(p, "r", encoding="utf-8", newline="") as f:
        raw = f.read()
    NL = "\r\n" if "\r\n" in raw else "\n"
    bak = f"{p}.bak-自动进度-{STAMP}"
    shutil.copy2(p, bak)
    src = raw
    for i, (old, new) in enumerate(pairs, 1):
        o, n = old.replace("\n", NL), new.replace("\n", NL)
        c = src.count(o)
        assert c == 1, f"✗ {name} 第 {i} 处命中 {c} 次（应为 1）\n---\n{o[:200]}"
        src = src.replace(o, n)
    with open(p, "w", encoding="utf-8", newline="") as f:
        f.write(src)
    print(f"✓ {name} · {len(pairs)} 处 · 备份 {os.path.basename(bak)}")


# ══════════════════════════════════════════════════════════════
# 一、图服务.py
# ══════════════════════════════════════════════════════════════
图服务 = [
    # ① nodes 加 session_id 列
    ("""  owner_notes     TEXT DEFAULT '',        -- ★ 主人在 XMind 导图里写的备注（只读导入）
  created_at      TEXT, updated_at TEXT,""",
     """  owner_notes     TEXT DEFAULT '',        -- ★ 主人在 XMind 导图里写的备注（只读导入）
  session_id      TEXT DEFAULT '',        -- ★ 这条卡是哪个 DSH 会话建的（观察者据此自动推进度）
  created_at      TEXT, updated_at TEXT,"""),

    # ② sessions 表加 scanned_at，并纠正 last_seen 的语义
    ("""  first_seen    TEXT,
  last_seen     TEXT,
  last_msg_at   TEXT,""",
     """  first_seen    TEXT,
  scanned_at    TEXT,                     -- 观察者最后一次扫到它的时间（每分钟都刷新）
  last_seen     TEXT,                     -- ★ 会话**自己**最后活动的时间（= last_msg_at）
  last_msg_at   TEXT,"""),

    # ③ 迁移：老库补列
    ("""    # ★ 迁移：给老库加 owner_notes 列（graph.db 可能建在 2026-10-08 之前）
    cols = {r[1] for r in conn.execute("PRAGMA table_info(nodes)").fetchall()}
    if "owner_notes" not in cols:
        conn.execute("ALTER TABLE nodes ADD COLUMN owner_notes TEXT DEFAULT ''")
    conn.commit()""",
     """    # ★ 迁移：老库补列。
    #   CREATE TABLE IF NOT EXISTS 对**已存在**的表不加列 —— 所以新列必须显式 ALTER。
    #   ALTER 幂等，跑多少次都安全。
    ncols = {r[1] for r in conn.execute("PRAGMA table_info(nodes)").fetchall()}
    if "owner_notes" not in ncols:
        conn.execute("ALTER TABLE nodes ADD COLUMN owner_notes TEXT DEFAULT ''")
    if "session_id" not in ncols:
        conn.execute("ALTER TABLE nodes ADD COLUMN session_id TEXT DEFAULT ''")
    scols = {r[1] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
    if "scanned_at" not in scols:
        conn.execute("ALTER TABLE sessions ADD COLUMN scanned_at TEXT")
    conn.commit()"""),

    # ④ create_node 的 INSERT 带上 session_id
    ("""        "INSERT INTO nodes (id,title,body,status,priority,category,progress,blocking_reason,"
        "icon,tags,x,y,is_focus,pending,origin_turn,evidence,actor,owner_notes,created_at,updated_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",""",
     """        "INSERT INTO nodes (id,title,body,status,priority,category,progress,blocking_reason,"
        "icon,tags,x,y,is_focus,pending,origin_turn,evidence,actor,owner_notes,session_id,"
        "created_at,updated_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)","""),
    ("""         data.get("owner_notes") or "", now(), now()),
    )""",
     """         data.get("owner_notes") or "",
         (data.get("session") or data.get("session_id") or "").strip(), now(), now()),
    )"""),

    # ⑤ NODE_FIELDS 认识 session_id
    ("""               "is_focus", "pending", "evidence", "origin_turn", "owner_notes"}""",
     """               "is_focus", "pending", "evidence", "origin_turn", "owner_notes", "session_id"}"""),

    # ⑥ report_progress：顺手把来源会话补上（只补空，不覆盖）
    ("""    ev = (data.get("evidence") or "").strip()
    if ev:
        sets.append("evidence=?")
        vals.append(ev)

    vals.append(nid)""",
     """    ev = (data.get("evidence") or "").strip()
    if ev:
        sets.append("evidence=?")
        vals.append(ev)

    # ★ 顺手补上「来源会话」（只补空，不覆盖已有的）。
    #   谁在这条卡上报进度，谁就是它的来源会话 —— 这个判断不需要再问人，
    #   而它正是"会话待办完成度 → 任务进度"那条自动路的关联键。
    _sess = (data.get("session") or "").strip()
    if _sess and not (row["session_id"] or ""):
        sets.append("session_id=?")
        vals.append(_sess)

    vals.append(nid)"""),

    # ⑦ 新增 auto_progress
    ("""def get_sessions(limit: int = 50, only_live: bool = False) -> dict:""",
     '''def auto_progress(session: str = "", actor: str = "agent") -> dict:
    """★ AI 自动推进度 —— 主人诉求的直接落地：「AI 自动帮我把这个任务的进度做调整」。

    两条来源，都不用大模型，都是**已算好的事实**：

      ① 子任务完成度（不依赖任何关联，完全自动）
         有 parent_of 子任务的已转正卡：progress = 完成子任务数 / 子任务总数。
         这是"这条计划做到了几成"的天然读数 —— 父任务不需要任何人手工维护它。

      ② 会话待办完成度（按 nodes.session_id 关联）
         卡上记着它是哪个会话建的 → 那个会话的 todos 完成度就是它的进度。
         **没记 session_id 的卡一律不动** —— 宁可不动，不许乱猜：
         把 A 会话的待办算到 B 任务的头上，比不更新坏得多。

    ★ 闸门与 report_progress 完全一致（这两条路共用同一个判断）：
      · 只写 progress；**绝不碰 status**（状态是人或 AI 的显式判断，不是进度）
      · 只动 pending=0 的卡；AI 提议的待确认卡一律跳过
      · 每一次**实际改动**都留一条 progress_auto 事件（谁、从多少到多少、依据什么）

    幂等：算出来与现值相同就不写 —— 不刷 updated_at、不灌 events。
    （观察者每分钟跑一次，不幂等的话事件表一天多两万行噪音。）
    """
    conn = connect()
    plan: dict = {}

    # ① 子任务完成度 —— 一次查询算完，避免 N+1
    for r in conn.execute(
            "SELECT n.id, n.title, n.progress,"
            " (SELECT COUNT(*) FROM nodes c WHERE c.is_deleted=0 AND c.id IN"
            "   (SELECT dst FROM edges WHERE src=n.id AND kind='parent_of')) c_total,"
            " (SELECT COUNT(*) FROM nodes c WHERE c.is_deleted=0"
            "   AND c.status IN ('DONE','completed') AND c.id IN"
            "   (SELECT dst FROM edges WHERE src=n.id AND kind='parent_of')) c_done"
            " FROM nodes n WHERE n.is_deleted=0 AND n.pending=0"):
        total = r["c_total"] or 0
        if total:
            done = r["c_done"] or 0
            plan[r["id"]] = (int(round(done * 100 / total)),
                             f"子任务 {done}/{total}", r["title"])

    # ② 会话待办完成度（只在真记了 session_id 时才算）
    if session:
        s = conn.execute("SELECT * FROM sessions WHERE session_id=?", (session,)).fetchone()
        if s is not None and (s["todos_total"] or 0) > 0:
            pct = int(round((s["todos_done"] or 0) * 100 / s["todos_total"]))
            why = f"会话待办 {s['todos_done']}/{s['todos_total']}"
            for r in conn.execute(
                    "SELECT id,title FROM nodes WHERE is_deleted=0 AND pending=0"
                    " AND session_id=?", (session,)):
                plan[r["id"]] = (pct, why, r["title"])

    applied, same, detail = 0, 0, []
    for nid, (new_p, why, title) in plan.items():
        cur = conn.execute("SELECT progress FROM nodes WHERE id=?", (nid,)).fetchone()
        old_p = int((cur["progress"] if cur else 0) or 0)
        if new_p == old_p:
            same += 1
            continue
        conn.execute("UPDATE nodes SET progress=?, updated_at=? WHERE id=?",
                     (new_p, now(), nid))
        log_event(conn, actor, "progress_auto", node_id=nid,
                  from_val=str(old_p), to_val=str(new_p),
                  payload={"why": why, "session": session or None})
        applied += 1
        detail.append({"id": nid, "title": (title or "")[:40],
                       "from": old_p, "to": new_p, "why": why})
    conn.commit()
    conn.close()
    return {"ok": True, "applied": applied, "unchanged": same, "detail": detail}


def get_sessions(limit: int = 50, only_live: bool = False) -> dict:'''),

    # ⑧ 路由
    ("""            if path == "/api/mirror/taskboard":""",
     """            if path == "/api/auto-progress":
                return self._json(auto_progress(
                    session=(body.get("session") or "").strip(), actor=actor))
            if path == "/api/mirror/taskboard":"""),
]

# ══════════════════════════════════════════════════════════════
# 二、观察者.py
# ══════════════════════════════════════════════════════════════
观察者 = [
    # ① upsert：last_seen 语义纠正 + scanned_at
    ("""    row = conn.execute("SELECT session_id FROM sessions WHERE session_id=?", (sid,)).fetchone()
    ts = G.now()
    payload = json.dumps(sess["todos"], ensure_ascii=False)
    if row:
        conn.execute(
            "UPDATE sessions SET title=?, cwd=?, last_seen=?, last_msg_at=?, last_turn=?,"
            " open_turn=?, steps=?, todos_json=?, todos_done=?, todos_total=?,"
            " likely_node=?, new_candidate=? WHERE session_id=?",
            (sess["title"], sess["cwd"], ts, sess["last_msg_at"], sess["last_turn"],
             sess["open_turn"], sess["steps"], payload, sess["todos_done"],
             sess["todos_total"], likely, new_cand, sid))
        return "updated"
    conn.execute(
        "INSERT INTO sessions (session_id,title,cwd,first_seen,last_seen,last_msg_at,"
        "last_turn,open_turn,steps,todos_json,todos_done,todos_total,likely_node,new_candidate)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (sid, sess["title"], sess["cwd"], ts, ts, sess["last_msg_at"], sess["last_turn"],
         sess["open_turn"], sess["steps"], payload, sess["todos_done"], sess["todos_total"],
         likely, new_cand))
    return "inserted\"""",
     """    row = conn.execute("SELECT session_id FROM sessions WHERE session_id=?", (sid,)).fetchone()
    ts = G.now()
    # ★ last_seen = 这个会话**自己**最后活动的时间，不是"我扫到它"的时间。
    #   2026-10-08 实测踩到：首版写的是扫描时刻 → 210 行全部是"刚刚"，
    #   这一列彻底失去信息量，而拿它当活跃判据会把几个月前的老会话全算成"活着"。
    #   扫描时刻另存 scanned_at，两者不再混用一个字段。
    seen = sess["last_msg_at"] or ts
    payload = json.dumps(sess["todos"], ensure_ascii=False)
    if row:
        conn.execute(
            "UPDATE sessions SET title=?, cwd=?, last_seen=?, scanned_at=?, last_msg_at=?,"
            " last_turn=?, open_turn=?, steps=?, todos_json=?, todos_done=?, todos_total=?,"
            " likely_node=?, new_candidate=? WHERE session_id=?",
            (sess["title"], sess["cwd"], seen, ts, sess["last_msg_at"], sess["last_turn"],
             sess["open_turn"], sess["steps"], payload, sess["todos_done"],
             sess["todos_total"], likely, new_cand, sid))
        return "updated"
    conn.execute(
        "INSERT INTO sessions (session_id,title,cwd,first_seen,scanned_at,last_seen,last_msg_at,"
        "last_turn,open_turn,steps,todos_json,todos_done,todos_total,likely_node,new_candidate)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (sid, sess["title"], sess["cwd"], ts, ts, seen, sess["last_msg_at"], sess["last_turn"],
         sess["open_turn"], sess["steps"], payload, sess["todos_done"], sess["todos_total"],
         likely, new_cand))
    return "inserted\""""),

    # ② run_once 末尾：自动推进度
    ("""    conn.close()
    res = {"ok": True, "at": G.now(), "scanned": len(sess), "inserted": ins,
           "updated": upd, "live": len(live), "new_candidates": cand,
           "stale_cleared": stale, "live_list": live}
    if verbose:
        log(f"扫了 {len(sess)} 个会话 · 新增 {ins} · 更新 {upd} · "
            f"活着 {len(live)} · 疑似新任务 {cand} · 清旧标记 {stale}")""",
     """    conn.close()

    # ★ 第二条主路径：AI 自动推进度（主人的诉求）。
    #   观察者只负责**采集事实**，判断仍然不归它 —— auto_progress 也只写 progress，
    #   绝不碰 status（那是人或会话里 agent 的显式判断）。
    #   两条来源都在它里面：子任务完成度（全自动）+ 会话待办完成度（按 session_id 关联）。
    try:
        ap = G.auto_progress(actor="observer")
    except Exception as e:
        ap = {"applied": 0, "detail": [], "error": str(e)}

    res = {"ok": True, "at": G.now(), "scanned": len(sess), "inserted": ins,
           "updated": upd, "live": len(live), "new_candidates": cand,
           "stale_cleared": stale, "live_list": live,
           "progress_applied": ap.get("applied", 0),
           "progress_detail": ap.get("detail", []),
           **({"progress_error": ap["error"]} if ap.get("error") else {})}
    if verbose:
        log(f"扫了 {len(sess)} 个会话 · 新增 {ins} · 更新 {upd} · "
            f"活着 {len(live)} · 疑似新任务 {cand} · 清旧标记 {stale} · "
            f"自动推进度 {ap.get('applied', 0)} 条")
        for x in (ap.get("detail") or [])[:6]:
            log(f"    ↻ {x['from']}%→{x['to']}%  {x['why']}  {x['title']}")"""),
]

# ══════════════════════════════════════════════════════════════
# 三、报.py
# ══════════════════════════════════════════════════════════════
报 = [
    # ① docstring 用法
    ("""    python 报.py --list-pending             # 看有哪些等我确认""",
     """    python 报.py --report m-014 --progress 60 --note "干完了什么"
                                            # ★ 更新**已有**任务的进度（不建新卡）
    python 报.py --list-pending             # 看有哪些等我确认"""),

    # ② 会话 id 探测
    ("""def call(method: str, path: str, body: dict | None = None):""",
     '''def 会话id() -> str:
    """当前 DSH 会话 id —— 从环境取，取不到就返回空字符串。

    空 = **不建立关联**（不猜）。观察者只对真记了 session_id 的卡自动推进度，
    因为"把 A 会话的待办算到 B 任务头上"比"不更新"坏得多。
    """
    for k in ("DSH_SESSION_ID", "DSH_SESSION", "DSH_SESSIONID"):
        v = os.environ.get(k)
        if v and v.strip():
            return v.strip()
    return ""


def call(method: str, path: str, body: dict | None = None):'''),

    # ③ 参数
    ("""    ap.add_argument("--dry-run", action="store_true", help="只看会写什么，不写库")
    a = ap.parse_args()""",
     """    ap.add_argument("--dry-run", action="store_true", help="只看会写什么，不写库")
    ap.add_argument("--report", metavar="任务id",
                    help="★ 更新**已有**任务的进度（不建新卡）：--report m-014 --progress 60")
    a = ap.parse_args()"""),

    # ④ --report 分支
    ("""    if not a.title:
        ap.error("需要标题，或用 --list-pending")""",
     '''    # ── ★ 更新已有任务的进度（主路径之二：AI 每做完一小步报一笔）──
    # 与建卡的区别：这条路**不新建任何东西**，只把一条已转正的任务往前推。
    # 闸门在服务端：pending=1 的提议卡它连碰都不碰（铁律 15）。
    if a.report:
        body = {"id": a.report, "progress": max(0, min(100, a.progress)),
                "note": a.note, "session": 会话id()}
        if a.dry_run:
            print("（dry-run，未写库）将提交：")
            print(json.dumps(body, ensure_ascii=False, indent=2))
            return 0
        try:
            r = call("POST", "/api/progress", body)
        except Exception as e:
            print(f"提交失败（{BASE}）：{e}", file=sys.stderr)
            return 2
        if not r.get("ok"):
            print(f"没写成：{r.get('error')}")
            return 1
        tail = "" if r.get("changed") else "（与现值相同，没变）"
        print(f"进度已更新：{r.get('id')}  「{r.get('title')}」  "
              f"{r.get('from')}% → {r.get('to')}%{tail}")
        return 0

    if not a.title:
        ap.error("需要标题，或用 --report <id>、--list-pending")'''),

    # ⑤ 建卡时记下来源会话
    ("""        "progress": max(0, min(100, a.progress)),
    }""",
     """        "progress": max(0, min(100, a.progress)),
        # ★ 记下"这条卡是哪个会话建的" —— 观察者据此把那个会话的待办完成度自动推进来
        "session": 会话id(),
    }"""),
]

if __name__ == "__main__":
    patch("图服务.py", 图服务)
    patch("观察者.py", 观察者)
    patch("报.py", 报)
    print("\n全部改完。下一步：py_compile 三个文件 → 重启 9134 → 跑一次观察者看效果。")
