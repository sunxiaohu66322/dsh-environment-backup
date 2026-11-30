"""领域（area）定义 —— 任务分类的**单一真源**。

为什么要有这个文件
──────────────────
2026-10-10 主人原话：「你这个分类分的太粗糙了。我到底有哪几大类的任务？
哪些任务属于电商类的？哪些是属于个人生活类的？你这边都没分，就十几个任务串成一块。」

查证后：**`category` 这一列一直在，但填的是"这条是哪来的"（本次会话 / 长期工作线），
不是"这条属于哪个领域"。** 根因是 `报.py` 的 `--category` 默认值写死成「本次会话」，
没人填就全是它 —— 97 条里 55 条都是这个默认值。

所以现在把两件事**拆开**：

    area  （领域）  ← 本文件：**这活在管什么**，主人一眼找得着
    origin（来源）  ← 保留 category 旧值：**这条哪来的**（本次会话 / 看板镜像 / 自动发现）

领域怎么定的
────────────
不是拍脑袋，是拿 97 条真实任务做聚类（`_试分簇.py`）看出来的自然簇：

    电商客服 2 · AI小说工厂 23 · 知识库 13 · 企业合规与报税 7 · 任务系统 12
    DSH与工具链 10 · 显卡与模型 4 · 小说创作 2 · 系统运维 6 · 兜不住 18

★ 两个**被历史检索推翻的初始想法**，记在这里免得以后又犯：

  ① **「个人生活」这个类不建。** 主人举例时说「哪些是属于个人生活类的」，
     但 97 条里**一条都归不进去**（检索员全量核过）。**照搬他的举例 = 建一个永远空着的类。**
     他要的是"能分辨"，不是"装得多" —— 真出现了再建（`AREAS` 里保留但**不参与分组显示**，
     见 `HIDDEN_AREAS`）。
  ② **「小说创作」并入「AI小说工厂」。** 原 9 类里它只有 2 条（奢靡场景库），
     且与工厂线共用同一批素材/文风资产 —— 单独一类是碎片。

★ 历史雏形不是没有过：上一代前端 `web\\src\\App.jsx.orig` 里有
  `CAT_COLORS = {开发, 调试, 调研, 运维, 电商, 其他, 未分类}` —— **里面就有「电商」**。
  也就是说主人今天要的不是新发明，是**把被弃用的"领域轴"捡回来**。

图标为什么用 symbol-*
─────────────────────
主人 2026-10-08 定的规矩：**导出 XMind 时带图标 = 数据库条目，不带图标 = 主人的手写备注。**
所以领域图标**必须挑一组我原来没用过的**，否则会跟「进度 / 旗帜 / 优先级」的既有约定打架。
`symbol-*` 正是这样一组（idea / lightning / heart / hourglass / code / image / music /
entertainment / telephone / pen / pin / rss / airplane / block / attention …），
全部在 `E:\Xmind\resources\app.asar` 里反查证实存在（不是凭记忆列的）。
"""
from __future__ import annotations

import os
import re

# 领域 → 图标 / 说明 / 关键词 / 工作目录特征
#
# ★ 顺序 = 导图里分组的显示顺序（正在干的、重要的在前）。
AREAS: dict[str, dict] = {
    "AI小说工厂": {
        "icon": "symbol-pen",
        "desc": "拆书 / 写书 / 推演三条线，素材库与换脸",
        "kw": ["拆书", "写书", "墨枢", "种子", "文风", "素材", "账本", "推演", "世界线",
               "换脸", "ComfyUI", "ReActor", "FishNovel", "奢靡", "场景库", "章节",
               "青魔", "庆余年", "财阀", "小说", "扩写", "DNA", "闭卷"],
        # 工作目录特征：最准的信号（零成本，比标题关键词准得多）
        "cwd": ["拆书车间", "写书车间", "推演车间", "小说工厂", "墨枢", "characters"],
    },
    "知识库": {
        "icon": "symbol-idea",
        "desc": "Wiki 词条 / 记忆库 / 抖音采集 / 整理器",
        "kw": ["知识库", "Wiki", "Vicky", "词条", "整理器", "记忆", "memhub", "记忆管家",
               "抖音", "采集", "重建", "灌库", "FTS", "蒸馏", "卡片"],
        "cwd": ["知识库整理", "视频知识库", "重建车间", "00-Wiki"],
    },
    "任务系统": {
        "icon": "symbol-lightning",
        "desc": "任务图谱本身（9134 / 画布 / XMind / 观察者）",
        "kw": ["任务图谱", "Task Graph", "任务地图", "任务系统", "图服务", "XMind", "Xmind",
               "看板", "观察者", "报.py", "9134", "进度", "分类", "泳道", "任务树",
               # 下面这些是 2026-10-10 试分后补的：漏网的 13 条全是这套系统自己的旧尝试
               "task-board", "taskboard", "ReactFlow", "Laya", "cognition-meter",
               "思维导图", "画布", "节点", "markdown 单一真源", "零依赖渲染",
               "任务管理", "任务索引", "扣掉任务", "勾掉任务", "看一遍，指出"],
        "cwd": ["任务图谱", "任务地图"],
    },
    "电商客服": {
        "icon": "symbol-telephone",
        "desc": "抖店 / 飞鸽 / 多店值守 / 比特浏览器",
        "kw": ["客服", "飞鸽", "抖店", "比特", "店铺", "自动回复", "话术", "值守", "电商",
               "多店", "挂机"],
        "cwd": ["客服插件", "客服值守", "kfauto", "电商"],
    },
    "企业合规与报税": {
        "icon": "symbol-hourglass",
        "desc": "报税 / 工商年报 / 税务流程采集 / 9160",
        "kw": ["报税", "税务", "税", "合规", "工商", "年报", "财务", "9160", "申报",
               "电子税务局", "纳税"],
        "cwd": ["企业合规", "报税"],
    },
    "DSH与工具链": {
        "icon": "symbol-code",
        "desc": "DSH 插件 / 网关 / 通知中继 / 桌面自动化",
        "kw": ["DSH", "插件", "网关", "邮件", "通知", "中继", "MCP", "工具链",
               "desktop", "桌面自动", "微信", "token", "规则", "技能", "everything"],
        "cwd": ["通知中继", "桌面工具", "微信工具", "skills", "profiles"],
    },
    "显卡与模型": {
        "icon": "symbol-image",
        "desc": "显存 / Ollama / llama.cpp / 模型管理",
        "kw": ["显卡", "显存", "Ollama", "llama", "模型", "8080", "11434", "GPU", "租约",
               "换脸服务", "占卡"],
        "cwd": ["llama.cpp", "ollama"],
    },
    "系统运维": {
        "icon": "symbol-pin",
        "desc": "常驻服务 / 计划任务 / 端口 / 备份 / 修复",
        "kw": ["自启", "计划任务", "服务", "端口", "备份", "修复", "构建", "编译",
               "Void", "运维", "守护", "启动"],
        "cwd": [],
    },
    "未分类": {
        "icon": "symbol-question",
        "desc": "还没归上的 —— 等主人点一下就知道该去哪",
        "kw": [],
        "cwd": [],
    },
}

# ★ 定义了但**不参与分组**的类（"个人生活"197 条里一条都归不进，见模块 docstring）
HIDDEN_AREAS = ("个人生活",)

# 兜底类名
FALLBACK = "未分类"


def visible_areas() -> list[str]:
    """导图里真正会画出来的类（顺序即显示顺序）。"""
    return [a for a in AREAS if a not in HIDDEN_AREAS]


def _score(meta: dict, title: str, body: str) -> int:
    """标题命中算 2 分、正文 1 分 —— 标题信息量更大。"""
    hay_t = (title or "").lower()
    hay_b = (body or "").lower()
    s = 0
    for k in meta["kw"]:
        kl = k.lower()
        if kl in hay_t:
            s += 2
        if kl in hay_b:
            s += 1
    return s


def guess(title: str, body: str = "", cwd: str = "") -> str:
    """猜领域 —— **只用在兜底**，猜不准就返回「未分类」，绝不硬塞。

    ★ 判据顺序（重要）：**先看工作目录，再看关键词。**
      检索员查证：`sessions.cwd` 是**最强且零成本**的信号 ——
      在 `拆书车间` 里聊出来的活几乎一定是 AI小说工厂，比标题关键词准得多。
    这个函数**不调模型**（主人明确说过不想为此烧 token）。
    """
    # ① 工作目录：命中即定，这是最硬的证据
    if cwd:
        cl = cwd.replace("/", "\\").lower()
        for name in visible_areas():
            for feat in AREAS[name]["cwd"]:
                if feat.lower() in cl:
                    return name

    # ② 关键词：取"命中最多"，不取"第一个命中"
    best, best_score = FALLBACK, 0
    for name in visible_areas():
        s = _score(AREAS[name], title, body)
        if s > best_score:
            best, best_score = name, s
    return best


def icon_of(area: str) -> str:
    return (AREAS.get(area) or AREAS[FALLBACK])["icon"]


def all_areas() -> list[str]:
    return list(AREAS.keys())


# ── 自检：跑 `python 领域.py` 打印分类法，并拿真实库试分一遍 ──────────────
if __name__ == "__main__":
    import collections
    import sqlite3

    print("九大领域（★ = 主人点名的）\n" + "─" * 46)
    for a in visible_areas():
        m = AREAS[a]
        print(f"  {m['icon']:<20} {a}\n{'':>23}{m['desc']}")
    if HIDDEN_AREAS:
        print(f"\n（暂不分组：{'、'.join(HIDDEN_AREAS)} —— 库里没有样本，建了就是空类）")

    db = os.path.join(os.path.dirname(os.path.abspath(__file__)), "graph.db")
    if os.path.exists(db):
        c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
        c.row_factory = sqlite3.Row
        cnt = collections.Counter()
        unmatched = []
        for r in c.execute("select title,body from nodes where coalesce(is_deleted,0)=0"):
            a = guess(r["title"] or "", r["body"] or "")
            cnt[a] += 1
            if a == FALLBACK:
                unmatched.append(r["title"] or "")
        print(f"\n拿库里的真任务试分（{sum(cnt.values())} 条）：")
        for a, n in cnt.most_common():
            print(f"  {n:>4}  {AREAS[a]['icon']:<20} {a}")
        if unmatched:
            print(f"\n没归上的 {len(unmatched)} 条（要人工点一下）：")
            for t in unmatched[:20]:
                print(f"      {t[:56]}")
