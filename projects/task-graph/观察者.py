"""
观察者.py — 独立常驻服务：盯着所有 DSH 会话，把「谁在跑、跑到哪」写进 task graph

主人原话（2026-10-08）：
  「它要整体的管理我的 AI，任务系统能自动识别任务进行到了哪一段，是否是开始的新任务。
    比如说我现在和你的聊天太长了，我要开一个新对话，这个就不算一个任务，它只是这个任务的继续。」
  「光是靠 JSON 识别，估计是不够的。」

为什么是**独立服务**而不是 DSH 插件：
  插件随 DSH 死活。而「跨会话判断是不是同一个任务」必须跨 DSH 重启、跨工具、跨会话 ——
  插件做不到，一个独立的常驻进程才能。

为什么**不用大模型**（这条是省钱的钥匙）：
  DSH 自己早就把每轮算好的东西落盘了 —— todos（带完成状态）、turnOutline（每轮摘要）、
  sessionStats（轮数/步数）、title、cwd。**直接读这些事实即可，一个字都不用生成。**
  只有「这算不算新任务」那种判断题才需要判断力，而那个判断题由会话里的 agent 自己做
  （调 /api/progress 或 报.py）。观察者只负责**采集事实**，不负责下结论。

它写什么（只写事实，不写判断）：
  sessions 表 —— 每个会话一行：谁、在哪个目录、最后动静时间、第几轮、待办完成几项、标题。
  ★ 它**绝不**建任务节点、**绝不**改任务状态。那是人的事（铁律 15：AI 提议一律 pending）。

配套：
  likely_node 是按标题相似度猜的**提示**，不是关联 —— 只写进 sessions 表，不写 nodes/edges。
  new_candidate=1 表示「这个会话看起来像新任务」，供画布提示主人，也不自动建卡。

用法：
  python 观察者.py                 # 单次扫描（计划任务每分钟调它）
  python 观察者.py --loop 60       # 常驻，每 60 秒扫一次
  python 观察者.py --once --json   # 单次 + JSON 输出（给别的程序读）
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import 图服务 as G  # noqa: E402

SESS_DIR = r"I:\DSHHome\storages\session_projcache\sessions"
SESS_ALT = r"I:\DSHHome\sessions"

# 「活着」的判据：最后一条消息在这个秒数内。**不看文件 mtime** ——
# 实测踩过：DSH 会定期回写文件（改个 token 计数），mtime 一直新，但会话其实停着。
LIVE_SEC = 300


def log(*a):
    print(f"[{datetime.now().strftime('%H:%M:%S')}]", *a, flush=True)


def ms2iso(ms) -> str | None:
    try:
        return datetime.fromtimestamp(int(ms) / 1000).isoformat(timespec="seconds")
    except (TypeError, ValueError, OSError):
        return None


def dig(o, *ks):
    for k in ks:
        if isinstance(o, dict) and k in o:
            o = o[k]
        else:
            return None
    return o


# ── 一份会话文件 → 一行事实 ──────────────────────────────────────
def read_one(path: str) -> dict | None:
    """从一份 projcache 会话文件里读出事实。读不出返回 None（不猜）。"""
    try:
        with open(path, "r", encoding="utf-8") as f:
            doc = json.load(f)
    except Exception:
        return None
    if not isinstance(doc, dict):
        return None
    rec = doc.get("record")
    if not isinstance(rec, dict):
        return None
    rows = rec.get("rows") or {}
    ident = rec.get("identity") or {}

    def val(k, default=None):
        v = rows.get(k)
        if isinstance(v, dict) and "val" in v:
            return v["val"]
        return v if v is not None else default

    sid = os.path.basename(path)[:-5] if path.endswith(".json") else os.path.basename(path)
    title = val("title") or ""
    stats = val("sessionStats") or {}
    tctx = val("timeContext") or {}
    boundary = val("turnBoundary") or {}
    todos = val("todos") or []
    if not isinstance(todos, list):
        todos = []

    done = sum(1 for t in todos if isinstance(t, dict) and t.get("status") == "completed")
    total = len(todos)

    # 最后动静时间：优先 timeContext.lastMessageTime，其次 sessionListMetadata.lastPromptAt。
    # ⚠️ 不用文件 mtime —— DSH 会定期回写文件（改个 token 计数就写），
    #    mtime 一直新，但会话其实早就停了（实测过，会得出"一堆会话都在跑"的假象）。
    slm = val("sessionListMetadata")
    last_msg = tctx.get("lastMessageTime") or (
        slm.get("lastPromptAt") if isinstance(slm, dict) else None)

    return {
        "session_id": sid,
        "title": str(title)[:200],
        "cwd": str(ident.get("cwd") or "")[:400],
        "created_at": ms2iso(ident.get("createdAt")),
        "last_msg_at": ms2iso(last_msg),
        "last_turn": int(stats.get("lastTurn") or boundary.get("lastTurn") or 0),
        "open_turn": int(boundary.get("openTurnStartSeq") or 0),
        "steps": int(stats.get("steps") or 0),
        "todos": [{"content": str(t.get("content") or "")[:160],
                   "status": str(t.get("status") or "")}
                  for t in todos if isinstance(t, dict)],
        "todos_done": done,
        "todos_total": total,
    }


def scan_all() -> list:
    out = []
    for d in (SESS_DIR, SESS_ALT):
        if not os.path.isdir(d):
            continue
        for fn in os.listdir(d):
            if not fn.endswith(".json"):
                continue
            r = read_one(os.path.join(d, fn))
            if r:
                out.append(r)
    return out


# ── 「这像不像一个新任务」—— 只是**提示**，不是结论 ────────────────
def norm(s: str) -> str:
    return re.sub(r"[\s，,。.：:；;、\-—_（）()「」【】\[\]!！?？/\\]", "", s or "").lower()


def bigrams(s: str) -> set:
    s = norm(s)
    return {s[i:i + 2] for i in range(len(s) - 1)} if len(s) > 1 else ({s} if s else set())


def similar(a: str, b: str, thr: float = 0.5) -> bool:
    A, B = bigrams(a), bigrams(b)
    if not A or not B:
        return False
    return len(A & B) / len(A | B) >= thr


def guess_node(sess: dict, nodes: list) -> tuple:
    """返回 (likely_node_id, is_new_candidate)。

    判据（**保守优先** —— 宁可不猜，不许乱认）：
      ① 有正在跑的任务（ACTIVE/BLOCKED/PAUSED）且标题相似 → 认它（is_new=False）
      ② 一条都像不上、**且这个会话最近还在动**、且有实质轮数
         → 标 new_candidate=1（**只标，不建卡**）
      ③ 其它一律 0

    ★ 第②条那个「最近还在动」是必须的（2026-10-08 实测踩到）：
      首版没有这个限制，206 个历史会话里 200 个被打成"疑似新任务"。
      那正是旧系统 4873 条垃圾的来源 —— 历史会话不是新任务，它早就结束了。
      只有**此刻活着**的会话才可能是"主人刚开的新任务"。
    """
    title = sess.get("title") or ""
    if len(norm(title)) < 2:
        return None, 0
    live = [n for n in nodes if str(n.get("status") or "").upper()
            in ("ACTIVE", "BLOCKED", "PAUSED")]
    best = None
    for n in live:
        if similar(title, n.get("title") or ""):
            best = n["id"]
            break
    if best:
        return best, 0

    # 像不上任何在跑的 → 只有在"最近活跃 + 有轮次"时才算疑似新任务
    if sess.get("last_turn", 0) >= 1 and is_recent(sess):
        return None, 1
    return None, 0


def is_recent(sess: dict, minutes: int = 60) -> bool:
    """这个会话最近还动过吗（默认 60 分钟内）——用于筛掉历史会话。"""
    t = sess.get("last_msg_at")
    if not t:
        return False
    try:
        return (datetime.now() - datetime.fromisoformat(t)).total_seconds() <= minutes * 60
    except ValueError:
        return False


# ── 写库 ─────────────────────────────────────────────────────────
def upsert(conn, sess: dict, likely: str | None, new_cand: int) -> str:
    sid = sess["session_id"]
    row = conn.execute("SELECT session_id FROM sessions WHERE session_id=?", (sid,)).fetchone()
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
    return "inserted"


def run_once(verbose: bool = True) -> dict:
    sess = scan_all()
    conn = G.connect()
    nodes = [dict(r) for r in conn.execute(
        "SELECT id,title,status FROM nodes WHERE is_deleted=0")]
    ins = upd = cand = 0
    for s in sess:
        likely, nc = guess_node(s, nodes)
        act = upsert(conn, s, likely, nc)
        if act == "inserted":
            ins += 1
        else:
            upd += 1
        cand += nc
    conn.commit()

    # ★ 疑似新任务的标记是**随时间失效**的：一小时没动就不再"新"了。
    #   不刷这一下，昨天标记的那批会永远挂着 new_candidate=1（实测踩过）。
    stale = conn.execute(
        "UPDATE sessions SET new_candidate=0 WHERE new_candidate=1"
        " AND (last_msg_at IS NULL OR last_msg_at < datetime('now','localtime','-60 minutes'))"
    ).rowcount
    conn.commit()

    # 计一下"活着"的（最后消息 5 分钟内）
    now = datetime.now()
    live = []
    for s in sess:
        if not s["last_msg_at"]:
            continue
        try:
            dt = datetime.fromisoformat(s["last_msg_at"])
        except ValueError:
            continue
        if (now - dt).total_seconds() <= LIVE_SEC:
            live.append({"session_id": s["session_id"], "title": s["title"],
                         "turn": s["last_turn"],
                         "todos": f"{s['todos_done']}/{s['todos_total']}"})
    conn.close()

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
            log(f"    ↻ {x['from']}%→{x['to']}%  {x['why']}  {x['title']}")
        for x in live[:8]:
            log(f"    ▶ [{x['turn']}轮 待办{x['todos']}] {x['title'][:44]}")
    return res


def main() -> int:
    ap = argparse.ArgumentParser(description="DSH 会话观察者：把会话事实写进 task graph")
    ap.add_argument("--once", action="store_true", help="只扫一次（默认）")
    ap.add_argument("--loop", type=int, metavar="秒", default=0,
                    help="常驻，每 N 秒扫一次")
    ap.add_argument("--json", action="store_true", help="输出 JSON")
    a = ap.parse_args()

    G.init_db()   # 保证 sessions 表存在

    if a.loop:
        log(f"观察者常驻启动，每 {a.loop} 秒扫一次（Ctrl+C 停）")
        while True:
            try:
                run_once(verbose=not a.json)
            except Exception as e:
                log(f"⚠ 本轮出错（不退出）：{e}")
            time.sleep(a.loop)

    r = run_once(verbose=not a.json)
    if a.json:
        print(json.dumps(r, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
