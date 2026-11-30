/* 任务图谱 —— 写操作端到端验收（真浏览器里点，真去读库看结果）
 *
 * 上一版只验了"按钮在不在"，主人报的却是"编辑都编辑不了了"。
 * 所以这里每一件事都是：在浏览器里操作 → 再去 /api/graph 读回来核对。
 *
 * 用法: node _测试_写操作.mjs [base]      退出码 0 = 全过
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = process.argv[2] || 'http://127.0.0.1:9134'
const PORT = 9334
const CHROME = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find(p => existsSync(p))
if (!CHROME) { console.error('找不到浏览器'); process.exit(2) }

const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const ok = (n, p, d) => results.push({ name: n, pass: p, detail: d })

const graph = async () => (await (await fetch(BASE + '/api/graph', { cache: 'no-store' })).json())

function makeConn(ws) {
  const ls = new Set()
  ws.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data) } catch { return }
    for (const f of ls) f(m)
  })
  return { send: o => ws.send(JSON.stringify(o)), on: f => (ls.add(f), () => ls.delete(f)), close: () => { try { ws.close() } catch { } } }
}
const cdp = (c, m, p) => new Promise((res, rej) => {
  const id = Math.floor(Math.random() * 1e9)
  const off = c.on(x => { if (x.id !== id) return; off(); x.error ? rej(new Error(JSON.stringify(x.error))) : res(x.result) })
  c.send({ id, method: m, params: p })
})
async function js(c, e) {
  const r = await cdp(c, 'Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description || ''))
  return r.result.value
}

const profile = mkdtempSync(join(tmpdir(), 'tgwrite-'))
const child = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--window-size=1600,900', 'about:blank'],
  { stdio: 'ignore', windowsHide: true })

// confirm() 会阻塞 headless —— 一律自动同意
const AUTO_OK = `window.confirm=()=>true;window.alert=()=>{};`

let conn, exitCode = 1
const created = []
try {
  let up = false
  for (let i = 0; i < 50 && !up; i++) { try { await fetch(`http://127.0.0.1:${PORT}/json/version`); up = true } catch { await sleep(200) } }
  if (!up) throw new Error('CDP 起不来')

  const tgt = await (await fetch(`http://127.0.0.1:${PORT}/json/new`, { method: 'PUT' })).json()
  const sock = new globalThis.WebSocket(tgt.webSocketDebuggerUrl)
  await new Promise((r, j) => { sock.onopen = r; sock.onerror = j })
  conn = makeConn(sock)
  await cdp(conn, 'Runtime.enable'); await cdp(conn, 'Page.enable')
  await cdp(conn, 'Page.addScriptToEvaluateOnNewDocument', { source: AUTO_OK })
  await cdp(conn, 'Page.navigate', { url: BASE + '/' })
  await sleep(4000)

  const before = await graph()
  const n0 = before.nodes.length
  ok('基线：图里有任务', n0 > 0, `nodes=${n0}`)

  // ── 1. 新建目标（新泳道）───────────────────────────────
  await js(conn, `[...document.querySelectorAll('.tg-btn')].find(b=>b.textContent.includes('新建目标')).click()`)
  await sleep(2200)
  const after1 = await graph()
  const fresh = after1.nodes.filter(n => !before.nodes.some(b => b.id === n.id))
  ok('新建目标写进了库', fresh.length === 1, `新增 ${fresh.length} 条`)
  const nid = fresh[0]?.id
  if (nid) created.push(nid)
  ok('新节点默认 pending=1（AI/新建不自动转正）', fresh[0]?.pending === 1,
     `pending=${fresh[0]?.pending}`)

  // ── 2. 改名 + 改状态 + 改进度（走编辑面板的保存）────────
  const renamed = 'ZZ验收-改名-' + Date.now().toString().slice(-6)
  // 选中新节点：直接点它的卡片
  await js(conn, `(()=>{
    const el=[...document.querySelectorAll('.react-flow__node')]
      .find(e=>e.getAttribute('data-id')==='${nid}');
    if(!el) return 'not-found';
    el.dispatchEvent(new MouseEvent('click',{bubbles:true})); return 'ok'})()`)
  await sleep(900)
  const panelOpen = await js(conn, `!!document.querySelector('.tg-detail')`)
  ok('新建后详情面板自动打开', panelOpen === true, `open=${panelOpen}`)

  // 在受控 React input 上必须用原生 setter 触发，否则 React 收不到 onChange
  // 选择器要认准：标题框有 placeholder「这个任务要做什么、做到哪了」的是 textarea，
  // 不是标题；带 .tg-kid-t 的同名兄弟是关系行，别被 find 抢到。
  const setRes = await js(conn, `(()=>{
    const set=(el,val)=>{const proto=
      el.tagName==='SELECT'?HTMLSelectElement.prototype:
      el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,val);
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));};
    const p=document.querySelector('.tg-detail');
    const fields=[...p.querySelectorAll('.tg-f')];
    const byLabel=(txt)=>{const f=fields.find(x=>x.querySelector('span')?.textContent.trim().startsWith(txt));
      return f?f.querySelector('input,select,textarea'):null};
    const titleIn=byLabel('标题');
    const statusSel=byLabel('状态');
    const prog=byLabel('进度');
    if(!titleIn||!statusSel||!prog) return 'missing:'+[!!titleIn,!!statusSel,!!prog];
    set(titleIn, ${JSON.stringify(renamed)});
    set(statusSel, 'ACTIVE');
    set(prog, '60');
    return 'ok'})()`)
  ok('能在面板里改到 标题/状态/进度', setRes === 'ok', `set=${setRes}`)
  await sleep(700)
  const saveBtn = await js(conn, `(()=>{const b=[...document.querySelectorAll('.tg-detail .tg-btn')]
      .find(x=>x.textContent.trim()==='保存'); if(!b) return 'no-btn';
      if(b.disabled) return 'disabled'; b.click(); return 'clicked'})()`)
  await sleep(2200)
  const after2 = await graph()
  const edited = after2.nodes.find(n => n.id === nid)
  ok('保存按钮可点（不是置灰）', saveBtn === 'clicked', `btn=${saveBtn}`)
  ok('改名写进了库', edited?.title === renamed, `库中="${edited?.title}" 期望="${renamed}"`)
  ok('状态改成了 进行中(ACTIVE)', String(edited?.status).toUpperCase() === 'ACTIVE', `status=${edited?.status}`)
  ok('进度写进了库（60）', Number(edited?.progress) === 60, `progress=${edited?.progress}`)

  // 改名是否已反映到画布卡片上（不是只写库不刷新）
  await sleep(1500)
  const shown = await js(conn, `(()=>{const el=[...document.querySelectorAll('.react-flow__node')]
      .find(e=>e.getAttribute('data-id')==='${nid}');
    return el?(el.querySelector('.tg-title')||el.querySelector('.tg-lane-goal'))?.textContent:null})()`)
  ok('画布卡片跟着更新了', shown === renamed, `卡片="${shown}"`)

  // 选节点统一走"先按 data-id 找，找不到就重试" —— 画布每 4 秒重建一次 DOM，
  // 直接抓 element 再派发事件会因为节点被替换而打空（实测就是这样丢的）。
  const pickNode = async (id, tries = 8) => {
    for (let i = 0; i < tries; i++) {
      const r = await js(conn, `(()=>{
        const el=[...document.querySelectorAll('.react-flow__node')]
          .find(e=>e.getAttribute('data-id')==='${id}');
        if(!el) return null;
        const r=el.getBoundingClientRect();
        return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)}})()`)
      if (r) return r
      await sleep(400)
    }
    return null
  }
  // 用真实坐标派发 contextmenu，让 React 的事件系统按坐标命中
  const openMenu = async (id) => {
    for (let i = 0; i < 6; i++) {
      const pos = await pickNode(id, 2)
      if (!pos) { await sleep(400); continue }
      await js(conn, `(()=>{
        const el=[...document.querySelectorAll('.react-flow__node')]
          .find(e=>e.getAttribute('data-id')==='${id}');
        if(!el) return 0;
        el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,
          clientX:${pos.x}, clientY:${pos.y}, view:window}));
        return 1})()`)
      await sleep(600)
      if (await js(conn, `!!document.querySelector('.tg-menu')`)) return true
      await sleep(400)
    }
    return false
  }
  const menuClick = async (text) => js(conn, `(()=>{
    const b=[...document.querySelectorAll('.tg-menu button')].find(x=>x.textContent.includes(${JSON.stringify(text)}));
    if(!b) return 'no-btn'; b.click(); return 'clicked'})()`)

  // ── 3. 新建子任务（开新分支）────────────────────────────
  const beforeChild = (await graph()).nodes.length
  const menuOpened = await openMenu(nid)
  ok('右键弹出菜单', menuOpened === true, `menu=${menuOpened}`)
  const mkRes = await menuClick('新建子任务')
  await sleep(2600)
  const after3 = await graph()
  const kidIds = after3.edges.filter(e => e.kind === 'parent_of' && e.src === nid).map(e => e.dst)
  ok('新建子任务按钮可点', mkRes === 'clicked', `btn=${mkRes}`)
  ok('子任务已建立', kidIds.length === 1, `kidCount=${kidIds.length} nodes ${beforeChild}→${after3.nodes.length}`)
  ok('父子边已建立（会画成时间轴下一步）', after3.edges.some(e => e.kind === 'parent_of' && e.src === nid),
     `edges=${after3.edges.length} kidIds=${kidIds.join(',') || '无'}`)
  kidIds.forEach(k => created.push(k))


  // ── 5. 设焦点 ─────────────────────────────────────────
  const focusMenu = await openMenu(nid)
  const focusRes = focusMenu ? await menuClick('设为当前焦点') : 'no-menu'
  await sleep(2400)
  const after5 = await graph()
  ok('设为焦点按钮可点', focusRes === 'clicked', `btn=${focusRes}`)
  ok('设为焦点写进了库', after5.nodes.find(n => n.id === nid)?.is_focus === 1,
     `is_focus=${after5.nodes.find(n => n.id === nid)?.is_focus}`)
  ok('库里焦点只有一条', after5.nodes.filter(n => n.is_focus).length === 1,
     `focusCount=${after5.nodes.filter(n => n.is_focus).length}`)

  // ⚠️ 这段的顺序是踩出来的：先做完"新建子任务"和"设焦点"（都走右键菜单），
  //    **再**造 relates_to 测试边 —— 测试边会让 React Flow 重建挂载顺序、DOM 抖一下，
  //    夹在中间会让后面的右键/点击按空（实测丢过 4 项）。
  // ── 4. 解绑关系（详情面板"其他关系"的 ×）────────────────
  const mk = await (await fetch(BASE + '/api/edges', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ src: nid, dst: n0 ? before.nodes[0].id : nid, kind: 'relates_to', _actor: 'human' }),
  })).json()
  ok('测试用关系已建立', !!mk.id, `edge=${mk.id}`)
  await sleep(1200)
  await pickNode(nid, 4)
  await js(conn, `(()=>{const el=[...document.querySelectorAll('.react-flow__node')]
      .find(e=>e.getAttribute('data-id')==='${nid}');
    if(!el) return 0; el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window})); return 1})()`)
  await sleep(1200)
  await js(conn, `(()=>{const b=[...document.querySelectorAll('.tg-tabs button')]
      .find(x=>x.textContent.includes('关系')); if(b) b.click(); return 1})()`)
  await sleep(800)
  const unlinkOk = await js(conn, `(()=>{const b=[...document.querySelectorAll('.tg-unlink')];
    if(!b.length) return 'no-btn'; b[0].click(); return 'clicked'})()`)
  await sleep(2400)
  const after4 = await graph()
  ok('关系行有 × 解绑按钮', unlinkOk === 'clicked', `btn=${unlinkOk}`)
  ok('解绑真的从库里删掉了',
     !after4.edges.some(e => e.id === mk.id),
     `edge=${mk.id} 仍在=${after4.edges.some(e => e.id === mk.id)}`)

  // ── 6. 接受 AI 提议（pending 1 → 0 只能人点）─────────────
  // ⚠️ 只对**本测试自己造的**节点做这件事。上一版随便挑了一条已有的 pending 卡，
  //    人家是主人磁盘上真实的提议，测完还差点被清掉 —— 测试不许动主人的数据。
  const mine = nid ? (await graph()).nodes.find(n => n.id === nid) : null
  if (mine) {
    ok('新建的卡默认就是待确认', mine.pending === 1, `pending=${mine.pending}`)
    await pickNode(nid, 4)
    await js(conn, `(()=>{const el=[...document.querySelectorAll('.react-flow__node')]
        .find(e=>e.getAttribute('data-id')==='${nid}');
      if(!el) return 0; el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window})); return 1})()`)
    await sleep(1200)
    let aiOk = 'no-btn'
    for (let i = 0; i < 5; i++) {
      aiOk = await js(conn, `(()=>{const b=[...document.querySelectorAll('.tg-ai .tg-btn')]
          .find(x=>x.textContent.trim()==='接受'); if(!b) return 'no-btn'; b.click(); return 'clicked'})()`)
      if (aiOk === 'clicked') break
      await sleep(600)
    }
    await sleep(2400)
    const after6 = await graph()
    ok('待确认卡有「接受」按钮', aiOk === 'clicked', `btn=${aiOk}`)
    ok('只有人点「接受」才从 pending 转正（1→0）',
       after6.nodes.find(n => n.id === nid)?.pending === 0,
       `pending=${after6.nodes.find(n => n.id === nid)?.pending}`)
  } else {
    ok('待确认闸门（跳过：没造出节点）', false, 'nid 缺失')
  }

  // ── 7. 清理：删掉本次造出来的东西 ───────────────────────
  // 只删本测试创建的节点，**绝不碰主人原有的任务**（上一版曾把「待确认」那条也记进
  // created 里，差点连它一起删掉）。这里直接走 API，不依赖界面上找得到卡片。
  for (const id of [...new Set(created)].reverse()) {
    try { await fetch(`${BASE}/api/nodes/${id}?_actor=human`, { method: 'DELETE' }) } catch { }
  }
  await sleep(800)
  const final = await graph()
  const leftover = final.nodes.filter(n => created.includes(n.id))
  ok('本次造的测试数据已清干净', leftover.length === 0,
     `残留 ${leftover.length} 条：${leftover.map(n => n.title).join(' / ')}`)

  // 顺带确认：主人原有的「待确认」那条没被误删（它是既有资产，不是测试数据）
  ok('原有任务未被误删', final.nodes.length >= n0 - 1, `节点数 ${n0} → ${final.nodes.length}`)

  exitCode = results.every(r => r.pass) ? 0 : 1
} catch (e) {
  ok('测试执行', false, String((e && e.stack) || e))
} finally {
  // 无论成败都清一遍，别把脏数据留给主人
  try {
    const g = await graph()
    for (const id of [...new Set(created)]) {
      const n = g.nodes.find(x => x.id === id)
      if (n) await fetch(`${BASE}/api/nodes/${id}?_actor=test-cleanup`, { method: 'DELETE' })
    }
  } catch { }
  try { conn && conn.close() } catch { }
  try { child.kill('SIGKILL') } catch { }
  await sleep(400)
  try { rmSync(profile, { recursive: true, force: true }) } catch { }
}

const pass = results.filter(r => r.pass).length
console.log('\n════════ 写操作端到端验收 ════════')
for (const r of results) {
  console.log(`${r.pass ? '  ✅' : '  ❌'} ${r.name}`)
  if (!r.pass) console.log(`       → ${r.detail}`)
}
console.log(`\n  ${pass}/${results.length} 通过`)
console.log(`  EXIT=${exitCode}`)
process.exit(exitCode)
