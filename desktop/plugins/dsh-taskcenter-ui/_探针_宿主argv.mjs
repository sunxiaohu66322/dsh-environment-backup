// 连真正 host 进程（9230）的 inspector，问 argv / cwd / 裸名 import
const info = await (await fetch('http://127.0.0.1:9230/json/list')).json();
const main = info.find((t) => t.type === 'node') || info[0];
const ws = new WebSocket(main.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let mid = 0; const pend = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const ev = async (expr) => {
  const r = await new Promise((res) => { const i = ++mid; pend.set(i, res); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: `(async () => { try { return 'R::' + await (${expr}); } catch (e) { return 'E::' + (e && (e.message || e)); } })()`, returnByValue: true, awaitPromise: true } })); });
  const rr = r.result || r;
  if (rr.exceptionDetails) return 'EXC: ' + (rr.exceptionDetails.exception?.description || rr.exceptionDetails.text).slice(0, 600);
  const v = rr.result?.value;
  return typeof v === 'string' ? v : 'RAW:' + JSON.stringify(rr.result).slice(0, 300);
};
console.log('argv:', await ev(`JSON.stringify(process.argv)`));
console.log('cwd:', await ev(`process.cwd()`));
console.log('DSH_HOME env:', await ev(`String(process.env.DSH_HOME)`));
ws.close();
