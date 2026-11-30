"""报 —— 把本轮对话里的任务变化报进 Task Graph（一行命令，永远 pending=1）

主人要的是：「我在这边聊着，那边画布就跟着变」。
机制不是"拿个模型一直读聊天记录"，而是**说话的这个人顺手报一笔**。

用法（在 任务图谱 目录下）：

    python 报.py "标题" --status ACTIVE --note "在干什么" --area AI小说工厂
    python 报.py "标题" --done              # 标记已完成（新建一条 DONE 卡）
    python 报.py "标题" --blocked "为什么"   # 卡住
    python 报.py "标题" --parent m-014      # 挂到某条父任务下
    python 报.py --report m-014 --progress 60 --note "干完了什么"
                                            # ★ 更新**已有**任务的进度（不建新卡）
    python 报.py --list-pending             # 看有哪些等我确认
    python 报.py --areas                    # 看有哪几大领域（分类清单）

★ 分类（area）—— 2026-10-10 主人要求「我到底有哪几大类的任务？」：
  **`--area` 不填就是「未分类」，绝不默认塞一个假分类。**
  （旧版 `--category` 默认值写死「本次会话」，97 条里 55 条全成了它 ——
   那不是分类，是来源。现在 area=领域、category=来源，两件事分开了。）
  九个领域的定义在 `领域.py`（单一真源），也可 `--area auto` 让它按关键词猜。

★ 铁律 15：这个脚本写进去的东西**一律 pending=1**（actor=agent）。
  转正只有一条路：人在画布上点「接受」（confirm_node）。
  本脚本**不提供**任何转正参数 —— 加了就等于开后门。

★ 图标即归属（2026-10-08 主人定）：导出成 XMind 时，**数据库里的每条任务都带图标**；
  主人在导图里手写、**不带图标**的条目是他的话 —— 读回进 owner_notes，**AI 一个字节都不碰**。
  所以改任务**走本脚本**（或 9134 的接口），**永远不要去手改 `.xmind`**。
  详见 `XMind图标约定.md`。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

BASE = os.environ.get("TASKGRAPH_URL", "http://127.0.0.1:9134")

# 走 urllib 而不是 requests：本机 127.0.0.1:7890 有代理，
# 而 urllib 默认会读 HTTP_PROXY。显式绕开，别让代理吞掉本地请求。
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

STATUSES = ["IDEA", "INBOX", "PLANNED", "READY", "ACTIVE", "BLOCKED",
            "PAUSED", "DONE", "CANCELLED", "ARCHIVED"]


def 会话id() -> str:
    """当前 DSH 会话 id —— 从环境取，取不到就返回空字符串。

    空 = **不建立关联**（不猜）。观察者只对真记了 session_id 的卡自动推进度，
    因为"把 A 会话的待办算到 B 任务头上"比"不更新"坏得多。
    """
    for k in ("DSH_SESSION_ID", "DSH_SESSION", "DSH_SESSIONID"):
        v = os.environ.get(k)
        if v and v.strip():
            return v.strip()
    return ""


def call(method: str, path: str, body: dict | None = None):
    url = BASE + path
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Content-Type": "application/json"})
    with _OPENER.open(req, timeout=10) as r:
        return json.loads(r.read().decode("utf-8"))


# ── P0-A · 工作回执的辅助（2026-10-31）────────────────────────────────
# 与建卡/报进度的根本区别：**回执不是任务**。它只写 events，不建 node、
# 不进待确认队列 —— 普通工作日志不能变成要主人逐条审批的任务（任务书§三.7）。

def 证据项(items: list | None) -> list:
    """把命令行给的 `kind:路径` 变成 {kind, ref, sha256}。

    ref 只留**文件名**：绝对路径绝不进库，之后还要上公网（任务书§三.11）。
    路径不存在时照抄原样、sha256 留空 —— 宁可少一条指纹，也不编一个。
    """
    out = []
    for it in items or []:
        kind, sep, p = str(it).partition(":")
        if not sep:
            kind, p = "file", str(it)
        p = p.strip()
        ref, sha = os.path.basename(p), ""
        if os.path.isfile(p):
            h = hashlib.sha256()
            with open(p, "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
            sha = h.hexdigest()
        out.append({"kind": (kind.strip() or "file"), "ref": ref, "sha256": sha})
    return out


def 触发同步(pid: str) -> None:
    """事件触发同步：回执落库后立刻把该项目推一次。

    用 detached 子进程 + pythonw：**不阻塞本命令，也不弹控制台黑框**
    （本机 python 无控制台时 spawn 控制台程序会闪窗，必须显式 CREATE_NO_WINDOW）。
    """
    nav = os.path.join(os.path.dirname(HERE), "项目导航", "同步.py")
    if not (pid and os.path.exists(nav)):
        return
    pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    exe = pyw if os.path.exists(pyw) else sys.executable
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        subprocess.Popen([exe, nav, "--force", f"--project={pid}"],
                         cwd=os.path.dirname(nav), creationflags=flags,
                         close_fds=True, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL)
    except OSError:
        pass


def main() -> int:
    ap = argparse.ArgumentParser(description="把任务变化报进 Task Graph（一律 pending=1）")
    ap.add_argument("title", nargs="?", help="任务标题")
    ap.add_argument("--status", "-s", choices=STATUSES, default="INBOX",
                    help="状态（默认 INBOX；--done / --blocked 会覆盖它）")
    ap.add_argument("--note", "-n", default="", help="说明 / 在干什么")
    ap.add_argument("--parent", "-p", default="", help="父任务 id（如 m-014）")
    ap.add_argument("--category", "-c", default="", help="来源（本次会话 / 看板镜像 / 自动发现），不填=空")
    ap.add_argument("--area", "-a", default="",
                    help="★ 领域分类：AI小说工厂 / 知识库 / 任务系统 / 电商客服 / 企业合规与报税 / "
                         "DSH与工具链 / 显卡与模型 / 个人生活 / 系统运维（不填=未分类）")
    ap.add_argument("--areas", action="store_true", help="列出所有领域后退出")
    ap.add_argument("--priority", default="P2", choices=["P0", "P1", "P2", "P3"])
    ap.add_argument("--progress", type=int, default=0, help="0-100")
    ap.add_argument("--done", action="store_true", help="标记为已完成")
    ap.add_argument("--blocked", metavar="原因", default=None, help="标记为卡住并写明原因")
    ap.add_argument("--list-pending", action="store_true", help="列出待确认的提议")
    ap.add_argument("--dry-run", action="store_true", help="只看会写什么，不写库")
    ap.add_argument("--report", metavar="任务id",
                    help="★ 更新**已有**任务的进度（不建新卡）：--report m-014 --progress 60")
    # ── P0-A · 工作回执（2026-10-31）──────────────────────────────────
    # 这几个参数的存在理由：让"这一轮实际做成了什么"有一条不需要人确认、
    # 也不会污染待确认队列的记录通道。
    ap.add_argument("--receipt", action="store_true",
                    help="★ 记一笔工作回执：只写 events，不建卡、不进待确认（需 --changed）")
    ap.add_argument("--project", default="",
                    help="项目 id（回执用；不给则查该会话已有的 session_bind，都不中=未归属）")
    ap.add_argument("--result", default="SUCCEEDED",
                    help="SUCCEEDED / FAILED / BLOCKED / PARTIAL / NOT_RUN")
    ap.add_argument("--changed", default="", help="本轮实际产生的变化（回执必填）")
    ap.add_argument("--evidence", action="append", default=[], metavar="KIND:PATH",
                    help="证据，可多次：file:路径 / url:网址。file 会自动算 sha256，只存文件名")
    ap.add_argument("--acceptance", default="UNVERIFIED",
                    help="UNVERIFIED（默认，未验收）/ VERIFIED / REJECTED")
    ap.add_argument("--event-id", default="",
                    help="幂等标识（不给则按内容指纹自动生成，重发不会重复入账）")
    ap.add_argument("--next", dest="next_action", default="", help="最短下一步")
    ap.add_argument("--receipts", action="store_true", help="列出工作回执")
    ap.add_argument("--unassigned", action="store_true", help="只看未归属收件区的回执")
    a = ap.parse_args()

    if a.areas:
        # 列出九大领域 —— 主人/agent 不用记，问脚本就行
        try:
            r = call("GET", "/api/areas")
        except Exception as e:
            print(f"连不上 {BASE}：{e}", file=sys.stderr)
            return 2
        print(f"九大领域（共 {r.get('total')} 条任务）：")
        for x in r.get("areas", []):
            print(f"  {x['icon']:<20} {x['name']:<16} {x['count']:>3} 条   {x['desc']}")
        return 0

    if a.list_pending:
        try:
            drafts = call("GET", "/api/drafts")
        except Exception as e:
            print(f"连不上 {BASE}：{e}", file=sys.stderr)
            return 2
        # /api/drafts 直接返回 list（不是 dict）——实测过，别再假设形状
        items = drafts if isinstance(drafts, list) else (
            drafts.get("nodes") or drafts.get("drafts") or [])
        if not items:
            print("没有待确认的提议。")
            return 0
        print(f"待确认 {len(items)} 条（等你点头才转正）：")
        for d in items:
            # 字段是 draft_id（不是 id）—— /api/drafts 的形状，实测过
            did = d.get("draft_id") or d.get("id")
            print(f"  {did}  [{d.get('status')}]  {d.get('title')}")
        return 0

    # ── ★ 更新已有任务的进度（主路径之二：AI 每做完一小步报一笔）──
    # 与建卡的区别：这条路**不新建任何东西**，只把一条已转正的任务往前推。
    # 闸门在服务端：pending=1 的提议卡它连碰都不碰（铁律 15）。
    if a.report:
        body = {"id": a.report, "progress": max(0, min(100, a.progress)),
                "note": a.note, "session": 会话id()}
        if a.dry_run:
            print("（dry-run，未写库）将提交：")
            print(json.dumps(body, ensure_ascii=False, indent=2))
            return 0
        try:
            r = call("POST", "/api/progress", body)
        except Exception as e:
            print(f"提交失败（{BASE}）：{e}", file=sys.stderr)
            return 2
        if not r.get("ok"):
            print(f"没写成：{r.get('error')}")
            return 1
        tail = "" if r.get("changed") else "（与现值相同，没变）"
        print(f"进度已更新：{r.get('id')}  「{r.get('title')}」  "
              f"{r.get('from')}% → {r.get('to')}%{tail}")
        return 0

    # ── ★ P0-A · 记一笔工作回执（2026-10-31）────────────────────────────
    # 这条路和上面两条都不一样：它**不新建任务、也不改任何进度**，
    # 只把"这一轮做成了什么 + 证据"记进 events，供公网 brief 读出来。
    if a.receipts or a.unassigned:
        if a.unassigned:
            q = "/api/receipts?unassigned=1"
        elif a.project:
            q = "/api/receipts?project=" + a.project
        else:
            q = "/api/receipts"
        try:
            r = call("GET", q)
        except Exception as e:  # noqa: BLE001
            print(f"连不上 {BASE}：{e}", file=sys.stderr)
            return 2
        rows = r.get("receipts") or []
        print(f"工作回执 {len(rows)} 条{'（未归属收件区）' if a.unassigned else ''}：")
        for x in rows:
            p = x.get("payload") or {}
            print(f"  #{x['id']}  {x['ts']}  [{x.get('result')}/{x.get('acceptance')}]  "
                  f"{x.get('project_id') or '(未归属)'}  {str(p.get('what_changed', ''))[:80]}")
        return 0

    if a.receipt:
        if not a.changed.strip():
            ap.error("--receipt 必须给 --changed（本轮实际产生的变化）")
        body = {
            "event_id": a.event_id,
            "project_id": a.project,
            "session_id": 会话id(),
            "event_type": "WORK_RESULT",
            "result": a.result,
            "what_changed": a.changed,
            "evidence": 证据项(a.evidence),
            "acceptance": a.acceptance,
            "proposed_next_action": a.next_action,
            "timestamp": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
            "source": "dsh-agent",
        }
        if a.dry_run:
            print("（dry-run，未写库）将提交：")
            print(json.dumps(body, ensure_ascii=False, indent=2))
            return 0
        try:
            r = call("POST", "/api/receipt", body)
        except Exception as e:  # noqa: BLE001
            print(f"提交失败（{BASE}）：{e}", file=sys.stderr)
            return 2
        if not r.get("ok"):
            print(f"没写成：{r.get('error')}")
            return 1
        tag = "（幂等命中，未重复入账）" if r.get("duplicate") else ""
        print(f"回执已记：{r.get('event_id')}  [{r.get('result')}/{r.get('acceptance')}]"
              f"  项目={r.get('project_id') or '(未归属收件区)'}"
              f"（{r.get('project_how')}）{tag}")
        if not r.get("project_id"):
            print("  ⚠ 未归属：既没有 --project，该会话也没有项目绑定 —— 已进未归属收件区，"
                  "不会被算进任何项目")
        elif not r.get("duplicate"):
            触发同步(r["project_id"])
            print("  已触发公网同步（后台，不阻塞）")
        return 0

    if not a.title:
        ap.error("需要标题，或用 --report <id>、--list-pending")

    body = {
        "title": a.title,
        "body": a.note,
        "status": a.status,
        "priority": a.priority,
        "category": a.category,
        # ★ 领域分类（2026-10-10）：不填 = 未分类。
        #   旧版 --category 默认「本次会话」，97 条里 55 条全成了它 —— 那不是分类，是来源。
        "area": a.area or "",
        "progress": max(0, min(100, a.progress)),
        # ★ 记下"这条卡是哪个会话建的" —— 观察者据此把那个会话的待办完成度自动推进来
        "session": 会话id(),
    }
    if a.done:
        body["status"] = "DONE"
        body["progress"] = 100
    if a.blocked is not None:
        body["status"] = "BLOCKED"
        body["blocking_reason"] = a.blocked
    if a.parent:
        body["parent_id"] = a.parent

    if a.dry_run:
        print("（dry-run，未写库）将提交：")
        print(json.dumps(body, ensure_ascii=False, indent=2))
        return 0

    try:
        r = call("POST", "/api/propose", body)
    except Exception as e:
        print(f"提交失败（{BASE}）：{e}", file=sys.stderr)
        return 2

    nid = r.get("id")
    print(f"已报：{nid}  「{a.title}」  pending={r.get('pending')}")
    if a.parent:
        # 父子关系单独建边（propose 只建点，不建边）
        try:
            call("POST", "/api/propose", {"kind": "edge", "src": a.parent,
                                          "dst": nid, "rel": "parent_of"})
            print(f"  已挂到父任务 {a.parent} 下")
        except Exception as e:
            print(f"  挂父任务失败：{e}", file=sys.stderr)
    print("  ⚠ 仍是待确认 —— 要转正请在画布上点「接受」")
    return 0


if __name__ == "__main__":
    sys.exit(main())
