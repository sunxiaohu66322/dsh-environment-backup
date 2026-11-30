# -*- coding: utf-8 -*-
"""验证：同步后主人手写分支保留 + 结构合法"""
import zipfile, json, sys

z = zipfile.ZipFile(r"任务地图.xmind")
c = json.loads(z.read("content.json").decode("utf-8"))
root = c[0]["rootTopic"]

def marks_of(t):
    m = t.get("markers")
    if isinstance(m, dict):
        return m.get("marker", [])
    if isinstance(m, list):
        return m
    return []

tops = (root.get("children") or {}).get("attached", [])
print(f"一级分支 {len(tops)} 个：")
owner_top = 0
for t in tops:
    tag = "手写" if not marks_of(t) else "AI"
    title = (t.get("title") or "")[:36]
    if not marks_of(t):
        owner_top += 1
    print(f"  [{tag}] {title}")

# 深度验证：休闲写作 > 真人漫画 > 换脸 > 视频换脸系统 > 七阶段 是否原样保留
def find(t, name):
    if (t.get("title") or "").strip() == name:
        return t
    for k in (t.get("children") or {}).get("attached", []) or []:
        r = find(k, name)
        if r:
            return r
    return None

vf = find(root, "视频换脸系统")
if vf:
    stages = [(k.get("title") or "").split("\n")[0][:28] for k in (vf.get("children") or {}).get("attached", [])]
    print(f"\n视频换脸系统 七阶段在: {len(stages)} 个 → {stages[:3]}...{stages[-1:]}")
else:
    print("\n✗ 视频换脸系统分支丢失！")
    sys.exit(1)

# 电 Branch
ec = find(root, "电商运营类")
print(f"电商运营类分支: {'在' if ec else '丢失'}")
exit(0 if owner_top >= 3 and vf else 1)
