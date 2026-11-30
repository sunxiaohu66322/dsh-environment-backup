# -*- coding: utf-8 -*-
"""验收：解出 .xmind 看分组轴是不是领域、每条有没有图标。"""
import json, sys, zipfile

path = sys.argv[1] if len(sys.argv) > 1 else "任务地图.xmind"
with zipfile.ZipFile(path) as z:
    root = json.loads(z.read("content.json").decode("utf-8"))[0]["rootTopic"]

seen_marks, no_mark, total = set(), [], 0
groups = []


def walk(t, depth=0, under_group=None):
    global total
    title = (t.get("title") or "")
    ms = [m["markerId"] for m in (t.get("markers") or [])]
    seen_marks.update(ms)
    if depth == 1:
        groups.append((title, len((t.get("children") or {}).get("attached") or [])))
    if depth >= 2:
        total += 1
        if not ms:
            no_mark.append(title)
    for k in ((t.get("children") or {}).get("attached") or []):
        walk(k, depth + 1, under_group)


walk(root)
print(f"根：{root.get('title')}")
print(f"\n一级分组（{len(groups)} 个）—— 这就是主人看到的'几大类'：")
for g, n in groups:
    print(f"  {g}")
print(f"\n任务条目 {total} 条，**没图标的 {len(no_mark)} 条**")
if no_mark:
    for t in no_mark[:8]:
        print(f"    ✗ {t[:50]}")
print(f"\n用到的图标（{len(seen_marks)} 种）：")
for m in sorted(seen_marks):
    print(f"  {m}")
