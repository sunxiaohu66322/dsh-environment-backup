#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""按书配置的篇幅目标与验收区间 · 第一阶段 问题三

作者补充点 3：
  · 每本书独立配置目标字数与验收区间，不设全局统一硬上限。
  · 没有配置验收区间时，标记为「未配置」，不得虚报通过。
  · 具体区间数值由作者逐本确认，本模块不代填、不内置默认值。
  · 生成之后必须真实统计篇幅，按该书统计口径与区间比较。
  · 超范围只标记验收失败、报告给作者决定，不允许未经确认直接截断正文。

配置（book.yml 顶层可选字段，全部按书独立）：
  chapter_words        目标字数（参考值，已有字段）
  chapter_words_min    验收下界（可选；与 max 同时存在才算已配置）
  chapter_words_max    验收上界（可选；与 max 同时存在才算已配置）

用法
----
  python word_budget.py hint  --book <书目录>
  python word_budget.py check --book <书目录> --file <正文> [--json]
  python word_budget.py check --config <自定义yml> --file <正文>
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


def read_yaml_scalars(path):
    """只读顶层标量键；嵌套偏好（prefs 等）不解析，保持与书卡工具一致的书级口径。"""
    out = {}
    if not os.path.isfile(path):
        return out
    for line in open(path, "r", encoding="utf-8").read().splitlines():
        m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*?)\s*$", line)
        if not m:
            continue
        v = m.group(2).strip()
        if v.startswith("#") or v in ("", "|", ">", "{}"):
            continue
        v = v.split(" #", 1)[0].strip().strip('"').strip("'")
        out[m.group(1)] = v
    return out


def load_config(book_dir=None, config=None):
    path = config or (os.path.join(book_dir, "book.yml") if book_dir else "")
    y = read_yaml_scalars(path)

    def as_int(k):
        v = y.get(k)
        try:
            return int(str(v).strip())
        except (TypeError, ValueError):
            return None

    target = as_int("chapter_words")
    lo, hi = as_int("chapter_words_min"), as_int("chapter_words_max")
    configured = (lo is not None and hi is not None and lo <= hi)
    reason = ""
    if not configured:
        missing = [k for k, v in (("chapter_words_min", lo), ("chapter_words_max", hi)) if v is None]
        reason = ("本书未配置验收区间（缺 %s）；按作者要求标记为「未配置」，不得虚报通过"
                  % "、".join(missing)) if missing else "验收区间下界大于上界，配置无效"
    return {"source": path, "target": target, "min": lo, "max": hi,
            "configured": configured, "reason": reason}


def count_chars(text):
    """真实统计正文字符：含标点；空白、Markdown 标题与格式符不计。
    口径对齐 WriterX 准确字数统计（第 1 章实测 2783）。"""
    n = 0
    for line in (text or "").splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("#") or s.startswith("<!--") or s.startswith("```"):
            continue
        if re.fullmatch(r"[|\s\-:]+", s):
            continue
        s = re.sub(r"[*_`>]", "", s)
        n += len(re.sub(r"\s+", "", s))
    return n


def prompt_hint(cfg):
    t = cfg.get("target")
    head = ("本章篇幅目标约 %d 字（参考值，不是硬上限）。" % t) if t else "本章未配置篇幅目标。"
    body = ("允许因剧情需要合理扩写；不要为凑字数添加无意义场景，"
            "也不要为压到目标字数破坏情节。章卡有意留白处允许合理创作。")
    if cfg["configured"]:
        tail = ("本书验收区间为 %d—%d 字；生成后会真实统计篇幅并与该区间比较，"
                "超范围只标记验收失败、交作者决定，不会自动截断正文。"
                % (cfg["min"], cfg["max"]))
    else:
        tail = "本书当前未配置验收区间，验收时会如实标记「未配置」，不虚报通过。"
    return head + body + tail


def check(text, cfg):
    n = count_chars(text)
    if not (text or "").strip():
        return {"status": "no_text", "chars": 0, "configured": cfg["configured"],
                "reason": "稿件为空", "config": cfg}
    if not cfg["configured"]:
        return {"status": "not_configured", "chars": n, "configured": False,
                "reason": cfg["reason"], "target": cfg["target"], "config": cfg}
    lo, hi = cfg["min"], cfg["max"]
    ok = lo <= n <= hi
    return {"status": "passed" if ok else "failed", "chars": n, "configured": True,
            "min": lo, "max": hi, "target": cfg["target"],
            "reason": ("在区间内" if ok else
                       "实际 %d 字，超出本书验收区间 %d—%d 字；标记验收失败，"
                       "交作者决定是否调整，不擅自截断正文" % (n, lo, hi)),
            "config": cfg}


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd")
    h = sub.add_parser("hint")
    h.add_argument("--book")
    h.add_argument("--config")
    c = sub.add_parser("check")
    c.add_argument("--book")
    c.add_argument("--config")
    c.add_argument("--file", required=True)
    c.add_argument("--json", action="store_true")
    a = ap.parse_args()
    cfg = load_config(a.book, a.config)
    if a.cmd == "hint":
        print(prompt_hint(cfg))
        return 0
    if a.cmd != "check":
        print(__doc__)
        return 2
    text = open(a.file, "r", encoding="utf-8").read()
    r = check(text, cfg)
    if a.json:
        print(json.dumps(r, ensure_ascii=False, indent=2))
    else:
        print("  统计口径：正文字符含标点，空白与 Markdown 标题／格式不计")
        print("  实际字数：%d ｜ 目标：%s ｜ 验收区间：%s"
              % (r["chars"], cfg["target"] or "未配置",
                 ("%d—%d" % (cfg["min"], cfg["max"])) if cfg["configured"] else "未配置"))
        print("  状态：%s ｜ %s" % (r["status"].upper(), r["reason"]))
    # not_configured / failed 都不是通过，退出码区分，供流水线如实记录
    return 0 if r["status"] == "passed" else (3 if r["status"] == "not_configured" else 2)


if __name__ == "__main__":
    sys.exit(main())
