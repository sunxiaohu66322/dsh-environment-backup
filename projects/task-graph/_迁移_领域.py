# -*- coding: utf-8 -*-
"""迁移：给存量任务打上领域（area）—— 2026-10-10

背景：`category` 那一列装的一直是**来源**（本次会话 / 长期工作线 / DSH看板执行），
不是**领域**。97 条里 55 条都是 `报.py` 的默认值「本次会话」——
所以主人看到的是"总共就三大类"（那三大类其实是 status：进行中/未开始/已完成）。

本脚本做两件事：
  ① 把老 `category` 里**确实是领域**的取值搬到 `area`（现在只有"报税""工具链"两条）
  ② 其余用 `领域.py` 的关键词 + 工作目录判据归类（**不调模型**）

★ 先把旧库备份，再改。改完打印 before/after 对照。
★ 默认 dry-run，加 --apply 才真写。
"""
from __future__ import annotations

import os
import shutil
import sqlite3
import sys
import urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
DB = os.path.join(HERE, "graph.db")
BASE = os.environ.get("TASKGRAPH_URL", "http://127.0.0.1:9134")

_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

# 老 category 里**确实是领域**的值（其余都是来源/批次，不能搬）
OLD_IS_AREA = {"报税": "企业合规与报税", "工具链": "DSH与工具链"}


def call(method, path, body=None):
    import json
    url = BASE + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    with _OPENER.open(req, timeout=60) as r:
        return json.loads(r.read().decode("utf-8"))


def main() -> int:
    apply = "--apply" in sys.argv

    # ① 备份
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    bak = f"{DB}.bak-领域迁移-{stamp}"
    if apply:
        shutil.copy2(DB, bak)
        print(f"已备份 → {os.path.basename(bak)}")

    # ② 先把老 category 里的真领域搬过去（这一步是确定性映射，不靠猜）
    conn = sqlite3.connect(DB, timeout=10)
    moved = 0
    for old, new in OLD_IS_AREA.items():
        rows = conn.execute(
            "SELECT id,title FROM nodes WHERE is_deleted=0 AND area='' AND category=?",
            (old,)).fetchall()
        for nid, title in rows:
            print(f"  [搬运] {nid}  {title[:40]}   category={old} → area={new}")
        if apply and rows:
            conn.execute("UPDATE nodes SET area=? WHERE is_deleted=0 AND area='' AND category=?",
                         (new, old))
            moved += len(rows)
    if apply:
        conn.commit()
    conn.close()
    print(f"从旧 category 搬过来 {moved if apply else len(rows)} 条")

    # ③ 其余靠判据归类（走服务端，保持一致）
    if not apply:
        r = call("POST", "/api/classify", {"apply": False})
        print(f"\n（dry-run）将要归类 {r['would_change']} 条 / 共 {r['total']} 条")
        print("归类结果预测：")
        for a, n in sorted(r["counts"].items(), key=lambda x: -x[1]):
            print(f"    {a:<16} {n:>3}")
        print("\n要真写，加 --apply")
        return 0

    r = call("POST", "/api/classify", {"apply": True})
    print(f"\n✅ 已归类 {r['applied']} 条（共 {r['total']} 条）")
    print("归类后分布：")
    for a, n in sorted(r["counts"].items(), key=lambda x: -x[1]):
        print(f"    {a:<16} {n:>3}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
