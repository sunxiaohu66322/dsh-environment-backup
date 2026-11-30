// 诊断 2：确认页面目标对不对 + 抓模块加载错误
import { spawn } from 'node:child_process'
import http from 'node:http'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = 9338
const sleep = ms => new Promise(r => setTimeout(r, ms))
const proc = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  '--user-data-dir=' + process.env.TEMP + '\\_tgdiag2' + Date.now(),
  '--no-first-run', '--disable-gpu', '--no-proxy-server', 'about:blank',
], { stdio: 'ignore', windowsHide: true })

async function targets() {
  for (let i = 0; i < 40; i++) {
    try {
      const t = await new Promise((res, rej) => {
        http.get(`http://127.0.0.1:${PORT}/json/list`, (r) => {
          let d = ''; r.on('data', c => d += c); r.on('end', () => res(JSON.parse(d)))
        }).on('error', rej)
      })
      if (t.some(x => x.webSocketDebuggerUrl)) return t
    } catch {}
    await sleep(400)
  }
  throw new Error('CDP 没起来')
}

const ts = await targets()
console.log('=== 所有 CDP 目标 ===')
ts.forEach(t => console.log(`  [${t.type}] ${t.title}  ${t.url}`))
const page = ts.find(x => x.type === 'page' && x.webSocketDebuggerUrl)
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise(r => ws.addEventListener('open', r))
let id = 0; const waits = new Map()
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data)
  if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id) }
})
const send = (method, params) => new Promise(res => {
  const i = ++id; waits.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} }))
})
const evalJS = async e => (await send('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value

const errors = []
await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable'); await send('Page.enable')
await sleep(400)
await send('Page.navigate', { url: BASE + '/' })
await sleep(4000)

console.log('\n=== document.URL / readyState ===')
console.log(String(await evalJS('document.URL + " | " + document.readyState')))
console.log('\n=== documentElement.outerHTML 前 500 ===')
console.log(String(await evalJS('document.documentElement.outerHTML.slice(0,500)')))
console.log('\n=== 能否手动建 #root（说明 JS 是不是真没跑）===')
console.log(String(await evalJS(`
  (()=>{ const c=document.createElement('div'); c.id='probe';
    document.body.appendChild(c);
    return 'body 存在，能建节点；children=' + document.body.children.length })()
`)))
ws.close(); proc.kill()
