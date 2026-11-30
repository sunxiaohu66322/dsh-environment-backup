/* 终验：白底默认 + 磁性吸附。全部读真实 DOM / 真实拖动，不靠眼睛。 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const PORT = 9335
const CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
]
const exe = CANDIDATES.find(existsSync)
const chrome = spawn(exe, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  '--window-size=1600,1000', '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=' + process.cwd() + '/_cdp_prof3', 'about:blank',
], { stdio: 'ignore' })

let ws = null
for (let i = 0; i < 40; i++) {
  await sleep(500)
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    const p = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (p) { ws = p.webSocketDebuggerUrl; break }
  } catch {}
}
if (!ws) { chrome.kill(); console.error('CDP 连不上'); process.exit(2) }

const sock = new WebSocket(ws)
await new Promise((res, rej) => { sock.onopen = res; sock.onerror = rej })
let id = 0
const pend = new Map(); const errs = []
sock.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id) }
  else if (m.method === 'Runtime.exceptionThrown') {
    errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
  }
}
const send = (method, params = {}) => new Promise((res) => {
  const n = ++id; pend.set(n, res); sock.send(JSON.stringify({ id: n, method, params }))
})
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description)
  return r.result?.result?.value
}

await send('Page.enable'); await send('Runtime.enable')
await send('Page.navigate', { url: BASE + '/' })
await sleep(7000)   // ← 上一轮的教训：必须等页面真加载完再量

const results = []
const check = (name, pass, detail) => { results.push({ name, pass, detail }) }

const base = await ev(`(() => ({
  theme: document.documentElement.getAttribute('data-theme'),
  bg: getComputedStyle(document.body).backgroundColor,
  cards: document.querySelectorAll('.react-flow__node').length,
  edges: document.querySelectorAll('.react-flow__edge').length,
  nums: document.querySelectorAll('.tg-num').length,
  topbarH: (document.querySelector('.tg-top')||{offsetHeight:0}).offsetHeight,
}))()`)
console.log('基线:', JSON.stringify(base))

check('默认白底', base.theme === 'light', 'data-theme=' + base.theme)
check('白底背景确实是浅色', (() => {
  const m = base.bg.match(/\d+/g)
  if (!m) return false
  return (+m[0] + +m[1] + +m[2]) / 3 > 200   // RGB 均值 > 200 = 浅
})(), 'body 背景=' + base.bg)
check('卡片渲染', base.cards > 0, base.cards + ' 个')
check('连线渲染', base.edges > 0, base.edges + ' 条')
check('编号渲染', base.nums > 0, base.nums + ' 个')
check('顶栏不占半屏', base.topbarH > 20 && base.topbarH < 120, base.topbarH + 'px')

// ── 磁性吸附：真拖一个卡片，松手后看是否落到网格倍数上 ──
const snap = await ev(`(async () => {
  const el = document.querySelector('.react-flow__node')
  if (!el) return { err: '没有卡片' }
  const r = el.getBoundingClientRect()
  const sx = r.left + r.width/2, sy = r.top + r.height/2
  const fire = (type, x, y) => el.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y,
    pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, isPrimary: true,
  }))
  fire('pointerdown', sx, sy)
  for (let i = 1; i <= 10; i++) fire('pointermove', sx + i*13, sy + i*9)
  fire('pointerup', sx + 130, sy + 90)
  await new Promise(r => setTimeout(r, 700))
  // 读真实 transform（react-flow 把位置写在 style.transform 上）
  const t = el.style.transform || ''
  const m = t.match(/translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/)
  if (!m) return { err: '读不到 transform', t }
  const x = parseFloat(m[1]), y = parseFloat(m[2])
  return { x, y, modX: Math.abs(x) % 326, modY: Math.abs(y) % 138, t }
})()`)
console.log('拖动后:', JSON.stringify(snap))

if (snap && !snap.err) {
  const onX = snap.modX < 1.5 || snap.modX > 324.5
  const onY = snap.modY < 1.5 || snap.modY > 136.5
  check('水平吸附到列网格(326)', onX, 'x=' + snap.x + ' 余数=' + snap.modX.toFixed(1))
  check('垂直吸附到行网格(138)', onY, 'y=' + snap.y + ' 余数=' + snap.modY.toFixed(1))
} else {
  check('拖动吸附', false, JSON.stringify(snap))
}

// ── 切换回黑底再切回来（主题按钮可用）──
const toggle = await ev(`(async () => {
  const btn = [...document.querySelectorAll('button')].find(b => /白底|黑底/.test(b.textContent))
  if (!btn) return { err: '找不到主题按钮' }
  const before = document.documentElement.getAttribute('data-theme')
  btn.click(); await new Promise(r => setTimeout(r, 400))
  const mid = document.documentElement.getAttribute('data-theme')
  btn.click(); await new Promise(r => setTimeout(r, 400))
  const after = document.documentElement.getAttribute('data-theme')
  return { before, mid, after }
})()`)
console.log('主题切换:', JSON.stringify(toggle))
check('主题按钮可切换', toggle.before !== toggle.mid && toggle.after === toggle.before,
  JSON.stringify(toggle))

console.log('\n页面异常:', errs.length ? errs : '无')
check('无运行时异常', errs.length === 0, errs.length + ' 个')

console.log('\n═══ 结果 ═══')
let ok = 0
for (const r of results) {
  console.log(`  ${r.pass ? '✅' : '❌'} ${r.name}  —  ${r.detail}`)
  if (r.pass) ok++
}
console.log(`\n${ok}/${results.length} 通过`)
sock.close(); chrome.kill()
process.exit(ok === results.length ? 0 : 1)
