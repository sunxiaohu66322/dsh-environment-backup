// _测试_左卡右详情页.mjs — 单项目页 v2（左7竖卡+右详情）端到端验收
// 数据准备（HTTP）→ playwright(msedge) 渲染断言 → 截图 → 清理复原
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

// playwright 在宿主树（J:\AI\...），定向解析；浏览器未装走本机 Edge（上轮经验）
const HOST_TREE = 'J:/AI/node_modules';
let playwright;
try { playwright = createRequire(import.meta.url)('playwright'); }
catch {
  playwright = createRequire(path.join(HOST_TREE, 'playwright/package.json'))('playwright');
}

const BASE = 'http://127.0.0.1:9134';
const NAME = '验收-左卡右详情-' + new Date().toISOString().slice(11, 19).replace(/:/g, '');
let PASS = 0, FAIL = 0;
function ck(name, cond, extra = '') {
  if (cond) { PASS++; console.log('  PASS', name); }
  else { FAIL++; console.log('  FAIL', name, extra); }
}
// 带诊断的 POST：HTTP 码 + 非 JSON 响应原文打出来，不再瞎猜
async function postj(url, obj) {
  const rr = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(obj),
  });
  const txt = await rr.text();
  try { return { http: rr.status, ...JSON.parse(txt) }; }
  catch { console.log('  !! 非 JSON 响应 http=' + rr.status + ' url=' + url + ' body=' + txt.slice(0, 150)); return { http: rr.status, ok: false, error: 'non-json' }; }
}

// ── 1. 建项目 ──────────────────────────────────────────────
console.log('① 建测试项目', NAME);
let r = await postj(BASE + '/api/projects', {
  name: NAME, goal: '验收目标：左7卡右详情页改造',
  conds: ['准备工作齐', '核心可用', '核心完善', '整合完', '测试过', '可交付', '长期稳'],
});
ck('create ok', r.ok === true, JSON.stringify(r).slice(0, 200));
const PID = r.project_id;

// ── 2. 规划层写入：阶段0 支线+进度、阶段2 方向两版（自动历史） ──
console.log('② plan-update 写入');
r = await postj(`${BASE}/api/projects/${PID}/plan-update`, {
  stage_no: 0, brief: '先备齐环境和账本',
  branches: [
    { title: '环境盘点', note: '账号/端口/数据源', pct: 100, done: true },
    { title: '账本建账', pct: 50, children: [
      { title: '表结构', pct: 100, done: true },
      { title: '迁移脚本', pct: 0 },
    ] },
  ],
});
ck('plan-update 阶段0 ok', r.ok === true, JSON.stringify(r).slice(0, 200));
ck('阶段0 支线数=2', (r.branches || []).length === 2);

r = await postj(`${BASE}/api/projects/${PID}/plan-update`, { stage_no: 2, brief: '方向A：先做导出' });
ck('阶段2 方向A 写入', r.ok === true, JSON.stringify(r).slice(0, 200));
r = await postj(`${BASE}/api/projects/${PID}/plan-update`, { stage_no: 2, brief: '方向B：先做去重库', brief_reason: '现实情况：重复商品太多' });
ck('阶段2 改版自动记史', (r.history || []).length === 1, JSON.stringify(r).slice(0, 260));
ck('历史含原因', (r.history || [])[0]?.reason?.includes('重复商品太多') === true);

// ── 3. settle 推一点进度（阶段0 一条任务 done+verified） ──
console.log('③ settle 推进度');
r = await postj(BASE + '/api/nodes', { title: '环境盘点任务', status: 'DONE', progress: 100, category: '验收', pending: false });
const nid = r.id || (r.node && r.node.id) || (r.created && r.created[0] && r.created[0].id);
ck('建任务 ok', !!nid, JSON.stringify(r).slice(0, 200));
if (nid) {
  await postj(`${BASE}/api/projects/${PID}/attach`, { node_id: nid, stage_no: 0, task_type: 'main' });
  r = await postj(`${BASE}/api/projects/${PID}/settle`, {
    evidences: [{ node_id: nid, done: true, progress: 100, note: '环境齐', evidence_level: 'verified' }],
  });
  ck('settle ok, overall>0', r.ok === true && (r.overall || 0) > 0, JSON.stringify(r).slice(0, 260));
  // 阶段0 全完成 → settle 应产出 needs_confirm 的推进提示 → 人 confirm → current_stage=1 → 卡0 变 done
  if (r.changeset) {
    r = await postj(`${BASE}/api/projects/${PID}/confirm`, { changeset: r.changeset, accept: true, reason: '验收：推进阶段' });
    ck('confirm 推进阶段 ok', r.ok === true, JSON.stringify(r).slice(0, 200));
  } else {
    ck('settle 产出推进待确认', false, '响应里没有 changeset');
  }
}

// ── 4. 真浏览器渲染断言 ────────────────────────────────────
console.log('④ 真浏览器渲染断言');
const browser = await playwright.chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
await page.goto(`${BASE}/p/${PID}`, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);

ck('左列 7 张卡', await page.locator('.scard').count() === 7);
ck('当前卡 doing+big（阶段1）', await page.locator('.scard.doing.big').count() === 1
  && (await page.locator('.scard.doing .nm').textContent())?.includes('核心功能建立') === true);
ck('完成卡划线灰(done)', await page.locator('.scard.done .nm').first().evaluate(el => getComputedStyle(el).textDecorationLine.includes('line-through')));
ck('选中卡高亮 sel', await page.locator('.scard.sel').count() === 1);
// 默认右侧 = 当前阶段（阶段1：无支线 → 空态提示）
ck('右侧默认当前阶段', (await page.locator('#panel h2').textContent())?.includes('核心功能建立') === true);
ck('右侧空态提示', (await page.locator('#panel .empty').textContent().catch(() => ''))?.includes('还没有支线') === true);

// 点阶段0 卡 → brief + 支线三层 + 完成支线划线
await page.locator('#sc0').click();
await page.waitForTimeout(300);
ck('右侧 brief 渲染', (await page.locator('#panel .brief').textContent().catch(() => ''))?.includes('先备齐环境') === true);
ck('右侧支线三层(孙节点存在)', await page.locator('#panel .kids .b').count() >= 2);
ck('完成支线划线', await page.locator('#panel .b.done .t').first().evaluate(el => getComputedStyle(el).textDecorationLine.includes('line-through')));

// 点阶段2 卡 → 方向B brief + 改版历史（历史属于阶段2，必须在切过去之后断言）
await page.locator('#sc2').click();
await page.waitForTimeout(300);
ck('点卡切换右侧', (await page.locator('#panel h2').textContent())?.includes('核心功能完善') === true);
ck('切后显示新方向 brief', (await page.locator('#panel .brief').textContent().catch(() => ''))?.includes('方向B') === true);
ck('改版历史 details 含旧方向与原因', (await page.locator('details.hist').textContent().catch(() => ''))?.includes('重复商品太多') === true
  && (await page.locator('details.hist').textContent().catch(() => ''))?.includes('方向A：先做导出') === true);

ck('零 JS 报错', errors.length === 0, errors.join('; '));
await page.screenshot({ path: 'D:/DSH_Cache/cache/tmp/tg_left_rail_v2.png', fullPage: true });
console.log('  截图: D:\\DSH_Cache\\cache\\tmp\\tg_left_rail_v2.png');
await browser.close();

// ── 5. 清理复原（独立 python 脚本软删，避免 execSync 嵌套引号） ──
console.log('⑤ 清理');
const { pathToFileURL } = await import('url');
const self = fileURLToPath(import.meta.url);
const here = path.dirname(self);
(await import('fs')).writeFileSync(path.join(here, '_临时_清理参数.json'),
  JSON.stringify({ pid: PID, nid: nid || '' }));
const { execSync } = await import('child_process');
try {
  execSync('F:\\pyenvs\\douyin\\Scripts\\python.exe "G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\任务图谱\\_临时_清理.py"',
    { encoding: 'utf8', timeout: 30000 });
  console.log('  清理脚本已执行');
} catch (e) { console.log('  清理脚本输出:', String(e.stdout || ''), String(e.stderr || '').slice(0, 200)); }

console.log(`\n结果: ${PASS} PASS / ${FAIL} FAIL`);
process.exit(FAIL ? 1 : 0);
