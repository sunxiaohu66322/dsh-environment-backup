# -*- coding: utf-8 -*-
"""一次性检查：确认 owner_notes 列与 sessions 表都已就位。可重复跑。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import 图服务 as G

G.init_db()
conn = G.connect()
cols = [r[1] for r in conn.execute("PRAGMA table_info(nodes)").fetchall()]
tables = [r[0] for r in conn.execute(
    "SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
print("nodes.owner_notes :", "有 ✅" if "owner_notes" in cols else "缺 ❌")
print("sessions 表       :", "有 ✅" if "sessions" in tables else "缺 ❌")
print("nodes 条数        :", conn.execute(
    "SELECT COUNT(*) c FROM nodes WHERE is_deleted=0").fetchone()[0])
print("pending=1         :", conn.execute(
    "SELECT COUNT(*) c FROM nodes WHERE pending=1 AND is_deleted=0").fetchone()[0])
conn.close()
