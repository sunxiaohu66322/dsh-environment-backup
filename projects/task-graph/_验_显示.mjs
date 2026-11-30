/* 终验：主题 / 铺满 / 卡片不透明 / 磁性吸附 / 深浅分层。
 * 全部读计算后样式与真实拖动，不靠眼睛。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const PORT = 9341
const CANDIDATES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
]
const exe = CANDIDATES.find(existsSync)
const chrome = spawn(exe, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  '--window-size=1920,1080', '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=' + process.cwd() + '/_final_prof', 'about:blank',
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
let id = 0; const pend = new Map(); const errs = []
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
const mouse = (type, x, y, extra = {}) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: 1, clickCount: 1, ...extra })

await send('Page.enable'); await send('Runtime.enable')
await send('Page.navigate', { url: BASE + '/' })
await sleep(8000)

const results = []
const check = (n, p, d) => results.push({ n, p, d })

// ── ① 白底 + 铺满 ──
const base = await ev(`(() => {
  const cs = (el, p) => el ? getComputedStyle(el)[p] : null
  const rf = document.querySelector('.react-flow')
  const r = rf.getBoundingClientRect()
  const vw = innerWidth, vh = innerHeight
  return {
    theme: document.documentElement.getAttribute('data-theme'),
    bodyBg: cs(document.body,'backgroundColor'),
    rfBg: cs(rf,'backgroundColor'),
    rfArea: r.width * r.height,
    winArea: vw * vh,
    rfW: Math.round(r.width), rfH: Math.round(r.height),
  }
})()`)
check('默认白底', base.theme === 'light', base.theme)
check('画布与页面同色（不再是白纸浮在灰底）',
  base.bodyBg === base.rfBg, `body=${base.bodyBg} flow=${base.rfBg}`)
check('画布铺满（≥95% 可视区）',
  base.rfArea / base.winArea >= 0.95,
  `${base.rfW}×${base.rfH} = ${(100*base.rfArea/base.winArea).toFixed(1)}%`)

// ── ② 任务卡片不透明 ──
const cards = await ev(`(() => {
  const ns = [...document.querySelectorAll('.tg-node')]
  const bad = ns.filter(n => {
    const bg = getComputedStyle(n).backgroundColor
    return bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent'
  })
  return {
    total: ns.length,
    transparent: bad.length,
    sampleBg: ns.length ? getComputedStyle(ns[0]).backgroundColor : null,
    opacities: [...new Set(ns.map(n => getComputedStyle(n).opacity))].sort(),
  }
})()`)
check('没有透明卡片', cards.transparent === 0,
  `${cards.transparent}/${cards.total} 张透明（样例底色 ${cards.sampleBg}）`)
check('深浅分层有多个档位', cards.opacities.length >= 2,
  `透明度档位: ${cards.opacities.join(' / ')}`)

// ── ③ 主题切换（两格控件）──
const seg = await ev(`(() => {
  const btns = [...document.querySelectorAll('.tg-seg button')]
  return { count: btns.length, labels: btns.map(b=>b.textContent.trim()),
           on: btns.filter(b=>b.classList.contains('on')).map(b=>b.textContent.trim()) }
})()`)
check('主题控件是两格且标出当前档', seg.count === 2 && seg.on.length === 1,
  `${seg.labels.join(' | ')}；当前=${seg.on.join('')}`)

const toggled = await ev(`(async () => {
  const btns = [...document.querySelectorAll('.tg-seg button')]
  const dark = btns.find(b => /黑底/.test(b.textContent))
  dark.click(); await new Promise(r=>setTimeout(r,500))
  const t1 = document.documentElement.getAttribute('data-theme')
  const bg1 = getComputedStyle(document.body).backgroundColor
  const bg2 = getComputedStyle(document.querySelector('.react-flow')).backgroundColor
  return { t1, bg1, bg2 }
})()`)
check('切到黑底生效', toggled.t1 === 'dark', `${toggled.t1} / ${toggled.bg1}`)
check('黑底时画布仍与页面同色', toggled.bg1 === toggled.bg2,
  `body=${toggled.bg1} flow=${toggled.bg2}`)

// 切回白底
await ev(`(async () => {
  const b = [...document.querySelectorAll('.tg-seg button')].find(x=>/白底/.test(x.textContent))
  b.click(); await new Promise(r=>setTimeout(r,400))
})()`)

// ── ④ 磁性吸附：真鼠标拖动 ──
const tgt = await ev(`(() => {
  const c = [...document.querySelectorAll('.react-flow__node')].find(e=>e.querySelector('.tg-num'))
  if (!c) return null
  const r = c.getBoundingClientRect()
  return { x: r.left + r.width/2, y: r.top + r.height/2 }
})()`)
const before = await ev(`(() => {
  const c = [...document.querySelectorAll('.react-flow__node')].find(e=>e.querySelector('.tg-num'))
  const m = (c.style.transform||'').match(/translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/)
  return m ? { x:+m[1], y:+m[2] } : null
})()`)
if (tgt) {
  await mouse('mousePressed', tgt.x, tgt.y)
  await sleep(120)
  for (let i = 1; i <= 14; i++) { await mouse('mouseMoved', tgt.x + i*11, tgt.y + i*7); await sleep(25) }
  await mouse('mouseReleased', tgt.x + 154, tgt.y + 98)
  await sleep(900)
}
const after = await ev(`(() => {
  const c = [...document.querySelectorAll('.react-flow__node')].find(e=>e.querySelector('.tg-num'))
  const m = (c.style.transform||'').match(/translate\\(([-\\d.]+)px,\\s*([-\\d.]+)px\\)/)
  return m ? { x:+m[1], y:+m[2] } : null
})()`)
const SX = 326, SY = 138
const moved = before && after && (Math.abs(after.x-before.x) > 1 || Math.abs(after.y-before.y) > 1)
const mx = after ? Math.abs(after.x) % SX : -1
const my = after ? Math.abs(after.y) % SY : -1
check('拖动真的生效', !!moved, `${JSON.stringify(before)} → ${JSON.stringify(after)}`)
check('吸附到列网格 326', mx < 1.5 || mx > SX-1.5, `x=${after?.x} 余 ${mx.toFixed(1)}`)
check('吸附到行网格 138', my < 1.5 || my > SY-1.5, `y=${after?.y} 余 ${my.toFixed(1)}`)

check('无运行时异常', errs.length === 0, errs.length ? errs[0] : '无')

console.log('')
let ok = 0
for (const r of results) {
  console.log(`  ${r.p ? '✅' : '❌'} ${r.n}  —  ${r.d}`)
  if (r.p) ok++
}
console.log(`\n${ok}/${results.length} 通过`)
sock.close(); chrome.kill()
process.exit(ok === results.length ? 0 : 1)
