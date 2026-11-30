// 诊断：页面为什么没渲染（抓 console 报错 + body 内容）
import { spawn } from 'node:child_process'
import http from 'node:http'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = 9337
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const proc = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  '--user-data-dir=' + process.env.TEMP + '\\_tgdiag' + Date.now(),
  '--no-first-run', '--disable-gpu', '--no-proxy-server', BASE + '/',
], { stdio: 'ignore', windowsHide: true })

async function target() {
  for (let i = 0; i < 40; i++) {
    try {
      const t = await new Promise((res, rej) => {
        http.get(`http://127.0.0.1:${PORT}/json/list`, (r) => {
          let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d)))
        }).on('error', rej)
      })
      const p = t.find(x => x.type === 'page' && x.webSocketDebuggerUrl)
      if (p) return p
    } catch {}
    await sleep(400)
  }
  throw new Error('CDP 没起来')
}

const page = await target()
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise(r => ws.addEventListener('open', r))
let id = 0; const waits = new Map()
const logs = []
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data)
  if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id) }
  if (m.method === 'Runtime.consoleAPICalled')
    logs.push('[console.' + m.params.type + '] ' + m.params.args.map(a => a.value ?? a.description ?? JSON.stringify(a.preview ?? '')).join(' '))
  if (m.method === 'Runtime.exceptionThrown')
    logs.push('[EXCEPTION] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
  if (m.method === 'Log.entryAdded')
    logs.push('[log.' + m.params.entry.level + '] ' + m.params.entry.text)
})
const send = (method, params) => new Promise(res => {
  const i = ++id; waits.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} }))
})
const evalJS = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value

await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable')
await sleep(500)
// ★ 先挂好监听再重载 —— 否则脚本在监听器挂上之前就抛错了，什么都抓不到
await send('Page.reload', { ignoreCache: true })
await sleep(3500)

console.log('=== 控制台/异常 ===')
console.log(logs.length ? logs.join('\n') : '(无)')
console.log('\n=== body 前 400 字 ===')
console.log(String(await evalJS('document.body.innerText.slice(0,400)')))
console.log('\n=== #root innerHTML 前 300 字 ===')
console.log(String(await evalJS('(document.getElementById("root")||{}).innerHTML?.slice(0,300) || "(无 #root)"')))
console.log('\n=== 加载了哪个 bundle ===')
console.log(String(await evalJS('[...document.scripts].map(s=>s.src).join("\\n")')))
ws.close(); proc.kill()
