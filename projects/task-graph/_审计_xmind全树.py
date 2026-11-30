# -*- coding: utf-8 -*-
"""只读：完整打印任务地图.xmind 的全树（含无图标主人手写部分）"""
import zipfile, json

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

lines = []
def walk(t, depth=0):
    title = (t.get("title") or "").strip().replace("\n", " ⏎ ")
    tag = "✍" if not marks_of(t) else "◆"
    lines.append("  " * depth + f"{tag} {title[:70]}")
    for ch in t.get("children", {}).get("attached", []) or []:
        walk(ch, depth + 1)

walk(root)
print("\n".join(lines))
print(f"\n总节点: {len(lines)}")
