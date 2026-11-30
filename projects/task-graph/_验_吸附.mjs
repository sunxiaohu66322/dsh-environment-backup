/* 磁性吸附的**单元级**验证：不经浏览器拖动，直接调 App 里的吸附函数？
 * 不行 —— 吸附写在组件内部，取不到。
 * 改用可靠办法：用 CDP Input 域发**原生鼠标事件**（真实拖动），
 * 而不是 JS 派发的 PointerEvent（react-flow 用 setPointerCapture，JS 事件到不了）。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const PORT = 9336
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
  '--user-data-dir=' + process.cwd() + '/_cdp_prof4', 'about:blank',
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
const pend = new Map()
sock.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id) }
}
const send = (method, params = {}) => new Promise((res) => {
  const n = ++id; pend.set(n, res); sock.send(JSON.stringify({ id: n, method, params }))
})
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description)
  return r.result?.result?.value
}
const mouse = (type, x, y, extra = {}) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1, ...extra })

await send('Page.enable'); await send('Runtime.enable')
await send('Page.navigate', { url: BASE + '/' })
await sleep(7000)

// 找一个「任务卡」（有 .tg-num 的），拿它的屏幕中心
const target = await ev(`(() => {
  const card = [...document.querySelectorAll('.react-flow__node')]
    .find(el => el.querySelector('.tg-num'))
  if (!card) return null
  const r = card.getBoundingClientRect()
  return { x: r.left + r.width/2, y: r.top + r.height/2, w: r.width, h: r.height }
})()`)
if (!target) { console.error('找不到带编号的任务卡'); sock.close(); chrome.kill(); process.exit(2) }
console.log('目标卡片中心:', JSON.stringify(target))

const posBefore = await ev(`(() => {
  const card = [...document.querySelectorAll('.react-flow__node')].find(el => el.querySelector('.tg-num'))
  const m = (card.style.transform||'').match(/translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/)
  return m ? { x: +m[1], y: +m[2] } : null
})()`)
console.log('拖动前 position:', JSON.stringify(posBefore))

// 原生鼠标拖动（react-flow 用 pointer capture，必须走 Input 域）
await mouse('mousePressed', target.x, target.y)
await sleep(120)
for (let i = 1; i <= 14; i++) {
  await mouse('mouseMoved', target.x + i * 11, target.y + i * 7)
  await sleep(28)
}
await mouse('mouseReleased', target.x + 154, target.y + 98)
await sleep(1000)

const posAfter = await ev(`(() => {
  const card = [...document.querySelectorAll('.react-flow__node')].find(el => el.querySelector('.tg-num'))
  const m = (card.style.transform||'').match(/translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/)
  return m ? { x: +m[1], y: +m[2] } : null
})()`)
console.log('拖动后 position:', JSON.stringify(posAfter))

const SNAP_X = 326, SNAP_Y = 138
const moved = posBefore && posAfter &&
  (Math.abs(posAfter.x - posBefore.x) > 1 || Math.abs(posAfter.y - posBefore.y) > 1)
const modX = posAfter ? Math.abs(posAfter.x) % SNAP_X : -1
const modY = posAfter ? Math.abs(posAfter.y) % SNAP_Y : -1
const onX = modX < 1.5 || modX > SNAP_X - 1.5
const onY = modY < 1.5 || modY > SNAP_Y - 1.5

console.log('')
console.log(`  卡片真的移动了     : ${moved ? '是' : '否（拖动没生效）'}`)
console.log(`  水平 x=${posAfter?.x} 对 326 取余 = ${modX.toFixed(1)}  → ${onX ? '在网格上' : '不在网格上'}`)
console.log(`  垂直 y=${posAfter?.y} 对 138 取余 = ${modY.toFixed(1)}  → ${onY ? '在网格上' : '不在网格上'}`)

const pass = moved && onX && onY
console.log(`\n磁性吸附: ${pass ? '✅ 通过' : '❌ 未通过'}`)
sock.close(); chrome.kill()
process.exit(pass ? 0 : 1)
