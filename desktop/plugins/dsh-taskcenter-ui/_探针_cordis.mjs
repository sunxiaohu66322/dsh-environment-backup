// 摸 host 进程内的 cordis 运行时状态
const info = await (await fetch('http://127.0.0.1:9230/json/list')).json();
const main = info.find((t) => t.type === 'node') || info[0];
const ws = new WebSocket(main.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let mid = 0; const pend = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const ev = async (expr) => {
  const r = await new Promise((res) => { const i = ++mid; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: `(async () => { try { return 'R::' + await (${expr}); } catch (e) { return 'E::' + (e && (e.message || e)); } })()`, returnByValue: true, awaitPromise: true } })); });
  const rr = r.result || r;
  if (rr.exceptionDetails) return 'EXC: ' + (rr.exceptionDetails.exception?.description || rr.exceptionDetails.text).slice(0, 900);
  const v = rr.result?.value;
  return typeof v === 'string' ? v : 'RAW:' + JSON.stringify(rr.result).slice(0, 400);
};
console.log('globals:', await ev(`Object.keys(globalThis).filter(k => !['global','process','Buffer','console','setTimeout','setInterval','setImmediate','clearTimeout','clearInterval','clearImmediate','queueMicrotask','structuredClone','atob','btoa','performance','fetch','crypto','navigator','location','window','self','top','parent','frames','closed','length','external','origin','name','customElements','localStorage','sessionStorage','onerror','onbeforeunload','event','require','module','exports','__dirname','__filename'].includes(k) && typeof globalThis[k] !== 'undefined').slice(0,50).join(',')`));
console.log('cwd 找 entry 文件:', await ev(`import('node:fs').then(fs => fs.readdirSync('I:/DSHHome/profiles/desktop').join(','))`));
console.log('裸名 import 复现:', await ev(`import('@local/dsh-taskcenter-ui/lib/index.js').then(m => 'LOADED ' + Object.keys(m).join(','), e => 'IMPORT-FAIL ' + (e && (e.code || '') + ' ' + (e.message || e)).slice(0,400))`));
ws.close();
