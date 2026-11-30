"""
自动更新.py — 从 DSH 会话记录里挖任务变化，写进 Task Graph（一律 pending=1）

主人问：「是不是要用一个模型一直读我的聊天记录，然后给任务系统发消息？」
答：读聊天记录——是；用一个模型一直跑——不是。理由：

  会话记录里已经有一份**算好的每轮摘要**（DSH 自己的 turnOutline），
  里面就有"这轮在干什么"。直接读它，不调模型，零成本、零延迟、可回放。
  只有"这句话是不是开了一个新分支"这种判断题才需要模型，
  而那个判断题，主人正在对话的那个会话（我）本来就在做 —— 我调 /api/propose 就行。

所以本文件是「兜底矿工」，不是主路径：
  主路径 = 会话里的 agent 主动调 /api/propose（见 graph_propose 工具）
  兜底   = 本脚本定时扫会话摘要，把**关键词命中的**变化提成待确认卡

★ 铁律：本脚本产出的一切都 pending=1，绝不自动转正。
  它只做"提出来"，不做"决定"。
"""
from __future__ import annotations

import json
import os
import re
import sys
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import 图服务 as G  # noqa: E402

DSH_HOME = r"I:\DSHHome"
PROJCACHE = os.path.join(DSH_HOME, "storages", "session_projcache", "sessions")
SESSIONS = os.path.join(DSH_HOME, "sessions")
STATE_PATH = os.path.join(HERE, "自动更新.state.json")

# ── 什么算"开了一个新分支 / 任务状态变了" ──────────────────────
# 只认**明确的**说法。模糊的（"以后再说""有空搞"）不收 —— 那正是旧系统
# 4873 条垃圾的来源。宁可漏，不可滥。
PATTERNS = [
    # (正则, 状态, 说明, 权重)
    (r"(?:顺便|顺带)(?:做|搞|弄)(?:一下|个)?\s*[:：]?\s*(.{4,40})", "pending", "顺带任务", 3),
    (r"(?:以后|回头|以后再|下次)(?:再)?\s*(?:做|搞|弄|说|看)\s*[:：]?\s*(.{4,40})", "pending", "以后再做", 2),
    (r"(?:先放着|先搁置|暂缓|先不管|暂时不做)\s*[:：]?\s*(.{4,40})", "paused", "搁置", 3),
    (r"(?:决定|确定)(?:要)?(?:做|用|上)\s*[:：]?\s*(.{4,40})", "in_progress", "已决定", 3),
    (r"(?:卡住|卡在|阻塞|被阻塞|走不通|行不通)\s*(?:了|在)?\s*[:：]?\s*(.{4,40})", "blocked", "卡住", 3),
    (r"(?:做完了|搞定了|完成了|跑通了|已经好了)\s*[:：]?\s*(.{4,40})", "completed", "已完成", 3),
    (r"(?:下一步|接下来)(?:要|就)?(?:做|搞)\s*[:：]?\s*(.{4,40})", "pending", "下一步", 2),
]

# 噪声：这些句子不该变成任务
NOISE = re.compile(
    r"^(?:我|你|他|她|它|这|那|什么|怎么|为什么|好的|嗯|哦|行|可以|是的|不是|"
    r"谢谢|辛苦|收到|明白|知道|无所谓|随便|算了)$"
)
# 纯提问不算任务
QUESTION = re.compile(r"[？?]$")


def log(*a):
    print(*a, flush=True)


def load_state() -> dict:
    if os.path.exists(STATE_PATH):
        try:
            with open(STATE_PATH, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {"done": {}}


def save_state(s: dict) -> None:
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(s, f, ensure_ascii=False, indent=1)


def scan_session_file(path: str) -> list:
    """从一份 projcache 会话文件里取 (turn_index, role, text) 列表。

    实测结构（2026-10-04 打开文件确认为准，不靠猜）：
        { "version": 7,
          "record": { "identity": {...},
                      "rows": { "turnOutline": { "ver":2, "seq":N,
                                                 "val": { "turns": [
                                                     {"turn":1, "seq":5,
                                                      "prompt":"用户说的",
                                                      "response":"AI 回的"}, ...]}},
                                "title": {"val": "任务系统"},
                                "goal":  {"val": {"current": {...}}} }}}

    ⚠️ 早先按 {turnOutline:{turns:[...]}} 找，实际多套了 record.rows.<x>.val 三层，
    于是扫了 150 份文件一个候选都没挖到 —— 所以这里**先取到再返回**，
    取不到就返回空让调用方跳过，绝不静默当成"没有任务"。
    """
    try:
        with open(path, "r", encoding="utf-8") as f:
            doc = json.load(f)
    except Exception:
        return []

    def dig(o, *ks):
        for k in ks:
            if isinstance(o, dict) and k in o:
                o = o[k]
            else:
                return None
        return o

    turns = []
    # 主路径：record.rows.turnOutline.val.turns
    arr = dig(doc, "record", "rows", "turnOutline", "val", "turns")
    if not isinstance(arr, list):
        # 兜底：不同版本可能少一层 val
        arr = dig(doc, "record", "rows", "turnOutline", "turns")
    if not isinstance(arr, list):
        return []

    for t in arr:
        if not isinstance(t, dict):
            continue
        i = t.get("turn", 0)
        p = t.get("prompt") or ""
        r = t.get("response") or ""
        if p:
            turns.append((i, "user", str(p)))
        if r:
            turns.append((i, "assistant", str(r)))
    return turns


def mine_text(text: str, source: str, turn: int) -> list:
    """一段文字 → 候选任务。返回 [{title,status,why,evidence}]"""
    out = []
    # 按句切开：任务句通常是独立一句
    for sent in re.split(r"[。；\n]", text):
        s = sent.strip()
        if not (4 <= len(s) <= 90):
            continue
        if NOISE.match(s) or QUESTION.search(s):
            continue
        for pat, status, why, weight in PATTERNS:
            m = re.search(pat, s)
            if not m:
                continue
            frag = (m.group(1) or "").strip(" ，,。.：:、-—")
            frag = re.sub(r"\s+", " ", frag)
            if len(frag) < 3:
                continue
            if NOISE.match(frag):
                continue
            out.append({
                "title": frag[:60],
                "status": status,
                "why": why,
                "weight": weight,
                "evidence": s[:200],
                "source": source,
                "turn": turn,
            })
            break   # 一句话最多命中一条
    return out


def existing_titles() -> set:
    """库里已有标题（含待确认的），用于去重。"""
    conn = G.connect()
    rows = conn.execute("SELECT title FROM nodes WHERE is_deleted=0").fetchall()
    conn.close()
    return {(r["title"] or "").strip() for r in rows}


def norm(s: str) -> str:
    """归一化：去标点空白 + 小写。旧系统用的是 bigram Jaccard，这里够用。"""
    return re.sub(r"[\s，,。.：:；;、\-—_（）()「」【】\[\]!！?？]", "", s).lower()


def bigrams(s: str) -> set:
    s = norm(s)
    return {s[i:i + 2] for i in range(len(s) - 1)} if len(s) > 1 else {s}


def similar(a: str, b: str, thr: float = 0.66) -> bool:
    """字符 bigram Jaccard 相似度。旧系统 task_sniffer 用的是 0.85，
    这里放低到 0.66 —— 因为这里的候选是从摘要里刮的，噪声更大，宁可多问一句。"""
    A, B = bigrams(a), bigrams(b)
    if not A or not B:
        return False
    j = len(A & B) / len(A | B)
    return j >= thr


def run(hours: int = 48, apply: bool = True, limit: int = 40) -> dict:
    state = load_state()
    done = state.setdefault("done", {})

    if not os.path.isdir(PROJCACHE):
        return {"ok": False, "error": f"projcache 不存在: {PROJCACHE}"}

    cutoff = datetime.now() - timedelta(hours=hours)
    files = []
    for fn in os.listdir(PROJCACHE):
        if not fn.endswith(".json"):
            continue
        p = os.path.join(PROJCACHE, fn)
        try:
            mt = datetime.fromtimestamp(os.path.getmtime(p))
        except OSError:
            continue
        if mt < cutoff:
            continue
        if done.get(fn) == os.path.getmtime(p):
            continue          # 这版扫过了
        files.append((p, fn, os.path.getmtime(p)))

    files.sort(key=lambda x: -x[2])
    known = existing_titles()
    cands, skipped_dup = [], 0

    for p, fn, mt in files:
        turns = scan_session_file(p)
        for turn, role, text in turns:
            if role != "user":
                continue      # ★ 只从"人说的话"里挖 —— AI 的任务列表不是主人的意图
            for c in mine_text(text, fn, turn):
                if any(similar(c["title"], t) for t in known):
                    skipped_dup += 1
                    continue
                if any(similar(c["title"], x["title"]) for x in cands):
                    skipped_dup += 1
                    continue
                cands.append(c)
        # ⚠️ 只有"真写库"那一趟才记账。dry-run 也记的话，
        #    跑过一次 --dry-run 之后真跑就一个文件都不扫了（实测踩过）。
        if apply:
            done[fn] = mt

    # 权重高的先来，免得低置信的挤掉高置信的
    cands.sort(key=lambda c: -c["weight"])
    cands = cands[:limit]

    if not apply:
        return {"ok": True, "dry_run": True, "scanned": len(files),
                "candidates": cands, "skipped_dup": skipped_dup}

    created = []
    actor = "miner"
    for c in cands:
        r = G.create_node({
            "title": c["title"],
            "body": f"（自动矿工从会话摘要里提出 · {c['why']}）\n\n原话：{c['evidence']}",
            "status": c["status"],
            "category": "🤖 自动发现",
            "evidence": c["evidence"],
            "origin_turn": f"{c['source']}#t{c['turn']}",
            "icon": "🤖",
            "tags": ["自动发现", c["why"]],
        }, actor=actor)
        # ★ create_node 对 actor='agent' 强制 pending=1；这里是 'miner'，
        #   同样必须强制 —— 显式再写一次，防止将来有人改 actor 绕过闸门。
        conn = G.connect()
        conn.execute("UPDATE nodes SET pending=1, actor=? WHERE id=?", (actor, r["id"]))
        conn.commit()
        conn.close()
        created.append({"id": r["id"], "title": c["title"], "why": c["why"]})

    save_state(state)
    return {"ok": True, "scanned": len(files), "created": len(created),
            "skipped_dup": skipped_dup, "items": created}


if __name__ == "__main__":
    dry = "--dry-run" in sys.argv
    hrs = 48
    for i, a in enumerate(sys.argv):
        if a == "--hours" and i + 1 < len(sys.argv):
            hrs = int(sys.argv[i + 1])
    res = run(hours=hrs, apply=not dry)
    print(json.dumps(res, ensure_ascii=False, indent=1))
