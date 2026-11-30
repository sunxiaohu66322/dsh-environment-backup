# -*- coding: utf-8 -*-
"""只读审计：graph.db 表结构 + 数据概览（不改任何数据）"""
import sqlite3, json, sys

DB = r"G:\Users\Administrator\Documents\deepseek-harness\default-workspace\任务图谱\graph.db"
con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row
cur = con.cursor()

print("== TABLES ==")
for r in cur.execute("select name, sql from sqlite_master where type='table' order by name"):
    n = r["name"]
    cols = [c[1] for c in cur.execute(f"pragma table_info({n})")]
    cnt = cur.execute(f"select count(*) from {n}").fetchone()[0]
    print(f"\n[{n}] rows={cnt}")
    print(f"  cols: {', '.join(cols)}")

print("\n== nodes 状态分布 ==")
for r in cur.execute("select status, pending, count(*) c from nodes group by status, pending order by c desc"):
    print(f"  status={r['status']:12} pending={r['pending']}  {r['c']}")

print("\n== nodes 领域(area)分布 ==")
try:
    for r in cur.execute("select area, count(*) c from nodes group by area order by c desc"):
        print(f"  {r['area'] or '(空)':24} {r['c']}")
except Exception as e:
    print("  (no area col)", e)

print("\n== 最近 15 条 events ==")
try:
    for r in cur.execute("select * from events order by rowid desc limit 15"):
        d = dict(r)
        print(" ", json.dumps(d, ensure_ascii=False)[:160])
except Exception as e:
    print("  events read fail:", e)

print("\n== nodes 样例（前 5 条标题） ==")
for r in cur.execute("select id, title, status, progress, pending, area, session_id from nodes limit 5"):
    print(" ", json.dumps(dict(r), ensure_ascii=False)[:180])
con.close()
print("\nOK")
