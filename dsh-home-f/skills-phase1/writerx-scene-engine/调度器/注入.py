#!/usr/bin/env python
# -*- coding: utf-8 -*-
r"""
注入器：把一次调度结果压成"给写作器看的提示片段"。

原则 3：只交选中的几条，绝不交全库。
实测依据：5,372 字规则 → 模型段落只 75 字（要求 300–600），规则越长越被忽略。

用法：
  python 注入.py --type full --rel couple --stage 已确立 --where 私密 --temp 2 --goal 给满足 --level 2
  python 注入.py ... --out ..\..\某书\story\_scene_card.md      # 落盘给 InkOS 读
  python 注入.py ... --compact                                  # 极简版（约 300 字）
"""
import argparse
import datetime
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from 选场 import select  # noqa: E402


def _mod_block(r):
    """v3：把调制结果压成写作器看得懂的段落"""
    m = r.get("调制")
    if not m or not m.get("ok"):
        return None
    L = []
    L.append(f"## 本场变形（同一个骨架在「{'/'.join(a['取值名'] for a in m['轴'] if a['取值id'] not in ('normal','solo','closed'))}」下的样子）")
    for x in m["变形"]:
        if not x["指令"]:
            continue
        star = "★" if x["本骨架敏感"] else "·"
        L.append(f"### {star} {x['轴名']}·{x['取值']}")
        for i in x["指令"]:
            L.append(f"- {i}")
    L.append("")
    if m.get("禁令"):
        L.append("### 本场硬禁令（不是建议，出现即不合格）")
        for b in m["禁令"]:
            L.append(f"- ✖ {b['内容']}　（{b['来自']}）")
        L.append("")
    if m.get("提示"):
        L.append("### 结构提示")
        for t in m["提示"]:
            L.append(f"- {t}")
        L.append("")
    return "\n".join(L)


# ── v12 素材参考：把拆书素材库接到施工图上 ────────────────────────────
# 判据：按「需求」检索，不是随机抓。骨架决定这场戏要干什么 →
#       干什么就查对应的大类；可移植性决定「能不能搬到你正写的这个世界」。
SUCAI_ROOT = (os.environ.get("SUCAI_ROOT")
              or r"G:\Users\Administrator\Documents\deepseek-harness\default-workspace\拆书车间\产出")
SUCAI_DB_REL = os.path.join("09-素材总库", "素材总库.db")

# 骨架 → 素材大类（顺序即优先级）
_KIND_BY_SKEL = {
    "对白推进": ["台词", "人物塑造"],
    "阶梯对话": ["台词", "人物塑造"],
    "双线叠压": ["台词", "描写素材"],
    "物件承载": ["描写素材", "精彩片段"],
    "视线收束": ["描写素材"],
    "静动衬托": ["描写素材"],
    "后果前置": ["精彩片段"],
    "事先回望": ["精彩片段"],
    "中心展台": ["床戏", "描写素材"],
    "低速特写": ["床戏", "描写素材"],
    "三叠递进": ["床戏"],
    "轮转接力": ["床戏"],
    "失语凝视": ["床戏", "描写素材"],
    "打断循环": ["床戏", "描写素材"],
    "平行剪辑": ["床戏", "描写素材"],
    "时限边缘": ["床戏"],
    "慵懒漂流": ["床戏"],
    "旁观视角": ["描写素材", "精彩片段"],
    "视角切换": ["描写素材", "精彩片段"],
    "边缘试探": ["床戏", "台词"],
}
# 场景 id → 补一类（骨架没命中时兜底）
_KIND_BY_SCENE = {
    "full": "床戏", "private_contact": "床戏", "kiss": "床戏", "touch": "床戏",
    "embrace": "床戏", "bath": "床戏", "massage": "床戏", "bed_share": "床戏",
    "roleplay": "床戏", "feeding": "床戏", "after_wash": "床戏",
    "tension": "台词", "public_secret": "台词", "command": "台词",
    "dress": "描写素材", "peek": "描写素材", "tipsy": "描写素材",
    "share_warmth": "描写素材", "status_display": "人物塑造",
}
# 只有「原文」或「技法」至少一项的才值得给模型看；两类都不给等于噪音
_KIND_DROP = {"世界观"}          # 实测全空，接进来只是占字数


def _public_db():
    """双层结构里的公共技术库。只放方法、技法、镜头、动作设计，不放任何小说原文。"""
    p = os.path.join(SUCAI_ROOT, "公共技术", "素材总库.db")
    return p if os.path.isfile(p) else None


def _book_db(book_id):
    """项目专属库：books/<book_id>/素材总库.db。绝不回退到别书。"""
    if not book_id:
        return None
    p = os.path.join(SUCAI_ROOT, "books", str(book_id), "素材总库.db")
    return p if os.path.isfile(p) else None


def _legacy_dbs():
    """兼容旧结构：根目录下每本书一个 09-素材总库\\素材总库.db。
    旧结构只用来抽公共技法（with_original=False），原文一列都不读。"""
    out = []
    if not os.path.isdir(SUCAI_ROOT):
        return out
    for name in sorted(os.listdir(SUCAI_ROOT)):
        if name in ("公共技术", "books"):
            continue
        db = os.path.join(SUCAI_ROOT, name, SUCAI_DB_REL)
        if os.path.isfile(db) and os.path.getsize(db) > 4096:
            out.append((name, db))
    return out


def _query(db, kinds, portable, n, with_original):
    """公共层 with_original=False：SQL 里根本不 SELECT 原文，也不要求「有原文」。"""
    import sqlite3
    rows = []
    cols = "大类,子类,摘要,技法,可移植" + (",原文,章" if with_original else "")
    try:
        c = sqlite3.connect(db)
        c.row_factory = sqlite3.Row
        cur = c.cursor()
        for kind in kinds:
            if len(rows) >= n:
                break
            cond, args = ["大类=?"], [kind]
            if with_original:
                cond.append("TRIM(COALESCE(原文,''))<>''")
            if portable:
                cond.append("可移植 IN (" + ",".join("?" * len(portable)) + ")")
                args += list(portable)
            sql = (f"SELECT {cols} FROM 素材 WHERE {' AND '.join(cond)} "
                   f"ORDER BY CASE 可移植 WHEN '高' THEN 0 WHEN '中' THEN 1 ELSE 2 END, "
                   f"RANDOM() LIMIT ?")
            args.append(n - len(rows))
            for r in cur.execute(sql, args).fetchall():
                d = dict(r)
                d["来源"] = os.path.relpath(db, SUCAI_ROOT)
                d["层"] = "专属" if with_original else "公共"
                rows.append(d)
        c.close()
    except Exception as e:
        return rows, "读 %s 失败：%s" % (db, e)
    return rows, ""


def _sucai_pick(book_id=None, kinds=None, portable=None, n=3):
    """→ (公共技法行, 本项目专属行, 错误信息)。

    公共技术能力跨书共享、可不断扩充；小说专属原文只按 book_id 读，
    没有专属库就返回空并明确记录，绝不因为「另一本文本更多」自动取别书。
    """
    kinds = [k for k in (kinds or []) if k not in _KIND_DROP]
    pub, errs = [], []
    pdb = _public_db()
    if pdb:
        rows, e = _query(pdb, kinds, portable, n, False)
        pub += rows
        if e:
            errs.append(e)
    else:
        for name, db in _legacy_dbs():
            if len(pub) >= n:
                break
            rows, e = _query(db, kinds, portable, n - len(pub), False)
            pub += rows[:n - len(pub)]
            if e:
                errs.append(e)
    book_rows, book_err = [], ""
    bdb = _book_db(book_id)
    if book_id and bdb:
        book_rows, e = _query(bdb, kinds, portable, n, True)
        if e:
            errs.append(e)
    elif book_id:
        book_err = "未配置 book_id=%s 的专属素材库，不回退别书" % book_id
    return pub, book_rows, ("; ".join(errs + ([book_err] if book_err else []))).strip()


# 已知的其他小说专名：用于审计公共技术素材有没有夹带别书人物／剧情／专有情节
KNOWN_FOREIGN = ("李万成", "凌白冰", "青魔", "庆余年", "财阀的母狗", "山形依旧")
_LAST_AUDIT = {}


def audit_public_leak(rows):
    hits = []
    for d in rows:
        blob = " ".join(str(d.get(k) or "") for k in ("摘要", "技法", "原文"))
        for w in KNOWN_FOREIGN:
            if w in blob:
                hits.append("公共条目夹带别书专名「%s」：%s" % (w, blob[:60]))
        if str(d.get("原文") or "").strip():
            hits.append("公共条目含「原文」列（应只留技法）：%s" % blob[:60])
    return hits


def _write_audit(rec):
    """来源日志：book_id / 素材来源路径 / 公共与专属条目 / 夹带命中 / 实际注入文本哈希。"""
    global _LAST_AUDIT
    _LAST_AUDIT = rec
    p = os.environ.get("SUCAI_AUDIT")
    if not p:
        return
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True)
    with open(p, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def _sucai_block(r, book=None, n=3, portable=("高", "中")):
    """施工图里的素材段。公共技法共享；专属原文只按 book_id 注入。"""
    if n <= 0:
        return None
    sel, inp = r["选择"], r["输入"]
    skel = sel.get("骨架名", "")
    kinds = list(_KIND_BY_SKEL.get(skel) or [])
    if not kinds:
        sid = _KIND_BY_SCENE.get(_scene_id_of(r))
        if sid:
            kinds = [sid]
    if not kinds:
        kinds = ["描写素材", "台词"]
    if "人物塑造" not in kinds and len(kinds) < 2:
        kinds.append("人物塑造")

    book_id = book or os.environ.get("SUCAI_BOOK_ID") or os.environ.get("SUCAI_BOOK") or None
    pub, own, err = _sucai_pick(book_id=book_id, kinds=kinds, portable=portable, n=n)
    leak = audit_public_leak(pub)
    # 审计不只是「报」，命中的公共条目必须当场剔除，不让它进入实际提示词。
    leak_removed = 0
    if leak:
        kept = [d for d in pub if not audit_public_leak([d])]
        leak_removed = len(pub) - len(kept)
        pub = kept

    L = []
    if pub:
        L.append("### 公共技法参考（方法层，不含任何小说原文）")
        L.append(f"> 按骨架「{skel}」检索 ｜ 动作／镜头／节奏的写法，换到当前世界里重写")
        for i, d in enumerate(pub, 1):
            tag = f"{d['大类']}/{d['子类']}" if d.get("子类") else d["大类"]
            L.append(f"- **{i}. {tag}**（{d.get('可移植','')}可移植）")
            if d.get("技法"):
                L.append(f"  - 技：{d['技法'].strip()[:100]}")
        L.append("")
    if own:
        L.append("### 本项目专属素材（book_id=%s，仅来自本书）" % book_id)
        for i, d in enumerate(own, 1):
            L.append(f"- **{i}. {d.get('大类','')}/{d.get('子类','')}**")
            if d.get("原文"):
                L.append(f"  - 原：{str(d['原文']).strip()[:130]}")
            if d.get("技法"):
                L.append(f"  - 技：{str(d['技法']).strip()[:100]}")
        L.append("")

    text = "\n".join(L) if L else None
    import hashlib
    _write_audit({
        "at": datetime.datetime.now().isoformat(timespec="seconds"),
        "book_id": book_id, "sucai_root": SUCAI_ROOT,
        "public_db": _public_db() or "(旧结构回退：仅抽技法)",
        "book_db": _book_db(book_id) or "(未配置)",
        "kinds": kinds, "skeleton": skel,
        "public_rows": [{"来源": d.get("来源"), "大类": d.get("大类"),
                         "技法": str(d.get("技法") or "")[:80]} for d in pub],
        "own_rows": [{"来源": d.get("来源"), "大类": d.get("大类"),
                      "原文": str(d.get("原文") or "")[:80]} for d in own],
        "leak_hits": leak, "leak_removed": leak_removed, "error": err,
        "block_sha256": hashlib.sha256((text or "").encode("utf-8")).hexdigest()[:16],
        "block_text": text or "",
    })
    return text


def _scene_id_of(r):
    """从返回体里反查场景 id（选场只回中文名，映射表按 id 建的）"""
    name = r["输入"].get("场景", "")
    if not name:
        return ""
    try:
        import json as _j
        p = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "数据", "场景类型.json")
        d = _j.load(open(p, encoding="utf-8"))
        for c in d.get("类别", []):
            if c.get("name") == name:
                return c.get("id", "")
    except Exception:
        pass
    return ""


def build(r, compact=False, sucai_book=None, sucai_n=3):
    if not r.get("ok"):
        return f"<!-- 调度失败：{r.get('error')} -->"

    sel, lv, rel, inp = r["选择"], r["强度"], r["关系"], r["输入"]
    m = r.get("调制") or {}
    # v3：篇幅以调制后为准（调制器已按 4 根轴算过系数）
    length = m.get("篇幅") or lv["篇幅"]
    mod_rules = [b["内容"] for b in (m.get("禁令") or [])]

    if compact:
        beats = "；".join(f"{i}){b}" for i, b in enumerate(sel["落点"], 1))
        dims = "、".join(d["名"] for d in r["描写维度"][:3])
        axes = "/".join(f"{a['轴名']}{a['取值名']}" for a in (m.get("轴") or [])
                        if a["取值id"] not in ("normal", "solo", "closed"))
        # v7 修正：原来每根轴只取「指令[0]」且最多 2 根 → 敏感轴的后几条（往往是硬要求）
        # 会被整个丢掉。实测 pain=marked 只带出「过程才是戏」，丢了「她参与决定」「事后第一天」。
        # 现在：敏感轴全取，不敏感轴取第一条；以「禁令：」开头的统一提到硬禁令，不当建议。
        # 默认值档（normal/solo/closed/none）的指令是"什么都不用做"，塞进去只会稀释重点
        DEFAULTS = {"normal", "solo", "closed", "none"}
        keys, axis_bans = [], []
        for x in (m.get("变形") or []):
            if not x["指令"]:
                continue
            is_default = x.get("取值id") in DEFAULTS
            if is_default:
                continue
            inst = x["指令"]
            for one in inst:
                if one.startswith("禁令："):
                    axis_bans.append(one[3:].strip() + f"（{x['轴名']}）")
                else:
                    keys.append(one)
        out = (
            f"本场写法：{sel['骨架名']}。{sel['一句话']}\n"
            f"必须兑现：{beats}\n"
        )
        if axes:
            out += f"本场条件：{axes}\n"
        if keys:
            out += "核心变形：" + "；".join(keys) + "\n"
        out += (
            f"篇幅 {length}。档 {lv['档']}（{lv['名']}）。"
            f"称呼：{'/'.join(rel['称呼_她叫他'][:2]) or '—'}。"
            f"不许碰：{'；'.join(rel['禁忌线'])}。\n"
        )
        all_bans = list(mod_rules) + axis_bans
        if all_bans:
            out += f"本场硬禁令：{'；'.join(all_bans)}\n"
        out += f"每段挑 2-3 维：{dims}。写坏的样子：{sel['反例']}\n"
        # v12：极简版只带一条素材（一行），多了反而挤掉硬要求
        pub, _own, _e = _sucai_pick(book_id=sucai_book,
                                    kinds=(_KIND_BY_SKEL.get(sel.get("骨架名", ""))
                                           or ["描写素材"]), n=1)
        if pub and pub[0].get("技法"):
            out += f"参考技法：{pub[0]['技法'].strip()[:70]}\n"
        return out

    L = []
    L.append("<!-- 场景推理器生成 · 本场施工图 · 正文不得出现本文件任何内容 -->")
    L.append("")
    L.append(f"## 本场：{sel['骨架名']}")
    L.append(f"**{sel['一句话']}**")
    L.append("")
    L.append("### 必须兑现的结构落点（逐条都要写到，顺序不能乱）")
    for i, b in enumerate(sel["落点"], 1):
        L.append(f"{i}. {b}")
    L.append("")

    # v12：参考素材插在结构落点之后 —— 先知道要写什么，再看别人怎么写
    sb = _sucai_block(r, book=sucai_book, n=sucai_n)
    if sb:
        L.append(sb)

    # v3：调制段落插在结构落点之后、篇幅之前
    mb = _mod_block(r)
    if mb:
        L.append(mb)

    L.append("### 篇幅与档位")
    L.append(f"- {length}")
    L.append(f"- 档 {lv['档']}：{lv['名']} —— {lv['特征']}")
    if r.get("世界基线", {}).get("名"):
        L.append(f"- 世界基线 {r['世界基线']['id']} {r['世界基线']['名']}")
    L.append("")
    L.append("### 本档明确禁止")
    for x in lv["禁止"]:
        L.append(f"- {x}")
    L.append("")
    L.append("### 这一对的关系约束")
    L.append(f"- 称呼：{'、'.join(rel['称呼_她叫他']) or '—'}")
    L.append(f"- 禁忌线（不许说出口）：{'；'.join(rel['禁忌线'])}")
    L.append(f"- 底色：{rel['心理底色']}")
    L.append("")
    L.append("### 每段挑 2–3 维（不要全上）")
    for d in r["描写维度"]:
        L.append(f"- **{d['名']}**：{d['用法']}")
    L.append("")
    L.append("### 这条骨架写坏长什么样（照这个自查）")
    L.append(f"> {sel['反例']}")
    L.append("")
    L.append("### 硬红线（写完会过一遍脚本，超了返工）")
    L.append("- 对白占非空行 ≤ 40%")
    L.append("- 呻吟类词占对白 ≤ 30%")
    L.append("- 同一动作动词 ≤ 2 次（第 3 次必须换变量）")
    L.append("- **抽出类动词 ≥ 1 次**（只进不出是最常见死法）")
    L.append("- 不出现：灼热/战栗/沉沦/潮水/欲火/情难自禁")
    L.append("- 每段身体反应 ≤ 2 处，相邻段不同部位")
    L.append("- 段尾不许升华总结（收在动作或物件上）")
    L.append("- 段长 <100 字的段不超过一半")
    L.append("")
    return "\n".join(L)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--type", default="full")
    ap.add_argument("--rel", default="couple")
    ap.add_argument("--stage", default="已确立")
    ap.add_argument("--where", default="私密")
    ap.add_argument("--temp", type=int, default=2)
    ap.add_argument("--goal", default="给满足")
    ap.add_argument("--level", type=int, default=2)
    ap.add_argument("--baseline", default="W1")
    ap.add_argument("--witness", default="none")
    ap.add_argument("--time", dest="time_pressure", default="normal",
                    help="时间压力 ample/normal/tight/interrupted")
    ap.add_argument("--crowd", default="solo", help="人数 solo/one_many/many_one/shared/orgy")
    ap.add_argument("--exp", dest="exposure", default="closed",
                    help="公开度 closed/half/seen/watched/displayed")
    ap.add_argument("--dark", dest="darkness", default="normal",
                    help="支配深度 normal平等/transgressive倾斜/owned归属/extreme绝对")
    ap.add_argument("--pain", default="none",
                    help="肉体强度 none/mild/marked（上限 marked；severe 及以上拒绝）")
    ap.add_argument("--partner", dest="partner_stance", default="none",
                    help="伴侣立场 none/unaware/suspicious/knowing_tolerate/"
                         "knowing_arousal/red_hat/open_consent")
    ap.add_argument("--compact", action="store_true")
    ap.add_argument("--sucai-book", default=None,
                    help="素材库用哪本书；不指定则自动取高可移植最多的那本")
    ap.add_argument("--sucai-n", type=int, default=3,
                    help="参考素材条数，0=关闭；原则 3 是「只交选中的几条」")
    ap.add_argument("--out", default="")
    ap.add_argument("--history", action="store_true")
    a = ap.parse_args()

    factors = {"time_pressure": a.time_pressure, "crowd": a.crowd,
               "exposure": a.exposure, "darkness": a.darkness,
               "pain": a.pain, "partner_stance": a.partner_stance}
    r = select(a.type, a.rel, a.stage, a.where, a.temp, a.goal, a.level,
               verbose=a.history, do_draw=True, baseline=a.baseline,
               witness=a.witness, factors=factors)
    txt = build(r, compact=a.compact, sucai_book=a.sucai_book, sucai_n=a.sucai_n)

    if a.out:
        os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(txt)
        print(f"已写入 {a.out}（{len(txt)} 字符）")
    else:
        print(txt)


if __name__ == "__main__":
    main()
