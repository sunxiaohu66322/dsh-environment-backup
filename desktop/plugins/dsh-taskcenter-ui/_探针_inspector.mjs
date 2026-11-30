// v2：显式串化拿 A/B 结果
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
console.log('A 模块执行:', await ev(`import('file:///I:/DSHHome/profiles/desktop/node_modules/@local/dsh-taskcenter-ui/lib/index.js').then(m => 'LOADED ' + Object.keys(m).join(','), e => 'IMPORT-FAIL ' + (e && (e.message || e)))`));
console.log('B 解析(exe基准):', await ev(`import('module').then(({ createRequire }) => { try { return 'resolved ' + createRequire(process.execPath).resolve('@local/dsh-taskcenter-ui'); } catch (e) { return 'FAIL ' + e.message; } })`));
console.log('C 解析(宿主app基准):', await ev(`import('module').then(({ createRequire }) => { try { return 'resolved ' + createRequire('J:/SimonApp/AI-Workspace/deepseek-harness/apps/desktop/.desktop-build/development/project/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js').resolve('@local/dsh-taskcenter-ui'); } catch (e) { return 'FAIL ' + e.message; } })`));
console.log('D 对照 nowindow(exe基准):', await ev(`import('module').then(({ createRequire }) => { try { return 'resolved ' + createRequire(process.execPath).resolve('@local/dsh-nowindow'); } catch (e) { return 'FAIL ' + e.message; } })`));
ws.close();
