#!/usr/bin/env node
/**
 * omb-relay.mjs —— 事件消费者 / 自动接力引擎
 *
 * 链路：DSH Run 结算 → 18190 产生事件 → 本服务领取 → OMB 决策 → 建下一 Task → 回写事件
 *
 * 设计要点（对应任务书 §三）：
 *  - 真实后台服务：常驻轮询，不是「只往 events 表写一行」
 *  - 持久化队列：状态在 SQLite（pending/processing/done/failed），进程重启后接着领
 *  - 领取原子：18190 的 claim 是 UPDATE ... WHERE state='pending'，同一事件只有一个 worker 领得到
 *  - 不重复派工：事件 done 后不再处理；任务侧还有 UNIQUE(task_id,attempt) 与 idem 双重保护
 *  - 失败分类：可重试→回 pending；超次数→escalate（留给主人）
 *  - 预算：maxRounds / maxPerEvent / 每轮上限，防无限循环
 *
 * 用法：
 *   node omb-relay.mjs --once            # 跑一轮就退出（测试用）
 *   node omb-relay.mjs --rounds 30       # 最多 30 轮
 *   node omb-relay.mjs --minutes 30      # 最多跑 30 分钟
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const TASK = 'http://127.0.0.1:18190';
const OMB = 'http://127.0.0.1:18999';
const PROJECT = 'p-e6237726';
const PLANNER_BOT = 'omb-planner';
const EXEC_BOT = 'omb-ledger-exec';
const WORKER = 'relay-' + process.pid;
const LOG_DIR = 'G:/Users/Administrator/Documents/deepseek-harness/default-workspace/真贾维斯/relay-logs';

mkdirSync(LOG_DIR, { recursive: true });
const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const logFile = join(LOG_DIR, `relay-${day}.log`);
const log = (level, event, extra = {}) => {
  const line = `${new Date().toISOString()} [${level}] ${event} ${JSON.stringify(extra)}`;
  console.log(line);
  try { appendFileSync(logFile, line + '\n'); } catch {}
};

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const i = argv.indexOf('--' + k);
  if (i < 0) return d;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
};
const MAX_ROUNDS = Number(arg('rounds', 0)) || Infinity;
const MAX_MINUTES = Number(arg('minutes', 0)) || 0;
const ONCE = !!arg('once', false);
const MAX_PER_EVENT = Number(arg('max-attempts', 3));
const IDLE_SLEEP = Number(arg('sleep', 8)) * 1000;

async function api(base, path, opt = {}) {
  const r = await fetch(base + path, {
    method: opt.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opt.headers || {}) },
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

// ── OMB 决策 ────────────────────────────────────────────────
async function askPlanner(event, taskCtx) {
  const prompt = `你是 OMB 总控的规划脑。依据下面的真实执行结果，决定下一步。

【项目目标】把 OpenMausBot 建成本机唯一任务总控：主人只给目标，系统自行建账、派工、执行、记账、判断下一步。

【刚完成的事件】event_id=${event.event_id} kind=${event.kind}
【任务】${taskCtx.title}（task_id=${taskCtx.task_id}，状态=${taskCtx.status}，进度=${taskCtx.progress_pct}%）
【最近 Run】run_id=${taskCtx.last_run || '无'} result=${taskCtx.last_result || '无'} error=${taskCtx.last_error || '无'}
【产物】${taskCtx.artifacts.length ? taskCtx.artifacts.join(', ') : '无'}

只输出一个 JSON 对象，不要解释、不要 markdown 围栏：
{"action":"new_task|done|need_human","title":"下一任务标题","description":"要做什么、验收标准","reason":"为什么"}

判断规则：
- 目标未达成且下一步明确 → new_task
- 目标已达成或没有可推进的下一步 → done
- 需要主人决定（改目标、动生产、不可逆、连续失败）→ need_human`;

  const bot = (await api(OMB, '/api/bots')).json?.bots?.find(b => b.name === PLANNER_BOT);
  if (!bot) throw new Error(`OMB 里没有 ${PLANNER_BOT} 这个 bot`);

  const before = (await api(OMB, `/api/threads/${bot.threadId}/messages`)).json?.messages?.length || 0;
  const sent = await api(OMB, `/api/bots/${bot.id}/messages`, { method: 'POST', body: { text: prompt } });
  if (sent.status >= 400) throw new Error(`派给 OMB 失败 HTTP ${sent.status}: ${sent.text.slice(0, 200)}`);

  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 3000));
    const msgs = (await api(OMB, `/api/threads/${bot.threadId}/messages`)).json?.messages || [];
    if (msgs.length <= before) continue;
    const fresh = msgs.slice(before);
    const text = fresh.filter(m => m.role === 'bot' && (m.kind === 'text' || m.kind === 'digest'))
      .map(m => m.text || '').join('\n');
    const jsonPart = text.match(/\{[\s\S]*\}/);
    if (jsonPart) {
      try {
        const obj = JSON.parse(jsonPart[0]);
        if (obj.action) return { ...obj, raw: text.slice(0, 400) };
      } catch {}
    }
    const last = fresh[fresh.length - 1];
    if (last?.kind === 'digest' && !jsonPart) {
      throw new Error('OMB 回复里没有 JSON：' + (last.text || '').slice(0, 200));
    }
  }
  throw new Error('OMB 决策超时（120 秒无有效 JSON）');
}

// ── 已批准任务的自动派工 ────────────────────────────────────
async function dispatchApproved(ev) {
  const tid = ev.task_id;
  if (!tid) throw new Error('task.approved 事件缺 task_id');

  const td = (await api(TASK, `/api/tasks/${tid}`)).json?.task || {};
  if ((td.pending ?? 0) !== 0) {
    return { skipped: true, reason: '任务仍是 AI 提议（pending=1），不派工' };
  }
  const active = (td.runs || []).filter(r => ['dispatched', 'running', 'queued', 'received', 'bound', 'classified'].includes(r.exec_state));
  if (active.length) {
    return { skipped: true, reason: `已有进行中 Run ${active[0].run_id}，不重复派工` };
  }
  if ((td.runs || []).length && (td.runs[td.runs.length - 1].acceptance === 'VERIFIED')) {
    return { skipped: true, reason: '已验收通过，无需再派' };
  }

  // 1) 在账本里开 Run（同一 task，不新建 Task）
  const run = await api(TASK, `/api/tasks/${tid}/runs`, {
    method: 'POST',
    body: { actor: 'omb:relay', agent_id: EXEC_BOT },
  });
  if (run.status >= 400) {
    if (run.status === 409) return { skipped: true, reason: `开 Run 被拒：${run.text.slice(0, 160)}` };
    throw new Error(`开 Run 失败 HTTP ${run.status}: ${run.text.slice(0, 200)}`);
  }
  const runId = run.json?.run_id || run.json?.run?.run_id;
  log('dispatch', 'run-opened', { task_id: tid, run_id: runId, attempt: run.json?.attempt });
  if (!runId) throw new Error('开 Run 未返回 run_id');

  // 2) 交给执行 Bot（告诉它账本已开好，只干活+回填）
  const bot = (await api(OMB, '/api/bots')).json?.bots?.find(b => b.name === EXEC_BOT);
  if (!bot) throw new Error(`OMB 里没有 ${EXEC_BOT} 这个 bot`);
  const before = (await api(OMB, `/api/threads/${bot.threadId}/messages`)).json?.messages?.length || 0;

  const msg = `【已开好账，直接执行，不要再建任务】
task_id = ${tid}
run_id  = ${runId}
任务标题：${td.title}
任务说明：${(td.description || '').slice(0, 1200)}

要求：
1. 在**当前工作目录**完成上面这件事，产出真实文件。
2. 用文件读取工具读回文件，确认内容。
3. 登记产物：Invoke-RestMethod -Method Post 'http://127.0.0.1:18190/api/tasks/${tid}/artifacts' -ContentType 'application/json' -Body '{"name":"<文件名>","path":"<绝对路径>","kind":"file","run_id":"${runId}","actor":"${EXEC_BOT}"}'
4. 结算 Run：Invoke-RestMethod -Method Patch 'http://127.0.0.1:18190/api/runs/${runId}' -ContentType 'application/json' -Body '{"result":"SUCCEEDED","actor":"${EXEC_BOT}"}'
   若失败则 result 写 FAILED 并带 error_class。
5. 回写进度 100。
6. 报告 task_id / run_id / artifact_id / 文件绝对路径 / sha256。

如果你判断这件事无法完成，就用 result=FAILED + error_class 说明原因，不要假装成功。`;
  const sent = await api(OMB, `/api/bots/${bot.id}/messages`, { method: 'POST', body: { text: msg } });
  if (sent.status >= 400) throw new Error(`派给 ${EXEC_BOT} 失败 HTTP ${sent.status}`);

  // 3) 等 Bot 结算（最多 ~4 分钟）
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 6000));
    const cur = (await api(TASK, `/api/runs/${runId}`)).json?.run;
    if (cur && cur.ended_at) {
      log('dispatch', 'run-settled', { task_id: tid, run_id: runId, result: cur.result, exec_state: cur.exec_state });
      return { ok: true, runId, result: cur.result };
    }
    const msgs = (await api(OMB, `/api/threads/${bot.threadId}/messages`)).json?.messages || [];
    const digest = msgs.slice(before).filter(m => m.kind === 'digest').pop();
    if (digest && /failed|失败|error/i.test(digest.text || '') && i > 3) {
      const cur2 = (await api(TASK, `/api/runs/${runId}`)).json?.run;
      if (cur2 && cur2.ended_at) return { ok: true, runId, result: cur2.result };
    }
  }
  // 超时：把 Run 标失败，交重试
  await api(TASK, `/api/runs/${runId}`, {
    method: 'PATCH',
    body: { result: 'FAILED', error_class: 'EXEC_TIMEOUT', error_msg: 'relay 等待执行超过 4 分钟', actor: 'omb:relay' },
  });
  throw new Error(`执行超时（run=${runId}），已标记 FAILED/EXEC_TIMEOUT`);
}

// ── 单个事件处理 ────────────────────────────────────────────
async function processEvent(ev) {
  const evId = ev.event_id;
  const claim = await api(TASK, `/api/events/${evId}/claim`, { method: 'POST', body: { worker: WORKER } });
  if (!claim.json?.claimed) {
    log('skip', 'event-not-claimable', { event_id: evId, state: claim.json?.state, reason: claim.json?.reason });
    return { skipped: true };
  }
  log('claim', 'claimed', { event_id: evId, attempts: claim.json.attempts, kind: ev.kind });

  // ── 分支 A：已批准任务 → 直接派工执行（不新建 Task）──────────
  if (ev.kind === 'task.approved') {
    try {
      const d = await dispatchApproved(ev);
      const fin = await api(TASK, `/api/events/${evId}/finish`, {
        method: 'POST',
        body: { ok: true, result: d, retry: false },
      });
      log('done', 'approved-dispatched', { event_id: evId, ...d, state: fin.json?.state });
      return { ok: true, ...d };
    } catch (e) {
      const fin = await api(TASK, `/api/events/${evId}/finish`, {
        method: 'POST',
        body: { ok: false, error: String(e.message).slice(0, 500), retry: true, max_attempts: MAX_PER_EVENT },
      });
      log('error', 'dispatch-failed', { event_id: evId, err: e.message.slice(0, 200), state: fin.json?.state, escalate: fin.json?.escalate });
      return { failed: true, escalate: fin.json?.escalate };
    }
  }

  // 读任务上下文
  const td = (await api(TASK, `/api/tasks/${ev.task_id}`)).json?.task || {};
  const runs = td.runs || [];
  const lastRun = runs[runs.length - 1] || {};
  const ctx = {
    task_id: ev.task_id,
    title: td.title || '',
    status: td.status || '',
    progress_pct: td.progress_pct ?? 0,
    last_run: lastRun.run_id || '',
    last_result: lastRun.result || '',
    last_error: lastRun.error_class || '',
    artifacts: (td.artifacts || []).map(a => `${a.artifact_id}:${a.path}(${a.bytes}B)`),
  };

  let decision;
  try {
    decision = await askPlanner(ev, ctx);
  } catch (e) {
    const fin = await api(TASK, `/api/events/${evId}/finish`, {
      method: 'POST',
      body: { ok: false, error: String(e.message).slice(0, 500), retry: true, max_attempts: MAX_PER_EVENT },
    });
    log('error', 'planner-failed', { event_id: evId, err: e.message.slice(0, 200), state: fin.json?.state, escalate: fin.json?.escalate });
    return { failed: true, escalate: fin.json?.escalate };
  }

  log('decide', 'omb-decision', { event_id: evId, action: decision.action, title: decision.title, reason: (decision.reason || '').slice(0, 160) });

  let created = null;
  if (decision.action === 'new_task') {
    const body = {
      title: String(decision.title || '未命名下一步').slice(0, 200),
      description: String(decision.description || '').slice(0, 2000),
      project_id: PROJECT,
      status: '待执行',
      actor: 'omb:relay',
      // 由 relay 建的仍是 AI 提议 → pending=1，等主人 approve.ps1 转正（不绕过审批）
      origin_event: evId,
    };
    const r = await api(TASK, '/api/tasks', { method: 'POST', body });
    if (r.status >= 400 && r.status !== 409) {
      const fin = await api(TASK, `/api/events/${evId}/finish`, {
        method: 'POST', body: { ok: false, error: `建任务失败 ${r.status}: ${r.text.slice(0, 200)}`, retry: true, max_attempts: MAX_PER_EVENT },
      });
      log('error', 'create-task-failed', { event_id: evId, status: r.status, state: fin.json?.state });
      return { failed: true };
    }
    created = r.json?.task?.task_id || r.json?.task_id;
    log('create', 'task-created', { event_id: evId, task_id: created, pending: r.json?.task?.pending, title: body.title });
  }

  const fin = await api(TASK, `/api/events/${evId}/finish`, {
    method: 'POST',
    body: {
      ok: true,
      result: {
        action: decision.action,
        reason: decision.reason || '',
        created_task: created,
        at: new Date().toISOString(),
      },
      retry: false,
    },
  });
  log('done', 'event-finished', { event_id: evId, state: fin.json?.state, created_task: created });
  return { ok: true, created };
}

// ── 主循环 ──────────────────────────────────────────────────
const started = Date.now();
let round = 0;
let processed = 0;
const seen = new Set();

log('start', 'relay-started', { worker: WORKER, maxRounds: MAX_ROUNDS === Infinity ? 'inf' : MAX_ROUNDS, maxMinutes: MAX_MINUTES, once: ONCE });

while (round < MAX_ROUNDS) {
  round++;
  if (MAX_MINUTES && (Date.now() - started) / 60000 >= MAX_MINUTES) {
    log('stop', 'time-budget-reached', { round, minutes: MAX_MINUTES });
    break;
  }
  let list;
  try {
    list = (await api(TASK, '/api/events?state=pending&limit=10')).json;
  } catch (e) {
    log('error', 'poll-failed', { err: e.message });
    await new Promise(r => setTimeout(r, IDLE_SLEEP));
    continue;
  }
  const events = (list?.events || []).filter(e => !seen.has(e.event_id) || e.attempts > 0);
  if (!events.length) {
    log('idle', 'no-pending-events', { round });
    if (ONCE) break;
    await new Promise(r => setTimeout(r, IDLE_SLEEP));
    continue;
  }
  for (const ev of events) {
    const res = await processEvent(ev);
    if (!res.skipped) { processed++; seen.add(ev.event_id); }
    if (ONCE) break;
  }
  if (ONCE) break;
}

log('stop', 'relay-stopped', { round, processed, elapsedMin: ((Date.now() - started) / 60000).toFixed(1) });
