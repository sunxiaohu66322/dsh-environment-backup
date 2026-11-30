# -*- coding: utf-8 -*-
"""调试：settle 后 changesets 是否落库（直接调 PM，不经 HTTP）"""
import sqlite3
import 项目管理 as PM

r = PM.create_project("__调试项目__")
pid = r["project_id"]
con = sqlite3.connect(PM.DB)
con.execute("INSERT INTO nodes(id,title,status,progress,pending,actor,created_at,updated_at) "
            "VALUES ('t-dbg-1','调试','ACTIVE',0,1,'x',datetime('now'),datetime('now'))")
con.commit()
con.close()
PM.attach_task(pid, "t-dbg-1", 0, "main")
s = PM.settle(pid, [{"node_id": "t-dbg-1", "done": True, "progress": 100,
                     "note": "ok", "evidence_level": "verified"}])
print("settle 返回 changeset:", s["changeset"], "| nc:", s["needs_confirm"])
con = sqlite3.connect(PM.DB)
rows = list(con.execute("SELECT id, status, risk FROM changesets ORDER BY rowid DESC LIMIT 3"))
print("changesets in db:", rows)
p = PM.get_project(pid)
print("changesets via get_project:", [(c["id"], c["status"]) for c in p["changesets"]])
# 清理
con.execute("DELETE FROM projects WHERE id=?", (pid,))
con.execute("DELETE FROM changesets WHERE project_id=?", (pid,))
con.execute("DELETE FROM nodes WHERE id='t-dbg-1'")
con.commit()
con.close()
