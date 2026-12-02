// 贾维斯运行视图 · 独立服务（零依赖）  server.mjs  v3 (M3)
// 端口 19200
//
// 数据来源（只读，不写任何账本）：
//   18190 /api/tasks?limit=1000  → 全量任务
//   18190 /api/projects          → 项目 ID → 名称
//   18190 /api/jarvis/state      → 只取 members（团队面板）
//   18190 /api/jarvis/task/{id}  → 任务详情（含 runs / artifacts / logs）
//   18195 /api/stats             → 日志总量/错误数
//   18195 /api/query?task_id=    → 单任务日志（详情页兜底）
//   state.json                   → 仅人工备注 note
//
// v2 硬规则：
//   1) 上游 10 秒缓存，多页面共享一份；请求永不等待上游（stale-while-revalidate）
//   2) SSE 只推变化（签名不变不发），20 秒心跳注释
//   3) 除 /api/ping（守护进程探活，只回 pid/uptime）与 /api/auth 外，/api/* 一律要令牌
//      令牌只从文件读，不进页面源码、不进 URL、不写日志
//   4) CORS 只允许 http://127.0.0.1:19200
//   5) 服务不可达 → degraded + ok:false，绝不拿旧数据冒充实时
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { buildProjects } from './projects-api.mjs';
import { buildLive } from './live-api.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.JARVIS_VIEW_PORT || 19200);
const TASK_BASE = process.env.JARVIS_TASK_BASE || 'http://127.0.0.1:18190';
const LOG_BASE = process.env.JARVIS_LOG_BASE || 'http://127.0.0.1:18195';
const TASKS_URL = TASK_BASE + '/api/tasks?limit=1000';
const PROJECTS_URL = TASK_BASE + '/api/projects';
const MEMBERS_URL = TASK_BASE + '/api/jarvis/state';
const NOTES = path.join(__dirname, 'state.json');
const SERVER_START = Date.now();
const UP_TTL = 10000;     // 上游缓存 10 秒（多页面共享一份）
const ALLOWED_ORIGIN = 'http://127.0.0.1:' + PORT;

// ── 访问令牌（只从文件读；首次启动生成）──────────────────────
const TOKEN_FILE = path.join(__dirname, 'access-token.txt');
function loadToken() {
  try {
    const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (t.length >= 16) return t;
  } catch { }
  const t = crypto.randomBytes(24).toString('hex');
  try { fs.writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600 }); } catch { }
  return t;
}
const TOKEN = loadToken();
const TOKEN_HASH = crypto.createHash('sha256').update(TOKEN).digest();
function tokenOk(v) {
  if (!v) return false;
  const h = crypto.createHash('sha256').update(String(v)).digest();
  return h.length === TOKEN_HASH.length && crypto.timingSafeEqual(h, TOKEN_HASH);
}
function cookieOf(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return part.slice(i + 1).trim(); }
    }
  }
  return '';
}
function authed(req) {
  if (tokenOk(req.headers['x-view-token'])) return true;
  return tokenOk(cookieOf(req, 'jv_token'));
}

// ── AI 里层页：32 位随机路径（首启生成，只打印长度）──────────
const AI_KEY_FILE = path.join(__dirname, 'ai-feed-key.txt');
function loadAiKey() {
  try {
    const t = fs.readFileSync(AI_KEY_FILE, 'utf8').trim();
    if (/^[A-Za-z0-9]{24,64}$/.test(t)) return t;
  } catch { }
  const t = crypto.randomBytes(16).toString('hex');
  try { fs.writeFileSync(AI_KEY_FILE, t + '\n', { mode: 0o600 }); } catch { }
  return t;
}
const AI_KEY = loadAiKey();
const AI_KEY_HASH = crypto.createHash('sha256').update(AI_KEY).digest();
function aiKeyOk(v) {
  if (!v) return false;
  const h = crypto.createHash('sha256').update(String(v)).digest();
  return h.length === AI_KEY_HASH.length && crypto.timingSafeEqual(h, AI_KEY_HASH);
}

// ── 脱敏闸：正文与 JSON 在输出前统一过一遍 ─────────────────
// 规则来源：项目导航/服务器.py 的 FORBID_PAT（token/secret/password/cookie/
// session_id/db_path…），这里扩到 Authorization、常见密钥前缀与私钥块。
const FORBID_KEY_RE = /(token|secret|password|passwd|cookie|authorization|api[-_]?key|apikey|private[-_]?key|credential|session[-_]?id|xmind_path|cwd|db_path)/i;
const SECRET_VALUE_RES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[已过滤]'],
  [/\bsk-[A-Za-z0-9_\-]{16,}/g, '[已过滤]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, '[已过滤]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[已过滤]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[已过滤]'],
  [/\bxox[baprs]-[A-Za-z0-9\-]{10,}/g, '[已过滤]'],
  [/\bAIza[0-9A-Za-z_\-]{35}\b/g, '[已过滤]'],
  [/\bBearer\s+[A-Za-z0-9._\-]{16,}/gi, 'Bearer [已过滤]'],
  [/\b(tok|token|key|secret|password|pwd)\s*[:=]\s*[A-Za-z0-9._\-]{4,}/gi, '[已过滤]'],
  [/\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}/g, '[已过滤]'],
  [/\b[0-9a-fA-F]{40,}\b/g, '[已过滤]'],
];
let lastRedactions = 0;
function sanText(s) {
  let out = String(s);
  for (const [re, rep] of SECRET_VALUE_RES) {
    out = out.replace(re, () => { lastRedactions++; return rep; });
  }
  return out;
}
function sanDeep(v) {
  if (typeof v === 'string') return sanText(v);
  if (Array.isArray(v)) return v.map(sanDeep);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) {
      if (FORBID_KEY_RE.test(k)) { lastRedactions++; o[k] = '[已过滤]'; }
      else o[k] = sanDeep(v[k]);
    }
    return o;
  }
  return v;
}
function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}
function byUpdatedDesc(a, b) { return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')); }

// ── 常量 ─────────────────────────────────────────────────────
const KNOWN_STATUS = ['待规划', '待执行', '执行中', '阻塞', '待审核', '已完成', '失败'];
const STATUS_CLASS = {
  '待规划': 'plan', '待执行': 'todo', '执行中': 'running', '阻塞': 'blocked',
  '待审核': 'waiting', '已完成': 'done', '失败': 'failed',
};
const UNASSIGNED = '未归属';

async function getJson(url, timeoutMs = 20000) {
  const t0 = Date.now();
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return { ok: false, status: r.status, ms: Date.now() - t0 };
    return { ok: true, status: r.status, ms: Date.now() - t0, data: await r.json() };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, error: String((e && e.message) || e) };
  } finally {
    clearTimeout(t);
  }
}

function readNotes() {
  try {
    const j = JSON.parse(fs.readFileSync(NOTES, 'utf8'));
    const map = {};
    for (const t of j.tasks || []) if (t.id != null) map[String(t.id)] = t.note || '';
    return map;
  } catch { return {}; }
}

function botStatus(s) {
  return s === 'busy' ? 'running'
    : s === 'review' ? 'waiting'
    : s === 'error' ? 'blocked'
    : s === 'done' ? 'done'
    : s === 'online' ? 'running'
    : 'idle';
}
function statusKey(raw) {
  const s = String(raw == null ? '' : raw).trim();
  return KNOWN_STATUS.includes(s) ? s : (s || '未标注');
}
function distOf(list) {
  const c = {};
  for (const t of list) c[t.status] = (c[t.status] || 0) + 1;
  const out = KNOWN_STATUS.map((l) => ({ label: l, cls: STATUS_CLASS[l], count: c[l] || 0 }));
  for (const label of Object.keys(c)) {
    if (!KNOWN_STATUS.includes(label)) out.push({ label, cls: 'other', count: c[label] });
  }
  return out;
}
function fmtRun(r) {
  if (!r) return '';
  const b = [];
  if (r.run_id) b.push(r.run_id);
  if (r.exec_state) b.push(r.exec_state);
  if (r.result) b.push(r.result);
  if (r.ended_at) b.push(String(r.ended_at).replace('T', ' ').slice(5, 16));
  else if (r.started_at) b.push(String(r.started_at).replace('T', ' ').slice(5, 16));
  return b.join(' · ');
}

// ── 上游缓存（单飞 + 10 秒 TTL）─────────────────────────────
let up = null;          // { at, tasks, projects, members, logs, probe, degraded, upstreamTotal }
let upBusy = null;

async function refreshUpstream() {
  if (upBusy) return upBusy;
  upBusy = (async () => {
    const [taskRes, projRes, logRes, memRes] = await Promise.all([
      getJson(TASKS_URL, 20000),
      getJson(PROJECTS_URL, 20000),
      getJson(LOG_BASE + '/api/stats', 8000),
      getJson(MEMBERS_URL, 20000),
    ]);
    const degraded = [];
    if (!taskRes.ok) degraded.push('18190 任务列表不可达' + (taskRes.status ? ' HTTP ' + taskRes.status : '') + (taskRes.error ? ' ' + taskRes.error : ''));
    if (!projRes.ok) degraded.push('18190 项目表不可达' + (projRes.status ? ' HTTP ' + projRes.status : ''));
    if (!memRes.ok) degraded.push('18190 成员表不可达' + (memRes.status ? ' HTTP ' + memRes.status : ''));
    if (!logRes.ok) degraded.push('18195 日志中心不可达' + (logRes.status ? ' HTTP ' + logRes.status : ''));

    const rawTasks = (taskRes.ok && Array.isArray(taskRes.data.tasks)) ? taskRes.data.tasks : [];
    const upstreamTotal = taskRes.ok ? Number(taskRes.data.total || rawTasks.length) : 0;
    if (taskRes.ok && upstreamTotal > rawTasks.length) {
      degraded.push('任务未取全：' + rawTasks.length + '/' + upstreamTotal);
    }
    up = {
      at: Date.now(),
      tasks: rawTasks,
      projects: (projRes.ok && projRes.data.projects) || [],
      members: (memRes.ok && memRes.data.members) || [],
      logs: logRes.ok ? logRes.data : null,
      upstreamTotal,
      degraded,
      probe: {
        tasks: { ok: taskRes.ok, status: taskRes.status || null, ms: taskRes.ms },
        projects: { ok: projRes.ok, status: projRes.status || null, ms: projRes.ms },
        members: { ok: memRes.ok, status: memRes.status || null, ms: memRes.ms },
        logs: { ok: logRes.ok, status: logRes.status || null, ms: logRes.ms },
      },
    };
    return up;
  })();
  try { return await upBusy; } finally { upBusy = null; }
}

// ── 里层页专用缓存（都不在请求里等上游）─────────────────

// 1) 日志索引：18195 最近 1200 行，按 task_id 取最新一条（30 秒）
let logIdx = { at: 0, rows: [], byTask: new Map(), busy: false, err: null };
function refreshLogs() {
  if (logIdx.busy) return;
  logIdx.busy = true;
  getJson(LOG_BASE + '/api/query?limit=1200', 15000).then((r) => {
    if (!r.ok) {
      logIdx = { at: logIdx.at, rows: logIdx.rows, byTask: logIdx.byTask, busy: false, err: (r.error || ('HTTP ' + r.status)) };
      return;
    }
    const rows = Array.isArray(r.data.rows) ? r.data.rows : [];
    const byTask = new Map();
    for (const row of rows) {
      if (!row || !row.task_id) continue;
      const cur = byTask.get(row.task_id);
      if (!cur || String(row.ts || '') > String(cur.ts || '')) byTask.set(row.task_id, row);
    }
    logIdx = { at: Date.now(), rows, byTask, busy: false, err: null };
  }).catch((e) => {
    logIdx = { at: logIdx.at, rows: logIdx.rows, byTask: logIdx.byTask, busy: false, err: String((e && e.message) || e) };
  });
}

// 2) 产物：只拉近 12 个有产物的任务详情（5 分钟）
let artCache = { at: 0, list: [], busy: false, err: null };
function refreshArtifacts() {
  if (artCache.busy || !snap.full) return;
  const rawMap = new Map();
  for (const rt of (up ? up.tasks : [])) if (rt && rt.task_id) rawMap.set(rt.task_id, rt);
  const cands = snap.full.tasks
    .filter((t) => Number(((rawMap.get(t.id) || {}).artifact_count) || 0) > 0)
    .sort(byUpdatedDesc).slice(0, 12);
  if (!cands.length) { artCache = { at: Date.now(), list: [], busy: false, err: null }; return; }
  artCache.busy = true;
  (async () => {
    const out = [];
    for (const t of cands) {
      const r = await getJson(TASK_BASE + '/api/jarvis/task/' + encodeURIComponent(t.id), 8000);
      if (r.ok && Array.isArray(r.data.artifacts)) {
        for (const a of r.data.artifacts) {
          out.push({
            artifactId: a.artifact_id || null,
            taskId: a.task_id || t.id,
            bytes: typeof a.bytes === 'number' ? a.bytes : null,
            sha8: String(a.sha256 || '').slice(0, 8),
            type: a.type || '',
            verified: a.verified == null ? null : Boolean(a.verified),
            createdAt: a.created_at || null,
          });
        }
      }
    }
    out.sort((x, y) => String(y.createdAt || '').localeCompare(String(x.createdAt || '')));
    artCache = { at: Date.now(), list: out, busy: false, err: null };
  })().catch((e) => {
    artCache = { at: Date.now(), list: artCache.list, busy: false, err: String((e && e.message) || e) };
  });
}

// 3) 服务进程：本机监听 pid + 启动时间（PowerShell，异步，120 秒）
let ports = { at: 0, data: null, busy: false };
function refreshPorts() {
  if (ports.busy) return;
  ports.busy = true;
  const ps = [
    '$o=@();',
    'foreach($p in 19200,18190,18195){',
    '  $c=Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1;',
    '  if($c){ $pr=Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue;',
    '    $o+=[pscustomobject]@{port=$p;pid=$c.OwningProcess;start=$(if($pr){$pr.StartTime.ToUniversalTime().ToString("o")}else{$null})} }',
    '  else { $o+=[pscustomobject]@{port=$p;pid=$null;start=$null} }',
    '};',
    '$o | ConvertTo-Json -Compress',
  ].join(' ');
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
    { timeout: 8000, windowsHide: true, maxBuffer: 1 << 20 },
    (err, stdout) => {
      const prev = (ports.data && ports.data.ports) || {};
      if (err) { ports = { at: Date.now(), data: { ports: prev, error: String(err.message || err) }, busy: false }; return; }
      let arr = [];
      try { arr = JSON.parse(String(stdout || '').trim() || '[]'); } catch { arr = []; }
      if (!Array.isArray(arr)) arr = [arr];
      const map = {};
      for (const r of arr) {
        if (!r || r.port == null) continue;
        const startMs = r.start ? Date.parse(r.start) : NaN;
        map[String(r.port)] = {
          pid: r.pid == null ? null : Number(r.pid),
          startedAt: r.start || null,
          uptimeAtProbe: Number.isNaN(startMs) ? null : Math.round((Date.now() - startMs) / 1000),
        };
      }
      ports = { at: Date.now(), data: { ports: map }, busy: false };
    });
}

// 4) 守护日志最后 3 行（10 秒）
let guardCache = { at: 0, lines: [] };
function readGuard() {
  if (Date.now() - guardCache.at < 10000) return guardCache.lines;
  try {
    const all = fs.readFileSync(path.join(__dirname, 'guard.log'), 'utf8').trim().split(/\r?\n/);
    guardCache = { at: Date.now(), lines: all.slice(-3) };
  } catch { guardCache = { at: Date.now(), lines: [] }; }
  return guardCache.lines;
}

// ── 派生快照 ────────────────────────────────────────────────
let snap = { at: 0, overview: null, full: null, sig: '' };

function normalizeTasks(u) {
  const notes = readNotes();
  const projName = {};
  for (const p of u.projects || []) if (p && p.id) projName[String(p.id)] = p.name || String(p.id);
  return (u.tasks || []).map((t) => {
    const label = statusKey(t.status);
    const run = t.latest_run || null;
    const pid = t.project_id == null ? '' : String(t.project_id);
    return {
      id: t.task_id,
      title: t.title || '(无标题)',
      status: label,
      cls: STATUS_CLASS[label] || 'other',
      statusRaw: t.status_raw || null,
      statusSource: t.status_source || null,
      owner: t.assignee || '—',
      projectId: pid,
      projectName: pid ? (projName[pid] || pid) : UNASSIGNED,
      runId: t.latest_run_id || (run && run.run_id) || null,
      runText: fmtRun(run),
      progress: typeof t.progress_pct === 'number' ? t.progress_pct : 0,
      priority: t.priority || null,
      category: t.category || null,
      updatedAt: t.updated_at || null,
      note: notes[t.task_id] || '',
    };
  });
}

function buildAll(u) {
  const tasks = normalizeTasks(u);
  const dist = distOf(tasks);
  const countOf = (l) => (dist.find((d) => d.label === l) || {}).count || 0;
  const byRecent = (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));

  const gmap = new Map();
  for (const t of tasks) {
    const key = t.projectId || '';
    if (!gmap.has(key)) gmap.set(key, { projectId: key, name: t.projectName, tasks: [] });
    gmap.get(key).tasks.push(t);
  }
  const groups = [...gmap.values()].map((g) => ({
    projectId: g.projectId,
    name: g.name,
    count: g.tasks.length,
    dist: distOf(g.tasks.map((t) => ({ status: t.status }))),
    tasks: g.tasks.sort(byRecent),
  })).sort((a, b) => {
    if (!a.projectId && b.projectId) return 1;
    if (a.projectId && !b.projectId) return -1;
    return b.count - a.count;
  });

  const bots = (u.members || []).map((m) => ({
    id: m.id, name: m.name, role: m.role,
    status: botStatus(m.status), statusLabel: m.status_label,
    doing: m.current_task_title || m.status_label || '',
    taskId: m.current_task_id || null, runId: m.current_run_id || null,
    model: m.model || null, engine: m.provider || null,
    progress: m.progress, lastActivity: m.last_activity,
  }));

  const full = {
    ok: Boolean(u.probe.tasks.ok),
    now: u.probe.tasks.ok
      ? ['全量 ' + tasks.length + ' 个任务',
        countOf('执行中') ? countOf('执行中') + ' 个正在执行' : '',
        countOf('待审核') ? countOf('待审核') + ' 个等主人审核' : '',
        countOf('失败') ? countOf('失败') + ' 个失败' : ''].filter(Boolean).join(' · ')
      : '任务账本不可达，无实时状态',
    degraded: u.degraded,
    updated: new Date(u.at).toISOString(),
    source: { task: TASKS_URL, projects: PROJECTS_URL, log: LOG_BASE, members: MEMBERS_URL, scope: '全量（不按项目过滤）' },
    totals: { tasks: tasks.length, upstreamTotal: u.upstreamTotal },
    statusDist: dist,
    groups,
    summary: {
      tasksTotal: tasks.length,
      tasksRunning: countOf('执行中'),
      tasksReview: countOf('待审核'),
      tasksFailed: countOf('失败'),
      tasksBlocked: countOf('阻塞'),
      projects: groups.length,
      online: bots.filter((b) => b.status === 'running').length,
      bots: bots.length,
    },
    logs: u.logs ? { total: u.logs.total, errors: u.logs.errors, byService: u.logs.by_service || [] } : null,
    bots,
    tasks,
  };
  return full;
}

// 首屏只用这一份：重要任务 / 团队 / 进度 / 异常 / 待决策
function buildOverview(full) {
  const byRecent = (a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  const brief = (t) => ({
    id: t.id, title: t.title, status: t.status, cls: t.cls, owner: t.owner,
    projectName: t.projectName, projectId: t.projectId, runText: t.runText,
    progress: t.progress, updatedAt: t.updatedAt, note: t.note, priority: t.priority,
  });
  const imp = full.tasks
    .filter((t) => ['执行中', '待执行', '待审核', '阻塞', '失败'].includes(t.status))
    .sort(byRecent).slice(0, 12).map(brief);
  const decisions = full.tasks.filter((t) => t.status === '待审核' || t.status === '阻塞')
    .sort(byRecent).slice(0, 12).map(brief);
  const alerts = full.tasks.filter((t) => t.status === '失败').sort(byRecent).slice(0, 12).map(brief);
  return {
    ok: full.ok,
    now: full.now,
    degraded: full.degraded,
    updated: full.updated,
    source: full.source,
    totals: full.totals,
    statusDist: full.statusDist,
    summary: full.summary,
    logs: full.logs,
    bots: full.bots,
    important: imp,
    decisions,
    alerts,
    __meta: {
      serverStart: new Date(SERVER_START).toISOString(),
      uptimeSec: Math.round((Date.now() - SERVER_START) / 1000),
      upstreamAgeMs: Date.now() - (up ? up.at : 0),
      clients: clients.size,
      live: full.ok,
      pid: process.pid,
      detailApi: '/api/task?id=',
    },
  };
}

function sigOf(full) {
  const t = full.tasks;
  let maxU = '';
  for (const x of t) if (String(x.updatedAt || '') > maxU) maxU = String(x.updatedAt || '');
  const bs = full.bots.map((b) => b.status + b.doing).join(',');
  const lg = full.logs ? full.logs.total + '/' + full.logs.errors : '-';
  return [t.length, maxU, bs, lg, full.degraded.length].join('|');
}

function recompute() {
  if (!up) return false;
  const full = buildAll(up);
  const sig = sigOf(full);
  const changed = sig !== snap.sig;
  snap = { at: Date.now(), overview: buildOverview(full), full, sig };
  return changed;
}

// ── SSE 客户端 ──────────────────────────────────────────────
const clients = new Set();
function warming() {
  return {
    ok: false, warming: true,
    now: '首次载入中（上游 /api/tasks 单次约 5 秒），稍等自动刷新',
    degraded: ['尚未完成首次上游拉取'], updated: new Date().toISOString(),
    source: { task: TASKS_URL, log: LOG_BASE },
    totals: { tasks: 0, upstreamTotal: 0 }, statusDist: [], summary: {},
    logs: null, bots: [], important: [], decisions: [], alerts: [],
    __meta: { warming: true, pid: process.pid, uptimeSec: Math.round((Date.now() - SERVER_START) / 1000) },
  };
}
function broadcastIfChanged() {
  if (!clients.size || !snap.overview) return;
  const payload = 'data: ' + JSON.stringify(snap.overview) + '\n\n';
  for (const c of clients) {
    if (c.sig === snap.sig) continue;
    try { c.res.write(payload); c.sig = snap.sig; } catch { clients.delete(c); }
  }
}

// ── 后台刷新循环：上游 10 秒一次；SSE 只推变化 ───────────────
async function tick() {
  if (upBusy) return;
  if (!up || Date.now() - up.at >= UP_TTL) {
    try { await refreshUpstream(); if (recompute()) broadcastIfChanged(); } catch (e) { /* 下一轮再试 */ }
  }
  // 里层页三份旁路缓存：各自 TTL、互不阻塞，也不影响任何 HTTP 响应时间
  if (Date.now() - logIdx.at >= 30000) refreshLogs();
  if (Date.now() - artCache.at >= 300000) refreshArtifacts();
  if (Date.now() - ports.at >= 120000) refreshPorts();
}
setInterval(() => { tick().catch(() => { }); }, 1500);
setInterval(() => {
  for (const c of clients) { try { c.res.write(':hb ' + Date.now() + '\n\n'); } catch { clients.delete(c); } }
}, 20000);

// ── HTTP ────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  const origin = req.headers.origin;

  const base = (code, extra) => {
    res.writeHead(code, Object.assign({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    }, extra || {}));
  };
  const json = (code, body) => {
    base(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  const html = (code, file) => {
    try {
      const buf = fs.readFileSync(path.join(__dirname, file));
      base(code, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(buf);
    } catch (e) {
      base(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(file + ' 缺失: ' + e.message);
    }
  };

  // CORS：只允许同源页面；其它来源不给任何 ACAO
  if (origin) {
    if (origin === ALLOWED_ORIGIN) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    if (req.method === 'OPTIONS') {
      if (origin === ALLOWED_ORIGIN) {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'content-type, x-view-token');
        res.setHeader('Access-Control-Max-Age', '600');
        res.writeHead(204);
        return res.end();
      }
      res.writeHead(403);
      return res.end();
    }
  }

  // ── 公开端点（不含任何业务数据）──────────────────────────
  if (p === '/api/ping') return json(200, { ok: true, pid: process.pid, uptimeSec: Math.round((Date.now() - SERVER_START) / 1000) });

  // ── AI 里层页：免令牌，只认不可猜的 32 位随机路径 ────────
  // 只放行 /ai/<key> 与 /ai/<key>.json；其余的 /ai/* 一律落到末尾 404，不泄露任何目录信息。
  if (p.startsWith('/ai/')) {
    const rest = p.slice(4);
    const isJson = /\.json$/i.test(rest);
    const key = isJson ? rest.slice(0, -5) : rest;
    if (!aiKeyOk(key)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex, nofollow' });
      return res.end('not found');
    }
    const t0 = Date.now();
    lastRedactions = 0;
    const model = sanDeep(buildAiModel({
      status: url.searchParams.get('status') || '',
      limit: url.searchParams.get('limit') || '',
      page: url.searchParams.get('page') || '',
    }));
    model.redactions = lastRedactions;
    const text = isJson ? JSON.stringify(model) : renderAiMd(model);
    const buf = Buffer.from(text, 'utf8');
    res.writeHead(200, {
      'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Gen-Ms': String(Date.now() - t0),
      'X-Redactions': String(lastRedactions),
    });
    return res.end(buf);
  }

  if (p === '/api/auth') {
    if (req.method !== 'POST') return json(405, { ok: false, error: 'method' });
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 4096) req.destroy(); });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { }
      if (!tokenOk(body.token)) return json(401, { ok: false, error: 'unauthorized' });
      res.setHeader('Set-Cookie', 'jv_token=' + encodeURIComponent(String(body.token)) + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200');
      return json(200, { ok: true, expiresInSec: 43200 });
    });
    return;
  }
  if (p === '/api/auth/logout') {
    res.setHeader('Set-Cookie', 'jv_token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return json(200, { ok: true });
  }

  // ── 页面（不含数据，无令牌可打开；数据全靠 /api/*）──────
  if (p === '/login') return html(200, 'login.html');
  if (p === '/projects' || p === '/projects.html') return html(200, 'projects.html');
  if (p === '/projects-v2' || p === '/projects-v2.html') return html(200, 'projects-v2.html');
  if (p === '/tasks' || p === '/tasks.html') return html(200, 'tasks.html');
  if (p === '/task' || p === '/task.html') return html(200, 'task.html');
  if (p === '/' || p === '/index.html') return html(200, 'index.html');

  if (p.startsWith('/vendor/')) {
    const name = p.slice('/vendor/'.length).replace(/\.\./g, '');
    const file = path.join(__dirname, 'vendor', name);
    try {
      const buf = fs.readFileSync(file);
      const type = name.endsWith('.js') ? 'application/javascript; charset=utf-8' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' });
      return res.end(buf);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('vendor not found');
    }
  }

  // ── 以下全部要令牌 ──────────────────────────────────────
  if (p.startsWith('/api/') || p === '/handoff' || p === '/handoff.md') {
    if (!authed(req)) {
      res.setHeader('WWW-Authenticate', 'ViewToken realm="jarvis-view"');
      return json(401, { ok: false, error: 'unauthorized', hint: '需要访问令牌：打开 /login 输入' });
    }
  }

  // 给本人复制用的完整里层地址（要令牌；游客拿不到完整随机串）
  if (p === '/api/ai-link') {
    const base = 'http://127.0.0.1:' + PORT + '/ai/' + AI_KEY;
    return json(200, {
      ok: true,
      md: base,
      json: base + '.json',
      masked: '/ai/' + AI_KEY.slice(0, 6) + '***',
      keyLen: AI_KEY.length,
    });
  }

  if (p === '/api/state') {
    if (!snap.overview) { tick().catch(() => { }); return json(200, warming()); }
    return json(200, snap.overview);
  }

  if (p === '/api/tasks-all') {
    if (!snap.full) { tick().catch(() => { }); return json(200, { ok: false, warming: true, groups: [], totals: { tasks: 0, upstreamTotal: 0 }, statusDist: [] }); }
    const f = snap.full;
    return json(200, {
      ok: f.ok, updated: f.updated, degraded: f.degraded, totals: f.totals,
      statusDist: f.statusDist, summary: f.summary, groups: f.groups, source: f.source,
    });
  }

  if (p === '/api/task') {
    const id = url.searchParams.get('id');
    if (!id) return json(400, { ok: false, error: 'missing id' });
    const r = await getJson(TASK_BASE + '/api/jarvis/task/' + encodeURIComponent(id), 20000);
    if (!r.ok) return json(502, { ok: false, error: r.error || ('upstream HTTP ' + r.status), upstream: TASK_BASE + '/api/jarvis/task/' + id, ms: r.ms });
    const body = Object.assign({}, r.data);
    body.__fetch = { upstream: TASK_BASE + '/api/jarvis/task/' + id, ms: r.ms, at: new Date().toISOString() };
    return json(200, body);
  }

  if (p === '/api/stream') {
    base(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write('data: ' + JSON.stringify(snap.overview || warming()) + '\n\n');
    const c = { res, sig: snap.sig };
    clients.add(c);
    req.on('close', () => clients.delete(c));
    return;
  }

  // ── 实时工作台：真实日志活动流 + 各通道健康 + 停摆原因 ──────
  if (p === '/api/live') {
    // OMB 线程名：走 OMB 自己的 API（只读），失败不影响主数据
    let ombThreads = [];
    try {
      const br = await getJson((process.env.OMB_BASE || 'http://127.0.0.1:8799') + '/api/bots', 6000);
      if (br.ok && Array.isArray(br.data.bots)) {
        ombThreads = br.data.bots.filter(b => b.threadId).map(b => ({ name: b.name, threadId: b.threadId }));
      }
    } catch { }
    // 我们自己的执行链（可选，失败不影响主数据）
    const logRes = await getJson(LOG_BASE + '/api/query?limit=200', 8000);
    const rows = logRes.ok && Array.isArray(logRes.data.rows) ? logRes.data.rows : [];
    return json(200, buildLive({ ombThreads, ourLogs: rows }));
  }
  if (p === '/api/projects-view') {
    const u = up || await refreshUpstream();
    const view = buildProjects({ projects: u.projects || [], tasks: u.tasks || [] });
    return json(200, {
      ok: true, at: new Date(u.at).toISOString(), degraded: u.degraded,
      source: { projects: PROJECTS_URL, tasks: TASKS_URL },
      ...view,
      logs: u.logs ? { total: u.logs.total, errors: u.logs.errors } : null,
    });
  }

  if (p === '/api/projects-stream') {
    base(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Connection': 'keep-alive' });
    res.write('retry: 3000\n\n');
    let lastSig = '';
    const push = (force) => {
      if (!up) return;
      const view = buildProjects({ projects: up.projects || [], tasks: up.tasks || [] });
      const sig = JSON.stringify(view).length + '|' + (view.events && view.events[0] ? view.events[0].at : '') + '|' + (view.totals ? '' + view.totals.active + view.totals.error + view.totals.done + view.totals.tasks : '');
      if (!force && sig === lastSig) return;
      lastSig = sig;
      try { res.write('data: ' + JSON.stringify({ ok: true, at: new Date().toISOString(), ...view }) + '\n\n'); } catch { }
    };
    push(true);
    const iv = setInterval(() => push(false), 3000);
    req.on('close', () => clearInterval(iv));
    return;
  }

  // ── 交接页：只由真实账本生成，无对话原文/密钥/Cookie ──────
  if (p === '/handoff' || p === '/handoff.md' || p === '/api/handoff') {
    const md = renderHandoff();
    base(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
    return res.end(md);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

// ── 里层页：字段↔来源对照表（写死在代码里，不编）────────────
const AI_SOURCES = [
  ['任务编号 / 标题 / 状态 / 负责人 / 最后更新', 'GET 18190 /api/tasks?limit=1000 → tasks[]（task_id, title, status, assignee, updated_at）'],
  ['所属项目', 'GET 18190 /api/projects → projects[]（id, name）；按任务的 project_id 映射，空=未归属'],
  ['进度百分比', 'GET 18190 /api/tasks → tasks[].progress_pct'],
  ['最近一条日志摘要（≤120 字）', 'GET 18195 /api/query?limit=1200 → rows[].operation/status/error_code，按 task_id 取 ts 最新一条'],
  ['失败清单的错误类 / 错误摘要', 'GET 18190 /api/tasks → tasks[].latest_run.error_class / error_msg'],
  ['待决策的验收位 / 阻塞原因', 'GET 18190 /api/tasks → tasks[].latest_run.acceptance、tasks[].blocking_reason'],
  ['产物编号 / 大小 / sha 前 8 位 / 所属任务', 'GET 18190 /api/jarvis/task/{id} → artifacts[]（只拉近 12 个有产物的任务，5 分钟缓存）'],
  ['服务 pid / uptime', '本机 PowerShell 查 127.0.0.1:19200/18190/18195 的监听进程与启动时间（120 秒缓存）；19200 用进程内 pid'],
  ['日志总量 / 错误数', 'GET 18195 /api/stats'],
  ['守护进程状态', '本机守护日志最后 3 行'],
  ['最近 24 小时进展', '上面同两份任务与日志缓存，按 updated_at 过滤 24 小时内'],
];

function serviceRows() {
  const pm = (ports.data && ports.data.ports) || {};
  const ageSec = ports.at ? Math.round((Date.now() - ports.at) / 1000) : null;
  const probeOf = (k) => (up && up.probe ? up.probe[k] : null);
  const row = (port, name, probe) => {
    const p = pm[String(port)];
    let uptimeSec = null;
    if (p && p.uptimeAtProbe != null && ageSec != null) uptimeSec = p.uptimeAtProbe + ageSec;
    return {
      port, name,
      pid: p && p.pid != null ? p.pid : null,
      uptimeSec,
      reachable: probe ? Boolean(probe.ok) : null,
      http: probe ? (probe.status || null) : null,
      ms: probe ? probe.ms : null,
      note: p ? null : ((ports.data && ports.data.error) ? ('进程探测失败：' + clip(ports.data.error, 120)) : '进程未探测到'),
    };
  };
  return [
    { port: PORT, name: '19200 运行视图（本服务）', pid: process.pid, uptimeSec: Math.round((Date.now() - SERVER_START) / 1000), reachable: true, http: 200, ms: 0, note: null },
    row(18190, '18190 任务账本', probeOf('tasks')),
    row(18195, '18195 日志中心', probeOf('logs')),
  ];
}

function buildAiModel(q) {
  const o = q || {};
  const f = snap.full;
  const nowMs = Date.now();
  const rawMap = new Map();
  for (const rt of (up ? up.tasks : [])) if (rt && rt.task_id) rawMap.set(rt.task_id, rt);
  const logs = logIdx.byTask;
  const statusFilter = o.status ? String(o.status).trim() : '';
  const limit = o.limit ? Math.max(1, Math.min(2000, parseInt(o.limit, 10) || 0)) : 0;

  const all = f ? f.tasks.slice().sort(byUpdatedDesc) : [];
  let list = statusFilter ? all.filter((t) => t.status === statusFilter) : all;
  const matched = list.length;
  if (limit) list = list.slice(0, limit);

  const PAGE_CAP = 600, PAGE_SIZE = 200;
  let page = Math.max(1, parseInt(o.page, 10) || 1);
  let pageInfo = null;
  if (!limit && list.length > PAGE_CAP) {
    const pages = Math.ceil(list.length / PAGE_SIZE);
    page = Math.min(page, pages);
    const start = (page - 1) * PAGE_SIZE;
    pageInfo = { total: list.length, page, pages, perPage: PAGE_SIZE, shown: Math.min(PAGE_SIZE, list.length - start) };
    list = list.slice(start, start + PAGE_SIZE);
  }

  const taskLines = list.map((t) => {
    const lg = logs.get(t.id);
    const lastLog = lg
      ? clip([lg.operation, lg.status, lg.error_code].filter(Boolean).join(' · '), 120)
      : '（18195 近 1200 行日志里没有这个任务）';
    return {
      id: t.id, title: t.title, project: t.projectName || '未归属', status: t.status,
      owner: t.owner || '—', progress: t.progress, updatedAt: t.updatedAt || null,
      lastLog, link: '/task?id=' + t.id,
    };
  });

  const failures = [];
  for (const t of (f ? f.tasks : [])) {
    const rt = rawMap.get(t.id) || {};
    const rr = rt.latest_run || null;
    const isFail = t.status === '失败' || Boolean(rr && rr.result === 'FAILED');
    if (!isFail) continue;
    const lg = logs.get(t.id);
    failures.push({
      id: t.id, title: t.title, project: t.projectName,
      errorClass: (rr && rr.error_class) || null,
      error: clip((rr && rr.error_msg) || rt.blocking_reason || '', 200) || null,
      service: (lg && lg.service) || (rr && rr.agent_id) || '18190 账本（run 记录）',
      at: (rr && rr.ended_at) || t.updatedAt || null,
    });
  }
  failures.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));

  const decisions = [];
  for (const t of (f ? f.tasks : [])) {
    const rt = rawMap.get(t.id) || {};
    const rr = rt.latest_run || null;
    const upd = Date.parse(t.updatedAt || '') || 0;
    const ageH = upd ? (nowMs - upd) / 3600000 : null;
    let kind = null, why = null;
    if (t.status === '待审核') {
      kind = '等主人验收';
      why = (rr && rr.acceptance) ? ('acceptance=' + rr.acceptance) : '状态=待审核';
    } else if (t.status === '阻塞') {
      kind = '被阻塞';
      why = rt.blocking_reason || '状态=阻塞';
    } else if (t.status === '执行中' && ageH != null && ageH > 24) {
      kind = '卡住超过 24 小时';
      why = '最后更新 ' + t.updatedAt;
    }
    if (!kind) continue;
    decisions.push({
      id: t.id, title: t.title, project: t.projectName, status: t.status,
      kind, why: clip(why, 160), owner: t.owner || '—',
      updatedAt: t.updatedAt || null, ageHours: ageH == null ? null : Math.round(ageH),
    });
  }
  decisions.sort((a, b) => (a.kind === b.kind)
    ? String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    : a.kind.localeCompare(b.kind));
  const decisionsAll = decisions.length;

  const sinceMs = nowMs - 24 * 3600 * 1000;
  const byProj = new Map();
  for (const t of (f ? f.tasks : [])) {
    const u = Date.parse(t.updatedAt || '');
    if (!u || u < sinceMs) continue;
    const k = t.projectName || '未归属';
    if (!byProj.has(k)) byProj.set(k, []);
    byProj.get(k).push(t);
  }
  const progress24h = [...byProj.entries()].map(([project, ts]) => ({
    project, changed: ts.length,
    items: ts.sort(byUpdatedDesc).slice(0, 3).map((t) => ({ id: t.id, title: t.title, status: t.status, updatedAt: t.updatedAt })),
  })).sort((a, b) => b.changed - a.changed);

  return {
    ok: Boolean(f && f.ok),
    generatedAt: new Date(nowMs).toISOString(),
    timezone: 'Asia/Shanghai (UTC+08:00)',
    system: {
      what: '本机（Windows · 单机 · 只绑 127.0.0.1）任务执行与观察系统，分三层：18190 任务账本（唯一真源）、18195 日志中心（只读索引）、19200 运行视图（只读聚合，就是本服务）。下面所有数字都现场取自这三层，不写任何账本。',
      layers: [
        { port: 18190, name: '任务账本', role: 'Project / Task / Run / Artifact 的唯一真源', write: '19200 只读' },
        { port: 18195, name: '日志中心', role: '按 task_id / run_id / trace_id 的只读日志索引', write: '只读' },
        { port: 19200, name: '运行视图', role: '只读聚合，出页面与本页；不写账本、不派工', write: '不写' },
      ],
    },
    sources: AI_SOURCES,
    services: serviceRows(),
    guard: readGuard(),
    degraded: f ? f.degraded : ['尚未完成首次上游拉取（约 5 秒后再试）'],
    cacheAgeSec: {
      tasks: up ? Math.round((nowMs - up.at) / 1000) : null,
      logs: logIdx.at ? Math.round((nowMs - logIdx.at) / 1000) : null,
      artifacts: artCache.at ? Math.round((nowMs - artCache.at) / 1000) : null,
      ports: ports.at ? Math.round((nowMs - ports.at) / 1000) : null,
    },
    totals: {
      tasks: f ? f.tasks.length : 0,
      matched, listed: taskLines.length,
      upstreamTotal: f ? f.totals.upstreamTotal : 0,
      projects: f ? f.summary.projects : 0,
      logRows: logIdx.rows.length,
      failures: failures.length,
      decisions: decisionsAll,
    },
    filters: { status: statusFilter || null, limit: limit || null },
    page: pageInfo,
    statusDist: f ? f.statusDist : [],
    tasks: taskLines,
    failures, decisions: decisions.slice(0, 60),
    decisionsTruncated: Math.max(0, decisionsAll - 60),
    artifacts: artCache.list.slice(0, 12),
    artifactsErr: artCache.err || null,
    progress24h,
  };
}

function renderAiMd(m) {
  const L = [];
  const SL = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  L.push('# 贾维斯运行视图 · 给 AI 读的里层页');
  L.push('');
  L.push('> 生成时间 ' + m.generatedAt + '（' + m.timezone + '）· 只读 · 已过脱敏闸（本次替换 ' + m.redactions + ' 处）');
  L.push('> 本页不含对话原文、密码、API Key、Cookie、访问令牌、个人隐私。');
  L.push('');
  if (!m.ok) L.push('**注意：任务账本当前不可达或尚未完成首次拉取，下面的任务/失败/决策可能为空，这代表“没拿到”，不代表示“没有”。**');
  if (!m.ok) L.push('');
  if (m.page) {
    L.push('**分页：共 ' + m.page.total + ' 条，本页 ' + m.page.shown + ' 条（第 ' + m.page.page + '/' + m.page.pages + ' 页），下一页 ?page=' + (m.page.page + 1) + '**');
    L.push('');
  }

  L.push('## a. 这是什么系统 / 现在几点 / 数据取自哪里');
  L.push('');
  L.push(m.system.what);
  L.push('');
  L.push('| 层 | 端口 | 职责 | 谁可以写 |');
  L.push('| --- | --- | --- | --- |');
  for (const x of m.system.layers) L.push('| ' + SL(x.name) + ' | ' + x.port + ' | ' + SL(x.role) + ' | ' + SL(x.write) + ' |');
  L.push('');
  L.push('字段 ↔ 来源对照（每一项都能到原接口核对）：');
  L.push('');
  L.push('| 本页字段 | 来源 |');
  L.push('| --- | --- |');
  for (const [k, v] of m.sources) L.push('| ' + SL(k) + ' | ' + SL(v) + ' |');
  L.push('');
  L.push('缓存龄（秒，越小越新）：' + JSON.stringify(m.cacheAgeSec));
  L.push('');

  L.push('## b. 服务与守护状态');
  L.push('');
  L.push('| 服务 | 端口 | pid | uptime | 可达 | HTTP | 耗时 | 备注 |');
  L.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const s of m.services) {
    L.push('| ' + SL(s.name) + ' | ' + s.port + ' | ' + (s.pid == null ? '—' : s.pid) + ' | '
      + (s.uptimeSec == null ? '—' : s.uptimeSec + 's') + ' | '
      + (s.reachable == null ? '—' : (s.reachable ? '是' : '否')) + ' | '
      + (s.http == null ? '—' : s.http) + ' | ' + (s.ms == null ? '—' : s.ms + 'ms') + ' | '
      + (s.note ? SL(s.note) : '') + ' |');
  }
  L.push('');
  L.push('降级：' + (m.degraded && m.degraded.length ? m.degraded.join('；') : '无'));
  L.push('');
  L.push('守护（最后 3 行日志）：');
  L.push('```');
  if (!m.guard || !m.guard.length) L.push('（守护日志不可读）');
  else for (const g of m.guard) L.push(String(g));
  L.push('```');
  L.push('');

  L.push('## c. 全部任务（' + m.totals.listed + ' / ' + (m.filters.status ? m.totals.matched : m.totals.tasks) + ' 条' + (m.filters.status ? '，已按状态筛选：' + m.filters.status : '') + '）');
  L.push('');
  L.push('格式：编号 · 标题 · 所属项目 · 状态 · 负责人 · 最后更新 · 最近日志摘要');
  L.push('');
  if (!m.tasks.length) L.push('（本页没有任务行）');
  for (const t of m.tasks) {
    L.push('- `' + t.id + '` · ' + SL(t.title) + ' · ' + SL(t.project) + ' · ' + t.status + ' · '
      + SL(t.owner) + ' · ' + (t.updatedAt || '—') + ' · ' + SL(t.lastLog));
  }
  L.push('');

  L.push('## d. 失败清单（' + m.failures.length + ' 条）');
  L.push('');
  if (!m.failures.length) L.push('当前没有失败任务。');
  else {
    L.push('| 编号 | 标题 | 错误类 | 错误摘要 | 发生在哪个服务 | 时间 |');
    L.push('| --- | --- | --- | --- | --- | --- |');
    for (const x of m.failures) {
      L.push('| `' + x.id + '` | ' + SL(x.title) + ' | ' + SL(x.errorClass || '—') + ' | ' + SL(x.error || '—') + ' | ' + SL(x.service) + ' | ' + (x.at || '—') + ' |');
    }
  }
  L.push('');

  L.push('## e. 待主人决策（' + m.totals.decisions + ' 条' + (m.decisionsTruncated ? '，本页只列前 60' : '') + '）');
  L.push('');
  if (!m.decisions.length) L.push('当前没有等验收 / 被阻塞 / 卡超过 24 小时的事项。');
  else {
    L.push('| 编号 | 标题 | 项目 | 类别 | 依据 | 状态 | 已多久 |');
    L.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const x of m.decisions) {
      L.push('| `' + x.id + '` | ' + SL(x.title) + ' | ' + SL(x.project) + ' | ' + SL(x.kind) + ' | ' + SL(x.why || '—')
        + ' | ' + x.status + ' | ' + (x.ageHours == null ? '—' : x.ageHours + 'h') + ' |');
    }
  }
  L.push('');

  L.push('## f. 最近产物（' + m.artifacts.length + ' 个）');
  L.push('');
  if (!m.artifacts.length) L.push(m.artifactsErr ? ('取产物失败：' + SL(m.artifactsErr)) : '最近没有登记产物。');
  else {
    L.push('| artifact | 所属任务 | 大小 | sha 前 8 位 | 类型 | 登记时间 |');
    L.push('| --- | --- | --- | --- | --- | --- |');
    for (const a of m.artifacts) {
      L.push('| `' + (a.artifactId || '—') + '` | `' + (a.taskId || '—') + '` | ' + (a.bytes == null ? '—' : a.bytes + ' B') + ' | `' + (a.sha8 || '—') + '` | ' + SL(a.type || '—') + ' | ' + (a.createdAt || '—') + ' |');
    }
  }
  L.push('');

  L.push('## g. 最近 24 小时进展（按项目分组，每项目最多 3 条）');
  L.push('');
  if (!m.progress24h.length) L.push('最近 24 小时没有任务更新。');
  for (const p of m.progress24h) {
    L.push('### ' + SL(p.project) + '（' + p.changed + ' 项有更新）');
    L.push('');
    for (const it of p.items) L.push('- `' + it.id + '` · ' + SL(it.title) + ' · ' + it.status + ' · ' + (it.updatedAt || '—'));
    L.push('');
  }

  L.push('---');
  L.push('');
  L.push('## 给 AI 的读法说明');
  L.push('');
  L.push('1. 先读 b 段（服务是否健康、有没有降级），再读 e 段（主人在等什么决定），最后才看 c 段的全量任务。');
  L.push('2. 想只看某一类任务：在本地址后加 ?status=待审核（可选值：待规划 / 待执行 / 执行中 / 阻塞 / 待审核 / 已完成 / 失败）。');
  L.push('3. 想只看前 N 条：加 ?limit=50；分页时用 ?page=2。参数可以组合。');
  L.push('4. 同内容的结构化版本：在本地址后加 .json，可被 JSON.parse。');
  L.push('5. 单个任务的完整台账（Run / 产物 / 日志原文行）：/task?id=<编号>（转 18190 /api/jarvis/task/{id}）。');
  L.push('6. 本页数据只供内部判断用：不得把任务标题、编号、时间或任何正文原文外传、公开、写进对外产品。');
  L.push('7. 本页已脱敏：[已过滤] 代表原文命中密钥/令牌/凭据特征，已被拦下，不是缺少数据。');
  L.push('');
  return L.join('\n');
}

function renderHandoff() {
  const now = new Date();
  const f = snap.full;
  const u = up;
  const L = [];
  L.push('# 贾维斯运行视图 · 交接说明（给 ChatGPT / OpenAI 读）');
  L.push('');
  L.push('> 本页由 19200 服务在 ' + now.toISOString() + ' 现场生成，只读本机真实账本。不含任何对话原文、密码、API Key 或 Cookie。');
  L.push('');
  L.push('## 1. 这是什么');
  L.push('');
  L.push('一套本机（Windows、单机、仅 127.0.0.1）任务执行与观察系统，三层：');
  L.push('');
  L.push('- **任务账本 18190**：唯一任务真源（Project / Task / Event 来自 9134 任务图谱，Run / Artifact 落它自己的 ledger.db）。');
  L.push('- **日志中心 18195**：只读日志索引（按 task_id / run_id / trace_id 查询），不写业务数据。');
  L.push('- **运行视图 19200**：本服务。只读上面两者，算统计、出页面，不写账本、不派工。');
  L.push('');
  L.push('## 2. 有哪些服务在跑（现场探测）');
  L.push('');
  L.push('| 服务 | 地址 | 状态 | HTTP | 耗时 | 探测方式 |');
  L.push('| --- | --- | --- | --- | --- | --- |');
  if (u) {
    const row = (name, url, pr) => {
      L.push('| ' + name + ' | `' + url + '` | ' + (pr.ok ? '在线' : '不可达') + ' | ' + (pr.status == null ? '—' : pr.status) + ' | ' + pr.ms + ' ms | 服务端实时拉取 |');
    };
    row('任务列表', TASKS_URL, u.probe.tasks);
    row('项目表', PROJECTS_URL, u.probe.projects);
    row('成员表', MEMBERS_URL, u.probe.members);
    row('日志统计', LOG_BASE + '/api/stats', u.probe.logs);
    L.push('| 运行视图（本服务） | `http://127.0.0.1:' + PORT + '/` | 在线 | 200 | — | 自身进程 pid=' + process.pid + '，已运行 ' + Math.round((Date.now() - SERVER_START) / 1000) + ' 秒 |');
  } else {
    L.push('| — | — | 尚未完成首次上游拉取 | — | — | — |');
  }
  L.push('');
  L.push('数据快照时间：' + (u ? new Date(u.at).toISOString() : '无') + '（上游缓存 10 秒，多个页面共享一份）');
  L.push('');
  L.push('## 3. 当前真实任务状态（来自 18190 /api/tasks 全量）');
  L.push('');
  if (f) {
    L.push('- 任务总数：**' + f.totals.tasks + '**（上游报告 total=' + f.totals.upstreamTotal + '）');
    L.push('- 状态分布：' + f.statusDist.filter((d) => d.count).map((d) => d.label + ' ' + d.count).join(' · '));
    L.push('- 项目数：' + f.summary.projects + '；在线成员：' + f.summary.online + '/' + f.summary.bots);
    L.push('- 日志：' + (f.logs ? ('总量 ' + f.logs.total + '，错误 ' + f.logs.errors) : '18195 不可达'));
    L.push('- 一句话现状：' + f.now);
    if (f.degraded.length) L.push('- **降级项**：' + f.degraded.join('；'));
    L.push('');
    L.push('## 4. 任务摘要（最新 10 条，来自 /api/tasks 的 updated_at 倒序）');
    L.push('');
    L.push('| 任务编号 | 标题 | 状态 | 负责人 | 项目 | 最近 Run | 更新时间 |');
    L.push('| --- | --- | --- | --- | --- | --- | --- |');
    const top = f.tasks.slice().sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 10);
    for (const t of top) {
      L.push('| `' + t.id + '` | ' + mdCell(t.title) + ' | ' + t.status + ' | ' + mdCell(t.owner) + ' | ' + mdCell(t.projectName) + ' | ' + mdCell(t.runText || '无') + ' | ' + mdCell(t.updatedAt || '') + ' |');
    }
    L.push('');
    L.push('## 5. 每个字段取自哪个真实接口');
    L.push('');
    L.push('| 本页字段 | 来源 |');
    L.push('| --- | --- |');
    L.push('| 服务在线状态 / HTTP / 耗时 | 服务端对 `' + TASKS_URL + '`、`' + PROJECTS_URL + '`、`' + MEMBERS_URL + '`、`' + LOG_BASE + '/api/stats` 的实时 GET |');
    L.push('| 任务总数 / 状态分布 / 项目数 | `' + TASKS_URL + '` 全量，本地统计（不继承上游项目过滤） |');
    L.push('| 任务摘要各行 | 同上，按 `updated_at` 倒序取 10 条 |');
    L.push('| 负责人 | 同上，字段 `assignee` |');
    L.push('| 最近 Run | 同上，字段 `latest_run` |');
    L.push('| 在线成员 | `' + MEMBERS_URL + '` 的 `members[]` |');
    L.push('| 日志总量 / 错误数 | `' + LOG_BASE + '/api/stats` |');
    L.push('| 单任务详情（Run/Artifact/日志） | `' + TASK_BASE + '/api/jarvis/task/{id}`（本服务 /api/task?id= 转发） |');
    L.push('');
    L.push('## 6. 本页明确不含的东西');
    L.push('');
    L.push('- 任何对话原文、聊天记录、模型提示词；');
    L.push('- 任何密码、API Key、Cookie、访问令牌（令牌只存在本机 access-token.txt，不进页面）；');
    L.push('- 任何业务数据库内容（只读任务账本与日志索引的元数据行）。');
    L.push('');
    L.push('## 7. 怎么读');
    L.push('');
    L.push('- 想看全部任务：`/tasks`（分组树）；单个任务：`/task?id=<任务编号>`；首页：`/`。');
    L.push('- 所有 `/api/*`（除 `/api/ping`）都要令牌；本页也需要令牌才能取。');
    L.push('');
  } else {
    L.push('尚未完成首次上游拉取，请 10 秒后再刷新。');
    L.push('');
  }
  return L.join('\n');
}
function mdCell(s) { return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '); }

server.listen(PORT, '127.0.0.1', () => {
  console.log('[jarvis-view] http://127.0.0.1:' + PORT + '  pid=' + process.pid);
  console.log('[jarvis-view] tasks=' + TASKS_URL + '  log=' + LOG_BASE);
  console.log('[auth] token file: ' + TOKEN_FILE + ' (len=' + TOKEN.length + ')');
  console.log('[ai] feed key file: ' + AI_KEY_FILE + ' (len=' + AI_KEY.length + ')  routes: /ai/<key> .json');
  tick().catch(() => { });
});

process.on('uncaughtException', (e) => console.error('uncaught', e && e.stack || e));
process.on('unhandledRejection', (e) => console.error('unhandled', e && e.stack || e));




