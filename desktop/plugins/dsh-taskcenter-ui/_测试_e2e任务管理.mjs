// 任务管理标签页 · GUI 端到端验收（Edge headless + CDP）
//
//   node _测试_e2e任务管理.mjs
//
// 覆盖修订版任务书第九节 10 条验收中的 GUI 项：
//   A1 标签页加载  A2 读现有数据(同源代理)  A3 七阶段渲染  A4 当前阶段/下一步
//   A5 结算后刷新  A6 支线不污染整体完成度  A7 高风险推进走人工确认
//   A8 服务异常显示断连提示不显示假状态
// A9(graph.db/XMind 未破坏) 由辅助脚本 cleanup 后的 counts 佐证。
// 退出码 0 = 全部通过。输出 JSON。
import { spawn, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const BASE = 'http://127.0.0.1:19387';
const UP = 'http://127.0.0.1:9134';
const AUTH_YAML = 'I:\\DSHHome\\.credentials.yaml';
const HELPER = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\任务图谱\\_验收_GUI_辅助.py';
const CWD_HELPER = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\任务图谱';
const START_CMD = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\任务图谱\\启动图服务.cmd';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9400 + (process.pid % 180);
const SHOT_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const out = { ok: true, steps: [], checks: [] };
const check = (name, pass, detail) => {
  out.checks.push({ name, pass: !!pass, detail: detail === undefined ? '' : String(detail).slice(0, 300) });
  if (!pass) out.ok = false;
};

const b64u = (buf) => buf.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');

function mintCookie() {
  const yaml = fs.readFileSync(AUTH_YAML, 'utf8');
  const m = yaml.match(/browser-session:[\s\S]*?secret:\s*['"]?([A-Za-z0-9_-]+)/);
  if (!m) throw new Error('credentials.yaml 里没找到 browser-session secret');
  const secret = Buffer.from(m[1].replaceAll('-', '+').replaceAll('_', '/'), 'base64');
  const authority = '127.0.0.1:19387';
  const name = 'dsh-auth-' + b64u(crypto.createHash('sha256').update(authority).digest());
  const issuedAt = Date.now();
  const expiresAt = issuedAt + 6 * 3600 * 1000;
  const body = b64u(Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt }), 'utf8'));
  const sig = b64u(crypto.createHmac('sha256', secret).update(body).digest());
  return { name, value: `v1.${body}.${sig}` };
}

function getJson(url, payload) {
  return new Promise((resolve) => {
    const data = payload === undefined ? null : Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(new URL(url), {
      method: data ? 'POST' : 'GET',
      headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {},
      timeout: 5000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
        resolve({ status: res.statusCode, body });
      });
    });
    req.on('error', (e) => resolve({ status: 0, body: null, error: e.message }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: null, error: 'timeout' }); });
    if (data) req.write(data);
    req.end();
  });
}

function runHelper(mode) {
  const r = execSync(`python "${HELPER}" ${mode}`, { cwd: CWD_HELPER, encoding: 'utf8', timeout: 60000 });
  const lines = r.trim().split(/\r?\n/);
  return JSON.parse(lines[lines.length - 1]);
}

const EDGE_ARGS = ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-tc-'))}`, 'about:blank'];
const chrome = spawn(EDGE, EDGE_ARGS, { stdio: 'ignore' });

let ws, id = 0; const waiters = new Map(); const dialogs = [];
const send = (method, params) => new Promise((res) => {
  const i = ++id; waiters.set(i, res);
  ws.send(JSON.stringify({ id: i, method, params: params || {} }));
});
const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return { __err: JSON.stringify(r.result.exceptionDetails).slice(0, 400) };
  return r.result?.result?.value ?? null;
};
const waitFor = async (expr, ms = 15000, label = '') => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await evalJs(expr);
    if (v && v !== null && v.__err === undefined) return v;
    await sleep(300);
  }
  throw new Error('waitFor 超时: ' + (label || expr));
};
const nav = async (url) => { await send('Page.navigate', { url }); await sleep(1200); };

const CLICK_ENTRY = `(() => {
  const b = [...document.querySelectorAll('button.tcx-dockbtn')].find((e) => /进度/.test(e.textContent));
  if (!b) return false;
  b.click();
  return true;
})()`;
const ENTRY_PRESENT = `[...document.querySelectorAll('button.tcx-dockbtn')].some((e) => /进度/.test(e.textContent))`;
const PANEL = `document.querySelector('[data-dsh-plugin="taskcenter"]')`;
const panelText = async () => await evalJs(`${PANEL} ? ${PANEL}.innerText : ''`);
const clickBtn = async (re) => await evalJs(`(() => {
  const root = ${PANEL}; if (!root) return 'no-panel';
  const b = [...root.querySelectorAll('button')].find((x) => ${re}.test(x.textContent));
  if (!b) return [...root.querySelectorAll('button')].map((x) => x.textContent.trim()).join('|');
  b.click(); return 'clicked:' + b.textContent.trim();
})()`);

const shot = async (file) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.data) fs.writeFileSync(path.join(SHOT_DIR, file), Buffer.from(r.data, 'base64'));
};
const refreshPanel = async () => {
  const r = await clickBtn('/^刷新$/');
  if (typeof r === 'string' && r.startsWith('clicked:')) return true;
  await evalJs(CLICK_ENTRY); // 兜底：重进面板
  return false;
};
const getPct = async () => {
  const t = await panelText();
  const m = String(t).match(/整体[^%\n]*?(\d+(?:\.\d+)?)\s*%/);
  return m ? Number(m[1]) : null;
};

try {
  // ── 0. 前置健康 ──
  const up = await getJson(UP + '/api/health');
  check('P0 9134 服务健康', up.status === 200, JSON.stringify(up.body).slice(0, 120));
  const base0 = runHelper('counts');
  check('P0 清洁基线(0 项目)', base0.projects === 0, JSON.stringify(base0));

  // ── 1. 起浏览器 + 铸 cookie 登场 ──
  await sleep(800);
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const page = list.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiters.has(msg.id)) { waiters.get(msg.id)(msg.result || msg); waiters.delete(msg.id); }
    if (msg.method === 'Page.javascriptDialogOpening') {
      dialogs.push(msg.params.type);
      send('Page.handleJavaScriptDialog', { accept: true });
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await nav(BASE);
  const ck = mintCookie();
  await evalJs(`document.cookie = ${JSON.stringify(ck.name + '=' + ck.value)} + '; Path=/'; 'ok'`);
  await nav(BASE + '/');
  await waitFor(`document.readyState === 'complete' && document.body && document.body.innerText.length > 50`, 25000, '应用启动');

  // ── A1 输入框右侧「📈 进度」按钮（照 dsh-purge 形态） ──
  let hasEntry = false;
  for (let i = 0; i < 20 && !hasEntry; i++) {
    hasEntry = await evalJs(ENTRY_PRESENT);
    if (!hasEntry) await sleep(500);
  }
  check('A1 输入框右侧出现「📈 进度」按钮', hasEntry);

  // ── A1/A2 点击开浮窗 + 空态 + 同源代理 ──
  await evalJs(CLICK_ENTRY);
  await waitFor(`${PANEL} !== null`, 10000, '浮窗挂载');
  const emptyText = await panelText();
  check('A1 浮窗渲染（空态引导，不造演示数据）', /这个对话还没有挂项目/.test(emptyText) && /不造演示数据/.test(emptyText), emptyText.slice(0, 120));
  const proxy = await evalJs(`fetch('/api/taskcenter/projects').then(async (r) => {
    const j = await r.json().catch(() => null); return r.status + '|' + JSON.stringify(j);
  })`);
  check('A2 同源代理拉取项目列表 200', /^200\|/.test(proxy) && /"projects"/.test(proxy), proxy);

  // ── 造数据 → A3/A4 渲染 ──
  const s1 = runHelper('setup');
  check('数据: 建项目(session-e2e-gui)+挂任务+结算50%', s1.ok && s1.projects === 1, JSON.stringify(s1));
  await refreshPanel();
  await waitFor(`${PANEL} && ${PANEL}.innerText.includes('__GUI验收项目__')`, 10000, '项目名出现');
  const nNodes = await evalJs(`${PANEL}.querySelectorAll('svg.tcx-map .tcx-node').length`);
  const nMaps = await evalJs(`${PANEL}.querySelectorAll('svg.tcx-map').length`);
  const badge = await evalJs(`(() => {
    const b = ${PANEL}.querySelector('.tcx-nbadge'); if (!b) return null;
    const nodes = [...${PANEL}.querySelectorAll('svg.tcx-map .tcx-node')];
    return { text: b.textContent, index: nodes.findIndex((n) => n.contains(b)) };
  })()`);
  const view1 = await panelText();
  check('A3 七阶段 SVG 路线图渲染 7 节点', nMaps >= 1 && nNodes === 7, `maps=${nMaps} nodes=${nNodes}`);
  check('A4 当前阶段高亮(▶ 当前阶段在第 1 阶段)', badge && badge.index === 0, JSON.stringify(badge));
  check('A4 最终目标 + 下一步说明可见', /最终目标：GUI 验收/.test(view1) && /当前最重要的下一步/.test(view1), view1.slice(0, 200));
  const pct0 = await getPct();
  check('A3 整体完成度可读(>0)', pct0 !== null && pct0 > 0, `pct=${pct0}`);
  const badgeTxt = await evalJs(`${PANEL} ? (${PANEL}.innerText.includes('其他对话') ? '其他对话' : (${PANEL}.innerText.includes('本对话') ? '本对话' : '无徽章')) : '无浮窗'`);
  check('A4b 会话分组徽章显示（headless 会话≠测试项目→应为「其他对话」）', badgeTxt === '其他对话', badgeTxt);
  await shot('验收截图-1-主视图.png');

  // ── A6 支线不污染 ──
  const s2 = runHelper('sideline');
  check('数据: 支线任务 80% 落库', s2.ok, JSON.stringify(s2));
  await refreshPanel();
  await sleep(800);
  const pct1 = await getPct();
  check('A6 支线 80% 不改整体完成度', pct0 !== null && pct1 === pct0, `before=${pct0} after=${pct1}`);

  // ── A7 高风险推进走人工确认 ──
  const s3 = runHelper('settle_full');
  check('数据: 主线全 verified → 产生待确认', s3.ok && s3.needs_confirm >= 1 && s3.changeset, JSON.stringify(s3));
  await refreshPanel();
  await waitFor(`${PANEL} && /高风险·需人工确认|待确认/.test(${PANEL}.innerText)`, 10000, '待确认卡');
  await shot('验收截图-2-待确认.png');
  const clickAgree = await clickBtn('/同意|接受/');
  check('A7 面板里有确认按钮且可点', typeof clickAgree === 'string' && clickAgree.startsWith('clicked:'), clickAgree);
  await sleep(1500);
  check('A7 浏览器确认弹窗已自动接受（人工闸门在 UI 走通）', dialogs.includes('confirm'), `dialogs=${dialogs.join(',')}`);
  await nav(BASE + '/');
  await waitFor(`document.readyState === 'complete'`, 15000, 'reload');
  await waitFor(ENTRY_PRESENT, 20000, '输入框右侧按钮');
  await evalJs(CLICK_ENTRY);
  await waitFor(`${PANEL} !== null`, 10000, '面板重挂载');
  const badge2 = await evalJs(`(() => {
    const b = ${PANEL} && ${PANEL}.querySelector('.tcx-nbadge'); if (!b) return null;
    const nodes = [...${PANEL}.querySelectorAll('svg.tcx-map .tcx-node')];
    return { text: b.textContent, index: nodes.findIndex((n) => n.contains(b)) };
  })()`);
  check('A7 确认后推进到第 2 阶段（▶ 高亮移动）', badge2 && badge2.index === 1, JSON.stringify(badge2));
  const apiP = await getJson(`${UP}/api/projects`);
  const pid = apiP.body?.projects?.[0]?.id;
  const apiD = pid ? await getJson(`${UP}/api/projects/${pid}`) : null;
  check('A7 API 侧 current_stage=1（双证）', apiD?.body?.project ? apiD.body.project.current_stage === 1 : false,
    JSON.stringify(apiD?.body?.project?.current_stage));
  await shot('验收截图-3-推进后.png');

  // ── A8 拔 9134：断连提示，不显示假状态 ──
  execSync(`powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 9134 -State Listen | Select-Object -First 1 -ExpandProperty OwningProcess | ForEach-Object { Stop-Process -Id $_ -Force }"`, { timeout: 20000 });
  await sleep(500);
  const dead = await getJson(UP + '/api/health');
  check('数据: 9134 已停止', dead.status === 0, `status=${dead.status}`);
  await refreshPanel();
  await sleep(1500);
  const errText = await panelText();
  const staleOk = /失败|不可达|重试|最后成功拉取|无法/.test(errText);
  const notFake = !errText.includes('__GUI验收项目__') || /失败|不可达|最后成功拉取/.test(errText);
  check('A8 断连后显示错误/陈旧提示', staleOk, errText.slice(0, 200));
  check('A8 不把断连伪装成最新数据', notFake, errText.slice(0, 200));
  await shot('验收截图-4-断连提示.png');

  // ── 恢复 9134 ──
  const rest = spawn('cmd.exe', ['/c', `"${START_CMD}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true, cwd: path.dirname(START_CMD) });
  rest.unref();
  let back = false;
  for (let i = 0; i < 40; i++) { await sleep(500); const h = await getJson(UP + '/api/health'); if (h.status === 200) { back = true; break; } }
  check('恢复: 9134 重新拉起', back);
  if (back) {
    await refreshPanel();
    await waitFor(`${PANEL} && ${PANEL}.innerText.includes('__GUI验收项目__')`, 12000, '数据恢复显示');
    check('恢复: 面板重新显示项目', true);
  }

  // ── A9 清理 + 库复原 ──
  const c1 = runHelper('cleanup');
  check('A9 清理后库复原(0 项目, 节点数=基线)', c1.ok && c1.projects === 0 && c1.nodes === base0.nodes,
    `cleanup=${JSON.stringify(c1)} base=${JSON.stringify(base0)}`);
} catch (e) {
  out.ok = false;
  out.fatal = String(e && e.message || e).slice(0, 500);
  try { await shot('验收截图-9-异常现场.png'); } catch { /* 忽略 */ }
} finally {
  try { chrome.kill(); } catch { /* 忽略 */ }
  console.log(JSON.stringify(out, null, 1));
  process.exit(out.ok ? 0 : 1);
}
