import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const logDir = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\logs\\nowindow-debug'
mkdirSync(logDir, { recursive: true })
writeFileSync(join(logDir, 'popups.jsonl'), '')
writeFileSync(join(logDir, 'watch.ps.log'), '')

const tools = new Map()
const ctx = {
  tools: { register: d => tools.set(d.name, d), get: n => tools.get(n) },
  systemPrompt: { section: () => {} },
  logger: { warn: (...a) => console.log('WARN', ...a) },
}
const plugin = await import('./index.js')
plugin.apply(ctx, { autoStart: false, logDir, intervalMs: 40 })

const show = label => {
  console.log(`\n===== ${label} =====`)
  const raw = existsSync(join(logDir, 'popups.jsonl')) ? readFileSync(join(logDir, 'popups.jsonl'), 'utf8') : '(no file)'
  console.log(raw.trim() === '' ? '(empty)' : raw.trim())
  const plog = readFileSync(join(logDir, 'watch.ps.log'), 'utf8')
  if (plog.trim() !== '') console.log(`--- ps log ---\n${plog.trim()}`)
}

const watch = tools.get('nowindow_watch')
const started = await watch.execute({ action: 'start' })
console.log('start ->', started.running, 'pid', started.pid)

console.log('\n### 观察 75 秒，抓真实弹窗 ###')
for (let i = 1; i <= 5; i++) {
  await new Promise(r => setTimeout(r, 15000))
  show(`第 ${i * 15} 秒`)
}

const vbs = join(logDir, 'flash.vbs')
writeFileSync(vbs, 'Set s = CreateObject("WScript.Shell")\r\ns.Run "cmd.exe /c timeout 1", 1, False\r\n')
spawn('wscript.exe', ['//Nologo', vbs], { windowsHide: true, stdio: 'ignore' })
await new Promise(r => setTimeout(r, 4000))
show('对照：故意造的 1 秒可见 cmd 窗口')

spawn('powershell.exe', ['-NoProfile', '-Command', 'exit'], { windowsHide: true, stdio: 'ignore' })
await new Promise(r => setTimeout(r, 2500))
show('对照：windowsHide 拉的 powershell（应无捕获）')

await watch.execute({ action: 'stop' })
await new Promise(r => setTimeout(r, 800))
show('after stop')
