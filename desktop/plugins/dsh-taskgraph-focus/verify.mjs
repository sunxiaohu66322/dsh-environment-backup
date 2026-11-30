/* 焦点插件的自检：不装进 DSH 也能验的纯函数部分。
 * 判据：三种情形（正常 / 服务不通 / 从未取到）都必须产出**可读且不误导**的文本。
 */
import { toSnapshot, renderFocus, loadCache } from './lib/index.js'

const results = []
const check = (name, pass, detail) => { results.push({ name, pass, detail }) }

// ── ① 正常payload ──
const ctxPayload = {
  focus: { id: 'm-007', title: '任务地图服务（端口 9133）' },
  pending_count: 4,
  open_count: 39,
  recent: [
    { title: '白底主题 + 卡片磁性吸附', category: '本次会话' },
    { title: '开机自启（计划任务）', category: '本次会话' },
    { title: '报.py 一行命令上报工具', category: '本次会话' },
    { title: '第四条不该出现', category: 'x' },
  ],
}
const snap = toSnapshot(ctxPayload)
check('toSnapshot 抓焦点标题', snap.focus?.title === '任务地图服务（端口 9133）', snap.focus?.title)
check('toSnapshot 数字正确', snap.pending === 4 && snap.open === 39, `pending=${snap.pending} open=${snap.open}`)
check('recent 只留 3 条', snap.recent.length === 3, `实际 ${snap.recent.length}`)
check('长标题被截到 60', snap.recent.every((r) => r.title.length <= 60), 'ok')

const t1 = renderFocus(snap)
check('正文含焦点', t1.includes('任务地图服务（端口 9133）'), '')
check('正文含待确认数', t1.includes('**4**'), '')
check('正文声明只有人能转正', t1.includes('只有人在画布上点「接受」才转正'), '')
check('正文给出上报命令', t1.includes('报.py'), '')

// ── ② 服务不通（snapshot = null）──
const t2 = renderFocus(null)
check('null 时仍返回可读文本', typeof t2 === 'string' && t2.length > 40, `${t2.length} 字符`)
check('null 时明说焦点不明', t2.includes('焦点不明'), '')
check('null 时不编造任务', !t2.includes('⚠️ ⚠️') && !/m-\d+/.test(t2), '无伪造 id')

// ── ③ 空焦点（有服务但没设焦点）──
const snap3 = toSnapshot({ focus: null, pending_count: 0, open_count: 5, recent: [] })
const t3 = renderFocus(snap3)
check('无焦点时提示怎么设', t3.includes('未设置'), '')
check('pending=0 时不显示确认段', !t3.includes('等你确认'), '')

// ── ④ 陈旧快照要标注 ──
const oldSnap = { ...snap, at: Date.now() - 30 * 60 * 1000 }
const t4 = renderFocus(oldSnap)
check('超过 5 分钟标注可能不通', t4.includes('服务可能不通'), '')

// ── ⑤ 缓存读取不该抛 ──
let threw = false
try { loadCache('Z:\\不存在的路径\\x.json') } catch { threw = true }
check('缓存读不到不抛异常', !threw, '')

console.log('')
let ok = 0
for (const r of results) {
  console.log(`  ${r.pass ? '✅' : '❌'} ${r.name}${r.detail ? '  —  ' + r.detail : ''}`)
  if (r.pass) ok++
}
console.log(`\n${ok}/${results.length} 通过`)
console.log('\n──── 正常情形渲染样例 ────')
console.log(renderFocus(snap))
console.log('──── 服务不通渲染样例 ────')
console.log(renderFocus(null))
process.exit(ok === results.length ? 0 : 1)
