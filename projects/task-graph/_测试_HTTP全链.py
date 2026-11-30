# -*- coding: utf-8 -*-
"""HTTP 验收：单文件跑完（绕开 pwsh 内联引号坑）——建/拒/读/结算/确认/清"""
import json
import urllib.request
import sqlite3

BASE = "http://127.0.0.1:9134"
DB = r"G:\Users\Administrator\Documents\deepseek-harness\default-workspace\任务图谱\graph.db"
OP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
PASS, FAIL = [], []


def check(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(f"  [{'PASS' if cond else 'FAIL'}] {name}" + (f" — {detail}" if not cond else ""))


def call(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method)
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req.add_header("Content-Type", "application/json; charset=utf-8")
    try:
        with OP.open(req, data=data, timeout=10) as f:
            return json.loads(f.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        return json.loads(e.read().decode("utf-8"))


pid = None
try:
    print("① 建项目")
    r = call("POST", "/api/projects", {"name": "__HTTP验收项目__", "goal": "HTTP链路验收"})
    check("建项目 ok", r.get("ok"), str(r))
    pid = r.get("project_id")

    print("② 同名拒绝")
    r2 = call("POST", "/api/projects", {"name": "__HTTP验收项目__"})
    check("重复建被拒", not r2.get("ok") and r2.get("existing_id") == pid, str(r2))

    print("③ 读详情")
    d = call("GET", f"/api/projects/{pid}")
    check("详情 7 阶段", d.get("ok") and len(d["project"]["stage_plan"]) == 7, str(d)[:120])

    print("④ 挂任务+结算+确认（全链）")
    # 直接用 报.py 建卡再挂（等价 Skill 流程），这里走最小路径：手工建一条测试卡
    con = sqlite3.connect(DB)
    con.execute("INSERT INTO nodes(id,title,status,progress,pending,actor,created_at,updated_at) "
                "VALUES ('t-http-01','HTTP验收任务','ACTIVE',0,1,'agent-skill',datetime('now'),datetime('now'))")
    con.commit(); con.close()
    a = call("POST", f"/api/projects/{pid}/attach",
             {"node_id": "t-http-01", "stage_no": 0, "task_type": "main"})
    check("挂接 ok", a.get("ok"), str(a))
    s = call("POST", f"/api/projects/{pid}/settle", {"evidences": [
        {"node_id": "t-http-01", "done": True, "progress": 100,
         "note": "验收输出", "evidence_level": "verified"}]})
    check("结算 ok 且 stage0=100", s.get("ok") and s["stage_pcts"][0] == 100.0, str(s)[:160])
    check("needs_confirm 有 stage_complete", any(n["kind"] == "stage_complete" for n in s.get("needs_confirm", [])))
    # 注意：get_project 的 changesets 只列最近 50 条且是先建后查——这里直接用返回的 changeset id
    cs_id = s.get("changeset")
    check("结算返回 changeset id", bool(cs_id))
    d = call("GET", f"/api/projects/{pid}")
    cs = [c for c in d["project"]["changesets"] if c["id"] == cs_id]
    check("变更集在库且待确认", len(cs) >= 1 and cs[-1]["status"] == "needs_confirm",
          str([c["status"] for c in d["project"]["changesets"]]))
    c1 = call("POST", f"/api/projects/{pid}/confirm",
              {"changeset": cs_id, "accept": True, "reason": "验收推进"})
    check("确认后 current_stage=1", c1.get("ok") and
          call("GET", f"/api/projects/{pid}")["project"]["current_stage"] == 1, str(c1))

    print("⑤ 回退")
    rb = call("POST", f"/api/projects/{pid}/rollback-stage",
              {"to_stage": 0, "reason": "验收场景6"})
    check("回退 ok", rb.get("ok"), str(rb))
    rb2 = call("POST", f"/api/projects/{pid}/rollback-stage", {"to_stage": 0, "reason": ""})
    check("空原因回退被拒", not rb2.get("ok"))

    print(f"\n通过 {len(PASS)} / {len(PASS)+len(FAIL)}")
    if FAIL:
        print("失败:", FAIL)
finally:
    if pid:
        con = sqlite3.connect(DB)
        con.execute("DELETE FROM projects WHERE id=?", (pid,))
        con.execute("DELETE FROM changesets WHERE project_id=?", (pid,))
        con.execute("DELETE FROM nodes WHERE id='t-http-01'")
        con.execute("DELETE FROM events WHERE kind IN ('project_created','settle_progress','settle_run','stage_advance','stage_rollback') AND ts > datetime('now','-10 minutes')")
        con.commit(); con.close()

exit(1 if FAIL else 0)
