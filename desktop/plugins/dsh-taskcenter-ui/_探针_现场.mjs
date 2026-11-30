// GUI 现场探针 v2：抓插件清单 API + 设置页插件状态 + console 错误
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const BASE = 'http://127.0.0.1:19387';
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9540 + (process.pid % 100);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64u = (b) => b.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');

const yamlTxt = fs.readFileSync('I:\\DSHHome\\.credentials.yaml', 'utf8');
const secret = Buffer.from(yamlTxt.match(/browser-session:[\s\S]*?secret:\s*['"]?([A-Za-z0-9_-]+)/)[1]
  .replaceAll('-', '+').replaceAll('_', '/'), 'base64');
const authority = '127.0.0.1:19387';
const name = 'dsh-auth-' + b64u(crypto.createHash('sha256').update(authority).digest());
const issuedAt = Date.now();
const body = b64u(Buffer.from(JSON.stringify({ version: 1, authority, issuedAt, expiresAt: issuedAt + 6 * 3600e3 })));
const sig = b64u(crypto.createHmac('sha256', secret).update(body).digest());
const cookie = `${name}=v1.${body}.${sig}`;

const chrome = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'probe2-tc-'))}`, 'about:blank'], { stdio: 'ignore' });
const out = { apiHits: [], errors: [], pluginMentions: [] };
try {
  await sleep(1500);
  const page = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let mid = 0; const pend = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || { __err: m.error }); pend.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown')
      out.errors.push(('EXC ' + JSON.stringify(m.params.exceptionDetails)).slice(0, 500));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
      out.errors.push(('CON ' + m.params.args.map((a) => a.value || a.description || '').join(' ')).slice(0, 500));
    if (m.method === 'Network.responseReceived') {
      const u = m.params.response.url;
      if (/api/i.test(u) && !/\.(js|css|png|svg)/.test(u)) out.apiHits.push(m.params.response.status + ' ' + u);
      if (/plugin|bundle/i.test(u)) out.pluginMentions.push(m.params.response.status + ' ' + u);
    }
  };
  const send = (method, params) => new Promise((res) => { const i = ++mid; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (!r || r.__err) return 'EVALERR:' + JSON.stringify(r).slice(0, 200);
    if (r.exceptionDetails) return 'PAGEEXC:' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 300);
    return r.result?.value ?? null;
  };
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await send('Page.navigate', { url: BASE + '/' }); await sleep(2500);
  await ev(`document.cookie = ${JSON.stringify(cookie + '; Path=/')}`);
  await send('Page.navigate', { url: BASE + '/' });
  for (let i = 0; i < 20; i++) { await sleep(1000); if (await ev(`document.readyState==='complete' && !!document.querySelector('#root') && document.querySelector('#root').children.length>0`) === true) break; }
  out.ready = await ev(`document.readyState`);
  out.rootKids = await ev(`document.querySelector('#root')?.children.length ?? -1`);
  out.tcxAny = await ev(`document.querySelectorAll('[class*="tcx"]').length`);
  out.btnProgress = await ev(`[...document.querySelectorAll('button,span,div')].filter(e=>e.childElementCount===0).some(e=>/进度|📈/.test(e.textContent))`);
  out.bodyHead = (await ev(`document.body.innerText.replace(/\\s+/g,' ').slice(0,400)`)) || '';
  // 找设置入口（齿轮/设置 文案）
  out.settingsEntry = await ev(`(() => { const c=[...document.querySelectorAll('button,a,[role="button"],div,span')].filter(e=>e.childElementCount<=1 && /设置|⚙/.test(e.textContent) && e.textContent.length<20); return c.length ? c[c.length-1].outerHTML.slice(0,200) : 'none'; })()`);
  out.apiHitCount = out.apiHits.length;
  out.apiList = out.apiHits.slice(0, 25);
  out.pluginApis = out.pluginMentions.slice(0, 15);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  if (r.data) fs.writeFileSync('G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\plugins\\dsh-taskcenter-ui\\_现场探针截图.png', Buffer.from(r.data, 'base64'));
} finally { try { chrome.kill(); } catch {} }
console.log(JSON.stringify(out, null, 1));
