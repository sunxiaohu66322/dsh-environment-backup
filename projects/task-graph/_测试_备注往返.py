# -*- coding: utf-8 -*-
"""往返测试：导出 → 模拟主人在 XMind 里写备注 → 读回。

验的是这条闭环（新会话要实现的核心）：
  ① 导出后 notes 字段**必须是空的**（除非主人写过）—— 否则主人一写就被覆盖
  ② AI 元数据搬到了『🤖 AI 记录』子节点里
  ③ 读回能从『AI 记录』认领到节点 id，把备注写进 owner_notes
  ④ 读回**不动** status / progress / pending
"""
import json, os, sqlite3, sys, zipfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import 导出xmind as X

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, "graph.db")
XM = os.path.join(HERE, "_测试_往返.xmind")
ok = bad = 0


def check(name, cond, extra=""):
    global ok, bad
    if cond:
        ok += 1
        print(f"  ✅ {name}")
    else:
        bad += 1
        print(f"  ❌ {name}  {extra}")


print("① 导出")
nodes, edges = X.load_graph()
root = X.build(nodes, edges)
size = X.write_xmind(XM, root, len(nodes))
print(f"   导出 {len(nodes)} 条 → {size:,} 字节")

with zipfile.ZipFile(XM) as z:
    sheets = json.loads(z.read("content.json").decode("utf-8"))
rt = sheets[0]["rootTopic"]


def walk(t, fn):
    fn(t)
    for k in ((t.get("children") or {}).get("attached") or []):
        walk(k, fn)


topics = []
walk(rt, lambda t: topics.append(t))
print(f"   导图里共 {len(topics)} 个 topic")

ai_nodes = [t for t in topics if (t.get("title") or "").strip() == "🤖 AI 记录"]
check("每个任务卡下都挂了『AI 记录』子节点", len(ai_nodes) >= len(nodes) - 5,
      f"AI记录 {len(ai_nodes)} vs 任务 {len(nodes)}")

# ② notes 字段：只应出现在「主人在库里写过备注」的卡上
def notes_of(t):
    return ((t.get("notes") or {}).get("plain") or {}).get("content") or ""

def find_with_id(t, acc):
    """找到带 AI 记录子节点的 topic（= 一条真任务卡）"""
    for k in ((t.get("children") or {}).get("attached") or []):
        if (k.get("title") or "").strip() == "🤖 AI 记录":
            m = X.ID_RE.search(notes_of(k))
            if m:
                acc.append((m.group(1), t))
    for k in ((t.get("children") or {}).get("attached") or []):
        find_with_id(k, acc)

cards = []
find_with_id(rt, cards)
check("能从导图认出任务卡并取到 id", len(cards) >= len(nodes) - 5,
      f"认出 {len(cards)} 条")

# 库里当前 owner_notes 全空 → 导出的卡 notes 也必须全空
conn = sqlite3.connect(DB); conn.row_factory = sqlite3.Row
own_in_db = {r["id"]: (r["owner_notes"] or "").strip() for r in
             conn.execute("SELECT id,owner_notes FROM nodes WHERE COALESCE(is_deleted,0)=0")}
dirty = []
for nid, t in cards:
    n = notes_of(t).strip()
    if n and n != own_in_db.get(nid, ""):
        dirty.append(nid)
check("导出的 notes 字段没有被 AI 元数据污染", not dirty, f"被污染：{dirty[:3]}")

before = {r["id"]: dict(r) for r in conn.execute(
    "SELECT id,status,progress,pending,owner_notes FROM nodes")}
conn.close()

print("② 模拟主人在导图里写备注（挑前 3 条任务卡）")
picked = []
for nid, t in cards[:3]:
    t["notes"] = {"plain": {"content": f"主人的测试备注 {nid[-4:]}"}}
    picked.append(nid)

# 先把原包的其余条目读进内存，再重写 —— 不能边读边写同一个文件
with zipfile.ZipFile(XM) as src:
    others = {item: src.read(item) for item in src.namelist() if item != "content.json"}
with zipfile.ZipFile(XM, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("content.json", json.dumps(sheets, ensure_ascii=False,
                                          separators=(",", ":")).encode("utf-8"))
    for item, data in others.items():
        z.writestr(item, data)
print(f"   写了 {len(picked)} 条：{picked}")

print("③ 读回")
r = X.read_notes_back(XM, apply=True)
check("读回成功", r.get("ok"), str(r))
check(f"合并了 {len(picked)} 条", r["changed"] == len(picked),
      f"changed={r['changed']} 期望 {len(picked)}")

conn = sqlite3.connect(DB); conn.row_factory = sqlite3.Row
for nid in picked:
    cur = conn.execute("SELECT owner_notes FROM nodes WHERE id=?", (nid,)).fetchone()
    check(f"  {nid} 的 owner_notes 已写入",
          (cur["owner_notes"] or "").strip() == f"主人的测试备注 {nid[-4:]}",
          repr(cur["owner_notes"]))

print("④ 读回没动别的字段")
for nid in picked:
    row = conn.execute("SELECT status,progress,pending FROM nodes WHERE id=?",
                       (nid,)).fetchone()
    now3 = {k: row[k] for k in ("status", "progress", "pending")}
    b = {k: before[nid][k] for k in ("status", "progress", "pending")}
    check(f"  {nid} status/progress/pending 未变", b == now3, f"{b} → {now3}")
conn.close()

print("⑤ 幂等：再读一次不应再产生变化")
r2 = X.read_notes_back(XM, apply=True)
check("第二次读回 changed=0", r2["changed"] == 0, f"changed={r2['changed']}")

print("⑥ 清掉测试备注，把库还原")
conn = sqlite3.connect(DB)
for nid in picked:
    conn.execute("UPDATE nodes SET owner_notes='' WHERE id=?", (nid,))
conn.commit(); conn.close()
for f in (XM,):
    if os.path.exists(f):
        os.remove(f)

print(f"\n{'='*46}\n通过 {ok} / {ok+bad}" + ("" if bad == 0 else f"  ❌ 失败 {bad}"))
sys.exit(1 if bad else 0)
