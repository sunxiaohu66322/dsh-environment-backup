/* 任务图谱画布 —— 真浏览器验收（Edge headless + CDP）
 *
 * 判据一律取自真实 DOM / 真实几何，不看截图猜 —— 上一轮栽过：
 *   · "标题被压缩" 是我 grep 读到了 dist 里的旧文件
 *   · "按钮只有 9px" 是 getBoundingClientRect 的缩放后数值，不是布局尺寸
 * 所以：布局尺寸一律用 offsetWidth/offsetHeight，几何分布读 .react-flow__node 的 transform。
 *
 * 用法: node _测试_时间轴.mjs [base]
 * 退出码 0 = 全过
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const PORT = 9333
// 本机没有 Edge，Chrome 在 —— 实测路径写死一个候选表，找不到就直接报清楚
const EDGE = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find(p => existsSync(p))
if (!EDGE) { console.error('找不到 Chrome/Edge 可执行文件，测试无法运行'); process.exit(2) }

const profile = mkdtempSync(join(tmpdir(), 'tgtest-'))
const results = []
const ok = (name, pass, detail) => { results.push({ name, pass, detail }); }

const sleep = ms => new Promise(r => setTimeout(r, ms))

// 浏览器里的 WebSocket 是 DOM 那套（addEventListener），不是 Node 的 EventEmitter（.on/.off）。
// 上一版混着写 → ws.on is not a function。这里统一包一层。
function makeConn(ws) {
  const listeners = new Set()
  ws.addEventListener('message', (ev) => {
    let m; try { m = JSON.parse(ev.data) } catch { return }
    for (const fn of listeners) fn(m)
  })
  return {
    raw: ws,
    send: (obj) => ws.send(JSON.stringify(obj)),
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    close: () => { try { ws.close() } catch { } },
  }
}

async function cdp(conn, method, params) {
  const id = Math.floor(Math.random() * 1e9)
  return new Promise((resolve, reject) => {
    const off = conn.on((m) => {
      if (m.id !== id) return
      off()
      m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result)
    })
    conn.send({ id, method, params })
  })
}

async function evalJs(conn, expr) {
  const r = await cdp(conn, 'Runtime.evaluate', {
    expression: expr, returnByValue: true, awaitPromise: true,
  })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description || ''))
  return r.result.value
}

const child = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu',
  '--window-size=1600,900', 'about:blank',
], { stdio: 'ignore', windowsHide: true })

let conn
let exitCode = 1
try {
  // 等 CDP 起来
  let ver = null
  for (let i = 0; i < 50; i++) {
    try { ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); break } catch { await sleep(200) }
  }
  if (!ver) throw new Error('浏览器 CDP 起不来')

  const tgt = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(BASE + '/')}`, { method: 'PUT' })).json()
  const sock = new globalThis.WebSocket(tgt.webSocketDebuggerUrl)
  await new Promise((res, rej) => { sock.onopen = res; sock.onerror = rej })
  conn = makeConn(sock)

  await cdp(conn, 'Runtime.enable')
  await cdp(conn, 'Page.enable')
  await cdp(conn, 'Log.enable')

  // /json/new?url 在部分 Chrome 版本上会被忽略（开了个空标签），所以显式导航一次
  await cdp(conn, 'Page.navigate', { url: BASE + '/' })
  await sleep(1200)
  const urlNow = await evalJs(conn, 'location.href')
  if (!String(urlNow).startsWith(BASE)) throw new Error('导航失败，当前 URL=' + urlNow)

  // 收浏览器异常 —— 上次"整页白屏但构建是绿的"就靠这个才抓到
  const errs = []
  conn.on((m) => {
    if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description || ''))
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errs.push(m.params.entry.text)
  })

  await sleep(3500)   // 等挂载 + 首屏 fitView

  // ── 1. 页面真的渲染出来了（不是白屏）──────────────────
  const root = await evalJs(conn, `document.getElementById('root').innerHTML.length`)
  ok('页面已挂载（innerHTML > 2000）', root > 2000, `innerHTML=${root}`)
  ok('无浏览器异常', errs.length === 0, errs.slice(0, 3).join(' | ') || 'none')

  // ── 2. 顶栏不再吃半屏 ─────────────────────────────────
  const top = await evalJs(conn, `(()=>{const e=document.querySelector('.tg-top');const c=document.querySelector('.tg-canvas');
    return e?{top:e.offsetHeight,canvas:c.offsetHeight,win:innerHeight}:null})()`)
  ok('顶栏 ≤ 70px', top && top.top <= 70, top && `top=${top.top} canvas=${top.canvas} win=${top.win}`)
  ok('画布占窗口 ≥ 80%', top && top.canvas / top.win >= 0.8, top && `${Math.round(top.canvas / top.win * 100)}%`)

  // ── 3. 卡片：编号 / 优先级 / 标题 数量齐全 ────────────
  const cards = await evalJs(conn, `(()=>{const n=[...document.querySelectorAll('.react-flow__node')]
      .filter(e=>e.querySelector('.tg-node,.tg-lane'));
    return {n:n.length, num:document.querySelectorAll('.tg-num').length,
            pri:document.querySelectorAll('.tg-pri').length,
            title:document.querySelectorAll('.tg-title,.tg-lane-goal').length}})()`)
  ok('卡片数 > 0', cards.n > 0, JSON.stringify(cards))
  ok('每张卡都有编号', cards.num >= cards.n, `num=${cards.num} nodes=${cards.n}`)
  ok('每张卡都有标题', cards.title >= cards.n, `title=${cards.title} nodes=${cards.n}`)

  // ── 4. 时间轴：卡片分布在**多列**（横轴＝时间），不是一列/一行 ──
  // ⚠️ 量布局尺寸必须用 offsetWidth（不受缩放影响）。getBoundingClientRect 给的是
  //    **缩放后**的数值 —— 上一轮我拿它量按钮，把 18px 读成 9px，白追了两轮。
  const geo = await evalJs(conn, `(()=>{
    const ns=[...document.querySelectorAll('.react-flow__node')].filter(e=>e.querySelector('.tg-node,.tg-lane'));
    const box=document.querySelector('.react-flow__viewport').getBoundingClientRect();
    const p=ns.map(e=>{const r=e.getBoundingClientRect();
      return {x:Math.round(r.left-box.left), y:Math.round(r.top-box.top),
              ow:e.offsetWidth, oh:e.offsetHeight}});
    const cols=[...new Set(p.map(q=>Math.round(q.x/40)))];
    const rows=[...new Set(p.map(q=>Math.round(q.y/60)))];
    return {n:p.length, cols:cols.length, rows:rows.length,
            w0:p[0]&&p[0].ow, h0:p[0]&&p[0].oh}})()`)
  ok('横轴多列（时间轴成立）', geo.cols >= 3, `cols=${geo.cols} rows=${geo.rows} n=${geo.n}`)
  ok('卡片布局尺寸正常（offsetWidth ≥ 200）', geo.w0 >= 200, `offsetW=${geo.w0} offsetH=${geo.h0}`)

  // 首屏缩放要能读清字（< 0.35 就是糊成一片）
  const zoom = await evalJs(conn, `(()=>{const v=document.querySelector('.react-flow__viewport');
    const m=/scale\\(([0-9.]+)\\)/.exec(v.style.transform||''); return m?parseFloat(m[1]):null})()`)
  ok('首屏缩放可读（≥ 0.35）', zoom != null && zoom >= 0.35, `zoom=${zoom}`)

  // ── 5. 连线真的画出来了 ───────────────────────────────
  const edges = await evalJs(conn, `(()=>({e:document.querySelectorAll('.react-flow__edge').length,
      paths:document.querySelectorAll('.react-flow__edge-path').length}))()`)
  ok('连线已渲染', edges.e > 0, JSON.stringify(edges))

  // ── 6. 泳道 / 刻度（鱼骨读法的标记）───────────────────
  const lanes = await evalJs(conn, `(()=>({lane:document.querySelectorAll('.react-flow__node[data-id^="lane-"]').length,
      tick:document.querySelectorAll('.tg-tick').length}))()`)
  ok('泳道框存在', lanes.lane > 0, JSON.stringify(lanes))
  ok('时间刻度存在', lanes.tick > 0, JSON.stringify(lanes))

  // ── 7. 点卡片 → 详情面板弹出，且内容对得上 ────────────
  const pickRes = await evalJs(conn, `(()=>{
    const el=[...document.querySelectorAll('.react-flow__node')].find(e=>e.querySelector('.tg-node'));
    if(!el) return {ok:false,why:'no node'};
    const title=el.querySelector('.tg-title').textContent;
    el.dispatchEvent(new MouseEvent('click',{bubbles:true}));
    return {ok:true, title}})()`)
  await sleep(700)
  const panel = await evalJs(conn, `(()=>{const p=document.querySelector('.tg-detail');
    return p?{shown:true, title:p.querySelector('.tg-dtitle')?.textContent,
      inputs:p.querySelectorAll('input,select,textarea').length,
      save:[...p.querySelectorAll('button')].some(b=>b.textContent.includes('保存'))}:{shown:false}})()`)
  ok('点卡片弹出详情面板', panel.shown === true, JSON.stringify(panel))
  ok('面板标题与卡片一致', panel.shown && panel.title === pickRes.title,
     `card="${pickRes.title}" panel="${panel.title}"`)
  ok('面板是可编辑表单（有输入控件）', panel.inputs >= 4, `inputs=${panel.inputs}`)
  ok('面板有保存按钮', panel.save === true, `save=${panel.save}`)

  // ── 8. 关掉面板 ───────────────────────────────────────
  const closed = await evalJs(conn, `(()=>{const x=document.querySelector('.tg-detail .tg-x');
    if(!x) return 'no-x'; x.click(); return 'clicked'})()`)
  await sleep(450)
  const gone = await evalJs(conn, `document.querySelectorAll('.tg-detail').length`)
  ok('能关掉详情面板', gone === 0, `${closed} → 剩余 ${gone}`)

  // ── 9. 白底模式：切换后 body 背景真的变亮 ─────────────
  const before = await evalJs(conn, `getComputedStyle(document.body).backgroundColor`)
  const themeBtn = await evalJs(conn, `(()=>{const b=[...document.querySelectorAll('.tg-btn')]
      .find(x=>x.textContent.includes('白底')||x.textContent.includes('黑底'));
    if(!b) return null; b.click(); return b.textContent})()`)
  await sleep(600)
  const after = await evalJs(conn, `({bg:getComputedStyle(document.body).backgroundColor,
      attr:document.documentElement.getAttribute('data-theme'),
      fg:getComputedStyle(document.body).color})`)
  ok('有主题切换按钮', themeBtn != null, `btn=${themeBtn}`)
  ok('切主题后背景真的变了', before !== after.bg, `${before} → ${after.bg} (data-theme=${after.attr})`)

  // 亮度判断：白底应当比黑底亮
  const lum = (c) => { const m = c.match(/\d+/g); return m ? (+m[0] * .299 + +m[1] * .587 + +m[2] * .114) : 0 }
  ok('切换后是白底（亮度 > 128）', lum(after.bg) > 128, `bg=${after.bg} lum=${Math.round(lum(after.bg))}`)

  // 白底下再验一遍关键元素没有"深色残留"（文字颜色跟背景对比够）
  const contrast = await evalJs(conn, `(()=>{const t=document.querySelector('.tg-title');
    if(!t) return null; const r=t.getBoundingClientRect();
    return {fg:getComputedStyle(t).color, vis:r.width>0&&r.height>0}})()`)
  ok('白底下卡片标题可见', contrast && contrast.vis === true, JSON.stringify(contrast))
  ok('白底下文字是深色（对比正常）', contrast && lum(contrast.fg) < 128, `fg=${contrast && contrast.fg}`)

  // 切回黑底，保持主人原来的样子
  await evalJs(conn, `(()=>{const b=[...document.querySelectorAll('.tg-btn')]
      .find(x=>x.textContent.includes('白底')||x.textContent.includes('黑底')); b&&b.click()})()`)
  await sleep(400)

  // ── 10. 视图切换：结构树 ──────────────────────────────
  const treeOk = await evalJs(conn, `(()=>{const b=[...document.querySelectorAll('.tg-seg button')]
      .find(x=>x.textContent.includes('结构树')); if(!b) return 'no-btn'; b.click(); return 'ok'})()`)
  await sleep(1500)
  const treeGeo = await evalJs(conn, `(()=>{const ns=[...document.querySelectorAll('.react-flow__node')]
      .filter(e=>e.querySelector('.tg-node,.tg-lane'));
    const box=document.querySelector('.react-flow__viewport').getBoundingClientRect();
    const p=ns.map(e=>{const r=e.getBoundingClientRect();return {x:r.left-box.left,y:r.top-box.top}});
    return {n:p.length, rows:[...new Set(p.map(q=>Math.round(q.y/60)))].length}})()`)
  ok('能切到结构树且仍有卡片', treeOk === 'ok' && treeGeo.n > 0, `${treeOk} n=${treeGeo.n} rows=${treeGeo.rows}`)
  ok('结构树是多层分叉（行 ≥ 3）', treeGeo.rows >= 3, `rows=${treeGeo.rows}`)

  await evalJs(conn, `(()=>{const b=[...document.querySelectorAll('.tg-seg button')]
      .find(x=>x.textContent.includes('时间轴')); b&&b.click()})()`)
  await sleep(900)

  // ── 11. 图例存在 ──────────────────────────────────────
  const legend = await evalJs(conn, `document.querySelectorAll('.tg-legend span').length`)
  ok('有图例（读法说明）', legend >= 5, `lines=${legend}`)

  // ── 12. 状态条把"卡住/在跑"写成字 ────────────────────
  const status = await evalJs(conn, `document.querySelector('.tg-status')?.textContent || ''`)
  ok('状态条有内容', status.length > 0, status.slice(0, 90))

  exitCode = results.every(r => r.pass) ? 0 : 1
} catch (e) {
  ok('测试执行', false, String(e && e.stack || e))
} finally {
  try { conn && conn.close() } catch { }
  try { child.kill('SIGKILL') } catch { }
  await sleep(400)
  try { rmSync(profile, { recursive: true, force: true }) } catch { }
}

const pass = results.filter(r => r.pass).length
const fail = results.length - pass
console.log('\n════════ 时间轴画布验收 ════════')
for (const r of results) {
  console.log(`${r.pass ? '  ✅' : '  ❌'} ${r.name}`)
  if (!r.pass) console.log(`       → ${r.detail}`)
}
console.log(`\n  ${pass}/${results.length} 通过${fail ? `，${fail} 失败` : ''}`)
console.log(`  EXIT=${exitCode}`)
process.exit(exitCode)
