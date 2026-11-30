# -*- coding: utf-8 -*-
"""_验收_GUI_辅助.py — GUI e2e 的数据辅助（setup / sideline / settle_full / cleanup）

用法:
    python _验收_GUI_辅助.py setup          # 建测试项目 + 2 任务，首个结算 50%
    python _验收_GUI_辅助.py sideline       # 加支线任务并推进 80%（验支线隔离）
    python _验收_GUI_辅助.py settle_full    # 主线全 verified 100% → 产生待确认推进
    python _验收_GUI_辅助.py cleanup        # 清干净（项目/任务/变更集/事件）
输出: 最后一行 JSON。
"""
import json
import sqlite3
import sys

import 项目管理 as PM

DB = PM.DB
NAME = "__GUI验收项目__"
NODES = ["t-gui-01", "t-gui-02"]


def make_node(con, nid, title):
    con.execute("INSERT INTO nodes(id,title,status,progress,pending,actor,created_at,updated_at) "
                "VALUES (?,?,?,?,?,?,?,?)", (nid, title, "ACTIVE", 0, 1, "agent-skill", PM.now(), PM.now()))


def counts():
    con = sqlite3.connect(DB)
    n_proj = con.execute("SELECT COUNT(*) FROM projects").fetchone()[0]
    n_node = con.execute("SELECT COUNT(*) FROM nodes WHERE is_deleted=0").fetchone()[0]
    con.close()
    return {"projects": n_proj, "nodes": n_node}


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    out = {"ok": False, "mode": mode}
    try:
        if mode == "setup":
            r = PM.create_project(NAME, goal="GUI 验收：检查七阶段路线图渲染",
                                  conds=["环境就绪"], session_id="session-e2e-gui")
            assert r.get("ok"), r
            pid = r["project_id"]
            for nid in NODES:
                make_node(con, nid, "GUI验收任务" + nid[-2:])
            con.commit()
            PM.attach_task(pid, NODES[0], stage_no=0, task_type="main")
            PM.attach_task(pid, NODES[1], stage_no=0, task_type="sub")
            r = PM.settle(pid, [{"node_id": NODES[0], "progress": 50, "note": "GUI 验收 50%",
                                 "evidence_level": "verified"}])
            assert r.get("ok"), r
            out.update(ok=True, pid=pid, stage_pct=r.get("stage_pcts"), **counts())

        elif mode == "sideline":
            pid = con.execute("SELECT id FROM projects WHERE name=?", (NAME,)).fetchone()[0]
            make_node(con, "t-gui-sid", "GUI验收支线")
            con.commit()
            PM.attach_task(pid, "t-gui-sid", stage_no=0, task_type="sideline")
            r = PM.settle(pid, [{"node_id": "t-gui-sid", "progress": 80, "note": "支线推进 80%",
                                 "evidence_level": "verified"}])
            assert r.get("ok"), r
            p = PM.get_project(pid)
            out.update(ok=True, stage0_pct_after_sideline=p["stage_plan"][0]["pct"], **counts())

        elif mode == "settle_full":
            pid = con.execute("SELECT id FROM projects WHERE name=?", (NAME,)).fetchone()[0]
            evs = [{"node_id": nid, "done": True, "progress": 100, "note": "GUI 验收实测通过",
                    "evidence_level": "verified"} for nid in NODES]
            r = PM.settle(pid, evs)
            assert r.get("ok"), r
            cs = [c for c in PM.get_project(pid)["changesets"] if c["status"] == "needs_confirm"]
            out.update(ok=True, needs_confirm=len(cs), changeset=cs[-1]["id"] if cs else None, **counts())

        elif mode == "cleanup":
            pids = [row[0] for row in con.execute("SELECT id FROM projects WHERE name LIKE '%GUI验收%'")]
            for pid in pids:
                con.execute("DELETE FROM changesets WHERE project_id=?", (pid,))
                con.execute("DELETE FROM nodes WHERE project_id=?", (pid,))
                con.execute("DELETE FROM projects WHERE id=?", (pid,))
            con.execute("DELETE FROM nodes WHERE id LIKE 't-gui-%'")
            con.execute("DELETE FROM events WHERE kind IN ('project_created','settle_progress','settle_blocked',"
                        "'settle_run','stage_advance','stage_rollback','changeset_rejected','project_attach') "
                        "AND ts > datetime('now','-2 hour')")
            con.commit()
            out.update(ok=True, removed_projects=pids, **counts())

        elif mode == "counts":
            out.update(ok=True, **counts())
        else:
            out["error"] = "未知模式 " + mode
    finally:
        con.close()
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
