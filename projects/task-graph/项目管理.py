# -*- coding: utf-8 -*-
"""项目管理.py — 统一任务管理中心 · 项目层（projects 表 + 七阶段 + 结算）

任务书《DSH 统一任务管理中心重构与集成》第五、六阶段的数据面。

职责边界（和 图服务.py 的分工）：
  图服务.py  = HTTP 壳 + 旧任务 API（不动它的逻辑，只加 4 行路由委托）
  本文件     = 项目层的全部数据操作：
                 · projects 表 CRUD（七阶段框架 stage_plan JSON）
                 · 任务挂接（nodes.project_id / stage_no / task_type）
                 · 结算 settle()：纯规则、零模型 —— 输入结构化证据，程序算账
                 · 变更分级：低风险自动应用 / 高风险 needs_confirm（铁律 15 不开口子）

七阶段模型（任务书第六节，阶段名可按项目调整）：
  ① 基础准备 ② 核心功能建立 ③ 核心功能完善 ④ 系统整合
  ⑤ 测试与优化 ⑥ 完整产品化 ⑦ 最终验收与长期运行
  —— 主人 2026-10 前就在 XMind 里手写过这套（视频换脸系统分支），本实现照他的实样。

证据等级（任务书第六节）：
  verified   已实际验证（有命令输出/文件存在等硬证据）
  agent      Agent 报告通过
  implemented仅完成代码或实施
  planned    仅有计划
  unknown    未验证或证据冲突

阶段百分比可回退但必须记原因（changesets 表）。
整体完成度按各阶段工作量加权（stage_plan 里每个阶段带 weight，默认等权），
不做简单平均 —— 任务书明确要求。
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import uuid
from datetime import datetime

import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

DB = os.path.join(HERE, "graph.db")

DEFAULT_STAGES = [
    "基础准备", "核心功能建立", "核心功能完善", "系统整合",
    "测试与优化", "完整产品化", "最终验收与长期运行",
]
EVIDENCE_LEVELS = ["verified", "agent", "implemented", "planned", "unknown"]

# 高风险变更 → 必须人确认（needs_confirm），对应任务书第五节"页面五"
HIGH_RISK_KINDS = {"stage_complete", "stage_rollback", "goal_change",
                   "promote_sideline", "reclassify", "project_close"}


def connect():
    con = sqlite3.connect(DB, timeout=15)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys=ON")
    return con


def now():
    return datetime.now().isoformat(timespec="seconds")


def _slug(name: str) -> str:
    """项目 ID：p-<名称哈希前8>，稳定可复现（同任务书"稳定项目 ID"）"""
    h = uuid.uuid5(uuid.NAMESPACE_URL, "dsh-task-center/" + name).hex[:8]
    return "p-" + h


def ensure_tables():
    """建 projects / changesets 表 + nodes 三列。幂等，可重复跑。"""
    con = connect()
    cur = con.cursor()
    cur.execute("""CREATE TABLE IF NOT EXISTS projects(
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        goal TEXT DEFAULT '',
        stage_plan TEXT NOT NULL,      -- JSON: [{name, cond, weight, pct}]
        current_stage INTEGER DEFAULT 0,
        overall REAL DEFAULT 0,
        xmind_path TEXT DEFAULT '',
        sync_state TEXT DEFAULT 'ok',  -- ok | pending | failed
        sync_note TEXT DEFAULT '',
        session_id TEXT DEFAULT '',
        is_deleted INTEGER DEFAULT 0,
        created_at TEXT, updated_at TEXT)""")
    cols = {r[1] for r in cur.execute("PRAGMA table_info(nodes)")}
    for col, ddl in [("project_id", "TEXT DEFAULT ''"),
                     ("stage_no", "INTEGER DEFAULT -1"),
                     ("task_type", "TEXT DEFAULT 'sub'")]:
        if col not in cols:
            cur.execute(f"ALTER TABLE nodes ADD COLUMN {col} {ddl}")
    cur.execute("""CREATE TABLE IF NOT EXISTS changesets(
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        kind TEXT NOT NULL,            -- settle_* / confirm_*
        risk TEXT NOT NULL,             -- low | high
        status TEXT NOT NULL,          -- applied | needs_confirm | rejected | failed
        summary TEXT DEFAULT '',
        detail TEXT DEFAULT '',        -- JSON：本次全部变更明细
        evidence TEXT DEFAULT '',      -- JSON：证据原文与等级
        reason TEXT DEFAULT '',        -- 回退/拒绝原因（任务书：回退必须记原因）
        actor TEXT DEFAULT 'agent-settle',
        created_at TEXT, decided_at TEXT)""")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_nodes_project ON nodes(project_id)")
    cur.execute("CREATE INDEX IF NOT EXISTS idx_changesets_proj ON changesets(project_id)")
    con.commit()
    con.close()


# ── 读 ────────────────────────────────────────────────────────────────

def row2proj(r) -> dict:
    p = dict(r)
    p["stage_plan"] = json.loads(p["stage_plan"])
    return p


def get_projects(only_live=True) -> list:
    con = connect()
    q = "SELECT * FROM projects" + (" WHERE is_deleted=0" if only_live else "")
    rows = [row2proj(r) for r in con.execute(q + " ORDER BY updated_at DESC")]
    for p in rows:
        p["task_count"] = con.execute(
            "SELECT COUNT(*) FROM nodes WHERE project_id=? AND is_deleted=0",
            (p["id"],)).fetchone()[0]
    con.close()
    return rows


def get_project(pid: str) -> dict | None:
    con = connect()
    r = con.execute("SELECT * FROM projects WHERE id=?", (pid,)).fetchone()
    if not r:
        con.close()
        return None
    p = row2proj(r)
    p["tasks"] = [dict(t) for t in con.execute(
        "SELECT id,title,status,progress,pending,stage_no,task_type,blocking_reason,"
        "evidence,session_id FROM nodes WHERE project_id=? AND is_deleted=0 "
        "ORDER BY stage_no, created_at", (pid,))]
    p["changesets"] = [dict(c) for c in con.execute(
        "SELECT * FROM changesets WHERE project_id=? ORDER BY rowid DESC LIMIT 50", (pid,))]
    con.close()
    return p


# ── 写：新建项目（Skill 模式 A 的落库动作） ─────────────────────────────

def create_project(name: str, goal: str = "", stages: list | None = None,
                   weights: list | None = None, conds: list | None = None,
                   session_id: str = "") -> dict:
    """stages 允许按项目改名（任务书：阶段名可调、推进逻辑保留）。
    conds[i] = 第 i 阶段的完成条件（任务书：每阶段必须保存完成条件）。"""
    stages = stages or DEFAULT_STAGES
    if len(stages) < 1:
        raise ValueError("至少要有一个阶段")
    plan = []
    for i, sname in enumerate(stages):
        plan.append({
            "name": sname,
            "cond": (conds[i] if conds and i < len(conds) and conds[i] else ""),
            "weight": (weights[i] if weights and i < len(weights) else 1.0),
            "pct": 0.0,
        })
    pid = _slug(name)
    con = connect()
    old = con.execute("SELECT id, is_deleted FROM projects WHERE id=?", (pid,)).fetchone()
    if old:
        con.close()
        return {"ok": False, "error": f"项目「{name}」已存在（{old['id']}）。"
                "Skill 模式 A 要求：已存在则关联现有项目，不许重复建。"
                "用 get_project 读旧项目继续。", "existing_id": pid}
    con.execute("""INSERT INTO projects
        (id,name,goal,stage_plan,current_stage,overall,xmind_path,sync_state,
         sync_note,session_id,is_deleted,created_at,updated_at)
        VALUES (?,?,?,?,0,0,'','ok','',?,0,?,?)""",
        (pid, name, goal, json.dumps(plan, ensure_ascii=False), session_id, now(), now()))
    _event(con, None, "project_created", "", pid, actor="agent-skill")
    con.commit(); con.close()
    return {"ok": True, "project_id": pid}


def attach_task(pid: str, node_id: str, stage_no: int = -1,
                task_type: str = "sub") -> dict:
    """把已有任务挂进项目。task_type: main/sub/sideline/indep（任务书第六节）。
    支线升级为主线 = 改 task_type，保留同一 node（不复制新任务）。"""
    con = connect()
    n = con.execute("SELECT id, project_id FROM nodes WHERE id=? AND is_deleted=0",
                    (node_id,)).fetchone()
    if not n:
        con.close()
        return {"ok": False, "error": f"任务 {node_id} 不存在"}
    if n["project_id"] and n["project_id"] != pid:
        con.close()
        return {"ok": False, "error": f"任务 {node_id} 已属于项目 {n['project_id']}，"
                "先解挂再挂（防重复归档）。"}
    con.execute("UPDATE nodes SET project_id=?, stage_no=?, task_type=?, updated_at=? "
                "WHERE id=?", (pid, stage_no, task_type, now(), node_id))
    _event(con, node_id, "project_attach", "", f"{pid}#s{stage_no} as {task_type}",
           actor="agent-skill")
    con.commit(); con.close()
    return {"ok": True}


# ── 结算（Skill 模式 B / 标签页「更新进度」按钮共用的核心） ────────────

def _event(con, node_id, kind, from_val, to_val, actor="agent-settle"):
    con.execute("INSERT INTO events(node_id, edge_id, actor, kind, from_val, to_val, ts) "
                "VALUES (?,?,?,?,?,?,?)",
                (node_id, None, actor, kind, from_val or "", to_val or "", now()))


def _recalc_stage_pcts(con, pid: str, plan: list) -> list:
    """阶段完成度 = 该阶段（及之前阶段）挂接任务按权重*证据系数的加权完成率。
    证据系数（任务书第六节）：verified=1.0, agent=0.8, implemented=0.6,
    planned=0.2, unknown=0.0 —— 只有 verified 才能把阶段算到 100%。
    之前全部完成的阶段按 100% 锁定（阶段推进的常规语义）。"""
    rows = con.execute("""SELECT stage_no, progress, evidence, status, task_type FROM nodes
        WHERE project_id=? AND is_deleted=0 AND stage_no>=0
          AND task_type NOT IN ('sideline','indep')""", (pid,)).fetchall()
    ev_factor = {"verified": 1.0, "agent": 0.8, "implemented": 0.6,
                 "planned": 0.2, "unknown": 0.0}
    # 逐阶段算
    for i, st in enumerate(plan):
        if i < _locked_before(con, pid):
            st["pct"] = 100.0
            continue
        stage_rows = [r for r in rows if r["stage_no"] == i]
        if not stage_rows:
            continue  # 无任务的阶段保持原值（不许凭空造百分比）
        total_w, done_w = 0.0, 0.0
        for r in stage_rows:
            w = 1.0
            try:
                ev = json.loads(r["evidence"] or "{}")
                lv = ev.get("level", "unknown")
            except Exception:
                lv = "unknown"
            f = ev_factor.get(lv, 0.0)
            prog = r["progress"] or 0
            if r["status"] == "DONE" and lv != "verified":
                prog = min(prog, 95)  # DONE 但证据不足 → 不算满（任务书：不得错误标记完成）
            total_w += w
            done_w += w * (prog / 100.0) * (f if prog >= 100 else
                                            max(f, 0.5 if prog > 0 else 0))
            # 未完成时证据系数打折但保留进度直觉；completed 阶段由锁定逻辑管
        st["pct"] = round(100.0 * done_w / total_w, 1) if total_w else st["pct"]
    return plan


def _locked_before(con, pid: str) -> int:
    """current_stage 之前的阶段视为已锁定 100%（推进语义）。
    回退时 current_stage 本身变小 → 锁定范围跟着变，原阶段 pct 由任务重算。"""
    r = con.execute("SELECT current_stage FROM projects WHERE id=?", (pid,)).fetchone()
    return r["current_stage"] if r else 0


def settle(pid: str, evidences: list, actor: str = "agent-skill",
           apply_safe: bool = True) -> dict:
    """结算主入口。evidences = [{node_id, done:bool, progress:int, note,
    evidence_level, blocked:bool, reason}]（Skill 从对话里提取后结构化传来）。

    纯程序规则（零模型调用）：
      ① 匹配任务 → 去重（progress 相同且无新证据的跳过）
      ② 应用低风险：进度推进 / done 且证据 verified / 阻塞标注
      ③ 重算各阶段 pct + 整体（加权）
      ④ 阶段推进判定：当前阶段 pct>=100 且全部任务 done+verified → 提议推进（高风险需确认）
      ⑤ 输出 changeset：applied 明细 + needs_confirm 清单
    """
    con = connect()
    p = con.execute("SELECT * FROM projects WHERE id=? AND is_deleted=0", (pid,)).fetchone()
    if not p:
        con.close()
        return {"ok": False, "error": f"项目 {pid} 不存在"}
    plan = json.loads(p["stage_plan"])
    changed, skipped, needs_confirm = [], [], []

    for ev in evidences:
        nid = ev.get("node_id")
        r = con.execute("""SELECT id,title,status,progress,pending,evidence,stage_no
                           FROM nodes WHERE id=? AND project_id=? AND is_deleted=0""",
                        (nid, pid)).fetchone()
        if not r:
            skipped.append({"node_id": nid, "why": "不在本项目或不存在"})
            continue
        new_prog = max(0, min(100, int(ev.get("progress", r["progress"] or 0))))
        lvl = ev.get("evidence_level", "agent")
        if lvl not in EVIDENCE_LEVELS:
            lvl = "agent"
        if ev.get("blocked"):
            if r["status"] != "BLOCKED":
                con.execute("UPDATE nodes SET status='BLOCKED', blocking_reason=?, "
                            "updated_at=? WHERE id=?",
                            (ev.get("reason", ""), now(), nid))
                _event(con, nid, "settle_blocked", r["status"], "BLOCKED", actor)
                changed.append({"node_id": nid, "what": "blocked",
                                "reason": ev.get("reason", "")})
            continue
        # 去重：同进度同证据等级且不 done → 跳过（任务书：重复证据不重算）
        if new_prog == (r["progress"] or 0) and not ev.get("done"):
            old_ev = {}
            try:
                old_ev = json.loads(r["evidence"] or "{}")
            except Exception:
                pass
            if old_ev.get("level") == lvl:
                skipped.append({"node_id": nid, "why": "无新证据，保持原状"})
                continue
        # 进度只前进？—— 任务书允许回退但须记原因；低风险回退带 reason 即应用
        if new_prog < (r["progress"] or 0) and not ev.get("reason"):
            skipped.append({"node_id": nid, "why": f"进度回退 {r['progress']}→{new_prog} "
                            "但未给原因；补 reason 后重报"})
            continue
        note = ev.get("note", "")
        new_ev = json.dumps({"level": lvl, "text": note[:500],
                             "at": now()}, ensure_ascii=False)
        status = r["status"]
        if ev.get("done") and lvl == "verified":
            status = "DONE"
            new_prog = 100
        elif ev.get("done"):
            # done 但证据不足 → 不标 DONE、不封顶（任务书：不得错误标记完成）。
            # 记 95 = "agent 说完成但未验证"，阶段计算侧还会再按证据打折。
            status = "ACTIVE"
            new_prog = max(new_prog, 95)
        con.execute("UPDATE nodes SET progress=?, status=?, evidence=?, updated_at=? "
                    "WHERE id=?", (new_prog, status, new_ev, now(), nid))
        _event(con, nid, "settle_progress", str(r["progress"] or 0), str(new_prog), actor)
        changed.append({"node_id": nid, "what": "progress",
                        "from": r["progress"] or 0, "to": new_prog,
                        "status": status, "evidence_level": lvl})

    # 阶段重算
    plan = _recalc_stage_pcts(con, pid, plan)
    cur_stage = p["current_stage"]
    st = plan[cur_stage] if cur_stage < len(plan) else None
    stage_hint = None
    if st and st["pct"] >= 100:
        # 支线/独立任务不计入主线阶段完成度（任务书第六节：
        # 默认不将支线工作量计入主线完成度；预检③专项）
        rows = con.execute("""SELECT COUNT(*) c FROM nodes WHERE project_id=?
            AND stage_no=? AND is_deleted=0
            AND task_type NOT IN ('sideline','indep')""", (pid, cur_stage)).fetchone()
        ok = con.execute("""SELECT COUNT(*) c FROM nodes WHERE project_id=?
            AND stage_no=? AND is_deleted=0 AND status='DONE'
            AND task_type NOT IN ('sideline','indep')""",
            (pid, cur_stage)).fetchone()["c"]
        if rows["c"] > 0 and ok == rows["c"]:
            stage_hint = {"kind": "stage_complete", "stage": cur_stage,
                          "name": st["name"],
                          "msg": f"阶段「{st['name']}」全部任务完成，建议推进到下一阶段。"}
            needs_confirm.append(stage_hint)
    overall = round(sum(s["pct"] * s.get("weight", 1.0) for s in plan)
                     / sum(s.get("weight", 1.0) for s in plan), 1)

    cs_id = "c-" + uuid.uuid4().hex[:10]
    detail = json.dumps({"changed": changed, "skipped": skipped,
                         "stage_pcts": [s["pct"] for s in plan], "overall": overall,
                         "needs_confirm": needs_confirm}, ensure_ascii=False)
    risk = "high" if needs_confirm else "low"
    # ⚠️ 有高风险项 → 整个 changeset 挂 needs_confirm 等人拍板（铁律 15）；
    #   低风险部分（进度/阻塞）已实时应用，拍板只管阶段推进这一项。
    status_cs = "needs_confirm" if needs_confirm else "applied"
    con.execute("""INSERT INTO changesets(id,project_id,kind,risk,status,summary,detail,
        evidence,reason,actor,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (cs_id, pid, "settle", risk, status_cs,
         f"{len(changed)} 项更新，整体 {p['overall']}%→{overall}%",
         detail, json.dumps(evidences, ensure_ascii=False)[:4000], "", actor, now()))
    con.execute("UPDATE projects SET stage_plan=?, overall=?, updated_at=? WHERE id=?",
                (json.dumps(plan, ensure_ascii=False), overall, now(), pid))
    _event(con, None, "settle_run", str(p["overall"]), str(overall), actor)
    con.commit(); con.close()
    return {"ok": True, "changeset": cs_id, "changed": changed, "skipped": skipped,
            "stage_pcts": [s["pct"] for s in plan], "overall": overall,
            "needs_confirm": needs_confirm}


def decide(cs_id: str, accept: bool, reason: str = "",
           actor: str = "human") -> dict:
    """人对 needs_confirm 的变更集拍板。拒绝也留痕（rejected + reason）。
    阶段推进被接受 → current_stage 前移并锁定前段 100%。"""
    con = connect()
    r = con.execute("SELECT * FROM changesets WHERE id=?", (cs_id,)).fetchone()
    if not r or r["status"] != "needs_confirm":
        con.close()
        return {"ok": False, "error": "变更集不存在或不在待确认状态"}
    pid = r["project_id"]
    if accept:
        p = con.execute("SELECT stage_plan, current_stage FROM projects WHERE id=?",
                        (pid,)).fetchone()
        plan = json.loads(p["stage_plan"])
        cur = p["current_stage"]
        if cur + 1 < len(plan):
            con.execute("UPDATE projects SET current_stage=?, updated_at=? WHERE id=?",
                        (cur + 1, now(), pid))
            _event(con, None, "stage_advance", str(cur), str(cur + 1), actor)
            for i in range(cur + 1):
                plan[i]["pct"] = 100.0
            con.execute("UPDATE projects SET stage_plan=? WHERE id=?",
                        (json.dumps(plan, ensure_ascii=False), pid))
        con.execute("UPDATE changesets SET status='applied', decided_at=?, reason=? "
                    "WHERE id=?", (now(), reason, cs_id))
    else:
        con.execute("UPDATE changesets SET status='rejected', decided_at=?, reason=? "
                    "WHERE id=?", (now(), reason or "主人拒绝", cs_id))
        _event(con, None, "changeset_rejected", cs_id, reason, actor)
    con.commit(); con.close()
    return {"ok": True, "accepted": accept}


def update_stage(pid: str, stage_no: int, patch: dict,
                 actor: str = "agent-skill") -> dict:
    """更新某阶段的规划层信息（页面「左7卡+右详情」的数据源，2026-10-20）。

    patch 允许的字段：
      name     阶段改名（一般不动）
      brief    该阶段方向说明（大目标确认后写上）
      branches 支线树（最多三层：阶段→支线→子任务）：
               [{title, note, pct, done, children:[{title, pct, done}]}]
      history_add  追加一条改版历史 {old, new, reason}（ts 自动补）

    自动行为：brief 变化时自动记一条改版历史（主人 2026-10-20 要求：
    中间方向改动，可展开看到之前什么方向、为什么改）。
    铁律 15：本函数只写规划层，不碰 pct / current_stage / overall ——
    那三样只能走 settle()/decide() 结算通道，AI 不得直接改百分比。
    """
    con = connect()
    p = con.execute("SELECT stage_plan FROM projects WHERE id=? AND is_deleted=0",
                    (pid,)).fetchone()
    if not p:
        con.close()
        return {"ok": False, "error": f"项目 {pid} 不存在"}
    plan = json.loads(p["stage_plan"])
    if not (0 <= stage_no < len(plan)):
        con.close()
        return {"ok": False, "error": f"阶段号 {stage_no} 越界（共 {len(plan)} 阶段）"}
    st = plan[stage_no]
    old_brief = st.get("brief", "")
    new_brief = patch.get("brief")
    auto_hist = None
    if new_brief is not None and new_brief != old_brief and old_brief:
        auto_hist = {"ts": now(), "old": old_brief[:300], "new": new_brief[:300],
                     "reason": str(patch.get("brief_reason", "") or "")[:300]}
    if new_brief is not None:
        st["brief"] = new_brief
    if "name" in patch and str(patch["name"]).strip():
        st["name"] = str(patch["name"]).strip()[:60]
    if "branches" in patch:
        br = patch["branches"]
        if not isinstance(br, list):
            con.close()
            return {"ok": False, "error": "branches 必须是数组"}

        def _norm_children(cs):
            out = []
            for c in (cs or [])[:12]:   # 每层支线最多 12 条，防滥用
                if not isinstance(c, dict) or not str(c.get("title", "")).strip():
                    continue
                out.append({"title": str(c["title"])[:120],
                            "note": str(c.get("note", ""))[:300],
                            "pct": max(0, min(100, int(c.get("pct", 0) or 0))),
                            "done": bool(c.get("done", False))})
            return out

        cleaned = []
        for b in br[:12]:
            if not isinstance(b, dict) or not str(b.get("title", "")).strip():
                continue
            cleaned.append({
                "title": str(b["title"])[:120],
                "note": str(b.get("note", ""))[:300],
                "pct": max(0, min(100, int(b.get("pct", 0) or 0))),
                "done": bool(b.get("done", False)),
                "children": _norm_children(b.get("children")),
            })
        st["branches"] = cleaned      # 三层到顶：children 由 _norm_children 拍平
    if patch.get("history_add"):
        h = patch["history_add"]
        st.setdefault("history", []).append(
            {"ts": now(), "old": str(h.get("old", ""))[:300],
             "new": str(h.get("new", ""))[:300],
             "reason": str(h.get("reason", ""))[:300]})
    if auto_hist:
        st.setdefault("history", []).append(auto_hist)
    st["history"] = (st.get("history") or [])[-20:]   # 历史只留最近 20 条
    con.execute("UPDATE projects SET stage_plan=?, updated_at=? WHERE id=?",
                (json.dumps(plan, ensure_ascii=False), now(), pid))
    _event(con, None, "stage_plan_update", "", f"{pid}#s{stage_no}", actor)
    con.commit(); con.close()
    return {"ok": True, "stage": stage_no,
            "brief": st.get("brief", ""), "branches": st.get("branches", []),
            "history": st.get("history", [])}


def rollback_stage(pid: str, to_stage: int, reason: str = "",
                    actor: str = "human") -> dict:
    """阶段回退（任务书验收场景 6：已完成阶段出新 Bug 允许回退，必须记原因）。
    人触发（标签页按钮/Skill 明示），不进自动结算。"""
    if not reason.strip():
        return {"ok": False, "error": "回退必须写原因（任务书第六节）"}
    con = connect()
    p = con.execute("SELECT stage_plan, current_stage FROM projects WHERE id=?",
                    (pid,)).fetchone()
    if not p:
        con.close()
        return {"ok": False, "error": f"项目 {pid} 不存在"}
    if not (0 <= to_stage < len(json.loads(p["stage_plan"]))):
        con.close()
        return {"ok": False, "error": "目标阶段号越界"}
    old = p["current_stage"]
    con.execute("UPDATE projects SET current_stage=?, updated_at=? WHERE id=?",
                (to_stage, now(), pid))
    _event(con, None, "stage_rollback", str(old), str(to_stage), actor)
    con.execute("""INSERT INTO changesets(id,project_id,kind,risk,status,summary,detail,
        evidence,reason,actor,created_at,decided_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        ("c-" + uuid.uuid4().hex[:10], pid, "stage_rollback", "high", "applied",
         f"阶段回退 {old}→{to_stage}", "[]", "", reason, actor, now(), now()))
    con.commit(); con.close()
    return {"ok": True, "from": old, "to": to_stage, "reason": reason}
