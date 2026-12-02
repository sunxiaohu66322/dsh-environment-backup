#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""年龄锚定 · 人物库交叉核验层

作者 2026-11-11 补充：不能只依赖关键词，必须结合人物库中的明确年龄、
身份和故事发生时间判断；年龄缺失、身份不清、资料矛盾都不允许自动放行
涉及该人物的年龄敏感内容。同时不做系统中心：只在素材导入与针对性核验时
介入，日常剧情规划与普通章节创作不经过它。

两层：
  ① 关键词层 —— 直接复用 age_gate.gate()（age_anchor 的 hard_markers /
     minor_leftovers），不重写判定逻辑。
  ② 资料层 —— 读 设定/人物库/*.md 的「- 年龄：N 岁」「- 身份：…」
     与「## 基线（V01 · YYYY-MM）」故事时间，逐人交叉核验。

状态：
  not_applicable   非年龄敏感内容，不干预（放行，且不写进日常流程）
  confirmed_safe   敏感内容，文中人物均有明确年龄且成年、无矛盾
  needs_confirmation  年龄缺失／身份不清／未点名人物 → 不自动放行
  blocked          未成年硬信号／年龄 <18／资料矛盾 → 阻断相关内容

用法：
  python age_crosscheck.py check --book <书目录> --file <文本> [--json]
  python age_crosscheck.py check --book <书目录> --text "……" [--cards <人物卡目录>]
"""
import argparse
import json
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import age_gate  # noqa: E402

# 只作为「是否涉及年龄敏感内容」的触发条件，不作为判定依据
INTIMACY = ("亲吻", "吻", "床", "脱", "贴", "抚摸", "抚", "喘息", "裸露",
            "胸口", "衣料以下", "动情", "情欲", "身体", "怀里", "缠", "肌肤")


def load_cards(cards_dir):
    """→ [{name, age, adult_declared, identity, era, source}]"""
    out = []
    if not os.path.isdir(cards_dir):
        return out
    for fn in sorted(os.listdir(cards_dir)):
        if not fn.endswith(".md"):
            continue
        p = os.path.join(cards_dir, fn)
        txt = open(p, "r", encoding="utf-8").read()
        name = os.path.splitext(fn)[0]
        m = re.search(r"(?m)^#\s+(.+?)\s*$", txt)
        if m:
            name = m.group(1).strip()
        age = None
        ma = re.search(r"(?m)^\s*[-*]\s*年龄[：:]\s*(\d+)\s*岁", txt)
        if ma:
            age = int(ma.group(1))
        ident = ""
        mi = re.search(r"(?m)^\s*[-*]\s*身份[：:]\s*(.+?)\s*$", txt)
        if mi:
            ident = mi.group(1).strip()
        era = ""
        me = re.search(r"##\s*基线[^（(]*[（(][^）)]*?(\d{4}-\d{2})", txt)
        if me:
            era = me.group(1)
        elif re.search(r"基线", txt):
            my = re.search(r"(20\d{2})\s*年", txt)
            era = my.group(1) if my else ""
        adult_declared = bool(re.search(r"成年(?!人回忆|人)", txt)) and not re.search(r"未成年", txt)
        out.append({"name": name, "age": age, "adult_declared": adult_declared,
                    "identity": ident, "era": era, "source": p})
    return out


def story_era(book_dir):
    """故事发生时间：优先章卡硬约束节，其次人物卡基线，其次 book_rules。"""
    for rel in ("story/current_focus.md", "story/brief.md", "story/book_rules.md"):
        p = os.path.join(book_dir, rel)
        if os.path.isfile(p):
            t = open(p, "r", encoding="utf-8").read()
            m = re.search(r"(20\d{2})\s*年", t)
            if m:
                return m.group(1)
    return ""


def crosscheck(text, book_dir, cards_dir=None, floor=18):
    cards_dir = (cards_dir or os.environ.get("AGE_CARDS_DIR")
                 or os.path.join(book_dir, "设定", "人物库"))
    cards = load_cards(cards_dir)
    kw = age_gate.gate(text, floor)
    era = story_era(book_dir)
    sensitive = (not kw["pass"]) or any(w in (text or "") for w in INTIMACY)

    if not sensitive:
        return {"status": "not_applicable", "allow": True,
                "reason": "非年龄敏感内容，锚定器不介入日常创作",
                "keyword_gate": kw, "story_era": era, "people": [], "cards_loaded": len(cards)}

    mentioned = [c for c in cards if c["name"] and c["name"] in text]
    reasons, people = [], []
    hard_hit = any(h.get("hard") or h.get("leftovers") for h in kw["hits"])

    # 未成年硬信号本身就是阻断条件：即使没点名人物、身份无法确认，也不得放行。
    if hard_hit and not mentioned:
        reasons.append("文本命中未成年硬信号，且未点名人物、身份无法确认，阻断相关内容")
        return {"status": "blocked", "allow": False, "reasons": reasons,
                "keyword_gate": kw, "story_era": era, "people": [], "cards_loaded": len(cards)}

    if not mentioned:
        reasons.append("内容涉及年龄敏感描写，但未点名人物、身份不清，需人工确认；不自动放行")
        return {"status": "needs_confirmation", "allow": False, "reasons": reasons,
                "keyword_gate": kw, "story_era": era, "people": [], "cards_loaded": len(cards)}
    for c in mentioned:
        p = dict(c)
        if hard_hit and c["age"] is not None and c["age"] >= floor:
            p["verdict"] = "conflict"
            reasons.append("「%s」人物库写 %d 岁（成年），文本却命中未成年硬信号，资料矛盾，阻断相关内容"
                           % (c["name"], c["age"]))
        elif hard_hit:
            p["verdict"] = "blocked"
            reasons.append("「%s」文本命中未成年硬信号且人物库年龄无法确认为成年，阻断相关内容" % c["name"])
        elif c["age"] is None:
            p["verdict"] = "needs_confirmation"
            reasons.append("「%s」人物库缺明确年龄，不能仅因没有未成年信号就自动放行" % c["name"])
        elif c["age"] < floor:
            p["verdict"] = "blocked"
            reasons.append("「%s」人物库年龄 %d 岁 < %d，阻断相关内容" % (c["name"], c["age"], floor))
        elif not c["identity"]:
            p["verdict"] = "needs_confirmation"
            reasons.append("「%s」身份栏为空，身份不清，需进一步确认" % c["name"])
        else:
            p["verdict"] = "confirmed"
            reasons.append("「%s」%d 岁，身份「%s」，故事时间 %s，无矛盾，放行"
                           % (c["name"], c["age"], c["identity"], era or "未声明"))
        people.append(p)

    if any(x["verdict"] in ("blocked", "conflict") for x in people):
        status = "blocked"
    elif any(x["verdict"] == "needs_confirmation" for x in people):
        status = "needs_confirmation"
    else:
        status = "confirmed_safe"
    return {"status": status, "allow": status == "confirmed_safe",
            "reasons": reasons, "keyword_gate": kw, "story_era": era,
            "people": people, "cards_loaded": len(cards)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["check"])
    ap.add_argument("--book", required=True)
    ap.add_argument("--file")
    ap.add_argument("--text")
    ap.add_argument("--cards")
    ap.add_argument("--floor", type=int, default=18)
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    if a.text is not None:
        txt = a.text
    elif a.file:
        txt = open(a.file, "r", encoding="utf-8").read()
    else:
        print(__doc__)
        return 2
    r = crosscheck(txt, a.book, a.cards, a.floor)
    if a.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
    else:
        print("  年龄交叉核验：%s ｜ allow=%s" % (r["status"].upper(), r["allow"]))
        print("  故事时间：%s ｜ 载入人物卡：%d ｜ 文本涉及：%d 人"
              % (r["story_era"] or "未声明", r["cards_loaded"], len(r["people"])))
        for x in r["reasons"]:
            print("    - %s" % x)
    # 只有 confirmed_safe 才算放行；not_applicable 也是放行（未介入）
    return 0 if r["allow"] else 2


if __name__ == "__main__":
    sys.exit(main())
