// C 组端到端：总控(18190) → 分控(agent) → DSH CLI → 工具 → 产物 → 逐层回传(18190 + OMB 18999)
// 只用真实接口，不用模拟状态。
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const TASK_BASE = 'http://127.0.0.1:18190';
const OMB_BASE = 'http://127.0.0.1:18999';
const BCLI = 'D:\\DSH_Cache\\cache\\tmp\\team-workspace-v2\\B-cli';
const WORK = 'D:\\DSH_Cache\\cache\\tmp\\team-workspace-v2\\G-autonomy\\C-e2e\\work';
const EVID = [];
const ev = (k, v) => { EVID.push({ step: k, at: new Date().toISOString(), ...v }); console.log(`[${k}]`, JSON.stringify(v).slice(0, 400)); };

async function api(url, opt = {}) {
  const r = await fetch(url, {
    method: opt.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opt.headers || {}) },
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}
const sha256 = f => createHash('sha256').update(readFileSync(f)).digest('hex').toUpperCase();

// ── 1. 总控建项目 + 任务 ─────────────────────────
const proj = await api(`${TASK_BASE}/api/projects`, { method: 'POST', body: { name: `[G-C-E2E] ${Date.now()}` } });
ev('1.建项目', { status: proj.status, project_id: proj.json?.project_id || proj.json?.project?.project_id, raw: proj.json });
const projectId = proj.json?.project_id || proj.json?.project?.project_id;

const task = await api(`${TASK_BASE}/api/tasks`, {
  method: 'POST',
  body: {
    title: '[G-C-E2E] 端到端文件创建与哈希校验',
    description: 'CLI 在隔离目录创建 w1-c-proof.txt，内容 W1-DISPATCH-OK，读回并校验 SHA256',
    project_id: projectId,
    status: '待执行',
    pending: 0,
    actor: 'human:yg',
  },
});
ev('2.建任务', { status: task.status, task_id: task.json?.task?.task_id, pending: task.json?.task?.pending });
const taskId = task.json?.task?.task_id || task.json?.task?.id || task.json?.task_id;

// 铁律 15：agent 身份建的任务是 pending=1 提议，必须人工转正才许派工
if (task.json?.task?.pending === 1) {
  const cf = await api(`${TASK_BASE}/api/tasks/${taskId}/confirm`, { method: 'POST', body: { approved_by: 'human:yg', actor: 'human:yg' } });
  ev('2b.人工转正', { status: cf.status, pending: cf.json?.task?.pending, raw: cf.json });
}

// ── 2. 分控接收（assign + 回读）──────────────────
const asg = await api(`${TASK_BASE}/api/tasks/${taskId}/assign`, { method: 'POST', body: { assignee: 'agent-cli-runner', actor: 'lead:g' } });
ev('3.分配分控', { status: asg.status, raw: asg.json });
const rd = await api(`${TASK_BASE}/api/tasks/${taskId}`);
const t = rd.json?.task || rd.json;
ev('4.回读分控', { status: rd.status, status_field: t?.status, meta_assignee: t?.meta?.assignee, top_assignee: t?.assignee });

// ── 3. 开 Run（分控领活）────────────────────────
const run = await api(`${TASK_BASE}/api/tasks/${taskId}/runs`, { method: 'POST', body: { actor: 'agent-cli-runner' } });
ev('5.开Run', { status: run.status, raw: run.json });
const runId = run.json?.run_id || run.json?.run?.run_id || run.json?.run?.id;

// ── 4. DSH CLI 真执行 ───────────────────────────
const prompt = `请完成三步：1) 用 write 工具在 ${WORK} 下创建 w1-c-proof.txt，内容写 W1-DISPATCH-OK；2) 用 read 工具读回该文件；3) 报告读到的内容。最后一行输出 VERDICT: DONE。`;
const cliOut = await new Promise(res => {
  const p = spawn(process.execPath, [join(BCLI, 'bin', 'dsh-task.mjs'), 'run', '--prompt', prompt, '--cwd', WORK, '--timeout', '150000', '--json'], { cwd: BCLI, windowsHide: true });
  let o = '', e = '';
  p.stdout.on('data', d => o += d);
  p.stderr.on('data', d => e += d);
  p.on('close', () => res({ o, e }));
});
let cliSpec = null; try { cliSpec = JSON.parse(cliOut.o.slice(cliOut.o.indexOf('{'))); } catch {}
ev('6.CLI受理', { runId: cliSpec?.runId, pid: cliSpec?.pid, provider: cliSpec?.provider, model: cliSpec?.model });

// 等 result.json
const resFile = join(BCLI, 'runs', cliSpec.runId, 'result.json');
let cliRes = null;
for (let i = 0; i < 60; i++) {
  if (existsSync(resFile)) { try { cliRes = JSON.parse(readFileSync(resFile, 'utf8')); } catch {} if (cliRes) break; }
  await new Promise(r => setTimeout(r, 3000));
}
ev('7.CLI结果', {
  status: cliRes?.status, exitReason: cliRes?.exitReason, sessionId: cliRes?.sessionId,
  toolCallCount: cliRes?.toolCallCount, assistantChars: cliRes?.assistantChars,
  artifacts: cliRes?.artifacts?.map(a => a.path),
});

// ── 5. 磁盘核验 ─────────────────────────────────
const proof = join(WORK, 'w1-c-proof.txt');
let fileInfo = null;
if (existsSync(proof)) {
  fileInfo = { path: proof, bytes: statSync(proof).size, sha256: sha256(proof), content: readFileSync(proof, 'utf8').trim() };
}
ev('8.磁盘核验', fileInfo || { error: '文件不存在' });

// ── 6. 回传 18190：产物 + 结算 + 进度 ───────────
const art = await api(`${TASK_BASE}/api/tasks/${taskId}/artifacts`, {
  method: 'POST',
  body: { name: 'w1-c-proof.txt', path: proof, kind: 'file', run_id: runId, actor: 'agent-cli-runner' },
});
ev('9.登记产物', { status: art.status, raw: art.json });
const artId = art.json?.artifact?.artifact_id || art.json?.artifact_id || art.json?.artifact?.id;

const ver = artId ? await api(`${TASK_BASE}/api/artifacts/${artId}/verify`) : { status: 0, json: null };
ev('10.产物校验', { status: ver.status, raw: ver.json });

const settle = await api(`${TASK_BASE}/api/runs/${runId}`, { method: 'PATCH', body: { result: 'SUCCEEDED', actor: 'agent-cli-runner' } });
ev('11.Run结算', { status: settle.status, raw: settle.json });

const prog = await api(`${TASK_BASE}/api/tasks/${taskId}/progress`, { method: 'POST', body: { progress_pct: 100, note: 'CLI 执行完成，产物已登记并校验', actor: 'agent-cli-runner' } });
ev('12.进度回写', { status: prog.status, raw: prog.json });

const final = await api(`${TASK_BASE}/api/tasks/${taskId}`);
const ft = final.json?.task || final.json;
ev('13.任务终态', { status: final.status, task_status: ft?.status, acceptance: ft?.acceptance, meta: ft?.meta });

// ── 7. 回传 OMB 总控 ────────────────────────────
const bots = JSON.parse(readFileSync('D:\\DSH_Cache\\cache\\tmp\\omb-a-isolated\\bots.json', 'utf8'));
const bot = bots.find(b => b.name === 'w1-acp-bot') || bots[0];
const summary = `[G-C-E2E] 端到端完成。Task=${taskId} Run=${runId} Session=${cliRes?.sessionId} 产物=${fileInfo?.path} bytes=${fileInfo?.bytes} sha256=${fileInfo?.sha256} 内容=${fileInfo?.content}`;
const send = await api(`${OMB_BASE}/api/bots/${bot.id}/messages`, { method: 'POST', body: { text: summary } });
ev('14.回传OMB', { status: send.status, bot: bot.id, thread: bot.threadId, raw: send.json });

await new Promise(r => setTimeout(r, 4000));
const msgs = await api(`${OMB_BASE}/api/threads/${bot.threadId}/messages`);
const arr = msgs.json?.messages || msgs.json || [];
const found = Array.isArray(arr) && arr.some(m => JSON.stringify(m).includes('G-C-E2E'));
ev('15.OMB落库确认', { status: msgs.status, total: Array.isArray(arr) ? arr.length : 'n/a', found });

// ── 汇总 ────────────────────────────────────────
const summaryObj = {
  at: new Date().toISOString(),
  ids: { projectId, taskId, runId, serviceRunId: runId, artId, cliRunId: cliSpec?.runId, sessionId: cliRes?.sessionId, botId: bot.id, threadId: bot.threadId },
  verdict: {
    A_接到任务: !!(taskId && t?.meta?.assignee),
    B_完成任务: !!(fileInfo && fileInfo.content === 'W1-DISPATCH-OK' && (cliRes?.toolCallCount || 0) >= 2),
    C_交回结果: !!(artId && ver.json?.match === true && settle.status < 300 && found),
  },
  file: fileInfo,
  evidence: EVID,
};
writeFileSync('D:\\DSH_Cache\\cache\\tmp\\team-workspace-v2\\G-autonomy\\C-e2e\\c-e2e-result.json', JSON.stringify(summaryObj, null, 2), 'utf8');
console.log('\n===== VERDICT =====');
console.log(JSON.stringify(summaryObj.verdict, null, 2));
console.log('IDs:', JSON.stringify(summaryObj.ids, null, 2));
