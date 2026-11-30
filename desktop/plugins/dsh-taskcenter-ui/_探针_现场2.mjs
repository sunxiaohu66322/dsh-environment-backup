// CDP 现场探针：连渲染调试口 19222，查 taskcenter 按钮与 handoff 按钮归属
const list = await (await fetch('http://127.0.0.1:19222/json/list')).json();
const page = list.find(t => t.type === 'page');
if (!page) { console.log('无 page 目标'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pend = {};
const send = (method, params) => new Promise(res => { id++; pend[id] = res; ws.send(JSON.stringify({ id, method, params })); });
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && pend[d.id]) { pend[d.id](d.result); delete pend[d.id]; } };
await new Promise(r => ws.onopen = r);
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.result ? r.result.value : '(no value)'; };

console.log('== taskcenter 痕迹 ==');
console.log('client script 注入:', await ev(`Array.from(document.scripts).map(s=>s.src).filter(s=>s.includes('taskcenter')).join(',') || '(无)'`));
console.log('浮窗/面板 DOM:', await ev(`document.body.innerHTML.includes('tcx-')`));
console.log('进度按钮:', await ev(`(() => { const b = Array.from(document.querySelectorAll('button,[role=button]')).find(x => (x.title || x.textContent || '').includes('进度') || (x.title || x.textContent || '').includes('📈')); return b ? JSON.stringify({ text: (b.title || b.textContent || '').slice(0, 30), plugin: b.closest('[data-dsh-plugin]') ? b.closest('[data-dsh-plugin]').getAttribute('data-dsh-plugin') : '(本体)' }) : '(没找到)'; })()`));

console.log('== handoff 按钮归属 ==');
console.log(await ev(`(() => { const hits = Array.from(document.querySelectorAll('button,[role=button],a,[title]')).filter(x => { const t = ((x.title || '') + (x.textContent || '')).toLowerCase(); return t.includes('handoff') || t.includes('交接'); }).slice(0, 5).map(x => ({ text: (x.title || x.textContent || '').trim().slice(0, 40), plugin: x.closest('[data-dsh-plugin]') ? x.closest('[data-dsh-plugin]').getAttribute('data-dsh-plugin') : '(本体)', cls: String(x.className || '').slice(0, 50) })); return JSON.stringify(hits, null, 1); })()`));

console.log('== 插件清单（全局变量或 manifest 线索） ==');
console.log('已装载插件数据:', await ev(`(() => { const keys = Object.keys(window).filter(k => k.toLowerCase().includes('plugin') || k.toLowerCase().includes('dsh')); return JSON.stringify(keys.slice(0, 20)); })()`));
ws.close(); process.exit(0);
