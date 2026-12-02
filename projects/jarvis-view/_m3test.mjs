// _m3test.mjs — 19200 里层页（M3）验收：匿名抓取 / 门锁 / 脱敏 / 404 / 体量 / 对账
// 用法: node _m3test.mjs [port]     默认 19200
// 只读：只发 GET，不写任何账本，不改任何文件（除把结果写到 命令行班2\m3\）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.argv[2] || 19200);
const BASE = 'http://127.0.0.1:' + PORT;
const EV = path.join(__dirname, '..', '..', '命令行班2', 'm3');
fs.mkdirSync(EV, { recursive: true });

const T = [];
const say = (s = '') => { T.push(String(s)); console.log(String(s)); };
const J = { port: PORT, at: new Date().toISOString(), checks: {}, pass: false };
const mark = (k, ok, detail) => { J.checks[k] = { ok, detail }; };

function readText(p) { try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; } }

async function get(u, headers) {
  const t0 = Date.now();
  const r = await fetch(u, { headers: headers || {}, redirect: 'manual' });
  const buf = Buffer.from(await r.arrayBuffer());
  return {
    status: r.status, ct: r.headers.get('content-type'), ms: Date.now() - t0,
    bytes: buf.length, text: buf.toString('utf8'),
    hdr: {
      gen: r.headers.get('x-gen-ms'), red: r.headers.get('x-redactions'),
      robots: r.headers.get('x-robots-tag'), cc: r.headers.get('cache-control'),
    },
  };
}

const KEY = readText(path.join(__dirname, 'ai-feed-key.txt'));
const mask = (s) => s ? (s.slice(0, 6) + '***') : '(空)';

async function main() {
  say('================ 19200 里层页（M3）验收 · 端口 ' + PORT + ' · ' + new Date().toISOString() + ' ================');
  say('');
  if (!KEY) { say('FATAL: ai-feed-key.txt 读不到'); mark('key', false, 'no key file'); return; }
  say('里层路径：/ai/' + mask(KEY) + '（共 ' + KEY.length + ' 位）');
  say('');

  // ---- ⑦ 先记一次 ping（uptime 基线）----
  const p0 = await get(BASE + '/api/ping');
  say('[7] 基线 /api/ping → ' + p0.status + ' ' + p0.text.trim());
  say('');

  // ---- ① 匿名抓取 ----
  say('[1] 匿名（无 cookie、无自定义头）GET /ai/<key>');
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const r = await get(BASE + '/ai/' + KEY);
    runs.push(r);
    say('  第 ' + (i + 1) + ' 次 → status=' + r.status + ' · content-type=' + r.ct + ' · bytes=' + r.bytes
      + ' · ms=' + r.ms + ' · X-Gen-Ms=' + r.hdr.gen + ' · X-Redactions=' + r.hdr.red);
  }
  const md = runs[runs.length - 1].text;
  const mdBytes = Buffer.byteLength(md, 'utf8');
  const mdOk = runs.every((r) => r.status === 200) && /text\/markdown/.test(runs[0].ct || '');
  mark('1_anon_md', mdOk, { status: runs.map((r) => r.status), ct: runs[0].ct, bytes: runs.map((r) => r.bytes), ms: runs.map((r) => r.ms) });
  say('  首行：' + md.split('\n')[0]);
  say('  正文行数：' + md.split('\n').length + ' · utf8 字节：' + mdBytes);
  say('');

  say('[1b] 同内容 .json');
  const rj = await get(BASE + '/ai/' + KEY + '.json');
  let jsonObj = null, jsonText = rj.text, jsonParseOk = false;
  try { jsonObj = JSON.parse(rj.text); jsonParseOk = true; } catch (e) { say('  JSON.parse 失败：' + e.message); }
  say('  status=' + rj.status + ' · content-type=' + rj.ct + ' · bytes=' + rj.bytes + ' · ms=' + rj.ms + ' · JSON.parse=' + jsonParseOk);
  mark('1b_json', rj.status === 200 && jsonParseOk, { status: rj.status, ct: rj.ct, bytes: rj.bytes, ms: rj.ms, parse: jsonParseOk });
  if (jsonObj) {
    say('  ok=' + jsonObj.ok + ' · generatedAt=' + jsonObj.generatedAt + ' · redactions=' + jsonObj.redactions);
    say('  totals=' + JSON.stringify(jsonObj.totals));
  }
  say('');

  // ---- ② 门锁 ----
  say('[2] 门锁');
  const st = await get(BASE + '/api/state');
  say('  GET /api/state 无令牌 → ' + st.status + ' ' + st.text.slice(0, 120));
  const ta = await get(BASE + '/api/tasks-all');
  say('  GET /api/tasks-all 无令牌 → ' + ta.status);
  const tk = await get(BASE + '/api/task?id=n-1ab5af23fc');
  say('  GET /api/task?id=… 无令牌 → ' + tk.status);
  const ho = await get(BASE + '/handoff');
  say('  GET /handoff 无令牌 → ' + ho.status);
  const ai2 = await get(BASE + '/api/ai-link');
  say('  GET /api/ai-link 无令牌 → ' + ai2.status + '（必须是 401）');
  const pg = await get(BASE + '/api/ping');
  say('  GET /api/ping 无令牌 → ' + pg.status + ' ' + pg.text.trim());
  const lockOk = st.status === 401 && ta.status === 401 && tk.status === 401 && ho.status === 401
    && ai2.status === 401 && pg.status === 200;
  mark('2_lock', lockOk, { state: st.status, tasksAll: ta.status, task: tk.status, handoff: ho.status, aiLink: ai2.status, ping: pg.status });
  say('');

  // ---- ④ 错路径 404 ----
  say('[4] 错路径');
  const bad = await get(BASE + '/ai/' + 'f'.repeat(32));
  say('  /ai/<32位错串> → ' + bad.status + ' · body=' + JSON.stringify(bad.text.slice(0, 60)) + ' · bytes=' + bad.bytes);
  const bad2 = await get(BASE + '/ai/');
  say('  /ai/ → ' + bad2.status);
  const bad3 = await get(BASE + '/ai');
  say('  /ai → ' + bad3.status);
  const bad4 = await get(BASE + '/ai/' + KEY.slice(0, 8));
  say('  /ai/<前8位> → ' + bad4.status);
  const nfOk = bad.status === 404 && bad2.status === 404 && bad3.status === 404 && bad4.status === 404 && /not found/.test(bad.text);
  mark('4_404', nfOk, { wrong: bad.status, slash: bad2.status, bare: bad3.status, prefix: bad4.status });
  say('');

  // ---- ③ 脱敏自检 ----
  say('[3] 脱敏自检（本机真密钥/令牌，正文 + JSON 双扫）');
  const secrets = [];
  const add = (label, val) => { if (val && String(val).length >= 12) secrets.push({ label, val: String(val).trim() }); };
  add('19200 访问令牌 access-token.txt', readText(path.join(__dirname, 'access-token.txt')));
  add('里层页随机串 ai-feed-key.txt', KEY);
  try {
    const cfg = JSON.parse(readText(path.join(__dirname, '..', '..', '项目导航', '配置.json')) || '{}');
    add('项目导航 sync_token', cfg.sync_token || '');
  } catch (e) { say('  （项目导航/配置.json 读不到：' + e.message + '）'); }
  try {
    const env = readText('F:\\Users\\Administrator\\.dsh\\.env');
    for (const line of env.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET)[A-Za-z0-9_]*)\s*=\s*(.+)$/);
      if (m && m[2].trim().replace(/^["']|["']$/g, '').length >= 20) {
        add('本机 .env ' + m[1], m[2].trim().replace(/^["']|["']$/g, ''));
        break;
      }
    }
  } catch (e) { say('  （.dsh\\.env 读不到：' + e.message + '）'); }

  let hits = 0;
  for (const s of secrets) {
    const v = s.val;
    const mid = v.length >= 24 ? v.slice(Math.floor((v.length - 12) / 2), Math.floor((v.length - 12) / 2) + 12) : v;
    const n1 = md.split(v).length - 1;
    const n2 = (mid !== v) ? md.split(mid).length - 1 : 0;
    const n3 = jsonText.split(v).length - 1;
    hits += n1 + n2 + n3;
    say('  - ' + s.label + '（len=' + v.length + '）正文命中 ' + n1 + ' · 12字片段命中 ' + n2 + ' · JSON 命中 ' + n3);
  }
  say('  命中合计：' + hits + '（要求 0）');
  say('  正文里出现 [已过滤] 次数：' + (md.split('[已过滤]').length - 1) + ' · X-Redactions 头：' + runs[runs.length - 1].hdr.red);
  mark('3_redaction', hits === 0 && secrets.length >= 4, { secrets: secrets.length, hits });
  say('');

  // ---- ⑤ 体量 / 缓存 / 对账 ----
  say('[5] 体量与对账');
  say('  md 字节=' + mdBytes + ' · json 字节=' + rj.bytes + ' · 三次耗时=' + runs.map((r) => r.ms + 'ms').join(' / '));
  const up = await get('http://127.0.0.1:18190/api/tasks?limit=1');
  let upTotal = null;
  try { upTotal = JSON.parse(up.text).total; } catch (e) { }
  const bullets = (md.match(/^- `n-/gm) || []).length;
  const listed = jsonObj ? jsonObj.totals.listed : null;
  const feedTotal = jsonObj ? jsonObj.totals.tasks : null;
  say('  上游 18190 /api/tasks total=' + upTotal + ' · 里层 totals.tasks=' + feedTotal + ' · 本页任务行=' + listed + ' · 正文条目数=' + bullets);
  const sumOk = upTotal != null && feedTotal === upTotal && listed === upTotal && bullets === upTotal;
  const fastOk = runs.every((r) => r.ms <= 300);
  const sizeOk = mdBytes <= 300 * 1024 && rj.bytes <= 600 * 1024;
  say('  对账一致=' + sumOk + ' · 全部 ≤300ms=' + fastOk + ' · md≤300KB=' + sizeOk);
  mark('5_size_speed', sumOk && fastOk && sizeOk, { upTotal, feedTotal, listed, bullets, ms: runs.map((r) => r.ms), mdBytes, jsonBytes: rj.bytes });
  say('');

  // ---- 分页/筛选 参数仍可用 ----
  const fl = await get(BASE + '/ai/' + KEY + '?status=' + encodeURIComponent('待审核') + '&limit=3');
  const flLines = (fl.text.match(/^- `n-/gm) || []).length;
  say('[5b] ?status=待审核&limit=3 → ' + fl.status + ' · 任务行=' + flLines + ' · ms=' + fl.ms);
  mark('5b_filter', fl.status === 200 && flLines <= 3, { status: fl.status, lines: flLines });
  say('');

  // ---- ⑦ uptime 未断 ----
  const p1 = await get(BASE + '/api/ping');
  let a = null, b = null;
  try { a = JSON.parse(p0.text); b = JSON.parse(p1.text); } catch (e) { }
  say('[7] 收尾 /api/ping → ' + p1.status + ' ' + p1.text.trim());
  const contOk = Boolean(a && b && a.pid === b.pid && b.uptimeSec >= a.uptimeSec);
  say('  pid 前后：' + (a && a.pid) + ' → ' + (b && b.pid) + ' · uptimeSec：' + (a && a.uptimeSec) + ' → ' + (b && b.uptimeSec) + ' · 未重启=' + contOk);
  mark('7_uptime', contOk, { pid0: a && a.pid, pid1: b && b.pid, up0: a && a.uptimeSec, up1: b && b.uptimeSec });
  say('');

  const allOk = Object.values(J.checks).every((c) => c.ok);
  J.pass = allOk;
  say('================ 结论：' + (allOk ? '全部通过' : '有未通过项，见上') + ' ================');

  // 头部结构抽样（证明 a~g 段都在）
  say('');
  say('段落自检：');
  for (const s of ['## a.', '## b.', '## c.', '## d.', '## e.', '## f.', '## g.', '给 AI 的读法说明']) {
    say('  ' + s + ' → ' + (md.includes(s) ? '在' : '缺失'));
  }
  J.sections = ['## a.', '## b.', '## c.', '## d.', '## e.', '## f.', '## g.', '给 AI 的读法说明'].filter((s) => md.includes(s));

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  fs.writeFileSync(path.join(EV, 'M3-验收-原始输出-' + PORT + '-' + stamp + '.txt'), T.join('\n'), 'utf8');
  fs.writeFileSync(path.join(EV, 'M3-验收-原始输出-' + PORT + '-' + stamp + '.json'), JSON.stringify(J, null, 2), 'utf8');
  // 正文样本也留一份（脱敏后）便于人工核对
  if (PORT === 19200) {
    fs.writeFileSync(path.join(EV, 'M3-里层正文样本.md'), md, 'utf8');
    fs.writeFileSync(path.join(EV, 'M3-里层JSON样本.json'), rj.text, 'utf8');
  }
  console.log('evidence written to ' + EV);
}

main().then(() => process.exit(J.pass ? 0 : 1)).catch((e) => {
  console.error('TEST FAILED: ' + (e && e.stack || e));
  process.exit(2);
});
