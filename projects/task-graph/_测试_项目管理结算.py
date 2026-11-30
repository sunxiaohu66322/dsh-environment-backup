# -*- coding: utf-8 -*-
"""_测试_项目管理结算.py — 结算链路端到端测试（隔离：建临时项目 → 全链路 → 清理）

覆盖任务书第九节的场景 1/3/4/5/6/10：
  S1  新建项目并保存初始任务
  S3  根据新证据更新数据库
  S4  阶段 100% 后推进下一阶段
  S5  agent 报通过但证据不足 → 不标完成
  S6  阶段回退（带原因）
  S10 连续两次结算不产生重复任务
"""
import json
import sqlite3
import sys

import 项目管理 as PM

DB = PM.DB
PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(f"  [{'PASS' if cond else 'FAIL'}] {name}" + (f" — {detail}" if detail and not cond else ""))


def make_node(con, nid, title):
    con.execute("INSERT INTO nodes(id,title,status,progress,pending,actor,created_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?)", (nid, title, "ACTIVE", 0, 1, "agent-skill", PM.now(), PM.now()))


def cleanup(con, pid):
    con.execute("UPDATE projects SET is_deleted=1 WHERE id=?", (pid,))
    con.execute("UPDATE nodes SET is_deleted=1 WHERE project_id=?", (pid,))


con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row

TPID = None
try:
    # ── S1 新建项目 ──
    print("S1 新建项目")
    r = PM.create_project("__测试项目__", goal="验收结算链路",
                          conds=["环境就绪", "核心跑通"])
    check("建项目成功", r.get("ok"), str(r))
    TPID = r.get("project_id")

    r2 = PM.create_project("__测试项目__")
    check("同名项目拒绝重复建", not r2.get("ok") and r2.get("existing_id") == TPID)
    con.commit()

    # 建测试任务挂进项目（pending=1 模拟 AI 建的卡）
    test_nodes = []
    for i in range(3):
        nid = "t-test-%02d" % i
        make_node(con, nid, f"测试任务{i}")
        test_nodes.append(nid)
    con.commit()
    for i, nid in enumerate(test_nodes):
        r = PM.attach_task(TPID, nid, stage_no=0, task_type="main" if i == 0 else "sub")
        assert r["ok"], r
    con.commit()
    p = PM.get_project(TPID)
    check("任务挂接 3 条", len(p["tasks"]) == 3)

    # ── S10 连续两次结算不产生重复任务 ──
    print("S10 连续结算幂等")
    ev1 = [{"node_id": test_nodes[0], "progress": 50, "note": "完成一半", "evidence_level": "verified"}]
    r = PM.settle(TPID, ev1)
    check("第一次结算 1 项更新", len(r["changed"]) == 1, str(r))
    r = PM.settle(TPID, ev1)  # 同样证据再来一次
    check("重复证据被跳过", len(r["skipped"]) >= 1 and len(r["changed"]) == 0, str(r))
    p = PM.get_project(TPID)
    check("任务数仍为 3（无重复）", len(p["tasks"]) == 3)

    # ── S5 agent 报通过但证据不足 → 不错误标记完成 ──
    print("S5 证据不足不标完成")
    r = PM.settle(TPID, [{"node_id": test_nodes[1], "done": True,
                          "note": "agent 说好了", "evidence_level": "agent"}])
    t1 = [t for t in PM.get_project(TPID)["tasks"] if t["id"] == test_nodes[1]][0]
    check("done+agent 证据 → progress 封顶 95 不算 100", t1["progress"] == 95 and t1["status"] != "DONE",
          f"progress={t1['progress']} status={t1['status']}")

    # ── S3+S4 全 verified 完成 → 阶段 100% → 需要确认 → 接受 → 推进 ──
    print("S3/S4 新证据更新 + 阶段推进")
    evs = [{"node_id": nid, "done": True, "progress": 100,
            "note": "实测通过", "evidence_level": "verified"} for nid in test_nodes]
    r = PM.settle(TPID, evs)
    check("阶段0 pct=100", r["stage_pcts"][0] == 100.0, str(r["stage_pcts"]))
    check("产生 stage_complete 待确认", any(n["kind"] == "stage_complete" for n in r["needs_confirm"]),
          str(r["needs_confirm"]))
    cs = [c for c in PM.get_project(TPID)["changesets"] if c["status"] == "needs_confirm"]
    check("变更集 needs_confirm 在库", len(cs) >= 1)
    r = PM.decide(cs[-1]["id"], accept=True, reason="验收推进")
    check("确认后 current_stage=1", PM.get_project(TPID)["current_stage"] == 1)
    # 推进后阶段0锁定100%
    p = PM.get_project(TPID)
    check("阶段0锁定 100%", p["stage_plan"][0]["pct"] == 100.0)

    # ── S6 阶段回退（带原因）── 先回退解锁，S7 才能在阶段0上做「主线降进度」
    print("S6 阶段回退")
    r = PM.rollback_stage(TPID, to_stage=0, reason="验收场景6：已完成阶段出新bug")
    check("回退成功", r.get("ok") and PM.get_project(TPID)["current_stage"] == 0, str(r))
    r = PM.rollback_stage(TPID, to_stage=0, reason="")
    check("无原因回退被拒绝", not r.get("ok"))

    # ── S7 支线隔离（任务书预检③：sideline 不进主线完成度）──
    # 必须在回退解锁后测：锁定状态下阶段pct=100是推进语义，不是污染。
    print("S7 支线隔离")
    # 基线：回退后重算，主线3条全 verified+DONE → 阶段0应回 100
    PM.settle(TPID, [])   # 空结算只触发重算
    base_pct = PM.get_project(TPID)["stage_plan"][0]["pct"]
    check("回退后主线重算=100（基线）", base_pct == 100.0, f"base={base_pct}")

    sid = "t-test-sid"
    make_node(con, sid, "支线任务")
    con.commit()
    PM.attach_task(TPID, sid, stage_no=0, task_type="sideline")
    con.commit()
    # ① 支线推进不改主线pct
    r = PM.settle(TPID, [{"node_id": sid, "progress": 80,
                          "note": "支线推进", "evidence_level": "verified"}])
    p = PM.get_project(TPID)
    check("支线80%不改主线阶段pct",
          p["stage_plan"][0]["pct"] == 100.0,
          f"主线pct 100 -> {p['stage_plan'][0]['pct']}")
    # ② 支线100%+verified 也不算主线完成
    PM.settle(TPID, [{"node_id": sid, "done": True, "progress": 100,
                      "note": "支线完成", "evidence_level": "verified"}])
    p = PM.get_project(TPID)
    check("支线100%仍不进主线pct",
          p["stage_plan"][0]["pct"] == 100.0,
          f"主线pct={p['stage_plan'][0]['pct']}")
    # ③ 决定性对照：主线降进度 → pct 必须跟着降；支线再满也拉不回来
    r = PM.settle(TPID, [{"node_id": test_nodes[0], "progress": 40,
                          "note": "主线降进度", "evidence_level": "verified",
                          "reason": "S7对照：验证支线不参与主线重算"}])
    p = PM.get_project(TPID)
    check("主线降进度pct跟着降（支线拉不回）",
          p["stage_plan"][0]["pct"] < 100.0,
          f"主线pct={p['stage_plan'][0]['pct']}（期望 <100：40/100/100 加权≈80）")
    # ④ 支线满进度不触发 stage_complete：主线降了但支线全 DONE，
    #    若支线被计入「全部完成判定」会误报 —— 现在不应报
    check("主线未全完成→无stage_complete误报",
          not any(n["kind"] == "stage_complete" for n in r.get("needs_confirm", [])),
          str(r.get("needs_confirm")))
    # ⑤ 独立项目任务同样隔离
    indep = "t-test-ind"
    make_node(con, indep, "独立项目任务")
    con.commit()
    PM.attach_task(TPID, indep, stage_no=0, task_type="indep")
    con.commit()
    PM.settle(TPID, [{"node_id": indep, "done": True, "progress": 100,
                      "note": "独立任务完成", "evidence_level": "verified"}])
    p = PM.get_project(TPID)
    check("独立任务不进主线阶段pct",
          p["stage_plan"][0]["pct"] < 100.0,
          f"主线pct={p['stage_plan'][0]['pct']}（应保持<100）")

    # 回退后 events 里有记录（S7 产生多条 settle_run，窗口放宽到 40 条）
    ev_kinds = [e["kind"] for e in con.execute(
        "SELECT kind FROM events WHERE node_id IS NULL ORDER BY rowid DESC LIMIT 40")]
    check("events 留痕(stage_advance/rollback)", "stage_advance" in ev_kinds or "stage_rollback" in ev_kinds,
          str(ev_kinds))

    print(f"\n通过 {len(PASS)} / {len(PASS) + len(FAIL)}")
    if FAIL:
        print("失败项:", FAIL)
finally:
    if TPID:
        cleanup(con, TPID)
        con.execute("DELETE FROM changesets WHERE project_id=?", (TPID,))
        con.execute("DELETE FROM projects WHERE id=?", (TPID,))
        con.execute("DELETE FROM nodes WHERE id LIKE 't-test-%'")
        con.execute("DELETE FROM events WHERE kind IN ('project_created','settle_progress','settle_blocked','settle_run','stage_advance','stage_rollback','changeset_rejected','project_attach') AND ts > datetime('now','-1 hour')")
        con.commit()
    con.close()

    sys.exit(1 if FAIL else 0)

