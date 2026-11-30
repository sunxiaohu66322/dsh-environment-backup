"""
图服务.py — Personal Task Graph 唯一真源的服务端

设计依据：G:\\...\\default-workspace\\任务图谱\\方案.md

三张表：nodes / edges / events。SQLite 单文件。仅 Python 标准库。

它同时说两套 API：
  ① 原生图 API（/api/graph, /api/propose, /api/focus, /api/events, /api/health）
  ② 兼容 API（/api/tasks, /api/styles, /api/drafts, /api/edges …）
     —— 这套是 I:\\react-flow-demo 那份 React Flow 画布已经在用的契约，
        所以画布**一行都不用改**就能读本服务。

铁律：AI 提议一律 pending=1，只有人（或人点过的按钮）能把它转正。
      本文件里没有任何按 confidence 自动转正的代码路径，且永远不要加。
"""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
# 领域定义（单一真源）—— 见 领域.py 的文件头，那里写了为什么这么分
from 领域 import AREAS, FALLBACK, guess as guess_area  # noqa: E402
import 项目管理 as PM  # noqa: E402  统一任务管理中心 · 项目层（2026-10-18）
DB_PATH = os.path.join(HERE, "graph.db")
# 画布产物：复用 react-flow-demo 已编译好的 dist（零构建）。可用 --dist 覆盖。
DIST_DIR = r"I:\react-flow-demo\dist"

# ── 「⟳ 重启本服务」按钮（2026-10-13 主人要求）────────────────────────────────
# 主人问「刷新页面算不算重启」→ 不算。改完代码必须换进程，F5 只是重拉 HTML。
# 9134 是**已构建的 React SPA**，改页面要重跑构建 → 风险大。所以由服务端插进去。
_RESTART_UI = """
<div style="position:fixed;top:10px;right:10px;z-index:99999">
  <button id=btnRestart title="改过代码后必须点这个，刷新页面不算。本进程退出后约 5~20 秒自己回来。"
    style="cursor:pointer;padding:6px 12px;border-radius:6px;border:1px solid #c9a227;background:#c9a227;color:#1a1a1a;font-size:13px;font-weight:600">⟳ 重启本服务</button>
</div>
<script>
(function(){
  var restarting=false;
  function msg(html,color){
    var n=document.getElementById('restartMsg');
    if(!n){ n=document.createElement('div'); n.id='restartMsg';
      n.style.cssText='position:fixed;top:52px;right:10px;z-index:99999;max-width:340px;'
        +'padding:8px 12px;border-radius:6px;font-size:13px;background:#fff8e1;'
        +'border:1px solid #c9a227;color:#5c4400;box-shadow:0 2px 8px rgba(0,0,0,.15)';
      document.body.appendChild(n); }
    n.style.display='block'; if(color) n.style.color=color; n.innerHTML=html;
  }
  document.getElementById('btnRestart').onclick = async function(){
    if(restarting) return;
    if(!confirm('重启任务图谱服务？\\n\\n正在跑的活会中断。约 5~20 秒后自动回来，页面会自己刷新。')) return;
    restarting=true;
    var b=this; b.disabled=true; b.textContent='⟳ 正在重启…';
    msg('<b>正在重启…</b> 本进程退出后由中继器拉起，这个页面每秒探一次，回来就自动刷新。');
    try{ await fetch('/api/restart',{method:'POST'}); }catch(e){}
    var t0=Date.now();
    while(Date.now()-t0 < 90000){
      await new Promise(function(r){setTimeout(r,1000);});
      try{
        var a=await (await fetch('/api/health?t='+Date.now(),{cache:'no-store'})).json();
        await new Promise(function(r){setTimeout(r,700);});
        var c=await (await fetch('/api/health?t='+Date.now(),{cache:'no-store'})).json();
        if(a&&c){ msg('<b>✓ 已重启，正在刷新…</b>','#1b5e20'); setTimeout(function(){location.reload();},600); return; }
      }catch(e){}
    }
    restarting=false; b.disabled=false; b.textContent='⟳ 重启本服务';
    msg('<b>✗ 60 秒内没等到它回来。</b><br>手动起：计划任务「Task Graph 服务 (9134)」。','#b00020');
  };
})();
</script>
"""
HOST = "127.0.0.1"
PORT = 9134


def _esc(s) -> str:
    return str(s or "").replace("&", "&amp;").replace("<", "&lt;").replace(
        ">", "&gt;").replace('"', "&quot;")


_PAGE_EMPTY = """<!doctype html><html lang=zh><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<title>项目进度</title>
<style>body{font-family:system-ui,'Microsoft YaHei';max-width:640px;margin:12vh auto;padding:0 20px;color:#333}
.card{background:#fff;border:1px solid #e3e6ea;border-radius:12px;padding:28px;box-shadow:0 2px 10px rgba(0,0,0,.05)}
h1{font-size:18px;margin:0 0 10px}p{color:#666;line-height:1.7;margin:6px 0}</style>
<div class=card><h1>📋 项目进度</h1><p>__HINT__</p></div>"""

_PAGE_LIST = """<!doctype html><html lang=zh><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<title>项目列表</title>
<style>body{font-family:system-ui,'Microsoft YaHei';max-width:760px;margin:8vh auto;padding:0 20px;color:#333;background:#f5f6f8}
h1{font-size:20px}a.row{display:block;background:#fff;border:1px solid #e3e6ea;border-radius:12px;padding:16px 20px;margin:12px 0;text-decoration:none;color:#333;box-shadow:0 2px 8px rgba(0,0,0,.04)}
a.row:hover{border-color:#4a90d9}.row b{font-size:16px}.row .meta{display:block;color:#888;font-size:13px;margin:6px 0}
.row .bar{display:block;height:8px;background:#edf0f3;border-radius:4px;overflow:hidden}
.row .bar i{display:block;height:100%;background:linear-gradient(90deg,#4a90d9,#63c08a)}}</style>
<h1>📋 各对话的项目页（各归各，每页只有七阶段）</h1>
__ROWS__"""

_PAGE_PROJECT = """<!doctype html><html lang=zh><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<title>__TITLE__ · 七阶段进度</title>
<style>
*{box-sizing:border-box}
body{font-family:system-ui,'Microsoft YaHei';margin:0;padding:20px;color:#2b2f36;background:#f5f6f8}
header{max-width:1280px;margin:0 auto 16px}
h1{font-size:21px;margin:0 0 4px}.goal{color:#667;font-size:14px;margin:2px 0 12px}
.overall{display:flex;align-items:center;gap:12px}
.overall .bar{flex:1;height:16px;background:#e7eaee;border-radius:8px;overflow:hidden}
.overall .bar i{display:block;height:100%;background:linear-gradient(90deg,#4a90d9,#63c08a);transition:width .5s}
.overall b{font-size:22px;min-width:70px;text-align:right}
.warn{max-width:1280px;margin:0 auto 12px;background:#fff8e1;border:1px solid #f0d47a;border-radius:10px;padding:10px 16px;color:#7a5c00;font-size:14px;display:none}
#wrap{max-width:1280px;margin:0 auto;display:flex;gap:18px;align-items:flex-start}
#rail{width:300px;flex:none;display:flex;flex-direction:column;gap:10px}
.scard{background:#fff;border:1px solid #e3e6ea;border-radius:10px;padding:10px 12px;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.04);transition:all .2s}
.scard .hd{display:flex;align-items:center;gap:8px}
.scard .num{width:22px;height:22px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;color:#fff;background:#c3c9d1}
.scard .nm{font-size:13.5px;color:#555;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.scard .pc{margin-left:auto;font-size:12px;color:#99a;flex:none}
.scard .blist{margin-top:6px;border-top:1px dashed #eef0f2;padding-top:5px}
.scard .blist div{font-size:11.5px;color:#889;padding:2px 0 2px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.scard.done{background:#f6f7f8}
.scard.done .nm{color:#b0b5bc;text-decoration:line-through}
.scard.done .num{background:#9fd8b4}
.scard.doing{border-color:#4a90d9;box-shadow:0 0 0 2px rgba(74,144,217,.18)}
.scard.doing .nm{font-weight:800;font-size:15px;color:#1c2530}
.scard.doing .num{background:#4a90d9}
.scard.sel{outline:2px solid #63c08a;outline-offset:1px}
.scard.big{padding:14px}
#panel{flex:1;min-width:0;background:#fff;border:1px solid #e3e6ea;border-radius:12px;padding:20px 24px;box-shadow:0 2px 8px rgba(0,0,0,.04)}
#panel h2{margin:0 0 2px;font-size:19px}
#panel .pbig{font-size:30px;font-weight:800;color:#4a90d9}
#panel .cond{color:#667;font-size:13px;margin:4px 0 0}
#panel .brief{margin:12px 0;padding:10px 14px;background:#f4f7fb;border-left:3px solid #4a90d9;border-radius:6px;font-size:13.5px;color:#334;line-height:1.7}
#panel h3{font-size:14px;margin:16px 0 6px;color:#556}
.b{padding:7px 0;border-top:1px dashed #eef0f2}
.b .t{font-size:13.5px;color:#334;display:flex;gap:8px;align-items:baseline}
.b.done .t{color:#b0b5bc;text-decoration:line-through}
.b .pct{margin-left:auto;color:#99a;font-size:12px}
.b .note{font-size:12px;color:#889;margin:2px 0 0 14px}
.b .kids{margin:4px 0 0 22px}
.b .kids .b{border-top:1px dotted #f0f2f4;padding:4px 0}
.b .kids .t{font-size:12.5px;color:#556}
.b .kids.done .t{color:#b0b5bc;text-decoration:line-through}
details.hist{margin-top:18px;border-top:1px solid #eef0f2;padding-top:10px}
details.hist summary{cursor:pointer;font-size:13px;color:#667}
details.hist .h{font-size:12.5px;color:#775;padding:6px 0;border-top:1px dashed #f2f0e8;line-height:1.6}
details.hist .h b{color:#4a6b9d}
details.hist .h .why{color:#998}
footer{max-width:1280px;margin:16px auto 0;color:#99a;font-size:12px;text-align:center}
footer a{color:#4a90d9}
.empty{color:#99a;font-size:13px;padding:30px 0;text-align:center}
</style>
<header>
  <h1>📋 <span id=pname>…</span></h1><div class=goal id=goal></div>
  <div class=overall><div class=bar><i id=obar style="width:0"></i></div><b id=opct>0%</b></div>
</header>
<div class=warn id=warn></div>
<div id=wrap>
  <div id=rail></div>
  <div id=panel><div class=empty>加载中…</div></div>
</div>
<footer>每 15 秒自动读取进度（不打扰对话）· 上次读取 <span id=ts>-</span> ·
<a href=/p>项目列表</a> · <a href=/>全景画布</a></footer>
<script>
const PID='__PID__';
const esc=s=>(s==null?'':String(s)).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let DATA=null,SEL=null,FOLLOW=true;
function render(){
  const plan=DATA.stage_plan||[],cur=DATA.current_stage||0;
  if(FOLLOW||SEL==null)SEL=cur;
  document.getElementById('pname').textContent=DATA.name;
  document.getElementById('goal').textContent=DATA.goal||'';
  document.getElementById('opct').textContent=(DATA.overall||0).toFixed(0)+'%';
  document.getElementById('obar').style.width=(DATA.overall||0)+'%';
  document.getElementById('rail').innerHTML=plan.map((s,i)=>{
    const done=i<cur||(DATA.overall>=100),doing=(i===cur);
    const cls='scard'+(done?' done':'')+(doing?' doing big':'')+(i===SEL?' sel':'');
    const bars=(s.branches||[]).map(b=>'<div'+(b.done?' style="text-decoration:line-through;color:#c3c9d1"':'')+'>'+esc(b.title)+' '+Math.round(b.pct||0)+'%</div>').join('');
    return '<div class="'+cls+'" id="sc'+i+'" onclick="pick('+i+')">'+
      '<div class=hd><span class=num>'+(done?'✓':(i+1))+'</span>'+
      '<span class=nm>'+esc(s.name)+'</span>'+
      '<span class=pc>'+Math.round(s.pct||0)+'%</span></div>'+
      ((i===SEL&&bars)?'<div class=blist>'+bars+'</div>':'')+
      '</div>';
  }).join('');
  const s=plan[SEL]||{};
  const curMark=(SEL===cur)?' <span style="font-size:12px;color:#4a90d9;border:1px solid #4a90d9;border-radius:4px;padding:1px 6px;vertical-align:middle">当前阶段</span>':'';
  const branches=(s.branches||[]).map(b=>{
    const kids=(b.children||[]).map(k=>'<div class="b'+(k.done?' done':'')+'"><div class=t><span>'+esc(k.title)+'</span><span class=pct>'+Math.round(k.pct||0)+'%</span></div></div>').join('');
    return '<div class="b'+(b.done?' done':'')+'"><div class=t><span>'+(b.done?'✓ ':'· ')+esc(b.title)+'</span><span class=pct>'+Math.round(b.pct||0)+'%</span></div>'+
      (b.note?'<div class=note>'+esc(b.note)+'</div>':'')+
      (kids?'<div class=kids>'+kids+'</div>':'')+'</div>';
  }).join('');
  const hn=(s.history||[]).length;
  const hist=(s.history||[]).map(h=>'<div class=h><b>'+esc((h.ts||'').slice(0,16))+'</b> 「'+esc(h.old)+'」→「'+esc(h.new)+'」'+(h.reason?'<span class=why> · 原因：'+esc(h.reason)+'</span>':'')+'</div>').join('');
  document.getElementById('panel').innerHTML=
    '<h2>'+esc(s.name||'')+curMark+'</h2>'+
    '<div class=pbig>'+Math.round(s.pct||0)+'%</div>'+
    (s.cond?'<div class=cond>完成条件：'+esc(s.cond)+'</div>':'')+
    (s.brief?'<div class=brief>'+esc(s.brief)+'</div>':'')+
    '<h3>支线任务（最多三层）</h3>'+
    (branches||'<div class=empty>本阶段还没有支线 —— 在对话里跟 AI 商量好，它会写进来。</div>')+
    (hn?'<details class=hist><summary>改版历史（'+hn+'）—— 之前什么方向、为什么改</summary>'+hist+'</details>':'');
  const wait=(DATA.changesets||[]).filter(c=>c.status==='needs_confirm');
  const w=document.getElementById('warn');
  if(wait.length){w.style.display='block';
    w.innerHTML='⏸ 有 <b>'+wait.length+'</b> 项等你确认（阶段推进等大事）—— 到对话里跟 AI 说「查看待确认」看明细后拍板。';
  } else w.style.display='none';
  document.getElementById('ts').textContent=new Date().toLocaleTimeString('zh-CN');
}
function pick(i){SEL=i;FOLLOW=false;render();}
async function tick(){
  try{const r=await fetch('/api/projects/'+PID,{cache:'no-store'});
    const j=await r.json();
    if(j.ok){DATA=j.project;render();}
  }catch(e){}
}
tick();setInterval(tick,15000);
</script>"""

# ── 状态与关系类型 ───────────────────────────────────────────────
# 后端**存**画布那套词（IDEA/ACTIVE/DONE…），因为看板、卡片、图例都以它为准；
# 旧库里的 pending/in_progress/completed 也照收（迁移期两套并存），写进去时折成新的。
#
# ⚠️ 2026-10-04 踩过的坑：早先这里只认 6 个小写词，而画布发的是 'ACTIVE'，
#    于是 update_node() 把它**静默改成 "pending"**，接口还回 `updated: [... 'status']`
#    说"改好了" —— 界面显示成功、库里没变、接口不报错。主人报"状态改不了"就是这个。
STATUS_CANON = {
    # 旧词 → 新词
    "pending": "INBOX", "in_progress": "ACTIVE", "completed": "DONE",
    "paused": "PAUSED", "blocked": "BLOCKED", "cancelled": "CANCELLED",
}
STATUSES = ("IDEA", "INBOX", "PLANNED", "READY", "ACTIVE", "BLOCKED",
            "PAUSED", "DONE", "CANCELLED", "ARCHIVED", "AI_PENDING")


def canon_status(v) -> str | None:
    """把任何写法的状态折成规范值；认不出返回 None（调用方决定是保留原值还是拒绝）。"""
    if v is None:
        return None
    s = str(v).strip()
    if not s:
        return None
    if s in STATUSES:
        return s
    low = s.lower()
    if low in STATUS_CANON:
        return STATUS_CANON[low]
    up = s.upper()
    if up in STATUSES:
        return up
    return None


PRIORITIES = ("P0", "P1", "P2", "P3")

# 7 种关系（这是 edges.kind 的**约定**，不是数据库约束 —— 加第 8 种不用改表）
EDGE_KINDS = {
    "parent_of": "父任务 → 子任务",
    "depends_on": "A 依赖 B",
    "blocks": "A 阻塞 B",
    "derived_from": "A 来源于 B",
    "relates_to": "A 与 B 相关",
    "branch_of": "A 是 B 的分支",
    "option_of": "A 是 B 的备选方案",
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS nodes (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  body            TEXT DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'pending',
  priority        TEXT DEFAULT 'P2',
  category        TEXT DEFAULT '未分类',
  progress        INTEGER DEFAULT 0,
  blocking_reason TEXT,
  icon            TEXT,
  tags            TEXT DEFAULT '[]',      -- JSON 数组
  x               REAL, y REAL,           -- 画布坐标（唯一真源，不再存 side-file）
  is_focus        INTEGER DEFAULT 0,      -- ★ 当前焦点
  pending         INTEGER DEFAULT 0,      -- ★ 1 = AI 提议，待人确认
  origin_turn     TEXT,                   -- 证据：哪一轮
  evidence        TEXT,                   -- 证据：原话/结论
  actor           TEXT DEFAULT 'human',   -- 谁建的：human | agent
  owner_notes     TEXT DEFAULT '',        -- ★ 主人在 XMind 导图里写的备注（只读导入）
  session_id      TEXT DEFAULT '',        -- ★ 这条卡是哪个 DSH 会话建的（观察者据此自动推进度）
  created_at      TEXT, updated_at TEXT,
  is_deleted      INTEGER DEFAULT 0
);

-- ★ 通用图：kind 是自由字符串，不是枚举列。这是与 Vikunja/OpenProject 的根本区别。
CREATE TABLE IF NOT EXISTS edges (
  id         TEXT PRIMARY KEY,
  src        TEXT NOT NULL,
  dst        TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'relates_to',
  label      TEXT DEFAULT '',
  note       TEXT DEFAULT '',
  pending    INTEGER DEFAULT 0,
  actor      TEXT DEFAULT 'human',
  origin_turn TEXT,
  created_at TEXT,
  UNIQUE(src, dst, kind)
);
CREATE INDEX IF NOT EXISTS idx_edges_src ON edges(src, kind);
CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst, kind);

-- 事件流。actor 是真参数，不许硬编码（旧系统的教训：12929 行假的 "user"）
CREATE TABLE IF NOT EXISTS events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts       TEXT NOT NULL,
  node_id  TEXT, edge_id TEXT,
  actor    TEXT NOT NULL,
  kind     TEXT NOT NULL,
  from_val TEXT, to_val TEXT,
  payload  TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_node ON events(node_id, ts DESC);

-- 会话实时感知（观察者每分钟写，2026-10-08）。
-- 只记事实：哪个会话在跑、跑到第几轮、待办完成几项。
-- likely_node 是按标题相似度猜的**提示**，不是关联（不写 nodes）。
CREATE TABLE IF NOT EXISTS sessions (
  session_id    TEXT PRIMARY KEY,
  title         TEXT DEFAULT '',
  cwd           TEXT DEFAULT '',
  first_seen    TEXT,
  scanned_at    TEXT,                     -- 观察者最后一次扫到它的时间（每分钟都刷新）
  last_seen     TEXT,                     -- ★ 会话**自己**最后活动的时间（= last_msg_at）
  last_msg_at   TEXT,
  last_turn     INTEGER DEFAULT 0,
  open_turn     INTEGER DEFAULT 0,
  steps         INTEGER DEFAULT 0,
  todos_json    TEXT DEFAULT '[]',
  todos_done    INTEGER DEFAULT 0,
  todos_total   INTEGER DEFAULT 0,
  likely_node   TEXT,
  new_candidate INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sessions_seen ON sessions(last_seen DESC);
"""


def now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:10]}"


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    # ★ 迁移：老库补列。
    #   CREATE TABLE IF NOT EXISTS 对**已存在**的表不加列 —— 所以新列必须显式 ALTER。
    #   ALTER 幂等，跑多少次都安全。
    ncols = {r[1] for r in conn.execute("PRAGMA table_info(nodes)").fetchall()}
    if "owner_notes" not in ncols:
        conn.execute("ALTER TABLE nodes ADD COLUMN owner_notes TEXT DEFAULT ''")
    if "session_id" not in ncols:
        conn.execute("ALTER TABLE nodes ADD COLUMN session_id TEXT DEFAULT ''")
    # ★ area（领域）—— 2026-10-10 主人「分类太粗糙」的落点。
    #   与 category（来源）**分开**：category 装"哪来的"，area 装"这活在管什么"。
    #   旧库里 category 被当类别用过（"本次会话"等），迁移时**不删旧值**，
    #   只把"看起来像领域"的那几个搬过来（见 _迁移_领域.py）。
    if "area" not in ncols:
        conn.execute("ALTER TABLE nodes ADD COLUMN area TEXT DEFAULT ''")
    scols = {r[1] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
    if "scanned_at" not in scols:
        conn.execute("ALTER TABLE sessions ADD COLUMN scanned_at TEXT")
    # ★ P0-A（2026-10-31）：工作回执（WORK_RESULT）落 events。
    #   原来 events 只有自增 id，**没有任何幂等键** —— 同一次工作回执网络重试两次
    #   就会一字不差地记两笔账。所以补两列（都可空，老行零影响）：
    #     event_id   —— 幂等键，部分唯一索引只约束非空行，历史 604 行不动；
    #     project_id —— 便于"按项目取最近成果"，不必每次解 JSON payload。
    ecols = {r[1] for r in conn.execute("PRAGMA table_info(events)").fetchall()}
    if "event_id" not in ecols:
        conn.execute("ALTER TABLE events ADD COLUMN event_id TEXT")
    if "project_id" not in ecols:
        conn.execute("ALTER TABLE events ADD COLUMN project_id TEXT")
    conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_events_event_id "
                 "ON events(event_id) WHERE event_id IS NOT NULL")
    conn.execute("CREATE INDEX IF NOT EXISTS ix_events_project_kind "
                 "ON events(project_id, kind)")
    conn.commit()
    conn.close()


def log_event(conn, actor: str, kind: str, node_id=None, edge_id=None,
              from_val=None, to_val=None, payload=None) -> None:
    conn.execute(
        "INSERT INTO events (ts, node_id, edge_id, actor, kind, from_val, to_val, payload)"
        " VALUES (?,?,?,?,?,?,?,?)",
        (now(), node_id, edge_id, actor, kind, from_val, to_val,
         json.dumps(payload, ensure_ascii=False) if payload is not None else None),
    )


# ── P0-A · 工作回执（WORK_RESULT，2026-10-31）─────────────────────────
# 落点刻意选 events、**不选 nodes**：
#   · events 是"发生过什么"的流水账；node 是"要做什么"的任务卡；
#   · 回执是事实记录，不是待办 —— 写进 nodes 就变成待确认队列里的第 192 条，
#     而任务书§三.7 明确禁止"普通工作日志变成需要主人逐条审批的任务"；
#   · 所以本函数**不碰 nodes.pending**，也**不碰 pct/overall/current_stage**
#     （未验收成果不得增加正式完成率）。
RECEIPT_RESULTS = ("SUCCEEDED", "FAILED", "BLOCKED", "PARTIAL", "NOT_RUN")
RECEIPT_ACCEPT = ("UNVERIFIED", "VERIFIED", "REJECTED")
RECEIPT_MAX_EVIDENCE = 20
RECEIPT_MAX_TEXT = 4000


def _receipt_project(conn, project_id: str, session_id: str):
    """定项目身份 → (project_id, how)。

    铁律（对齐 导航库.py 设计红线 1）：**绝不按标题或关键词猜项目**。
    判定顺序：显式 project_id → 该会话已有的 session_bind → 都没有则 ''（未归属收件区）。
    """
    if project_id:
        row = conn.execute("SELECT id FROM projects WHERE id=? AND is_deleted=0",
                           (project_id,)).fetchone()
        return (project_id, "explicit") if row else ("", "explicit-not-found")
    if session_id:
        row = conn.execute("SELECT project_id FROM session_bind WHERE session_id=?",
                           (session_id,)).fetchone()
        if row and row["project_id"]:
            return row["project_id"], "session_bind"
    return "", "unassigned"


def _receipt_fp(project_id, session_id, result, what_changed, evidence) -> str:
    """调用方没给 event_id 时的兜底幂等键：取内容指纹。"""
    ev = sorted((str(e.get("kind") or ""), str(e.get("ref") or ""),
                 str(e.get("sha256") or ""))
                for e in (evidence or []) if isinstance(e, dict))
    raw = "|".join([project_id or "", session_id or "", result or "",
                    (what_changed or "").strip(),
                    json.dumps(ev, ensure_ascii=False)])
    return "auto-" + hashlib.sha256(raw.encode("utf-8")).hexdigest()[:20]


def add_receipt(data: dict, actor: str = "dsh-agent") -> dict:
    """记一笔工作回执。**幂等**：同 event_id 重发 → duplicate=True，不重复入账。"""
    if not isinstance(data, dict):
        raise ValueError("body 必须是对象")
    result = str(data.get("result") or "").strip().upper()
    if result not in RECEIPT_RESULTS:
        raise ValueError("result 必须是 %s 之一" % "/".join(RECEIPT_RESULTS))
    what = str(data.get("what_changed") or "").strip()
    if not what:
        raise ValueError("缺 what_changed（本轮实际产生的变化）")
    acceptance = str(data.get("acceptance") or "UNVERIFIED").strip().upper()
    if acceptance not in RECEIPT_ACCEPT:
        raise ValueError("acceptance 必须是 %s 之一" % "/".join(RECEIPT_ACCEPT))

    ev = []
    for e in (data.get("evidence") or [])[:RECEIPT_MAX_EVIDENCE]:
        if not isinstance(e, dict):
            continue
        ev.append({"kind": str(e.get("kind") or "file")[:40],
                   "ref": str(e.get("ref") or "")[:500],
                   "sha256": str(e.get("sha256") or "")[:64]})

    sid = (data.get("session_id") or "").strip()
    conn = connect()
    try:
        pid, how = _receipt_project(conn, (data.get("project_id") or "").strip(), sid)
        eid = (data.get("event_id") or "").strip() or _receipt_fp(
            pid, sid, result, what, ev)
        # ⚠ events.ts 的语义从头就是「记账时刻」（log_event 一直写 now()）。
        #   回执也一样：列里的 ts = 服务端落库时间，**不接受调用方改写**，
        #   否则调用方给个历史时间戳就能让「该同步」的判定漏掉这条回执。
        #   调用方声明的发生时间进 payload.timestamp，只做展示。
        ts = now()
        reported = str(data.get("timestamp") or "").strip() or ts
        payload = {
            "event_type": "WORK_RESULT",
            "result": result,
            "what_changed": what[:RECEIPT_MAX_TEXT],
            "evidence": ev,
            "acceptance": acceptance,
            "proposed_next_action": str(data.get("proposed_next_action") or "")[:1000],
            "task_id": data.get("task_id"),
            "stage_id": data.get("stage_id"),
            "session_id": sid,
            "project_how": how,
            "requested_project": data.get("project_id") or "",
            "source": actor,
            "timestamp": reported,
            "recorded_at": ts,
        }
        try:
            cur = conn.execute(
                "INSERT INTO events (ts, node_id, actor, kind, from_val, to_val,"
                " payload, event_id, project_id) VALUES (?,?,?,?,?,?,?,?,?)",
                (ts, data.get("task_id"), actor, "WORK_RESULT", result, acceptance,
                 json.dumps(payload, ensure_ascii=False), eid, pid))
            conn.commit()
            return {"ok": True, "duplicate": False, "event_id": eid,
                    "event_row_id": cur.lastrowid, "project_id": pid,
                    "project_how": how, "result": result,
                    "acceptance": acceptance, "timestamp": reported,
                    "recorded_at": ts, "pending_created": False}
        except sqlite3.IntegrityError:
            # 幂等命中：这次一个字都没写
            conn.rollback()
            row = conn.execute("SELECT id, ts FROM events WHERE event_id=?",
                               (eid,)).fetchone()
            return {"ok": True, "duplicate": True, "event_id": eid,
                    "event_row_id": row["id"] if row else None,
                    "first_ts": row["ts"] if row else None,
                    "project_id": pid, "project_how": how, "result": result,
                    "acceptance": acceptance, "pending_created": False}
    finally:
        conn.close()


def list_receipts(project_id: str = "", limit: int = 30,
                  unassigned: bool = False) -> dict:
    """读工作回执。unassigned=True 时只出**未归属收件区**（project_id 为空）。"""
    conn = connect()
    try:
        where = ["kind='WORK_RESULT'"]
        args: list = []
        if unassigned:
            where.append("COALESCE(project_id,'')=''")
        elif project_id:
            where.append("project_id=?")
            args.append(project_id)
        args.append(max(1, min(200, int(limit or 30))))
        rows = []
        for r in conn.execute(
                "SELECT id, ts, event_id, project_id, actor, from_val AS result,"
                " to_val AS acceptance, payload FROM events WHERE "
                + " AND ".join(where) + " ORDER BY id DESC LIMIT ?", args):
            d = dict(r)
            try:
                d["payload"] = json.loads(d["payload"] or "{}")
            except (TypeError, ValueError):
                pass
            rows.append(d)
        return {"ok": True, "count": len(rows), "receipts": rows}
    finally:
        conn.close()


# ── 原生图读取 ───────────────────────────────────────────────────
def node_row_to_dict(r: sqlite3.Row) -> dict:
    d = dict(r)
    try:
        d["tags"] = json.loads(d.get("tags") or "[]")
    except Exception:
        d["tags"] = []
    return d


def get_graph(include_pending: bool = True, include_deleted: bool = False) -> dict:
    conn = connect()
    q = "SELECT * FROM nodes WHERE 1=1"
    if not include_deleted:
        q += " AND is_deleted=0"
    if not include_pending:
        q += " AND pending=0"
    nodes = [node_row_to_dict(r) for r in conn.execute(q + " ORDER BY created_at")]
    ids = {n["id"] for n in nodes}
    edges = []
    for r in conn.execute("SELECT * FROM edges ORDER BY created_at"):
        e = dict(r)
        # 端点已被删/未加载的边不返回，避免画布出现悬空线
        if e["src"] in ids and e["dst"] in ids:
            edges.append(e)
    focus = [n["id"] for n in nodes if n["is_focus"]]
    pending = [n["id"] for n in nodes if n["pending"]]
    conn.close()
    return {"nodes": nodes, "edges": edges, "focus": focus,
            "pending": pending, "kinds": EDGE_KINDS, "statuses": list(STATUSES)}


# ── 兼容层：把图投影成画布认识的两套结构 ─────────────────────────
def as_tasks() -> list:
    """画布 /api/tasks：task 形状。category 决定它落在哪条泳道。"""
    g = get_graph()
    out = []
    for n in g["nodes"]:
        out.append({
            "task_id": n["id"], "title": n["title"], "description": n["body"] or "",
            "status": n["status"], "priority": n["priority"], "category": n["category"],
            "progress_pct": n["progress"] or 0, "blocking_reason": n["blocking_reason"],
            "parent_task_id": None, "icon": n["icon"],
            "is_manual": 0 if n["actor"] == "agent" else 1,
            "is_locked": 1 if n["is_focus"] else 0,
            "source_agent": n["actor"], "source_session": n["origin_turn"],
            "created_at": n["created_at"], "updated_at": n["updated_at"],
        })
    return out


def as_styles() -> dict:
    """画布 /api/styles：{nodes:{id:{position,...}}, edges:{eid:{source,target,label,kind}}}"""
    g = get_graph()
    styles = {"nodes": {}, "edges": {}}
    for n in g["nodes"]:
        st = {}
        if n["x"] is not None and n["y"] is not None:
            st["position"] = {"x": n["x"], "y": n["y"]}
        if n["tags"]:
            st["tags"] = n["tags"]
        if n["is_focus"]:
            st["bgColor"] = "#f85149"      # 焦点=红底，一眼可见
            st["bgOpacity"] = 40
        if n["pending"]:
            st["bgColor"] = "#8957e5"      # 待确认=紫
            st["bgOpacity"] = 25
        if st:
            styles["nodes"][n["id"]] = st
    for e in g["edges"]:
        styles["edges"][e["id"]] = {
            "source": e["src"], "target": e["dst"],
            "label": e["label"] or EDGE_KINDS.get(e["kind"], e["kind"]),
            "kind": e["kind"], "pending": e["pending"],
        }
    return styles


def as_drafts() -> list:
    """画布 /api/drafts：只出 pending=1 的 AI 提议。画布会渲成虚线卡 + 采纳/拒绝按钮。"""
    conn = connect()
    rows = conn.execute(
        "SELECT * FROM nodes WHERE pending=1 AND is_deleted=0 ORDER BY created_at DESC LIMIT 200"
    ).fetchall()
    conn.close()
    out = []
    for r in rows:
        d = node_row_to_dict(r)
        out.append({
            "draft_id": d["id"], "title": d["title"],
            "evidence": d["evidence"] or d["body"] or "（AI 提议，待人工确认）",
            "status": d["status"], "priority": d["priority"], "category": d["category"],
            "confidence": None, "draft_status": "pending_review",
            "source_agent": d["actor"], "source_session": d["origin_turn"],
            "created_at": d["created_at"],
        })
    return out


# ── 写操作 ───────────────────────────────────────────────────────
def create_node(data: dict, actor: str = "human") -> dict:
    # ★ 闸门（铁律 15，两道保险，改这块时都不许拆）：
    #   ① agent 建的节点一律 pending=1，无论它自称多确定；
    #   ② 没明说 pending 的，一律按 pending=1 处理 —— "人从画布上建一条"同样是**提议**，
    #      它还没被真跑过、没被结算。只有显式 pending=False/0 才转正，而那只有
    #      confirm_node()（人点的按钮或人工 CLI）会走。
    if actor == "agent":
        pending = 1
    elif "pending" in data:
        pending = 1 if data.get("pending") else 0
    else:
        pending = 1
    nid = data.get("id") or new_id("n")
    conn = connect()
    conn.execute(
        "INSERT INTO nodes (id,title,body,status,priority,category,progress,blocking_reason,"
        "icon,tags,x,y,is_focus,pending,origin_turn,evidence,actor,owner_notes,session_id,"
        "created_at,updated_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (nid, data.get("title") or "新任务", data.get("body") or data.get("description") or "",
         canon_status(data.get("status")) or "INBOX",
         data.get("priority") if data.get("priority") in PRIORITIES else "P2",
         data.get("category") or "未分类", int(data.get("progress") or 0),
         data.get("blocking_reason"), data.get("icon"),
         json.dumps(data.get("tags") or [], ensure_ascii=False),
         data.get("x"), data.get("y"), 1 if data.get("is_focus") else 0, pending,
         data.get("origin_turn"), data.get("evidence"), actor,
         data.get("owner_notes") or "",
         (data.get("session") or data.get("session_id") or "").strip(), now(), now()),
    )
    log_event(conn, actor, "node_created", node_id=nid, to_val=data.get("title"),
              payload={"pending": pending})
    conn.commit()
    conn.close()
    return {"ok": True, "id": nid, "pending": pending}


NODE_FIELDS = {"title", "body", "description", "status", "priority", "category", "area",
               "progress", "progress_pct", "blocking_reason", "icon", "tags", "x", "y",
               "is_focus", "pending", "evidence", "origin_turn", "owner_notes", "session_id"}


def update_node(nid: str, data: dict, actor: str = "human") -> dict:
    cols, vals = [], []
    skipped = []
    for k in sorted(NODE_FIELDS & data.keys()):
        col = "body" if k == "description" else ("progress" if k == "progress_pct" else k)
        v = data[k]
        if col == "status":
            c = canon_status(v)
            if c is None:
                # 认不出的状态**拒绝写入**，不要静默改成别的值 —— 那正是本次踩的坑
                skipped.append(f"status={v!r}")
                continue
            v = c
        elif col == "priority":
            v = v if v in PRIORITIES else "P2"
        elif col == "tags":
            v = json.dumps(v or [], ensure_ascii=False)
        cols.append(f"{col}=?")
        vals.append(v)
    if not cols:
        return {"error": "no valid fields", "skipped": skipped}
    cols.append("updated_at=?")
    vals.append(now())
    conn = connect()
    old = conn.execute("SELECT status, pending FROM nodes WHERE id=?", (nid,)).fetchone()
    if old is None:
        conn.close()
        return {"error": f"node {nid} not found"}
    vals.append(nid)
    conn.execute(f"UPDATE nodes SET {','.join(cols)} WHERE id=?", vals)
    # from_val/to_val 只记录**真写了的**那个状态，别拿入参冒充
    wrote_status = any(c == "status=?" for c in cols)
    new_status = None
    if wrote_status:
        i = [c for c in cols].index("status=?")
        new_status = vals[i]
    log_event(conn, actor, "node_updated", node_id=nid,
              from_val=old["status"], to_val=new_status,
              payload={"fields": sorted({c.split("=")[0] for c in cols if c != "updated_at="}),
                       **({"skipped": skipped} if skipped else {})})
    conn.commit()
    conn.close()
    out = {"ok": True,
           "updated": sorted({c.split("=")[0] for c in cols if c != "updated_at="})}
    if skipped:
        out["skipped"] = skipped
    return out


def delete_node(nid: str, actor: str = "human") -> dict:
    conn = connect()
    conn.execute("UPDATE nodes SET is_deleted=1, updated_at=? WHERE id=?", (now(), nid))
    log_event(conn, actor, "node_deleted", node_id=nid)
    conn.commit()
    conn.close()
    return {"ok": True}


def confirm_node(nid: str, actor: str = "human") -> dict:
    """★ 唯一的转正路径。只有人点按钮会走到这里。"""
    conn = connect()
    conn.execute("UPDATE nodes SET pending=0, actor=?, updated_at=? WHERE id=?",
                 (actor, now(), nid))
    log_event(conn, actor, "node_confirmed", node_id=nid)
    conn.commit()
    conn.close()
    return {"ok": True, "id": nid}


def reject_node(nid: str, actor: str = "human") -> dict:
    conn = connect()
    conn.execute("UPDATE nodes SET is_deleted=1, pending=0, updated_at=? WHERE id=?",
                 (now(), nid))
    log_event(conn, actor, "node_rejected", node_id=nid)
    conn.commit()
    conn.close()
    return {"ok": True}


def create_edge(data: dict, actor: str = "human") -> dict:
    src, dst = data.get("src") or data.get("source"), data.get("dst") or data.get("target")
    if not src or not dst:
        return {"error": "src/dst required"}
    eid = data.get("id") or new_id("e")
    kind = data.get("kind") or "relates_to"
    pending = 1 if actor == "agent" else (1 if data.get("pending") else 0)
    conn = connect()
    try:
        conn.execute(
            "INSERT OR REPLACE INTO edges (id,src,dst,kind,label,note,pending,actor,"
            "origin_turn,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (eid, src, dst, kind, data.get("label") or "", data.get("note") or "",
             pending, actor, data.get("origin_turn"), now()),
        )
    except sqlite3.IntegrityError as e:
        conn.close()
        return {"error": f"edge exists: {e}"}
    log_event(conn, actor, "edge_created", edge_id=eid, to_val=kind,
              payload={"src": src, "dst": dst})
    conn.commit()
    conn.close()
    return {"ok": True, "id": eid, "pending": pending}


def update_edge(eid: str, data: dict, actor: str = "human") -> dict:
    cols, vals = [], []
    for k in ("label", "note", "kind"):
        if k in data:
            cols.append(f"{k}=?")
            vals.append(data[k])
    if not cols:
        return {"error": "no valid fields"}
    vals.append(eid)
    conn = connect()
    conn.execute(f"UPDATE edges SET {','.join(cols)} WHERE id=?", vals)
    log_event(conn, actor, "edge_updated", edge_id=eid, payload={"fields": list(data.keys())})
    conn.commit()
    conn.close()
    return {"ok": True}


def delete_edge(eid: str, actor: str = "human") -> dict:
    conn = connect()
    conn.execute("DELETE FROM edges WHERE id=?", (eid,))
    log_event(conn, actor, "edge_deleted", edge_id=eid)
    conn.commit()
    conn.close()
    return {"ok": True}


def set_focus(nid: str | None, actor: str = "human") -> dict:
    conn = connect()
    old = [r["id"] for r in conn.execute("SELECT id FROM nodes WHERE is_focus=1")]
    conn.execute("UPDATE nodes SET is_focus=0 WHERE is_focus=1")
    hit = 0
    if nid:
        cur = conn.execute("UPDATE nodes SET is_focus=1, updated_at=? WHERE id=? AND is_deleted=0",
                           (now(), nid))
        hit = cur.rowcount
    log_event(conn, actor, "focus_changed", node_id=nid,
              from_val=",".join(old) or None, to_val=nid)
    conn.commit()
    conn.close()
    # 目标节点不存在时不能假装成功 —— 早先这里恒返回 ok=True，
    # 前端拿到 ok 就弹「已设为焦点」，而库里一个字没变（实测过）。
    if nid and not hit:
        return {"error": f"node {nid} not found", "focus": None}
    return {"ok": True, "focus": nid}


def focus_context() -> dict:
    """给 DSH 系统提示词用：当前焦点 + 待确认数 + 最近开的叉。"""
    conn = connect()
    f = conn.execute("SELECT id,title,status,progress FROM nodes"
                     " WHERE is_focus=1 AND is_deleted=0 LIMIT 1").fetchone()
    pend = conn.execute("SELECT COUNT(*) c FROM nodes WHERE pending=1 AND is_deleted=0").fetchone()["c"]
    recent = conn.execute(
        "SELECT title, category FROM nodes WHERE is_deleted=0 ORDER BY created_at DESC LIMIT 3"
    ).fetchall()
    open_n = conn.execute(
        "SELECT COUNT(*) c FROM nodes WHERE is_deleted=0 AND pending=0"
        " AND status NOT IN ('completed','cancelled')").fetchone()["c"]
    conn.close()
    return {
        "focus": dict(f) if f else None,
        "pending_count": pend,
        "open_count": open_n,
        "recent": [dict(r) for r in recent],
    }


def list_events(limit: int = 50) -> list:
    conn = connect()
    rows = conn.execute("SELECT * FROM events ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    conn.close()
    return [dict(r) for r in rows]


# ── ★ 实时进度汇报（2026-10-08）─────────────────────────────────
# 主人的诉求：「任务系统的实时更新，还有 AI 自动帮我把这个任务的进度做调整」。
#
# 与「报.py」的分工（别搞混，两条路各管一段）：
#   报.py        = **开一条新任务 / 改一条任务的状态**（重量级，建节点）
#   report_progress = **更新一条已在跑的任务的进度百分比与描述**（轻量级，只改已有节点）
#
# 为什么单开这条路：AI 每做完一小步都去 propose 一条新卡，图会被灌满垃圾（旧系统
# 4873 条就是这么来的）。进度是**已有任务的字段变化**，不是新任务 —— 所以它走
# PATCH 语义，且**只改进度/备注/证据，绝不动 status**（状态是判断，不是进度）。
#
# ★ 闸门不变：本接口**不许**动 pending、不许动 status。它只能让一条**已经转正**
#   （pending=0）的任务往前走。对 pending=1 的提议卡，它连碰都不碰。
def report_progress(nid: str, data: dict, actor: str = "agent") -> dict:
    """轻量进度汇报：只改 progress / 备注 / 证据。绝不碰 status / pending。

    data: {progress: 0-100 | "auto", note: str, session: str, evidence: str}
    progress="auto" 时按该节点的**子任务完成度**自动算（有子任务才有意义）。
    找不到节点时返回 suggest_create=True —— 让调用方决定要不要 propose 一条新的，
    本函数**不替它建**（建节点是报.py 的事，这里保持单一职责）。
    """
    conn = connect()
    row = conn.execute("SELECT * FROM nodes WHERE id=? AND is_deleted=0", (nid,)).fetchone()
    if row is None:
        conn.close()
        return {"ok": False, "error": f"node {nid} not found", "suggest_create": True}
    if row["pending"]:
        conn.close()
        return {"ok": False, "error": "该条是 AI 提议，尚未由人确认 —— 进度不许写待确认卡",
                "pending": True}

    old_p = int(row["progress"] or 0)
    raw_p = data.get("progress", "auto")
    if raw_p == "auto":
        kids = conn.execute(
            "SELECT COUNT(*) c, SUM(CASE WHEN status IN ('DONE','completed') THEN 1 ELSE 0 END) d"
            " FROM nodes WHERE is_deleted=0 AND id IN"
            " (SELECT dst FROM edges WHERE src=? AND kind='parent_of')", (nid,)).fetchone()
        total = kids["c"] or 0
        new_p = int(round((kids["d"] or 0) * 100 / total)) if total else old_p
        if total and new_p == 100:
            pass   # 子任务全完 → 100%；**但仍不改 status**，由人或 AI 显式判断
    else:
        try:
            new_p = max(0, min(100, int(raw_p)))
        except (TypeError, ValueError):
            conn.close()
            return {"ok": False, "error": f"progress 必须是 0-100 或 'auto'，收到 {raw_p!r}"}

    sets, vals = ["progress=?", "updated_at=?"], [new_p, now()]
    note = (data.get("note") or "").strip()
    if note:
        # 进度说明追加进 body（保留历史，不覆盖）—— 主人要能看到"这步干完了什么"
        stamp = now()[5:16].replace("T", " ")
        line = f"[{stamp}] {note}"
        old_body = (row["body"] or "").rstrip()
        sets.append("body=?")
        vals.append((old_body + "\n" + line).strip() if old_body else line)
    ev = (data.get("evidence") or "").strip()
    if ev:
        sets.append("evidence=?")
        vals.append(ev)

    # ★ 顺手补上「来源会话」（只补空，不覆盖已有的）。
    #   谁在这条卡上报进度，谁就是它的来源会话 —— 这个判断不需要再问人，
    #   而它正是"会话待办完成度 → 任务进度"那条自动路的关联键。
    _sess = (data.get("session") or "").strip()
    if _sess and not (row["session_id"] or ""):
        sets.append("session_id=?")
        vals.append(_sess)

    vals.append(nid)
    conn.execute(f"UPDATE nodes SET {','.join(sets)} WHERE id=?", vals)
    log_event(conn, actor, "progress_reported", node_id=nid,
              from_val=str(old_p), to_val=str(new_p),
              payload={"note": note[:120], "session": data.get("session"),
                       **({"evidence": ev[:200]} if ev else {})})
    conn.commit()
    conn.close()
    return {"ok": True, "id": nid, "title": row["title"],
            "from": old_p, "to": new_p, "changed": old_p != new_p}


def auto_progress(session: str = "", actor: str = "agent") -> dict:
    """★ AI 自动推进度 —— 主人诉求的直接落地：「AI 自动帮我把这个任务的进度做调整」。

    两条来源，都不用大模型，都是**已算好的事实**：

      ① 子任务完成度（不依赖任何关联，完全自动）
         有 parent_of 子任务的已转正卡：progress = 完成子任务数 / 子任务总数。
         这是"这条计划做到了几成"的天然读数 —— 父任务不需要任何人手工维护它。

      ② 会话待办完成度（按 nodes.session_id 关联）
         卡上记着它是哪个会话建的 → 那个会话的 todos 完成度就是它的进度。
         **没记 session_id 的卡一律不动** —— 宁可不动，不许乱猜：
         把 A 会话的待办算到 B 任务的头上，比不更新坏得多。

    ★ 闸门与 report_progress 完全一致（这两条路共用同一个判断）：
      · 只写 progress；**绝不碰 status**（状态是人或 AI 的显式判断，不是进度）
      · 只动 pending=0 的卡；AI 提议的待确认卡一律跳过
      · 每一次**实际改动**都留一条 progress_auto 事件（谁、从多少到多少、依据什么）

    幂等：算出来与现值相同就不写 —— 不刷 updated_at、不灌 events。
    （观察者每分钟跑一次，不幂等的话事件表一天多两万行噪音。）
    """
    conn = connect()
    plan: dict = {}

    # ① 子任务完成度 —— 一次查询算完，避免 N+1
    for r in conn.execute(
            "SELECT n.id, n.title, n.progress,"
            " (SELECT COUNT(*) FROM nodes c WHERE c.is_deleted=0 AND c.id IN"
            "   (SELECT dst FROM edges WHERE src=n.id AND kind='parent_of')) c_total,"
            " (SELECT COUNT(*) FROM nodes c WHERE c.is_deleted=0"
            "   AND c.status IN ('DONE','completed') AND c.id IN"
            "   (SELECT dst FROM edges WHERE src=n.id AND kind='parent_of')) c_done"
            " FROM nodes n WHERE n.is_deleted=0 AND n.pending=0"):
        total = r["c_total"] or 0
        if total:
            done = r["c_done"] or 0
            plan[r["id"]] = (int(round(done * 100 / total)),
                             f"子任务 {done}/{total}", r["title"])

    # ② 会话待办完成度（只在真记了 session_id 时才算）
    if session:
        s = conn.execute("SELECT * FROM sessions WHERE session_id=?", (session,)).fetchone()
        if s is not None and (s["todos_total"] or 0) > 0:
            pct = int(round((s["todos_done"] or 0) * 100 / s["todos_total"]))
            why = f"会话待办 {s['todos_done']}/{s['todos_total']}"
            for r in conn.execute(
                    "SELECT id,title FROM nodes WHERE is_deleted=0 AND pending=0"
                    " AND session_id=?", (session,)):
                plan[r["id"]] = (pct, why, r["title"])

    applied, same, back, detail = 0, 0, 0, []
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
        conn.execute("UPDATE nodes SET progress=?, updated_at=? WHERE id=?",
                     (new_p, now(), nid))
        log_event(conn, actor, "progress_auto", node_id=nid,
                  from_val=str(old_p), to_val=str(new_p),
                  payload={"why": why, "session": session or None})
        applied += 1
        detail.append({"id": nid, "title": (title or "")[:40],
                       "from": old_p, "to": new_p, "why": why})
    conn.commit()
    conn.close()
    return {"ok": True, "applied": applied, "unchanged": same, "kept_back": back,
            "detail": detail}


def classify(apply: bool = False, actor: str = "agent", include_pending: bool = False) -> dict:
    """★ 领域分类 —— 2026-10-10 主人「分类太粗糙」的落点。

    主人原话：「我到底有哪几大类的任务？哪些任务属于电商类的？哪些是属于个人生活类的？
    你这边都没分，就十几个任务串成一块，总共就三大类。」

    查证后的真相：`category` 那一列**一直在，但装的是"这条哪来的"**（本次会话 / 长期工作线 /
    DSH看板执行），不是"这活在管什么"。根因是 `报.py` 的 `--category` 默认值写死「本次会话」，
    没人填就全是它 —— 97 条里 55 条都是这个默认值。**所以不是"分类太粗"，是"分类不是分类"。**

    现在拆成两个正交维度：
        area     （领域）这活在管什么   ← 本函数负责
        category （来源）这条哪来的     ← 保留旧值，不再当类别用

    判据（见 `领域.py`，**不调模型** —— 主人明确说过不想为此烧 token）：
        ① 工作目录 `sessions.cwd`  —— 最强信号，零成本（在拆书车间聊的多半就是小说工厂）
        ② 标题/正文关键词            —— 兜底
        ③ 都不中 → 「未分类」         —— **绝不硬塞**，等主人点一下

    ★ 闸门：与其它自动动作一致 —— **只动 pending=0 的卡**（AI 提议的待确认卡不碰）。
      但 **include_pending=True 可以给待确认卡"预填"分类** —— 这不是绕过闸门：
      `area` 只是**归类元数据**，不是"转正"。真正的闸门看的是 `pending` 这一列，
      预填 area **一个字都不改 pending**，卡在画布上照样是待确认状态、
      照样要主人点「接受」。给待确认卡留空领域的后果是：主人一眼看过去，
      一半任务没有分类 —— 那正是他抱怨的"一团乱"。

    apply=False 时只算不写，返回每条的归属和建议 —— 主人可以先看再点头。
    """
    conn = connect()
    where = "n.is_deleted=0" if include_pending else "n.is_deleted=0 AND n.pending=0"
    rows = list(conn.execute(
        "SELECT n.id, n.title, n.body, n.area, n.session_id, s.cwd"
        " FROM nodes n LEFT JOIN sessions s ON s.session_id = n.session_id"
        f" WHERE {where}"))
    plan, counts = [], {}
    for r in rows:
        want = guess_area(r["title"] or "", r["body"] or "", r["cwd"] or "")
        cur = (r["area"] or "").strip()
        counts[want] = counts.get(want, 0) + 1
        if want != cur:
            plan.append({"id": r["id"], "title": (r["title"] or "")[:44],
                         "from": cur or "(空)", "to": want,
                         "why": "工作目录" if r["cwd"] else "关键词"})
    if apply:
        for p in plan:
            conn.execute("UPDATE nodes SET area=?, updated_at=? WHERE id=?",
                         (p["to"], now(), p["id"]))
            log_event(conn, actor, "area_classified", node_id=p["id"],
                      from_val=p["from"], to_val=p["to"], payload={"how": p["why"]})
        conn.commit()
    conn.close()
    return {"ok": True, "applied": len(plan) if apply else 0,
            "would_change": len(plan), "total": len(rows),
            "counts": counts, "plan": plan}


def get_sessions(limit: int = 50, only_live: bool = False) -> dict:
    """观察者写进来的会话实时状态（只读）。

    ⚠️ 「活着」的判据是 **last_msg_at**（这个会话自己最后说话的时间），
    不是 last_seen —— last_seen 是「观察者上次扫到它」，**每轮扫描都会刷新**，
    拿它当活跃判据会让全部 206 个历史会话都算"活着"（2026-10-08 实测踩到）。
    """
    conn = connect()
    q = "SELECT * FROM sessions"
    if only_live:
        q += (" WHERE last_msg_at IS NOT NULL"
              " AND last_msg_at >= datetime('now','localtime','-5 minutes')")
    rows = conn.execute(q + " ORDER BY last_msg_at DESC LIMIT ?", (limit,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["todos"] = json.loads(d.get("todos_json") or "[]")
        except Exception:
            d["todos"] = []
        d.pop("todos_json", None)
        out.append(d)
    conn.close()
    return {"sessions": out, "count": len(out)}


# ── 自动更新（矿工）─────────────────────────────────────────────
# 主人的问题：「是不是要用一个模型一直读聊天记录，然后给任务系统发消息？」
# 答案：读记录=是，但**不用模型**。DSH 自己已经算好了每轮摘要（turnOutline），
# 直接读它即可 —— 零成本、零延迟、可回放。只有"这算不算新分支"需要判断，
# 而那个判断由对话中的 agent 用 /api/propose 主动提交（主路径）。
MINER_STATE = os.path.join(HERE, "自动更新.state.json")


def miner_last() -> dict:
    """给画布顶栏显示：上次自动更新跑了什么。"""
    try:
        import 自动更新 as M
        st = M.load_state()
        meta = st.get("last_run")
        if meta:
            return {"ok": True, **meta}
    except Exception as e:
        return {"ok": False, "error": str(e)}
    return {"ok": False, "error": "还没跑过"}


def miner_run(hours: int = 72, apply: bool = True) -> dict:
    import 自动更新 as M
    res = M.run(hours=hours, apply=apply)
    if res.get("ok"):
        st = M.load_state()
        st["last_run"] = {
            "at": now(), "scanned": res.get("scanned", 0),
            "created": res.get("created", 0), "skipped_dup": res.get("skipped_dup", 0),
        }
        M.save_state(st)
    return res


# ── DSH task-board 只读镜像 ──────────────────────────────────────
TASKBOARD_LEDGER = r"I:\DSHHome\task-board\ledger-v2.json"


def mirror_taskboard() -> dict:
    """把 DSH 看板账本只读地画成一条泳道。★ 永不反向写。"""
    if not os.path.exists(TASKBOARD_LEDGER):
        return {"ok": False, "error": f"ledger not found: {TASKBOARD_LEDGER}"}
    with open(TASKBOARD_LEDGER, "r", encoding="utf-8") as f:
        led = json.load(f)
    tasks = led.get("tasks") or []
    if isinstance(tasks, dict):
        tasks = list(tasks.values())
    conn = connect()
    created = 0
    for t in tasks:
        tid = t.get("id")
        if not tid:
            continue
        nid = f"tb-{tid}"
        ex = conn.execute("SELECT id FROM nodes WHERE id=?", (nid,)).fetchone()
        col = t.get("column") or t.get("status") or "todo"
        status = {"done": "completed", "failed": "blocked",
                  "running": "in_progress", "todo": "pending",
                  "backlog": "pending"}.get(col, "pending")
        title = t.get("title") or "(无标题)"
        if ex:
            conn.execute("UPDATE nodes SET title=?, status=?, updated_at=? WHERE id=?",
                         (title, status, now(), nid))
        else:
            conn.execute(
                "INSERT INTO nodes (id,title,body,status,priority,category,progress,"
                "icon,tags,pending,actor,created_at,updated_at,is_deleted)"
                " VALUES (?,?,?,?,?,?,?,?,?,0,'mirror',?,?,0)",
                (nid, title, "DSH 任务看板镜像（只读）", status, "P2", "⚙️ DSH看板执行",
                 100 if status == "completed" else 0, "⚙️", '["只读镜像"]', now(), now()),
            )
            created += 1
    conn.commit()
    conn.close()
    return {"ok": True, "mirrored": len(tasks), "created": created}


# ── HTTP ─────────────────────────────────────────────────────────
class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIST_DIR, **kwargs)

    def _json(self, data, code: int = 200):
        body = json.dumps(data, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-HTTP-Method-Override")
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        # ★ 只读一次 + **每次返回一份拷贝**。
        #  ① 只读一次：「POST 全部超时」的根因是 do_POST 先读一次看 _method、
        #     _write 又读一次 —— 请求体已被读空，第二次 rfile.read(n) 永久阻塞。
        #  ② 返回拷贝：缓存里存的是**同一个 dict 对象**，而 _write 会对它 pop("_actor")。
        #     直接返回缓存对象 = 让调用方改到缓存本身，于是**同一个请求**里
        #     第二次 _body() 就少了键。实测症状极具欺骗性：前端发
        #     {"src":…,"dst":…,"kind":"parent_of"}，服务端却回 "src/dst required"
        #     —— 因为 "src" 已经被 pop 掉了。对外用同一份数据重试永远复现不了。
        if getattr(self, "_body_cache", None) is None:
            n = int(self.headers.get("Content-Length", 0) or 0)
            if n <= 0:
                self._body_cache = {}
            else:
                raw = self.rfile.read(n)
                try:
                    parsed = json.loads(raw.decode("utf-8", "replace"))
                except Exception:
                    parsed = {}
                self._body_cache = parsed if isinstance(parsed, dict) else {}
        return dict(self._body_cache)

    def _parts(self):
        u = urlparse(self.path)
        return u.path, parse_qs(u.query)

    def end_headers(self):
        # 这里只做透传。曾经在这里补发 Cache-Control，但它对「所有写操作超时」既不是
        # 原因也不是必要的 —— 真正的原因是 _body() 被读两次（见 _body 注释）。
        # 静态资源仍是 no-store，**在那条路径上显式发送**：见 send_head()。
        super().end_headers()

    def send_head(self):
        """静态文件（画布）也带 no-store —— 否则浏览器会拿旧 bundle，
        出现「代码改了、页面还是老样子」这种查半天的假象。"""
        self._is_static = True
        return super().send_head()

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-HTTP-Method-Override")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path, qs = self._parts()
        try:
            # ── 给画布注入「⟳ 重启本服务」（2026-10-13 主人要求）────────────────
            # ⚠️ 9134 是个**已构建的 React SPA**，页面来自 web\dist\index.html。
            #   改它得重跑构建 → 那是碰一条已经稳定的前端管线，风险大、收益小。
            #   所以这里**在服务端拦截首页**，把按钮与脚本文本插进去：
            #   构建产物一个字节不动，重启服务即生效。
            if path in ("/", "/index.html"):
                return self._serve_index_with_restart()
            # ── 单项目七阶段页面（2026-10-20 主人要求「每个对话一个小页面，
            #    只有 7 张卡片」）—— /p 列表，/p/<id或名称> 单页。零构建。 ──
            if path in ("/p", "/p/"):
                return self._serve_project_list()
            if path.startswith("/p/"):
                from urllib.parse import unquote
                return self._serve_project_page(unquote(path[3:]))
            if path == "/api/health":
                return self._json({"status": "ok", "db": os.path.exists(DB_PATH),
                                   "dist": os.path.isdir(DIST_DIR), "port": PORT})
            if path == "/api/graph":
                inc = qs.get("pending", ["1"])[0] != "0"
                return self._json(get_graph(include_pending=inc))
            if path == "/api/context":
                return self._json(focus_context())
            if path == "/api/events":
                return self._json(list_events(int(qs.get("limit", ["50"])[0])))
            if path == "/api/receipts":
                # P0-A（2026-10-31）：工作回执读取。
                #   ?project=<id>  该项目最近回执   ?unassigned=1  未归属收件区
                return self._json(list_receipts(
                    project_id=(qs.get("project", [""])[0] or "").strip(),
                    limit=int(qs.get("limit", ["30"])[0] or 30),
                    unassigned=qs.get("unassigned", ["0"])[0] == "1"))
            if path == "/api/sessions":
                return self._json(get_sessions(
                    limit=int(qs.get("limit", ["50"])[0]),
                    only_live=qs.get("live", ["0"])[0] == "1"))
            if path == "/api/areas":
                # 有哪几大领域 + 各类现在多少条（画布/XMind 的分组标签就用它）
                conn = connect()
                have = {r[0]: r[1] for r in conn.execute(
                    "SELECT COALESCE(NULLIF(area,''),'未分类') a, COUNT(*) FROM nodes"
                    " WHERE is_deleted=0 GROUP BY 1")}
                conn.close()
                return self._json({
                    "areas": [{"name": k, "icon": v["icon"], "desc": v["desc"],
                               "count": have.get(k, 0)}
                              for k, v in AREAS.items()],
                    "total": sum(have.values())})
            if path == "/api/miner/state":
                return self._json(miner_last())
            if path == "/api/kinds":
                return self._json(EDGE_KINDS)
            # ── 统一任务管理中心 · 项目 API（2026-10-18，任务书第四~六阶段） ──
            if path == "/api/projects":
                return self._json({"ok": True, "projects": PM.get_projects()})
            if path.startswith("/api/projects/"):
                pid = path.split("/")[3]
                p = PM.get_project(pid)
                if p is None:
                    return self._json({"ok": False, "error": f"项目 {pid} 不存在"}, 404)
                return self._json({"ok": True, "project": p})
            if path == "/api/project-meta":
                return self._json({"ok": True, "stages": PM.DEFAULT_STAGES,
                                    "evidence_levels": PM.EVIDENCE_LEVELS})
            # ── 兼容层 ──
            if path == "/api/tasks":
                return self._json(as_tasks())
            if path == "/api/styles":
                return self._json(as_styles())
            if path == "/api/drafts":
                return self._json(as_drafts())
            return super().do_GET()
        except Exception as e:
            return self._json({"error": str(e)}, 500)

    def _write(self, method: str):
        path, _ = self._parts()
        body = self._body()
        actor = body.pop("_actor", "human")
        try:
            # ── 原生 ──
            if path == "/api/propose":
                kind = body.get("kind", "node")
                if kind == "edge":
                    return self._json(create_edge(body, actor="agent"), 201)
                return self._json(create_node(body, actor="agent"), 201)
            if path == "/api/nodes":
                return self._json(create_node(body, actor=actor), 201)
            if path == "/api/edges":
                return self._json(create_edge(body, actor=actor), 201)
            if path == "/api/focus":
                return self._json(set_focus(body.get("id"), actor=actor))
            if path == "/api/progress":
                nid = body.get("id") or body.get("node_id")
                if not nid:
                    return self._json({"error": "id required"}, 400)
                return self._json(report_progress(nid, body, actor=actor))
            if path == "/api/auto-progress":
                return self._json(auto_progress(
                    session=(body.get("session") or "").strip(), actor=actor))
            if path == "/api/classify":
                # 领域分类：默认**只算不写**（主人先看再点头）；要写传 apply=true。
                # include_pending=true = 连待确认卡也预填分类（**不动 pending**，不是转正）
                return self._json(classify(apply=bool(body.get("apply")), actor=actor,
                                           include_pending=bool(body.get("include_pending"))))
            if path == "/api/mirror/taskboard":
                return self._json(mirror_taskboard())
            if path == "/api/miner/run":
                return self._json(miner_run(hours=int(body.get("hours") or 72),
                                            apply=not body.get("dry_run")))
            if path.startswith("/api/nodes/"):
                nid = path.split("/")[-1]
                return self._json(update_node(nid, body, actor=actor))
            if path.startswith("/api/edges/") and path.endswith("/confirm"):
                return self._json(update_edge(path.split("/")[-2], {"label": ""}))
            if path.startswith("/api/edges/"):
                eid = path.split("/")[-1]
                if method == "DELETE":
                    return self._json(delete_edge(eid, actor=actor))
                return self._json(update_edge(eid, body, actor=actor))
            # ── 兼容层（画布在用）──
            if path == "/api/tasks":
                return self._json(create_node(body, actor=actor), 201)
            if path.startswith("/api/tasks/"):
                tid = path.split("/")[-1]
                if method == "DELETE":
                    return self._json(delete_node(tid, actor=actor))
                return self._json(update_node(tid, body, actor=actor))
            if path.startswith("/api/styles/"):
                return self._json(update_node(path.split("/")[-1], body, actor=actor))
            if path.startswith("/api/edges/") and path.endswith("/label"):
                eid = path.split("/")[-2]
                return self._json(update_edge(eid, {"label": body.get("label", "")}, actor=actor))
            if path.startswith("/api/drafts/") and path.endswith("/adopt"):
                return self._json(confirm_node(path.split("/")[-2], actor="human"), 201)
            if path.startswith("/api/drafts/") and path.endswith("/reject"):
                return self._json(reject_node(path.split("/")[-2], actor="human"))
            return self._json({"error": "not found", "path": path}, 404)
        except Exception as e:
            print(f"{method} {path} error: {e}", file=sys.stderr, flush=True)
            return self._json({"error": str(e)}, 500)

    def _serve_index_with_restart(self):
        """读 index.html，插入重启按钮，原样返回。

        找不到 index.html 就**退回静态处理**（不吞掉错误、不返回空白页）——
        宁可没有按钮，也不能把主人的画布弄成白屏。
        """
        fp = os.path.join(DIST_DIR, "index.html")
        try:
            with open(fp, "r", encoding="utf-8") as f:
                html = f.read()
        except Exception:
            return super().do_GET()
        if "btnRestart" not in html:
            inject = _RESTART_UI
            if '<div id="root"></div>' in html:
                html = html.replace('<div id="root"></div>',
                                    '<div id="root"></div>\n' + inject, 1)
            else:
                html = html + inject
        b = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(b)
        except BrokenPipeError:
            pass

    # ── 单项目七阶段页面（2026-10-20）──────────────────────────────────
    # 主人原话：「每一个对话，一个新的页面，里面的卡片就只有 7 张，标明用 7 张
    # 做整体任务的骨架……而不是几十张卡片看得眼花缭乱」。
    # 画布（/）保持全局全景不动；这两个页面是**单项目视图**，服务端直出自包含
    # HTML，零构建、不碰 web/dist。数据与浮窗/对话里的 AI 同源（graph.db）。

    def _html(self, body: bytes, code: int = 200):
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass

    def _resolve_project(self, key: str):
        """按 id（p-xxxx）或项目名精确匹配找项目；找不到返回 None。"""
        p = PM.get_project(key)
        if p:
            return p
        for it in PM.get_projects(only_live=False):
            if it["name"] == key:
                return PM.get_project(it["id"])
        return None

    def _serve_project_list(self):
        rows = PM.get_projects()
        if not rows:
            return self._html(_PAGE_EMPTY.replace("__HINT__",
                "还没有正式项目。要开工：在 DSH 对话里说「我要做 XX，建正式项目」，"
                "AI 会建好并把本页网址发给你。").encode("utf-8"))
        lis = "".join(
            f'<a class="row" href="/p/{r["id"]}">'
            f'<b>{_esc(r["name"])}</b>'
            f'<span class="meta">第 {r["current_stage"] + 1} 阶段 · 总进度 {r["overall"]:.0f}%'
            f' · 任务 {r.get("task_count", 0)} 条 · 更新 {r["updated_at"]}</span>'
            f'<span class="bar"><i style="width:{r["overall"]:.0f}%"></i></span></a>'
            for r in rows)
        return self._html(_PAGE_LIST.replace("__ROWS__", lis).encode("utf-8"))

    def _serve_project_page(self, key: str):
        p = self._resolve_project(key)
        if p is None:
            return self._html(_PAGE_EMPTY.replace("__HINT__",
                f"没有叫「{_esc(key)}」的项目。去 <a href='/p'>项目列表</a> 看看。"
            ).encode("utf-8"), 404)
        html = (_PAGE_PROJECT
                .replace("__PID__", _esc(p["id"]))
                .replace("__TITLE__", _esc(p["name"])))
        return self._html(html.encode("utf-8"))

    def do_POST(self):
        self._body_cache = None   # keep-alive 复用连接时，body 缓存必须按请求重建（2026-10-20 实测：第二发 POST 拿到第一发的 body）
        # 画布用 POST + _method=PUT 的兼容写法。
        # ⚠️ _body() 有缓存，所以这里读一次、_write 里再读一次是安全的（见 _body 注释）。
        path, _ = self._parts()
        if path == "/api/restart":
            return self._do_restart()
        body = self._body()
        # ── 统一任务管理中心 · 项目写口（2026-10-18） ──────────────────────
        # 全部写操作走这里；铁律 15 不开口子 —— settle 产出的 needs_confirm
        # 只能由 /confirm（人点按钮）转正。
        if path == "/api/projects":
            name = (body.get("name") or "").strip()
            if not name:
                return self._json({"ok": False, "error": "缺 name"}, 400)
            return self._json(PM.create_project(
                name, goal=body.get("goal", ""), stages=body.get("stages"),
                weights=body.get("weights"), conds=body.get("conds"),
                session_id=body.get("session_id", "")))
        if path.startswith("/api/projects/") and path.endswith("/attach"):
            pid = path.split("/")[3]
            return self._json(PM.attach_task(
                pid, body.get("node_id", ""), int(body.get("stage_no", -1)),
                body.get("task_type", "sub")))
        if path.startswith("/api/projects/") and path.endswith("/settle"):
            pid = path.split("/")[3]
            return self._json(PM.settle(
                pid, body.get("evidences") or [], actor=body.get("actor", "agent-skill")))
        if path.startswith("/api/projects/") and path.endswith("/confirm"):
            pid = path.split("/")[3]
            return self._json(PM.decide(
                body.get("changeset", ""), bool(body.get("accept")),
                body.get("reason", ""), actor="human"))
        if path.startswith("/api/projects/") and path.endswith("/rollback-stage"):
            pid = path.split("/")[3]
            return self._json(PM.rollback_stage(
                pid, int(body.get("to_stage", 0)), body.get("reason", ""), actor="human"))
        if path.startswith("/api/projects/") and path.endswith("/plan-update"):
            # 2026-10-20：单项目页「左7卡+右详情」的规划层写口 ——
            # 支线树（三层）/阶段方向/改版历史。不碰 pct/current_stage/overall
            #（那三样只能走 settle()/confirm() 结算通道，铁律 15）。
            pid = path.split("/")[3]
            patch = {}
            if body.get("name") is not None:
                patch["name"] = body["name"]
            if body.get("brief") is not None:
                patch["brief"] = body["brief"]
            if body.get("brief_reason"):
                patch["brief_reason"] = body["brief_reason"]
            if body.get("branches") is not None:
                patch["branches"] = body["branches"]
            if body.get("history_add"):
                patch["history_add"] = body["history_add"]
            return self._json(PM.update_stage(
                pid, int(body.get("stage_no", -1)), patch,
                actor=body.get("actor", "agent-skill")))

        if path == "/api/receipt":
            # P0-A（2026-10-31）：工作回执入口。
            #   **只写 events，绝不建 node、绝不改 pending** —— 普通工作日志
            #   不能变成要主人逐条审批的任务（任务书§三.7）。
            try:
                return self._json(add_receipt(body,
                                              actor=body.get("source") or "dsh-agent"))
            except ValueError as e:
                return self._json({"ok": False, "error": str(e)}, 400)

        if body.get("_method") == "PUT":
            body.pop("_method", None)
            if path.startswith("/api/tasks/"):
                return self._json(update_node(path.split("/")[-1], body, actor="human"))
            if path.startswith("/api/styles/"):
                return self._json(update_node(path.split("/")[-1], body, actor="human"))
        return self._write("POST")

    def _do_restart(self):
        """ POST /api/restart —— 本进程退出，中继器等端口真空后拉起继任者。

        ⚠️ 铁证（2026-10-13 在 9150 上踩到的）：**不许"先拉继任者、再自杀"**。
        9134 的启动器 `启动图服务.cmd` 里也有同样的守卫（端口被占就 `exit /b 0`），
        继任者比前任先到 → 撞守卫 → 静默退出 → 前任随后自杀 → **服务彻底消失**。
        所以派一个旁观者，由它等端口真空再拉人。
        """
        if self.client_address[0] not in ("127.0.0.1", "::1", "localhost"):
            return self._json({"ok": False, "error": "只允许从本机调重启"}, code=403)
        steps = []
        try:
            code = (
                "import socket,subprocess,sys,time\n"
                "port=int(sys.argv[1]); script=sys.argv[2]; cwd=sys.argv[3]; exe=sys.argv[4]\n"
                "args=sys.argv[5].split('|')\n"
                "dead=time.time()+40\n"
                "while time.time()<dead:\n"
                "    try:\n"
                "        socket.create_connection(('127.0.0.1',port),timeout=1).close()\n"
                "        time.sleep(0.25)\n"
                "    except Exception:\n"
                "        break\n"
                "time.sleep(0.35)\n"
                "subprocess.Popen([exe,script]+args,cwd=cwd,creationflags=0x08000000,\n"
                "                 stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,\n"
                "                 stdin=subprocess.DEVNULL)\n"
            )
            relay = subprocess.Popen(
                [sys.executable, "-c", code, str(PORT), os.path.abspath(__file__),
                 os.getcwd(), sys.executable, "--dist|" + DIST_DIR],
                cwd=os.getcwd(), creationflags=0x08000000 | 0x00000008,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
            steps.append(f"已派中继器 PID {relay.pid}（等端口真空后再拉继任者）")
        except Exception as e:
            steps.append(f"派中继器失败：{e}")
        try:
            subprocess.run(["schtasks", "/Run", "/TN", "Task Graph 服务 (9134)"],
                           capture_output=True, timeout=15, creationflags=0x08000000)
            steps.append("已请计划任务兜底")
        except Exception as e:
            steps.append(f"计划任务兜底失败：{e}")

        def _die():
            time.sleep(0.7)
            print("按面板指令退出，中继器会拉起继任者。", flush=True)
            os._exit(0)
        threading.Thread(target=_die, daemon=True).start()
        return self._json({"ok": True, "restarting": True, "steps": steps,
                           "msg": "正在重启（本进程退出，中继器拉起继任者）。"})

    def do_PUT(self):
        self._body_cache = None   # 同 do_POST：keep-alive 下按请求重建
        return self._write("PUT")

    def do_DELETE(self):
        self._body_cache = None   # 同 do_POST：keep-alive 下按请求重建
        return self._write("DELETE")

    def log_message(self, fmt, *args):
        if "/api/" in (self.path or ""):
            print("%s %s" % (self.address_string(), fmt % args), file=sys.stderr, flush=True)


def main():
    global DIST_DIR, PORT
    args = sys.argv[1:]
    for i, a in enumerate(args):
        if a == "--dist" and i + 1 < len(args):
            DIST_DIR = args[i + 1]
        if a == "--port" and i + 1 < len(args):
            PORT = int(args[i + 1])
    init_db()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"Task Graph on http://{HOST}:{PORT}/", flush=True)
    print(f"  db    : {DB_PATH}", flush=True)
    print(f"  canvas: {DIST_DIR}", flush=True)
    srv.serve_forever()


import sys as _dsh_sys; _dsh_sys.path.insert(0, r"G:\Users\Administrator\Documents\deepseek-harness\default-workspace\项目门牌"); import plate as _dsh_plate; _dsh_plate.mount()  # DSH-doorplate
if __name__ == "__main__":
    main()
