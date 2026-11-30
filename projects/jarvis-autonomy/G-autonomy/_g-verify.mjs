// G 组独立核验脚本 —— 不依赖 DSH 子进程层，直接由 node.exe 执行
// 产出：_verify-result.json + _verify-result.md
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { connect } from 'node:net';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const out = { at: new Date().toISOString(), node: process.version, sections: {} };

// ── 1. T16 校准器自测 ─────────────────────────────
async function t16() {
  const r = { tests: [] };
  const T = (name, fn) => {
    try { r.tests.push({ name, ok: fn() === true }); }
    catch (e) { r.tests.push({ name, ok: false, err: e.message }); }
  };
  try {
    const mod = await import('./T16-calibration/calibrate.mjs');
    const { calibrate, classifyFailure, detectDrift, actionFingerprint } = mod;
    const b = JSON.parse(readFileSync(join(HERE, 'T16-calibration', 'goal-baseline.json'), 'utf8'));

    T('基线可解析（locked/adjustable/calibration_rules）',
      () => !!(b.locked && b.adjustable && b.calibration_rules?.length === 8));

    T('CR1 有产物→READY', () => calibrate('task.completed', { artifact_path: 'x', artifact_verified: true }, b).settlement === 'READY');
    T('CR1 无产物→REJECT', () => calibrate('task.completed', {}, b).settlement === 'REJECT');

    T('CR2 超时→retryable', () => classifyFailure({ error: 'prompt timeout after 30000ms' }).kind === 'retryable');
    T('CR2 权限→needs_human', () => classifyFailure({ error: 'HTTP 403 forbidden' }).needs_human === true);
    T('CR2 同方案3次→change_plan', () => classifyFailure({ samePlanAttempts: 3 }).kind === 'change_plan');
    T('CR2 累计5次→needs_human', () => classifyFailure({ attempts: 5 }).needs_human === true);
    T('CR2 文件不存在→needs_fix', () => classifyFailure({ error: 'ENOENT: no such file' }).kind === 'needs_fix');
    T('CR2 连接被拒→external', () => classifyFailure({ error: 'ECONNREFUSED 127.0.0.1:8080' }).kind === 'external');

    T('CR4 change_plan 触发版本递增 V1→V2', () => {
      const x = calibrate('run.failed', { task_id: 'n-1', samePlanAttempts: 3 }, b);
      return !!(x.plan_change && x.plan_change.from === 'V1' && x.plan_change.to === 'V2');
    });
    T('CR5 哈希一致→ACCEPT', () => calibrate('artifact.verified', { match: true }, b).settlement === 'ACCEPT');
    T('CR5 哈希不一致→VOID', () => calibrate('artifact.verified', { match: false }, b).settlement === 'VOID');
    T('CR6 触及locked→major', () => calibrate('human.decision', { touches_locked: true }, b).version_bump === 'major');
    T('CR6 未触及→minor', () => calibrate('human.decision', {}, b).version_bump === 'minor');

    T('CR8 无偏离', () => detectDrift(b, { revisions_since_progress: 0 }).drifting === false);
    T('CR8 计划空转3次→偏离', () => detectDrift(b, { revisions_since_progress: 3 }).drifting === true);
    T('CR8 违反约束→偏离', () => detectDrift(b, { violated_constraints: ['新建第二套账本'] }).drifting === true);
    T('CR8 无关任务→偏离', () => detectDrift(b, { recent_tasks: [{ title: '整理桌面图标' }] }).drifting === true);

    T('未知事件被拒', () => calibrate('bogus.event', {}, b).ok === false);
    T('记录型事件不判定', () => (calibrate('task.created', {}, b).actions[0] || '').includes('记录型'));
    T('指纹稳定', () => actionFingerprint('n-1', 'V1', 'retry') === actionFingerprint('n-1', 'V1', 'retry'));
    T('指纹随方案变', () => actionFingerprint('n-1', 'V1', 'retry') !== actionFingerprint('n-1', 'V2', 'retry'));
    T('CR7 规划建议与约束冲突被拒', () => {
      const x = calibrate('planner.response', { suggestions: ['取消现有任务，新建第二套账本'] }, b);
      return Array.isArray(x.accepted) && x.accepted.length === 0;
    });
  } catch (e) {
    r.loadError = e.message;
    r.stack = e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : null;
  }
  r.pass = r.tests.filter(t => t.ok).length;
  r.total = r.tests.length;
  return r;
}

// ── 2. 端口探活 ───────────────────────────────────
function probe(port, ms = 900) {
  return new Promise(res => {
    const s = connect({ host: '127.0.0.1', port });
    const done = v => { try { s.destroy(); } catch {} res(v); };
    s.setTimeout(ms);
    s.once('connect', () => done(true));
    s.once('timeout', () => done(false));
    s.once('error', () => done(false));
  });
}

// ── 3. HTTP 健康 ──────────────────────────────────
async function getJson(url, ms = 4000) {
  try {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), ms);
    const r = await fetch(url, { signal: c.signal });
    clearTimeout(t);
    const txt = await r.text();
    let body;
    try { body = JSON.parse(txt); } catch { body = txt.slice(0, 120); }
    return { status: r.status, body };
  } catch (e) { return { error: e.message }; }
}

// ── 4. 依赖缺失核查 ───────────────────────────────
function depCheck() {
  const paths = [
    'J:\\dsh-022rc3\\node_modules\\koffi\\package.json',
    'J:\\dsh-022rc3\\node_modules\\undici\\package.json',
    'J:\\dsh-022rc3\\packages\\web\\web-fetch-http\\node_modules\\undici\\index.js',
    'J:\\dsh-022rc3\\packages\\subprocess\\win32-process\\node_modules\\koffi\\package.json',
  ];
  return paths.map(p => ({ path: p, exists: existsSync(p) }));
}

// ── 主流程 ────────────────────────────────────────
out.sections.t16 = await t16();

out.sections.ports = {};
for (const p of [18180, 18181, 18190, 18999, 18099, 18799, 9134, 35668]) {
  out.sections.ports[p] = await probe(p);
}

out.sections.health = {
  task18190: await getJson('http://127.0.0.1:18190/api/health'),
  caps18190: await getJson('http://127.0.0.1:18190/api/capabilities'),
  board18181: await getJson('http://127.0.0.1:18181/'),
  omb18999: await getJson('http://127.0.0.1:18999/api/health'),
};

out.sections.deps = depCheck();

writeFileSync(join(HERE, '_verify-result.json'), JSON.stringify(out, null, 2), 'utf8');

const L = [];
L.push('# G 组独立核验结果');
L.push('');
L.push(`- 时间：${out.at}`);
L.push(`- node：${out.node}`);
L.push('');
L.push('## 1. T16 校准器自测');
L.push('');
if (out.sections.t16.loadError) {
  L.push(`❌ 模块加载失败：${out.sections.t16.loadError}`);
  if (out.sections.t16.stack) L.push('');
  if (out.sections.t16.stack) L.push('```\n' + out.sections.t16.stack + '\n```');
} else {
  L.push(`**${out.sections.t16.pass}/${out.sections.t16.total} 通过**`);
  L.push('');
  for (const t of out.sections.t16.tests) L.push(`- ${t.ok ? 'PASS' : 'FAIL'} ${t.name}${t.err ? ' — ' + t.err : ''}`);
}
L.push('');
L.push('## 2. 端口探活');
L.push('');
L.push('| 端口 | 监听 |');
L.push('|:--|:--|');
for (const [p, v] of Object.entries(out.sections.ports)) L.push(`| ${p} | ${v ? '✅' : '❌'} |`);
L.push('');
L.push('## 3. 健康接口');
L.push('');
for (const [k, v] of Object.entries(out.sections.health)) {
  L.push(`- **${k}**：${v.error ? 'ERR ' + v.error : 'HTTP ' + v.status + ' → ' + JSON.stringify(v.body).slice(0, 220)}`);
}
L.push('');
L.push('## 4. 依赖缺失核查');
L.push('');
for (const d of out.sections.deps) L.push(`- ${d.exists ? '✅ 存在' : '❌ 缺失'} \`${d.path}\``);
L.push('');
writeFileSync(join(HERE, '_verify-result.md'), L.join('\n'), 'utf8');

process.exit(0);
