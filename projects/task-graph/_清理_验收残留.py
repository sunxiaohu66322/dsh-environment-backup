# -*- coding: utf-8 -*-
"""清验收残留（上次 pwsh 调用建的 __HTTP验收项目__ 还在库里）"""
import sqlite3
DB = r"G:\Users\Administrator\Documents\deepseek-harness\default-workspace\任务图谱\graph.db"
con = sqlite3.connect(DB)
con.execute("DELETE FROM projects WHERE name LIKE '%HTTP验收%'")
con.execute("DELETE FROM changesets WHERE project_id NOT IN (SELECT id FROM projects)")
con.execute("DELETE FROM nodes WHERE id='t-http-01'")
con.commit()
print("残留清理完成:", con.execute("SELECT COUNT(*) FROM projects").fetchone()[0], "个项目剩余")
con.close()
