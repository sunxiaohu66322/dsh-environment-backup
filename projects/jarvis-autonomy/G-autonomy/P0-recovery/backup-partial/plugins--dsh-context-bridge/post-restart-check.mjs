// 重启后自检 —— 我（写这个脚本的会话）会在重启时被自己杀掉，
// 所以"插件到底有没有真的加载"这件事必须由别人来回答。
// 这个脚本就是那个"别人"：它只读，不写任何配置，跑完把结论落到 json 给人看。
//
// 用法：node post-restart-check.mjs
// 判据：不是"文件在不在"，是"9171 上有没有真的有人在听"。

const PORT = 9171
const BASE = `http://127.0.0.1:${PORT}`

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

async function getJson(path, timeoutMs = 3000) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(`${BASE}${path}`, { signal: ctl.signal })
    const text = await res.text()
    return { status: res.status, text, json: safeParse(text) }
  } finally {
    clearTimeout(timer)
  }
}

function safeParse(t) {
  try { return JSON.parse(t) } catch { return null }
}

// 让 Node 在连不上时干脆利落地失败，而不是挂着等 75 秒
process.on('unhandledRejection', (e) => {
  console.error('未处理的拒绝：', e?.message ?? e)
})

console.log(`\n=== Context Bridge 重启后自检 @ ${new Date().toISOString()} ===\n`)

// ── 1. 端口是否有人听 ─────────────────────────────────────────────
console.log('【1】插件是否真的挂上了')
let health = null
try {
  health = await getJson('/health')
  const ok = health.status === 200 && health.json?.service === 'context-bridge'
  record('9171 有人监听且自报是 context-bridge 本体', ok, `status=${health.status} body=${health.text.slice(0, 120)}`)
} catch (e) {
  record('9171 有人监听且自报是 context-bridge 本体', false, `${e.name}: ${e.message}`)
  console.log('\n  ⇒ 结论：插件没有加载。重启没生效，或被别的进程占了端口。')
  console.log('    排查：① 重启的实例是不是装了插件的那个（DSH_HOME=I:\\DSHHome）')
  console.log('          ② 9171 是否被别的程序占用')
  console.log('          ③ I:\\DSHHome\\profiles\\desktop\\package.json 的 bundles 里有没有它')
}

// ── 2. 三个端点是否都在 ───────────────────────────────────────────
if (health?.status === 200) {
  console.log('\n【2】三个端点是否都活着')
  try {
    const st = await getJson('/state')
    record('能取回页面（悬浮窗可访问）', st.status === 200 && st.text.includes('<'), `${st.text.length} 字节`)
  } catch (e) {
    record('能取回页面（悬浮窗可访问）', false, e.message)
  }
  try {
    const p = await getJson('/prompts')
    const ok = p.status === 200 && p.json && typeof p.json === 'object'
    record('Prompt 配置接口可达', ok, ok ? `键=${Object.keys(p.json).join(',')}` : p.text.slice(0, 80))
  } catch (e) {
    record('Prompt 配置接口可达', false, e.message)
  }
}

// ── 3. 工具注册（读插件日志，不自称）─────────────────────────────
console.log('\n【3】tools / systemPrompt 注入（从插件自己的落盘痕迹读）')
try {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const logDir = path.resolve(import.meta.dirname, 'context-bridge-data')
  if (fs.existsSync(logDir)) {
    const files = fs.readdirSync(logDir)
    record('数据目录已建立', files.length > 0, files.join(', '))
  } else {
    record('数据目录已建立', false, `未见 ${logDir}（插件可能还没被任何请求触发）`)
  }
} catch (e) {
  record('数据目录已建立', false, e.message)
}

// ── 汇总 ─────────────────────────────────────────────────────────
const pass = results.filter((r) => r.ok).length
const all = results.length
console.log(`\n=== ${pass}/${all} ===`)
console.log(
  pass === all
    ? '✅ 插件已在真环境加载 —— 可以进第 2–5 步验收。'
    : '❌ 有项未过，见上。'
)

try {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const out = path.resolve(import.meta.dirname, 'post-restart-check.json')
  fs.writeFileSync(
    out,
    JSON.stringify({ at: new Date().toISOString(), port: PORT, pass, all, results }, null, 2),
    'utf8'
  )
  console.log(`\n结论已落盘：${out}`)
} catch (e) {
  console.error('落盘失败：', e.message)
}

process.exit(pass === all ? 0 : 1)
