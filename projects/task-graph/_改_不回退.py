# -*- coding: utf-8 -*-
"""auto_progress：估算值不许把进度往回改（2026-10-08 验收时当场踩到）。

现象：agent 刚亲报 m-001 = 55%，我调了一次 /api/auto-progress，
      子任务数算出来 50%，于是下一分钟进度被自动**改回** 50 —— 主人看到的
      是"进度自己倒退了"，像 bug。子任务数只是估算，亲报的更应该被信。
"""
import datetime
import os
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
STAMP = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")

OLD = '''    applied, same, detail = 0, 0, []
    for nid, (new_p, why, title) in plan.items():
        cur = conn.execute("SELECT progress FROM nodes WHERE id=?", (nid,)).fetchone()
        old_p = int((cur["progress"] if cur else 0) or 0)
        if new_p == old_p:
            same += 1
            continue
        conn.execute("UPDATE nodes SET progress=?, updated_at=? WHERE id=?",'''

NEW = '''    applied, same, back, detail = 0, 0, 0, []
    for nid, (new_p, why, title) in plan.items():
        cur = conn.execute("SELECT progress FROM nodes WHERE id=?", (nid,)).fetchone()
        old_p = int((cur["progress"] if cur else 0) or 0)
        if new_p == old_p:
            same += 1
            continue
        # ★ 估算值**不许把进度往回改**（2026-10-08 验收时当场踩到）：
        #   agent 刚亲报 55%，而子任务数一算只有 50% —— 下一分钟就被改回 50。
        #   主人看到的是"进度自己倒退了"，像 bug，而不是像自动更新。
        #   子任务数只是**估算**；有人亲报过的那条更可信。
        #   判据：why 以"子任务"开头 = 估算（只前进）；"会话待办" = 硬关联事实（可双向）。
        if new_p < old_p and why.startswith("子任务"):
            back += 1
            continue
        conn.execute("UPDATE nodes SET progress=?, updated_at=? WHERE id=?",'''

OLD2 = '''    return {"ok": True, "applied": applied, "unchanged": same, "detail": detail}'''

NEW2 = '''    return {"ok": True, "applied": applied, "unchanged": same, "kept_back": back,
            "detail": detail}'''

p = os.path.join(HERE, "图服务.py")
with open(p, "r", encoding="utf-8", newline="") as f:
    raw = f.read()
NL = "\r\n" if "\r\n" in raw else "\n"
bak = f"{p}.bak-进度不回退-{STAMP}"
shutil.copy2(p, bak)

src = raw
for i, (o, n) in enumerate([(OLD, NEW), (OLD2, NEW2)], 1):
    o, n = o.replace("\n", NL), n.replace("\n", NL)
    c = src.count(o)
    assert c == 1, f"第 {i} 处命中 {c} 次（应为 1）"
    src = src.replace(o, n)

with open(p, "w", encoding="utf-8", newline="") as f:
    f.write(src)
print(f"OK 图服务.py 改了 2 处 · 备份 {os.path.basename(bak)}")
