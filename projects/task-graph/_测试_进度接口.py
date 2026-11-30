# -*- coding: utf-8 -*-
"""验收 /api/progress（AI 自动更新任务进度）与它的闸门。

验的是主人要的那件事：「AI 自动帮我把这个任务的进度做调整」。
关键约束（违反即闸门破了）：
  ① 能改进度、能追加进度说明
  ② **绝不改 status**（状态是判断，进度是事实，两者不许混）
  ③ **绝不碰 pending=1 的提议卡**（那是等人的东西）
  ④ 找不到节点 → 明确报 not found，不静默新建
  ⑤ progress="auto" 按子任务完成度算
"""
import json, os, sqlite3, sys, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, "graph.db")
BASE = "http://127.0.0.1:9134"
_OP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ok = bad = 0


def check(name, cond, extra=""):
    global ok, bad
    if cond:
        ok += 1; print(f"  ✅ {name}")
    else:
        bad += 1; print(f"  ❌ {name}  {extra}")


def post(path, body):
    req = urllib.request.Request(BASE + path, method="POST",
                                 data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    with _OP.open(req, timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))


conn = sqlite3.connect(DB); conn.row_factory = sqlite3.Row
# 找一条已转正、有子任务的活动任务；没有就找任意已转正的
cands = conn.execute(
    "SELECT id,title,status,progress,body,pending FROM nodes"
    " WHERE is_deleted=0 AND pending=0 AND status IN ('ACTIVE','PLANNED','READY') LIMIT 20"
).fetchall()
if not cands:
    print("库里有没已转正的活动任务，跳过"); sys.exit(0)
target = cands[0]
tid = target["id"]
print(f"目标节点: {tid}  「{target['title'][:40]}」 status={target['status']}")

before = dict(conn.execute("SELECT status,progress,pending,body FROM nodes WHERE id=?",
                           (tid,)).fetchone())

print("① 明确进度 + 说明")
r = post("/api/progress", {"id": tid, "progress": 42, "note": "验收测试：走到第二步",
                           "session": "selftest"})
check("返回 ok", r.get("ok"), str(r))
check("进度写成了 42", r.get("to") == 42, str(r))

row = conn.execute("SELECT status,progress,pending,body FROM nodes WHERE id=?",
                   (tid,)).fetchone()
check("② status 没被动", row["status"] == before["status"],
      f"{before['status']} → {row['status']}")
check("   pending 没被动", row["pending"] == before["pending"])
check("   进度说明追加进了 body",
      "验收测试：走到第二步" in (row["body"] or ""), repr((row["body"] or "")[-60:]))
check("   body 原来的内容还在", (before["body"] or "")[:20] in (row["body"] or ""))

print("③ 对 pending=1 的提议卡：必须拒绝")
pend = conn.execute("SELECT id,title FROM nodes WHERE is_deleted=0 AND pending=1 LIMIT 1").fetchone()
if pend:
    r2 = post("/api/progress", {"id": pend["id"], "progress": 99})
    check("拒绝了（pending 卡不许写进度）", r2.get("ok") is False and r2.get("pending"),
          str(r2))
else:
    print("   （库里没有 pending 卡，跳过）")

print("④ 不存在的节点")
r3 = post("/api/progress", {"id": "n-doesnotexist", "progress": 50})
check("报 not found 且建议建卡", r3.get("ok") is False and r3.get("suggest_create"),
      str(r3))

print("⑤ progress='auto' 按子任务完成度")
kids = conn.execute(
    "SELECT dst FROM edges WHERE src=? AND kind='parent_of'", (tid,)).fetchall()
if kids:
    r4 = post("/api/progress", {"id": tid, "progress": "auto"})
    check("auto 算出 0-100 的数", r4.get("ok") and 0 <= r4.get("to", -1) <= 100, str(r4))
else:
    print("   （目标没有子任务，跳过）")

print("⑥ 非法值被拒")
r5 = post("/api/progress", {"id": tid, "progress": "abc"})
check("progress='abc' 被拒", r5.get("ok") is False, str(r5))

print("⑦ 事件流留痕")
ev = conn.execute("SELECT COUNT(*) c FROM events WHERE node_id=? AND kind='progress_reported'",
                  (tid,)).fetchone()["c"]
check("写了 progress_reported 事件", ev >= 1, f"count={ev}")

# 还原
conn.execute("UPDATE nodes SET progress=?, body=? WHERE id=?",
             (before["progress"], before["body"], tid))
conn.commit(); conn.close()
print("（已把目标节点还原）")

print(f"\n{'='*46}\n通过 {ok} / {ok+bad}" + ("" if bad == 0 else f"  ❌ 失败 {bad}"))
sys.exit(1 if bad else 0)
