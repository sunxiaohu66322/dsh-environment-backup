# -*- coding: utf-8 -*-
"""只读：审计任务地图.xmind 里主人手写条目（无图标 topic）+ owner_notes 现状"""
import sqlite3, zipfile, json

# 1) owner_notes
con = sqlite3.connect(r"G:\Users\Administrator\Documents\deepseek-harness\default-workspace\任务图谱\graph.db")
cur = con.cursor()
n = cur.execute("select count(*) from nodes where owner_notes is not null and owner_notes != ''").fetchone()[0]
print("== owner_notes 非空:", n)
for r in cur.execute("select id, title, owner_notes from nodes where owner_notes is not null and owner_notes != '' limit 8"):
    print(" ", r[0], (r[1] or "")[:36], "|", (r[2] or "")[:100])
con.close()

# 2) xmind 无图标条目
z = zipfile.ZipFile(r"G:\Users\Administrator\Documents\deepseek-harness\default-workspace\任务图谱\任务地图.xmind")
c = json.loads(z.read("content.json").decode("utf-8"))
root = c[0]["rootTopic"]

def marks_of(t):
    m = t.get("markers")
    if isinstance(m, dict):
        return m.get("marker", [])
    if isinstance(m, list):
        return m
    return []

no_icon = []
def walk(t, depth=0, path=""):
    title = (t.get("title") or "").strip()
    has = bool(marks_of(t))
    if not has and title:
        no_icon.append((depth, path + " / " + title))
    for ch in t.get("children", {}).get("attached", []) or []:
        walk(ch, depth + 1, path + " / " + title[:24])

walk(root)
print("\n== 无图标（主人手写）条目数:", len(no_icon))
for d, p in no_icon[:30]:
    print("  " + "  " * d + p[:120])
