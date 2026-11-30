// 验收：/p/<id> 单项目页 —— 真浏览器断言 7 张阶段卡 + 截图
// 建临时项目 → 打开页面 → 断言 → 截图 → 清理复原（projects=0）
// playwright 装在宿主树（J 盘），工作区解析不到 → createRequire 从宿主树解析
import { createRequire } from 'module';
const _req = createRequire('file:///J:/SimonApp/AI-Workspace/deepseek-harness/package.json');
const { chromium } = _req('playwright');
// playwright 自带浏览器没装 → 用本机真实浏览器（msedge → chrome 兜底）
async function launch() {
  for (const channel of ['msedge', 'chrome']) {
    try { return await chromium.launch({ channel }); } catch (e) { /* 试下一个 */ }
  }
  return await chromium.launch();
}

const BASE = 'http://127.0.0.1:9134';
// 秒级时间戳命名：项目 id 按 name 哈希生成，重跑同名会被「已存在」挡住
const NAME = '页面验收-临时-' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

async function main() {
  const results = [];
  const ok = (name, cond) => { results.push(`${cond ? '✓' : '✗'} ${name}`); if (!cond) process.exitCode = 1; };

  // 1. 建临时项目（HTTP API，与插件/技能同一条路）
  const cr = await fetch(`${BASE}/api/projects`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: NAME, goal: '验证七阶段页面渲染', session_id: 'e2e-page-check' }),
  }).then(r => r.json());
  ok('建项目成功', cr.ok === true);
  const pid = cr.project_id;

  // 2. 数据层：stage_plan 七项
  const pr = await fetch(`${BASE}/api/projects/${pid}`).then(r => r.json());
  ok('数据层 stage_plan=7 项', pr.ok && pr.project.stage_plan.length === 7);
  ok('数据层 overall 字段在', typeof pr.project.overall === 'number');
  ok('数据层 session_id 已绑', pr.project.session_id === 'e2e-page-check');

  // 3. 真浏览器：/p/<id> 渲染 7 张卡
  const browser = await launch();
  const page = await browser.newPage();
  await page.goto(`${BASE}/p/${pid}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  const cardCount = await page.locator('#cards .stage').count();
  ok('真浏览器渲染出 7 张阶段卡', cardCount === 7);
  const headText = await page.locator('#pname').textContent();
  ok('页面标题=项目名', headText === NAME);
  const stageNames = await page.locator('.stage .name').allTextContents();
  ok('七阶段名齐全', ['基础准备','核心功能建立','核心功能完善','系统整合','测试与优化','完整产品化','最终验收与长期运行']
    .every((s, i) => stageNames[i] === s));
  const doingCards = await page.locator('.stage.doing').count();
  ok('第一张卡=进行中高亮', doingCards === 1);
  const overallText = await page.locator('#opct').textContent();
  ok('整体进度显示 0%', overallText === '0%');

  // 4. 列表页含该项目的行
  await page.goto(`${BASE}/p`, { waitUntil: 'networkidle' });
  const rowCount = await page.locator('a.row').count();
  ok('列表页出现 1 行项目', rowCount === 1);

  // 5. 截图留证
  await page.goto(`${BASE}/p/${pid}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\任务图谱\\_验收_单项目页.png', fullPage: true });

  await browser.close();

  // 6. 清理复原（projects 回 0）—— 名字走环境变量传给 python，
  //    不走 argv：cmd 中转中文 argv 会按 GBK 坏掉，WHERE 匹配 0 行（实测踩过）
  const { execSync } = await import('child_process');
  const py = 'F:\\pyenvs\\douyin\\Scripts\\python.exe';
  execSync(`${py} -c "import sys,sqlite3,os; sys.path.insert(0, r'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\任务图谱'); import 项目管理 as PM; con=sqlite3.connect(PM.DB); con.execute('UPDATE projects SET is_deleted=1 WHERE name=?',(os.environ['TC_NAME'],)); con.commit(); print('cleaned rows:', con.total_changes); con.close()"`,
    { env: { ...process.env, TC_NAME: NAME, PYTHONIOENCODING: 'utf-8' }, stdio: 'inherit' });
  const after = await fetch(`${BASE}/api/projects`).then(r => r.json());
  ok('清理后 projects=0', after.projects.length === 0);

  console.log(results.join('\n'));
  console.log(`\n${results.filter(r => r.startsWith('✓')).length}/${results.length} 通过`);
}
main().catch(e => { console.error('验收脚本崩溃:', e.message); process.exit(1); });
