import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const logDir = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\logs\\nowindow-capture'
mkdirSync(logDir, { recursive: true })
writeFileSync(join(logDir, 'popups.jsonl'), '')

const tools = new Map()
const ctx = {
  tools: { register: d => tools.set(d.name, d), get: n => tools.get(n) },
  systemPrompt: { section: () => {} },
  logger: { warn: () => {} },
}
const plugin = await import('./index.js')
plugin.apply(ctx, { autoStart: false, logDir, intervalMs: 40 })

const watch = tools.get('nowindow_watch')
await watch.execute({ action: 'clear' })
const started = await watch.execute({ action: 'start', mode: 'all' })
console.log('mode=all 采样已启动, pid', started.pid, 'mode', started.mode)

const read = () => {
  try {
    return readFileSync(join(logDir, 'popups.jsonl'), 'utf8').split(/\r?\n/)
      .filter(l => l.trim()).map(l => { try { return JSON.parse(l.replace(/^\uFEFF/, '')) } catch { return null } }).filter(Boolean)
  } catch { return [] }
}

const TOTAL = 120
for (let elapsed = 15; elapsed <= TOTAL; elapsed += 15) {
  await new Promise(r => setTimeout(r, 15000))
  const all = read()
  const fresh = all.filter(e => e.event === undefined && e.baseline !== true)
  console.log(`--- ${elapsed}s: 新增窗口 ${fresh.length} 条 ---`)
  for (const e of fresh.slice(-25)) {
    console.log(`  [${e.t}] ${e.cls} | ${e.exe} | title=${JSON.stringify(e.title)} | ${e.path || ''}`)
  }
}

await watch.execute({ action: 'stop' })
await new Promise(r => setTimeout(r, 800))

const all = read().filter(e => e.event === undefined)
const fresh = all.filter(e => e.baseline !== true)
const counts = new Map()
for (const e of fresh) {
  const key = `${e.cls} | ${e.exe} | ${JSON.stringify(e.title)}`
  counts.set(key, (counts.get(key) || 0) + 1)
}
console.log(`\n===== 汇总：启动前已存在 ${all.length - fresh.length} 个窗口；观察期内新出现 ${fresh.length} 次 =====`)
for (const [key, n] of [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40)) {
  console.log(`  ${String(n).padStart(3)}x  ${key}`)
}
const byExe = new Map()
for (const e of fresh) byExe.set(e.exe, (byExe.get(e.exe) || 0) + 1)
console.log('\n按进程：')
for (const [exe, n] of [...byExe.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${String(n).padStart(3)}x  ${exe}`)
}
