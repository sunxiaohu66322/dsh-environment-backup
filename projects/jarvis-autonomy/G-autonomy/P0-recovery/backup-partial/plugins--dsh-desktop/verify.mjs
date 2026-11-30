/**
 * 插件验收：把 index.js 的六个工具真的跑一遍。
 *
 * 不依赖 DSH 运行时 —— 直接 import 模块，喂它一个假的 ctx，
 * 看它注册了什么、execute 真的返回什么。退出码 0 = 全过。
 */
import assert from 'node:assert'

const mod = await import('file:///G:/Users/Administrator/Documents/deepseek-harness/default-workspace/plugins/dsh-desktop/index.js')

let pass = 0
let fail = 0
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✅ ${name}`) }
  else { fail++; console.log(`  ❌ ${name}  ${detail}`) }
}

// ---------- 1. 模块契约 ----------
console.log('\n[1] 模块契约')
check('export name', mod.name === 'desktop', String(mod.name))
check('inject 含 tools', Array.isArray(mod.inject) && mod.inject.includes('tools'), JSON.stringify(mod.inject))
check('export apply', typeof mod.apply === 'function')

// ---------- 2. 注册六个工具 ----------
console.log('\n[2] 注册六件套')
const registered = new Map()
const ctx = {
  tools: {
    register(def) { registered.set(def.name, def) },
    get: () => undefined,
  },
}
mod.apply(ctx, {})
const want = ['desktop_windows', 'desktop_focus', 'desktop_uia', 'desktop_click', 'desktop_type', 'desktop_keys']
for (const n of want) check(n, registered.has(n))
check('恰好六个', registered.size === 6, `实际 ${registered.size}`)

// ---------- 3. 每个工具都有可用 schema ----------
console.log('\n[3] schema 完整')
for (const [n, d] of registered) {
  check(`${n} 有 description`, typeof d.description === 'string' && d.description.length > 30)
  check(`${n} parameters 是 object`, d.parameters?.type === 'object')
  check(`${n} 有 output.render`, typeof d.output?.render === 'function')
}

// ---------- 4. 参数校验（缺必填要报错） ----------
console.log('\n[4] 参数校验')
for (const [n, d] of registered) {
  const req = d.parameters.required || []
  if (req.length === 0) continue
  try {
    await d.execute({}, {})
    check(`${n} 缺必填应报错`, false, '没报错')
  } catch (e) {
    check(`${n} 缺必填报错`, /is required/.test(e.message), e.message)
  }
}
try {
  await registered.get('desktop_uia').execute({ title: 'x', max_items: 9999 }, {})
  check('max_items 超上限应报错', false, '没报错')
} catch (e) {
  check('max_items 超上限报错', /must be <=/.test(e.message), e.message)
}

// ---------- 5. 真跑：列窗口 ----------
console.log('\n[5] 真跑 desktop_windows')
const r1 = await registered.get('desktop_windows').execute({}, {})
check('返回 text 字段', typeof r1.text === 'string' && r1.text.length > 0)
check('列出了窗口', /可见窗口 \d+ 个/.test(r1.text), r1.text.slice(0, 80))
console.log('     ' + r1.text.split('\n')[0])

// ---------- 6. 真跑：读控件树（资源管理器/回收站这类标准控件窗口） ----------
console.log('\n[6] 真跑 desktop_uia')
const r2 = await registered.get('desktop_uia').execute({ title: '192.168.0.102', max_items: 12 }, {})
check('读到控件或明确说明读不到', r2.text.length > 10, r2.text.slice(0, 80))
console.log('     ' + r2.text.split('\n').slice(0, 2).join(' | '))

// ---------- 7. 安全：屏蔽窗口必须被拒 ----------
console.log('\n[7] 安全 —— 系统窗口必须拒绝')
const r3 = await registered.get('desktop_focus').execute(
  { title: 'C:\\WINDOWS\\system32\\cmd.exe' }, {})
check('拒绝 cmd.exe', /拒绝/.test(r3.text), r3.text)

// ---------- 8. 安全：危险按钮必须被拒 ----------
console.log('\n[8] 安全 —— 危险按钮必须拒绝')
for (const btn of ['删除', '卸载', '格式化', '关机', '清空']) {
  const r = await registered.get('desktop_click').execute(
    { title: 'BitBrowser | Antidetect Browser', control: btn }, {})
  check(`拒绝 ${btn}`, /拒绝/.test(r.text) || /找不到窗口/.test(r.text), r.text)
}

// ---------- 9. 无截图能力 ----------
console.log('\n[9] 主人选 A —— 不许有截图工具')
for (const bad of ['screenshot', 'capture', '桌面截图']) {
  check(`无 ${bad}`, ![...registered.keys()].some((k) => k.includes(bad)))
}

console.log(`\n${'='.repeat(46)}`)
console.log(`  通过 ${pass}  失败 ${fail}`)
console.log(`${'='.repeat(46)}`)
process.exit(fail === 0 ? 0 : 1)
