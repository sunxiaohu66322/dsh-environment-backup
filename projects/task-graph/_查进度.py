# -*- coding: utf-8 -*-
"""查进度链路现状（只读）。"""
import os
import sqlite3

os.chdir(os.path.dirname(os.path.abspath(__file__)))
c = sqlite3.connect("file:graph.db?mode=ro", uri=True)
c.row_factory = sqlite3.Row


def q(s, *a):
    return [dict(r) for r in c.execute(s, a)]


print("events 列名 :", [r["name"] for r in q("PRAGMA table_info(events)")])
print("nodes 有 session_id    :", "session_id" in [r["name"] for r in q("PRAGMA table_info(nodes)")])
print("sessions 有 scanned_at :", "scanned_at" in [r["name"] for r in q("PRAGMA table_info(sessions)")])
print("进度分布 :", {r["p"]: r["n"] for r in q(
    "SELECT progress p, COUNT(*) n FROM nodes WHERE is_deleted=0 GROUP BY progress ORDER BY progress")})
print("中间值条数 :", q("SELECT COUNT(*) n FROM nodes WHERE is_deleted=0 AND progress>0 AND progress<100")[0]["n"])
print("edges kind 分布 :", {r["kind"]: r["n"] for r in q(
    "SELECT kind, COUNT(*) n FROM edges GROUP BY kind ORDER BY n DESC")})
print("已转正且有子任务的节点 :", q(
    "SELECT COUNT(*) n FROM nodes n WHERE n.is_deleted=0 AND n.pending=0"
    " AND EXISTS(SELECT 1 FROM edges e WHERE e.src=n.id AND e.kind='parent_of')")[0]["n"])
print("已转正且带 session_id 的节点 :", q(
    "SELECT COUNT(*) n FROM nodes WHERE is_deleted=0 AND pending=0 AND session_id<>''")[0]["n"])
print()
for r in q("SELECT kind, COUNT(*) n, MAX(ts) last FROM events GROUP BY kind ORDER BY n DESC LIMIT 10"):
    print(f"  events {r['kind']:<22} {r['n']:>4}  最后 {r['last']}")
print()
for r in q("SELECT node_id,from_val,to_val,payload,ts FROM events WHERE kind='progress_auto' ORDER BY id DESC LIMIT 10"):
    print(f"  auto {r['node_id']} {r['from_val']}->{r['to_val']} {r['payload']} {r['ts']}")
print()
print("last_seen  (会话自己活动) :", q("SELECT MIN(last_seen) a, MAX(last_seen) b FROM sessions")[0])
print("scanned_at (观察者扫描)   :", q("SELECT MIN(scanned_at) a, MAX(scanned_at) b FROM sessions")[0])
