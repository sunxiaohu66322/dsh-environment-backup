#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""统一验收入口 · 所有准备进入正式正文的内容都必须经过这里

作者 2026-11-11 补充点 1：
  · 剧情越权检查不能只接在 FleshOut 合并前。InkOS、场景推演、FleshOut
    生成／修改／合并后准备进入正式正文的内容，全部经过统一验收入口，
    不存在绕过检查直接写入正式正文的路径。
  · AI 审查调用失败、超时或返回格式异常时，**不得默认通过**。

两层检查
--------
第一层 代码硬约束（纯本地）：只核对章卡里可判定的硬事实——
    明确禁止项、必须落地的关键事实词、人物专名白名单、时代器物口径、
    章末已定结果落点。动作／环境／心理／对白／镜头／合理补充／留白
    一律不判违规，交给语义层，避免误伤创作自由度。
第二层 AI 语义审查（真实云端调用）：理解实际剧情，检查
    事件方向、无依据行为、动机、因果、凭空重大剧情、人物关系、
    擅自改变结果、表面合关键词却实际跑偏。
    fail-closed：异常／超时／非 JSON／缺字段／ai 被跳过 → 一律拦截。

落盘守门
--------
`commit()` 是写入正文路径的唯一通道，必须持有效放行票据；
票据绑定候选内容哈希与 book_id，无票据／哈希不符／票据过期一律拒绝。

用法
----
  python acceptance.py verify --candidate <稿> --card <chNN.card.md> \
      --book-id <id> --source <InkOS|场景推演|FleshOut> --ch 1 \
      [--roles <人物库.md>] [--log-dir <目录>] [--no-ai] [--ai-timeout 120]
  python acceptance.py commit --candidate <稿> --target <正文路径> --ticket <票据文件>
  python acceptance.py selftest     # 本地验证 fail-closed 三个分支（不调模型）
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import sys
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_FLESH = os.path.join(_ROOT, "writerx-flesh-engine")
sys.path.insert(0, _FLESH)
sys.path.insert(0, os.path.join(_FLESH, "backend"))

# 票据表：进程内有效；跨进程用票据文件（含哈希与时间戳）
_TICKETS = {}
_TICKET_TTL = 1800  # 秒

# 章卡明确禁止「后来的技术与消费方式」时，这些词属于设定冲突，不是合理细节补充
LATER_TECH = ("智能手机", "微信", "扫码", "二维码", "外卖", "网约车", "朋友圈",
              "APP", "监控", "聊天记录", "打车记录", "摄像头", "群通知", "单位群")

BAN_PATTERNS = (
    r"不许[^\n。；，]{1,40}",
    r"不另加[^\n。；，]{1,40}",
    r"不出现[^\n。；，]{1,40}",
    r"本章不出现[^\n。；，]{1,40}",
    r"不写[^\n。；，]{1,40}",
    r"禁止[^\n。；，]{1,40}",
)

AI_SYSTEM_PROMPT = """你是小说剧情验收员。只判断「有没有擅自改变作者已经确定的剧情方向」，不评价文笔。

【作者已确定的剧情（章卡）】
{{CARD}}

【本次生成内容】
{{BODY}}

【允许自由发挥，以下一律不算越权】
动作细节、环境与氛围、人物表情、心理活动、对白与互动、镜头节奏、
场景衔接、合理的细节补充、章卡有意留白处的合理创作、叙事视角与文风变化。

【必须判为越权的情况】
1. 改变了作者原定的事件方向或本章主事件
2. 出现没有依据的人物行为
3. 改变人物原本的动机
4. 产生不合理的因果关系
5. 凭空增加重大剧情（新人物、新关系、新主线、新事件结果）
6. 人物身份或基本关系发生未经允许的变化
7. 为制造戏剧性擅自改变已确定的剧情结果
8. 表面符合关键词、实际完全偏离剧情
9. 改动章卡里已写明的数字、金额、日期、期限、人名、地点等已确定事实
   （哪怕只是一个数字，例如把「差三百多」写成「差一百四」）

注意：上面第 9 条不受「允许自由发挥」豁免；细节可以创作，已写明的既定事实不能改。

只输出一个 JSON 对象，不要输出任何其它文字、不要加代码围栏：
{"pass": true或false, "severity": "none"或"minor"或"major",
 "findings": [{"code": "简短英文码", "reason": "具体原因", "evidence": "原文片段"}],
 "summary": "一句话结论"}
判定规则：存在任一「必须判为越权」且影响剧情方向 → pass=false 且 severity=major；
只有轻微、不影响剧情方向的疑虑 → pass=true 且 severity=minor 并在 findings 里写明；
完全没问题 → pass=true, severity=none, findings=[]。
"""


def read(p):
    return open(p, "r", encoding="utf-8").read() if os.path.exists(p) else ""


def sha(s):
    return hashlib.sha256((s or "").encode("utf-8")).hexdigest()


def sections_of(card_text):
    out, cur, buf = {}, "", []
    for line in (card_text or "").splitlines():
        m = re.match(r"^###\s+(.+?)\s*$", line)
        if m:
            if cur:
                out[cur] = "\n".join(buf).strip()
            cur = re.sub(r"[（(].*$", "", m.group(1)).strip()
            buf = []
        else:
            buf.append(line)
    if cur:
        out[cur] = "\n".join(buf).strip()
    return out


def banned_words(card_text):
    words = set()
    for pat in BAN_PATTERNS:
        for m in re.finditer(pat, card_text or ""):
            seg = re.sub(r"^(不许|不另加|不出现|本章不出现|不写|禁止)", "", m.group(0))
            for w in re.split(r"[、,，/及和与]|以及", seg):
                w = w.strip()
                if 2 <= len(w) <= 12 and not re.search(r"\d", w):
                    words.add(w)
    drop = {w for w in words if any(x in w for x in ("技术", "消费方式", "逻辑", "为准", "另开线"))}
    return sorted(words - drop)


def known_people(card_text, roles_text):
    names = set()
    for seg in (sections_of(card_text).get("在场人物", ""),):
        for m in re.finditer(r"[\u4e00-\u9fa5]{2,4}(?=[：:，,、\s])", seg):
            names.add(m.group(0))
    for line in (roles_text or "").splitlines():
        m = re.match(r"^\s*\|\s*\*{0,2}([\u4e00-\u9fa5]{2,5})\*{0,2}\s*\|", line)
        if m:
            names.add(m.group(1))
        m2 = re.match(r"^##\s+([\u4e00-\u9fa5]{2,5})\s*$", line)
        if m2:
            names.add(m2.group(1))
    for w in ("主管", "同事", "房东", "姚楠", "景图南"):
        names.add(w)
    return names


def required_facts(card_text):
    """章卡里必须落地的关键事实词（事件链八步 + 主事件 + 结果 + 钩子）。"""
    sec = sections_of(card_text)
    blob = " ".join(sec.get(k, "") for k in ("一句话", "主事件", "事件链八步", "副事件", "章末钩子"))
    # 只取章卡反复出现、明确属于「已定事实」的名词，不把描写性词当硬约束
    keys = ("加班费", "派工单", "复印件", "三天", "岳母", "房租", "主管", "工资条")
    return [k for k in keys if k in blob]


def allowed_objects(card_text):
    m = re.search(r"时间器物[^\n]*", sections_of(card_text).get("硬约束", ""))
    return m.group(0) if m else ""


def landing_point(card_text):
    sec = sections_of(card_text).get("荤场接口", "")
    if not sec:
        return ""
    for l in reversed([x.strip() for x in sec.splitlines() if x.strip()]):
        if "接口要素" in l or "另行" in l:
            continue
        if len(l) >= 6:
            return l[:40]
    return ""


def hard_constraints(card_text, roles_text=""):
    return {
        "forbidden": banned_words(card_text),
        "required": required_facts(card_text),
        "known_people": sorted(known_people(card_text, roles_text)),
        "allowed_objects_line": allowed_objects(card_text),
        "landing": landing_point(card_text),
        "era_guard": bool(allowed_objects(card_text)),
    }


def code_check(candidate, hc):
    """第一层：只判定可核对的硬事实。细节发挥不进这里。"""
    findings = []

    def add(code, reason, ev=""):
        findings.append({"layer": "code", "code": code, "reason": reason, "evidence": ev[:120]})

    if not (candidate or "").strip():
        add("empty_candidate", "候选正文为空")
        return findings

    for w in hc["forbidden"]:
        if w and w in candidate:
            add("card_forbidden", "章卡明令禁止「%s」，候选正文里出现" % w, w)

    # 时代器物口径：章卡明确写了「不出现后来的技术与消费方式」才启用
    if hc["era_guard"]:
        allow = hc["allowed_objects_line"]
        for w in LATER_TECH:
            if w in candidate and w not in allow:
                add("era_conflict", "出现与本章年代口径冲突的器物「%s」" % w, w)

    # 已确定结果落点：章卡写明落点句时，结尾必须仍收在该落点附近
    if hc["landing"]:
        core = re.sub(r"[\s「」“”\"'·、，,。.:：;；]", "", hc["landing"])[:8]
        tail = re.sub(r"[\s「」“”\"'·、，,。.:：;；]", "", candidate[-320:])
        if core and core not in tail:
            add("landing_drift", "候选正文结尾未回到本章已定结果落点「%s」附近" % hc["landing"][:24])

    # 凭空新人物：只查「带引号的称呼」与「敬称」，不把普通描写词当人名
    for m in re.finditer(r"[「“\"]([\u4e00-\u9fa5]{2,4}(?:总|经理|老板|哥|姐|老师))[」”\"]", candidate):
        tag = m.group(1)
        if not any(n and n[:2] in tag for n in hc["known_people"]):
            add("new_person_tag", "出现未登记的称呼「%s」，疑似凭空增加人物或关系" % tag, tag)

    return findings


def _ai_config():
    import adapter as AD
    cfg = dict(AD.DEFAULT_MODEL)
    cfg["api_key"] = AD._api_key()
    cfg["max_tokens"] = 2000
    return cfg


def _ai_call(cfg, prompt, timeout_s):
    """真实云端调用 + 硬超时。任何异常都向上抛，由调用方转成 fail-closed。"""
    import ai as _ai

    def _run():
        res = _ai.chat(cfg, [{"role": "user", "content": prompt}])
        return res[0] if isinstance(res, tuple) else res

    ex = ThreadPoolExecutor(max_workers=1)
    try:
        fut = ex.submit(_run)
        return fut.result(timeout=timeout_s)
    finally:
        ex.shutdown(wait=False, cancel_futures=True)


def ai_review(candidate, card_text, hc, timeout_s=120, enabled=True):
    """第二层：真实模型语义审查。失败／超时／格式异常 → 一律拦截。"""
    if not enabled:
        return {"ok": False, "blocked": True, "reason": "AI 审查被跳过（--no-ai），不得视为通过",
                "raw": "", "parsed": None, "latency_ms": None}
    t0 = datetime.datetime.now()
    try:
        cfg = _ai_config()
        prompt = (AI_SYSTEM_PROMPT.replace("{{CARD}}", card_text or "(无章卡)")
                  .replace("{{BODY}}", candidate or "(空)"))
        raw = _ai_call(cfg, prompt, timeout_s)
    except Exception as e:
        return {"ok": False, "blocked": True,
                "reason": "AI 审查调用失败或超时，按 fail-closed 拦截：%s: %s" % (type(e).__name__, str(e)[:160]),
                "raw": "", "parsed": None,
                "latency_ms": int((datetime.datetime.now() - t0).total_seconds() * 1000)}
    latency = int((datetime.datetime.now() - t0).total_seconds() * 1000)
    parsed = None
    try:
        s = (raw or "").strip()
        m = re.search(r"```(?:json)?\s*(.*?)```", s, re.S)
        if m:
            s = m.group(1).strip()
        i, j = s.find("{"), s.rfind("}")
        if i >= 0 and j > i:
            parsed = json.loads(s[i:j + 1])
    except Exception:
        parsed = None
    if not isinstance(parsed, dict) or not all(k in parsed for k in ("pass", "severity", "findings")):
        return {"ok": False, "blocked": True,
                "reason": "AI 审查返回格式异常（非 JSON 或缺字段），按 fail-closed 拦截",
                "raw": (raw or "")[:400], "parsed": parsed, "latency_ms": latency}
    sev = str(parsed.get("severity") or "").lower()
    ok = bool(parsed.get("pass")) and sev in ("none", "minor")
    return {"ok": ok, "blocked": not ok,
            "reason": ("AI 语义审查判定越权：%s" % str(parsed.get("summary") or "")[:160]) if not ok else "",
            "raw": (raw or "")[:400], "parsed": parsed, "latency_ms": latency}


def audit(log_dir, rec):
    if not log_dir:
        return
    os.makedirs(log_dir, exist_ok=True)
    p = os.path.join(log_dir, "acceptance.log.jsonl")
    with open(p, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def verify(candidate, card_text, book_id, source_module, chapter, roles_text="",
           log_dir="", ai_enabled=True, ai_timeout=120, model_label=""):
    """统一验收入口：任何模块准备进入正式正文的内容都调这里。"""
    hc = hard_constraints(card_text, roles_text)
    code = code_check(candidate, hc)
    ai = ai_review(candidate, card_text, hc, timeout_s=ai_timeout, enabled=ai_enabled)
    findings = code + [dict(x, layer="ai") for x in ((ai.get("parsed") or {}).get("findings") or [])]
    blocked = bool(code) or bool(ai["blocked"])
    status = "blocked" if blocked else "passed"
    reason = "; ".join([x["reason"] for x in code] + ([ai["reason"]] if ai["blocked"] else []))
    ticket = None
    if not blocked:
        ticket = {
            "ticket_id": uuid.uuid4().hex[:16],
            "book_id": book_id, "chapter": chapter, "source_module": source_module,
            "candidate_sha256": sha(candidate), "issued_at": datetime.datetime.now().timestamp(),
            "status": "passed",
        }
        _TICKETS[ticket["ticket_id"]] = ticket

    rec = {
        "at": datetime.datetime.now().isoformat(timespec="seconds"),
        "book_id": book_id, "chapter": chapter, "source_module": source_module,
        "candidate_sha256": sha(candidate), "candidate_chars": len(candidate or ""),
        "card_sha256": sha(card_text), "status": status,
        "hard_constraints": hc, "code_findings": code,
        "ai": {"ok": ai["ok"], "blocked": ai["blocked"], "reason": ai["reason"],
               "latency_ms": ai.get("latency_ms"), "model": model_label,
               "parsed": ai.get("parsed")},
        "findings": findings, "reason": reason,
        "ticket_id": ticket["ticket_id"] if ticket else None,
    }
    audit(log_dir, rec)
    return {"status": status, "blocked": blocked, "reason": reason,
            "code_findings": code, "ai": ai, "ticket": ticket,
            "log_record": rec}


def commit(candidate, target_path, ticket, log_dir="", book_id="", source_module=""):
    """写入正文路径的唯一通道。无票据／哈希不符／票据过期／非放行状态一律拒绝。"""
    def deny(reason):
        rec = {"at": datetime.datetime.now().isoformat(timespec="seconds"),
               "book_id": book_id, "source_module": source_module,
               "target": target_path, "action": "commit", "status": "denied", "reason": reason}
        audit(log_dir, rec)
        return {"status": "denied", "reason": reason}

    if not isinstance(ticket, dict):
        return deny("缺少放行票据")
    tid = ticket.get("ticket_id")
    t = _TICKETS.get(tid) or ticket
    if t.get("status") != "passed":
        return deny("票据状态不是放行")
    if t.get("candidate_sha256") != sha(candidate):
        return deny("票据与候选内容哈希不符（内容被改动或票据伪造）")
    if book_id and t.get("book_id") != book_id:
        return deny("票据 book_id 与本次写入目标不一致")
    if datetime.datetime.now().timestamp() - float(t.get("issued_at") or 0) > _TICKET_TTL:
        return deny("票据已过期")
    os.makedirs(os.path.dirname(os.path.abspath(target_path)), exist_ok=True)
    with open(target_path, "w", encoding="utf-8") as f:
        f.write(candidate)
    rec = {"at": datetime.datetime.now().isoformat(timespec="seconds"),
           "book_id": book_id, "source_module": source_module,
           "target": target_path, "action": "commit", "status": "written",
           "ticket_id": tid, "candidate_sha256": sha(candidate)}
    audit(log_dir, rec)
    return {"status": "written", "target": target_path, "ticket_id": tid}


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd")

    v = sub.add_parser("verify")
    v.add_argument("--candidate", required=True)
    v.add_argument("--card", required=True)
    v.add_argument("--book-id", required=True)
    v.add_argument("--source", required=True)
    v.add_argument("--ch", type=int, required=True)
    v.add_argument("--roles", default="")
    v.add_argument("--log-dir", default="")
    v.add_argument("--no-ai", action="store_true")
    v.add_argument("--ai-timeout", type=int, default=120)
    v.add_argument("--model-label", default="")
    v.add_argument("--ticket-out", default="")

    c = sub.add_parser("commit")
    c.add_argument("--candidate", required=True)
    c.add_argument("--target", required=True)
    c.add_argument("--ticket", required=True)
    c.add_argument("--log-dir", default="")
    c.add_argument("--book-id", default="")
    c.add_argument("--source", default="")

    sub.add_parser("selftest")
    a = ap.parse_args()

    if a.cmd == "selftest":
        # 本地验证 fail-closed 四个分支，用替身，不发起真实模型调用
        import time
        orig = globals()["_ai_call"]
        cases = []

        r1 = ai_review("x", "y", {}, enabled=False)
        cases.append(("AI 被跳过", r1))

        globals()["_ai_call"] = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("模拟网络失败"))
        cases.append(("调用失败", ai_review("x", "y", {}, timeout_s=5)))

        globals()["_ai_call"] = lambda *a, **k: "这不是 JSON，也没有字段"
        cases.append(("返回格式异常", ai_review("x", "y", {}, timeout_s=5)))

        # 超时分支：只替换底层模型调用，让 _ai_call 自己的超时逻辑真实生效
        import ai as _ai_mod
        orig_chat, orig_call = _ai_mod.chat, globals()["_ai_call"]
        globals()["_ai_call"] = orig

        def _slow_chat(*a, **k):
            time.sleep(2)
            return ('{"pass":true,"severity":"none","findings":[],"summary":""}', 2000)
        _ai_mod.chat = _slow_chat
        cases.append(("超时", ai_review("x", "y", {}, timeout_s=1)))
        _ai_mod.chat = orig_chat

        globals()["_ai_call"] = orig
        ok = True
        for name, r in cases:
            print("  %-14s blocked=%s ｜ %s" % (name, r["blocked"], r["reason"][:70]))
            ok = ok and r["blocked"]
        print("  fail-closed  : %s（4/4 必须全部拦截）" % ("✓ 通过" if ok else "✗ 未通过"))
        return 0 if ok else 1

    if a.cmd == "commit":
        cand = read(a.candidate)
        tk = json.loads(read(a.ticket)) if os.path.exists(a.ticket) else {}
        r = commit(cand, a.target, tk, a.log_dir, a.book_id, a.source)
        print("  commit: %s ｜ %s" % (r["status"], r.get("reason", r.get("target", ""))))
        return 0 if r["status"] == "written" else 2

    if a.cmd != "verify":
        print(__doc__)
        return 2

    cand = read(a.candidate)
    card = read(a.card)
    roles = read(a.roles) if a.roles else ""
    r = verify(cand, card, a.book_id, a.source, a.ch, roles,
               a.log_dir, not a.no_ai, a.ai_timeout, a.model_label)
    print("  统一验收：%s ｜ 来源=%s ｜ book_id=%s ｜ 章=%d" % (
        r["status"].upper(), a.source, a.book_id, a.ch))
    print("  代码硬约束命中：%d 条" % len(r["code_findings"]))
    for x in r["code_findings"][:6]:
        print("    - [%s] %s ｜%s" % (x["code"], x["reason"], x["evidence"]))
    print("  AI 语义审查：ok=%s blocked=%s ｜ %s" % (
        r["ai"]["ok"], r["ai"]["blocked"], r["ai"]["reason"][:100]))
    if r["ticket"] and a.ticket_out:
        os.makedirs(os.path.dirname(os.path.abspath(a.ticket_out)), exist_ok=True)
        with open(a.ticket_out, "w", encoding="utf-8") as f:
            json.dump(r["ticket"], f, ensure_ascii=False, indent=2)
        print("  放行票据：%s" % a.ticket_out)
    if r["blocked"]:
        print("  结论：拦截，不进入正式正文")
        return 2
    print("  结论：放行（需持票据走 commit 才能写入正文路径）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
