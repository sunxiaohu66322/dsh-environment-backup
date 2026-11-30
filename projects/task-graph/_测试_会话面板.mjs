// 会话面板 + 主人备注 —— 真浏览器验证（Edge headless + CDP）
//   node _测试_会话面板.mjs [baseUrl]
// 退出码 0 = 全部通过。判据来自真实 DOM，不看截图猜。
//
// ⚠️ 不隐藏窗口：这个脚本是**手动跑**的诊断工具，且它会显式启动无头浏览器
//    （--headless=new 本身不出现窗口），所以不需要 windowsHide。
import { spawn } from 'node:child_process'
import http from 'node:http'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = 9336
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, m, extra) => {
  if (c) { pass++; console.log('  [PASS] ' + m + (extra ? '  ' + extra : '')) }
  else { fail++; console.log('  [FAIL] ' + m + (extra ? '  ' + extra : '')) }
}

const proc = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  '--user-data-dir=' + process.env.TEMP + '\\_tgsess' + Date.now(),
  '--no-first-run', '--disable-gpu', '--window-size=1600,1000',
  '--no-proxy-server', BASE + '/',
], { stdio: 'ignore', windowsHide: true })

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
  return (method, params) => new Promise((res) => {
    const i = ++id
    waits.set(i, res)
    ws.send(JSON.stringify({ id: i, method, params: params || {} }))
  })
}

const page = await cdpTargets()
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r))
const send = mkSession(ws)

const evalJS = async (expr) => {
  const r = await send('Runtime.evaluate', {
    expression: expr, returnByValue: true, awaitPromise: true,
  })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails))
  return r.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await sleep(500)
// ★ 先重载一次再等 —— 直接对已加载的页面求值会撞上"还没 mount"的竞态，
//   表现为"整页白屏"的假象（实测踩过）。
await send('Page.reload', { ignoreCache: true })

// 等 React 真的挂上（最多 20 秒），而不是睡固定时间
for (let i = 0; i < 50; i++) {
  const r = await evalJS(`!!document.querySelector('.tg-wrap')`)
  if (r) break
  await sleep(400)
}
await sleep(1200)

console.log('\n① 页面起来了没有（不是白屏）')
const hasRoot = await evalJS(`!!document.querySelector('.tg-wrap')`)
ok(hasRoot, '画布根节点存在')

const nodeCount = await evalJS(`document.querySelectorAll('.react-flow__node').length`)
ok(nodeCount > 5, `画布上有节点`, `count=${nodeCount}`)

console.log('\n② 顶栏出现「N 个会话」按钮（观察者在写库才有）')
const btnText = await evalJS(`
  [...document.querySelectorAll('.tg-btn')].map(b=>b.textContent.trim())
    .find(t=>t.includes('个会话')) || ''
`)
ok(!!btnText, '会话按钮存在', JSON.stringify(btnText))

console.log('\n③ 点开 → 面板出现，且列出会话')
if (btnText) {
  await evalJS(`
    [...document.querySelectorAll('.tg-btn')].find(b=>b.textContent.includes('个会话')).click(); true
  `)
  await sleep(900)
  const panel = await evalJS(`!!document.querySelector('.tg-sess')`)
  ok(panel, '会话面板出现')
  const rows = await evalJS(`document.querySelectorAll('.tg-sess-row').length`)
  ok(rows > 0, '面板里有会话行', `rows=${rows}`)
  const hasTags = await evalJS(`document.querySelectorAll('.tg-sess .tg-tag').length`)
  ok(hasTags > 0, '每行带「接着做 / 像新任务」标签', `tags=${hasTags}`)
  const foot = await evalJS(`
    (document.querySelector('.tg-sess-f')||{}).textContent || ''
  `)
  ok(foot.includes('你定'), '面板底部写明"要不要建卡由你定"', JSON.stringify(foot.trim().slice(0, 30)))
  // 关掉
  await evalJS(`document.querySelector('.tg-sess .tg-x').click(); true`)
  await sleep(500)
  ok(!(await evalJS(`!!document.querySelector('.tg-sess')`)), '能关掉')
} else {
  console.log('  （观察者没写库，跳过面板检查）')
}

console.log('\n④ 点一张卡片 → 编辑面板能开')
// React Flow 的 onNodeClick 靠它自己的事件委托，裸 MouseEvent 不够 ——
// 要派发 pointerdown/pointerup + click 三个，且 bubbles=true（实测）。
const clicked = await evalJS(`
  (() => {
    const n = document.querySelector('.react-flow__node-task')
      || [...document.querySelectorAll('.react-flow__node')].find(x => !x.className.includes('undefined'));
    if (!n) return 'no-node';
    const r = n.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, clientX: r.left + r.width/2, clientY: r.top + r.height/2 };
    n.dispatchEvent(new PointerEvent('pointerdown', opts));
    n.dispatchEvent(new PointerEvent('pointerup', opts));
    n.dispatchEvent(new MouseEvent('click', opts));
    return 'ok:' + n.getAttribute('data-id');
  })()
`)
console.log(`  （点了 ${clicked}）`)
await sleep(1200)
const editor = await evalJS(`!!document.querySelector('.tg-detail')`)
ok(editor, '编辑面板打开了')

if (editor) {
  const tabs = await evalJS(`
    [...document.querySelectorAll('.tg-tabs button')].map(b=>b.textContent.trim())
  `)
  ok(tabs.length >= 2, '面板有 编辑/关系 两个页签', JSON.stringify(tabs))
  // 切到「关系」页，看主人备注那一节
  await evalJS(`
    [...document.querySelectorAll('.tg-tabs button')].find(b=>b.textContent.includes('关系')).click(); true
  `)
  await sleep(600)
  const infoTxt = await evalJS(`(document.querySelector('.tg-detail')||{}).innerText || ''`)
  ok(infoTxt.length > 20, '关系页有内容', `${infoTxt.length} 字`)
  console.log('  （主人的备注只有当该节点被写回备注时才显示 —— 库里现在为空，属正常）')
}

console.log(`\n${'='.repeat(46)}\n通过 ${pass} / ${pass + fail}` + (fail ? `  ❌ 失败 ${fail}` : ''))
ws.close()
proc.kill()
process.exit(fail ? 1 : 0)
