// 任务图谱画布 —— 真浏览器验证（Edge headless + CDP）
//   node _测试_画布.mjs [baseUrl]
// 退出码 0 = 全部通过。判据全部来自真实 DOM 几何 + 真实 API 往返，不看截图猜。
import { spawn } from 'node:child_process'
import http from 'node:http'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = 9333

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, m, extra) => {
  if (c) { pass++; console.log('  [PASS] ' + m + (extra ? '  ' + extra : '')) }
  else { fail++; console.log('  [FAIL] ' + m + (extra ? '  ' + extra : '')) }
}

const getJSON = (path) => new Promise((res, rej) => {
  http.get(BASE + path, (r) => {
    let d = ''
    r.on('data', (c) => d += c)
    r.on('end', () => { try { res(JSON.parse(d)) } catch (e) { rej(e) } })
  }).on('error', rej)
})
const putJSON = (path, body) => new Promise((res, rej) => {
  const u = new URL(BASE + path)
  const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'PUT',
    headers: { 'Content-Type': 'application/json' } }, (r) => {
    let d = ''; r.on('data', (c) => d += c); r.on('end', () => res(d))
  })
  req.on('error', rej); req.write(JSON.stringify(body)); req.end()
})

const proc = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  '--user-data-dir=' + process.env.TEMP + '\\_tgtest' + Date.now(),
  '--no-first-run', '--disable-gpu', '--window-size=1600,1000',
  '--no-proxy-server', BASE + '/',
], { stdio: 'ignore' })

async function cdpTargets() {
  for (let i = 0; i < 40; i++) {
    try {
      const t = await new Promise((res, rej) => {
        http.get(`http://127.0.0.1:${PORT}/json/list`, (r) => {
          let d = ''; r.on('data', (c) => d += c); r.on('end', () => res(JSON.parse(d)))
        }).on('error', rej)
      })
      const page = t.find((x) => x.type === 'page' && x.webSocketDebuggerUrl)
      if (page) return page
    } catch { /* 还没起来 */ }
    await sleep(400)
  }
  throw new Error('CDP 没起来')
}

let id = 0
const mkSession = (ws) => {
  const waits = new Map()
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id) }
  })
  return (method, params = {}) => new Promise((res, rej) => {
    const i = ++id
    waits.set(i, (m) => m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result))
    ws.send(JSON.stringify({ id: i, method, params }))
    setTimeout(() => { if (waits.has(i)) { waits.delete(i); rej(new Error('timeout ' + method)) } }, 25000)
  })
}

const evalJS = async (send, expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description || ''))
  return r.result.value
}

const main = async () => {
  const page = await cdpTargets()
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej) })
  const send = mkSession(ws)
  await send('Runtime.enable'); await send('Page.enable')

  let ready = false
  for (let i = 0; i < 40; i++) {
    try { if (await evalJS(send, `document.querySelectorAll('.react-flow__node').length`) > 0) { ready = true; break } } catch { }
    await sleep(500)
  }
  if (!ready) { console.log('页面没渲染出节点'); process.exitCode = 1; return }

  const G = await getJSON('/api/graph')

  console.log('\n== 1. 布局（主人报的「控制栏占半屏」）==')
  const topH = await evalJS(send, `document.querySelector('.tg-top').offsetHeight`)
  const canvasH = await evalJS(send, `document.querySelector('.tg-canvas').offsetHeight`)
  ok(topH <= 70, `顶栏不占屏幕`, `${topH}px`)
  ok(canvasH > 500, `画布拿到剩余空间`, `${canvasH}px`)

  const domN = await evalJS(send, `document.querySelectorAll('.react-flow__node').length`)
  ok(domN === G.nodes.length, `节点数对得上`, `DOM ${domN} / API ${G.nodes.length}`)
  const domE = await evalJS(send, `document.querySelectorAll('.react-flow__edge').length`)
  ok(domE === G.edges.length, `边数对得上`, `DOM ${domE} / API ${G.edges.length}`)

  const rows = await evalJS(send, `
    (()=>{const ys=[...document.querySelectorAll('.react-flow__node')]
      .map(n=>Math.round(parseFloat((n.style.transform.match(/translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/)||[0,0,0])[2]||0)));
      return new Set(ys.map(y=>Math.round(y/40))).size})()`)
  ok(rows >= 3, `是多层树不是一条直线`, `${rows} 行`)

  console.log('\n== 2. 编号 / 重点 / 总进度（主人报的「没编号没重点」）==')
  const nums = await evalJS(send, `document.querySelectorAll('.tg-node .tg-num').length`)
  ok(nums === domN, `每个卡片都有编号`, `${nums}/${domN}`)
  const prios = await evalJS(send, `document.querySelectorAll('.tg-node .tg-pri').length`)
  ok(prios === domN, `每个卡片都有优先级`, `${prios}/${domN}`)
  const bar = await evalJS(send, `document.querySelectorAll('.tg-overall').length`)
  ok(bar === 1, `顶栏有总进度条（必须恰好 1 个）`, `命中 ${bar}`)
  const kpis = await evalJS(send, `[...document.querySelectorAll('.tg-kpi')].map(e=>e.textContent.trim())`)
  ok(kpis.length >= 2, `顶栏有 KPI`, JSON.stringify(kpis.slice(0, 4)))
  ok(await evalJS(send, `document.querySelectorAll('.react-flow__minimap').length`) === 1, 'minimap 在')

  console.log('\n== 3. 详情面板 ==')
  await evalJS(send, `document.querySelectorAll('.react-flow__node')[3].click()`)
  await sleep(900)
  ok(await evalJS(send, `!!document.querySelector('.tg-detail')`), '点节点弹出详情面板')
  const dTitle = await evalJS(send, `document.querySelector('.tg-dtitle')?.textContent || ''`)
  ok(dTitle.length > 0, `面板显示标题`, `「${dTitle}」`)

  console.log('\n== 4. 编辑能力（主人报的「连编辑都编辑不了」）==')
  ok(await evalJS(send, `!!document.querySelector('.tg-detail input')`), '有可编辑的标题输入框')
  const nsel = await evalJS(send, `document.querySelectorAll('.tg-detail select').length`)
  ok(nsel >= 3, `状态下拉 + 优先级下拉 + 父任务下拉`, `${nsel} 个 select`)
  ok(await evalJS(send, `!!document.querySelector('.tg-detail textarea')`), '有描述文本框')
  ok(await evalJS(send, `[...document.querySelectorAll('.tg-detail button')].some(b=>/删除/.test(b.textContent))`), '有删除按钮')
  ok(await evalJS(send, `document.querySelectorAll('.tg-detail input[type=range]').length`) >= 1, '有进度滑杆')
  ok(await evalJS(send, `document.querySelectorAll('.tg-detail .tg-tabs button').length >= 2`), '有「编辑/关系」两个页签')

  // 真改一次名字 → 验证写库
  const before = await getJSON('/api/graph')
  const target = before.nodes.find((n) => n.actor !== 'mirror') || before.nodes[0]
  const NEWT = 'ZZ改名测试' + Math.floor(Math.random() * 900 + 100)
  await evalJS(send, `
    (()=>{const inp=document.querySelector('.tg-detail input');
      const s=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      s.call(inp, ${JSON.stringify(NEWT)}); inp.dispatchEvent(new Event('input',{bubbles:true}));})()`)
  await sleep(400)
  const canSave = await evalJS(send, `
    (()=>{const b=[...document.querySelectorAll('.tg-detail button')].find(b=>b.textContent.trim()==='保存');
      return b ? !b.disabled : false})()`)
  ok(canSave, '改内容后「保存」变可点（脏检查有效）')
  if (canSave) {
    await evalJS(send, `[...document.querySelectorAll('.tg-detail button')].find(b=>b.textContent.trim()==='保存').click()`)
    await sleep(2200)
    const after = await getJSON('/api/graph')
    const hit = after.nodes.find((n) => n.title === NEWT)
    ok(!!hit, '保存真的写进了数据库')
    if (hit) {
      await putJSON('/api/nodes/' + hit.id, { title: target.title })
      console.log('     （已改回原名）')
    }
  }

  console.log('\n== 5. 新建 / 右键菜单 / 自动更新入口 ==')
  ok(await evalJS(send, `[...document.querySelectorAll('.tg-top button')].some(b=>/新建任务/.test(b.textContent))`), '顶栏有「＋ 新建任务」')
  ok(await evalJS(send, `[...document.querySelectorAll('.tg-top button')].some(b=>/扫描会话/.test(b.textContent))`), '顶栏有「扫描会话」')
  ok(await evalJS(send, `!!document.querySelector('.tg-miner')`), '左下角有自动更新状态条')

  // 右键出菜单
  await evalJS(send, `
    (()=>{const n=document.querySelectorAll('.react-flow__node')[2];
      const r=n.getBoundingClientRect();
      n.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+20,clientY:r.top+20}));})()`)
  await sleep(600)
  const menu = await evalJS(send, `document.querySelectorAll('.tg-menu button').length`)
  ok(menu >= 3, `右键弹出菜单（${menu} 项）`)
  ok(await evalJS(send, `[...document.querySelectorAll('.tg-menu button')].some(b=>/子任务/.test(b.textContent))`), '菜单里有「新建子任务」')

  console.log('\n== 6. 待确认闸门（AI 提议不许自动转正）==')
  const pend = await getJSON('/api/graph?pending=1')
  ok(pend.pending.length >= 1, `图里有待确认节点`, `${pend.pending.length} 条`)
  const minerNode = pend.nodes.find((n) => n.actor === 'miner')
  ok(!!minerNode, `矿工建的节点确实 pending=1，没被自动转正`)
  ok(await evalJS(send, `[...document.querySelectorAll('.tg-top input[type=checkbox]')].length >= 1`), '有「显示待确认」开关')

  console.log('\n== 7. 折叠 ==')
  const b1 = await evalJS(send, `document.querySelectorAll('.react-flow__node').length`)
  const clicked = await evalJS(send, `
    (()=>{const b=[...document.querySelectorAll('.tg-fold')].find(b=>b.textContent.trim()==='▾');
      if(!b) return false; b.click(); return true})()`)
  if (clicked) {
    await sleep(1000)
    const b2 = await evalJS(send, `document.querySelectorAll('.react-flow__node').length`)
    ok(b2 < b1, `折叠生效`, `${b1} -> ${b2}`)
    await evalJS(send, `[...document.querySelectorAll('.tg-fold')].find(b=>b.textContent.trim()==='▸')?.click()`)
  } else ok(false, '找不到可折叠按钮')

  console.log(`\n=== 通过 ${pass} · 失败 ${fail} ===`)
  process.exitCode = fail === 0 ? 0 : 1
  ws.close()
  try { proc.kill() } catch { }
}

main().catch((e) => { console.log('测试崩了:', e.message); process.exitCode = 1; try { proc.kill() } catch { } })
