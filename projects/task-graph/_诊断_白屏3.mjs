// 诊断 3：React 挂上了但渲染空 —— 看 root 里到底有什么、有没有报错
import { spawn } from 'node:child_process'
import http from 'node:http'
const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const PORT = 9339
const sleep = ms => new Promise(r => setTimeout(r, ms))
const proc = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${PORT}`,
  '--user-data-dir=' + process.env.TEMP + '\\_tgdiag3' + Date.now(),
  '--no-first-run', '--disable-gpu', '--no-proxy-server', 'about:blank'],
  { stdio: 'ignore', windowsHide: true })
async function targets() {
  for (let i = 0; i < 40; i++) {
    try { const t = await new Promise((res, rej) => {
      http.get(`http://127.0.0.1:${PORT}/json/list`, r => { let d=''; r.on('data',c=>d+=c); r.on('end',()=>res(JSON.parse(d))) }).on('error', rej)
    }); if (t.some(x=>x.webSocketDebuggerUrl)) return t } catch {}
    await sleep(400)
  } throw new Error('no cdp')
}
const ts = await targets()
const page = ts.find(x => x.type === 'page' && x.webSocketDebuggerUrl)
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise(r => ws.addEventListener('open', r))
let id = 0; const waits = new Map(); const errs = []
ws.addEventListener('message', ev => {
  const m = JSON.parse(ev.data)
  if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id) }
  if (m.method === 'Runtime.exceptionThrown') errs.push('EXC: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errs.push('ERR: ' + m.params.entry.text)
  if (m.method === 'Runtime.consoleAPICalled') errs.push('C.' + m.params.type + ': ' + m.params.args.map(a=>a.value??a.description??'').join(' '))
})
const send = (m,p) => new Promise(res => { const i=++id; waits.set(i,res); ws.send(JSON.stringify({id:i,method:m,params:p||{}})) })
const evalJS = async e => (await send('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value

await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable')
// 在页面加载**之前**装一个 hook，把挂在 window 上的报错抓下来
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `window.__errs=[]; window.addEventListener('error',e=>window.__errs.push('onerror: '+(e.message||e.error)));
           window.addEventListener('unhandledrejection',e=>window.__errs.push('rej: '+e.reason));` })
await send('Page.navigate', { url: BASE + '/' })
await sleep(4500)

console.log('=== window.__errs ==='); console.log(String(await evalJS('JSON.stringify(window.__errs)')))
console.log('=== CDP 抓到的 ==='); console.log(errs.join('\n') || '(无)')
console.log('\n=== #root 有多少子节点 ===')
console.log(String(await evalJS('document.getElementById("root") ? document.getElementById("root").children.length : "root 不存在"')))
console.log('\n=== #root innerHTML 前 600 ===')
console.log(String(await evalJS('(document.getElementById("root")||{}).innerHTML?.slice(0,600) || "(空)"')))
console.log('\n=== body innerText 前 200 ===')
console.log(String(await evalJS('document.body.innerText.slice(0,200)')))
ws.close(); proc.kill()
