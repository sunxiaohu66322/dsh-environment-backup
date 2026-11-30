/**
 * Verification for the dsh-nowindow bundle. Run with plain node:
 *
 *   node verify.mjs
 *
 * It builds a fake plugin context (a real DSH is not needed), applies the
 * plugin, and checks three layers:
 *   1. wiring  — both tools and the routing section register.
 *   2. scan    — the static rules fire on fixtures and stay quiet on the fixed
 *                versions of the same files.
 *   3. watch   — the sampler really catches a window created by a console-less
 *                parent, and really stays quiet for a hidden spawn (the plugin
 *                must obey its own rule).
 *
 * The flash is generated with wscript.exe + a VBS `Run(..., 1, False)`: wscript
 * is a GUI-subsystem executable, so it has no console of its own, and every
 * console program it launches therefore gets a brand-new *visible* window —
 * the exact mechanism the plugin exists to expose, reproduced on demand and
 * without depending on Python.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const root = join(tmpdir(), `dsh-nowindow-verify-${process.pid}`)
const fixtures = join(root, 'fixtures')
const logDir = join(root, 'logs')
const failures = []

function record(ok, name, detail = '') {
  if (!ok) failures.push(name)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  — ${detail}`}`)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function fixture(name, body) {
  mkdirSync(fixtures, { recursive: true })
  writeFileSync(join(fixtures, name), body)
}

/**
 * Spawn a GUI-subsystem helper whose child asks for a visible console window.
 * `bWaitOnReturn = True` keeps wscript alive for the lifetime of the flash, so
 * the parent chain is walkable; a real launcher often exits within ~100 ms and
 * leaves only its PID in the chain.
 */
function flashWindow(seconds) {
  const vbs = join(root, `flash-${Math.random().toString(36).slice(2)}.vbs`)
  writeFileSync(vbs, `Set s = CreateObject("WScript.Shell")\r\ns.Run "cmd.exe /c timeout ${seconds}", 1, True\r\n`)
  spawn('wscript.exe', ['//Nologo', vbs], { windowsHide: true, stdio: 'ignore' })
  return seconds
}

/** Entries the sampler produced itself, not windows that predate it. */
const fresh = entries => entries.filter(entry => entry.event === undefined && entry.baseline !== true)

async function main() {
  rmSync(root, { recursive: true, force: true })
  mkdirSync(logDir, { recursive: true })

  // ---------------------------------------------------------------- wiring
  const tools = new Map()
  const sections = []
  const ctx = {
    tools: { register: def => tools.set(def.name, def), get: name => tools.get(name) },
    systemPrompt: { section: def => sections.push(def) },
    logger: { warn: () => {} },
  }
  const plugin = await import('./index.js')
  plugin.apply(ctx, { autoStart: false, logDir, intervalMs: 40, mode: 'console' })

  record(tools.has('nowindow_watch'), 'registers nowindow_watch')
  record(tools.has('nowindow_scan'), 'registers nowindow_scan')
  record(sections.length === 1 && sections[0].name === 'tool:nowindow', 'registers one routing section')
  const sectionText = sections[0]?.text({ scope: undefined }) ?? ''
  record(sectionText.includes('nowindow_watch') && sectionText.includes('CREATE_NO_WINDOW'),
    'routing section names the tool and the fix')

  // ------------------------------------------------------------------ scan
  fixture('bad.py', 'import subprocess\nsubprocess.Popen(["cmd", "/c", "echo hi"])\n')
  fixture('good.py', 'import subprocess\nsubprocess.Popen(["cmd"], creationflags=subprocess.CREATE_NO_WINDOW)\n')
  fixture('combo.py', 'import subprocess\nsubprocess.Popen(["cmd"], creationflags=subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS)\n')
  fixture('sshmove.py', "import subprocess\nsubprocess.Popen(['scp', src, dst], creationflags=0x08000000)\n")
  fixture('legacy.ps1', 'cmd.exe /c powershell.exe -WindowStyle Hidden -File watchdog.ps1\n')
  fixture('bad.js', "spawn('cmd', ['/c', 'echo hi'])\n")
  fixture('good.js', "spawn('cmd', ['/c', 'echo hi'], { windowsHide: true })\n")
  fixture('bad.ps1', 'Start-Process powershell -ArgumentList "-File x.ps1"\n')
  fixture('good.ps1', 'Start-Process powershell -WindowStyle Hidden -ArgumentList "-File x.ps1"\n')
  fixture('bad.bat', 'start "" C:\\app\\worker.exe\r\n')

  const scan = tools.get('nowindow_scan')
  const scanResult = await scan.execute({ path: fixtures, limit: 50 })

  const expected = new Map([
    ['bad.py', 'py-spawn-without-no-window'],
    ['combo.py', 'py-detached-plus-no-window'],
    ['sshmove.py', 'py-openssh-client'],
    ['legacy.ps1', 'windowstyle-hidden-over-cmd'],
    ['bad.js', 'js-spawn-without-windows-hide'],
    ['bad.ps1', 'ps1-start-process-without-hidden'],
    ['bad.bat', 'bat-launched-from-console-less-parent'],
  ])
  const seen = new Map(scanResult.findings.map(finding => [basename(finding.file), finding.rule]))
  let scanOk = scanResult.findings.length === expected.size
  for (const [file, rule] of expected) {
    const got = seen.get(file)
    if (got !== rule) {
      scanOk = false
      console.log(`      ${file}: expected ${rule}, got ${got ?? 'nothing'}`)
    }
  }
  for (const clean of ['good.py', 'good.js', 'good.ps1']) {
    if (seen.has(clean)) {
      scanOk = false
      console.log(`      ${clean}: false positive (${seen.get(clean)})`)
    }
  }
  record(scanOk, 'scan finds exactly the offending fixtures and stays quiet on the fixed ones',
    `${scanResult.findings.length} findings, ${scanResult.files} files scanned`)
  record(scanResult.findings.every(finding => typeof finding.hint === 'string' && finding.hint.length > 0),
    'every finding carries a fix hint')

  // ----------------------------------------------------------------- watch
  const watch = tools.get('nowindow_watch')
  const status = await watch.execute({ action: 'start' })
  record(status.running && status.mode === 'console', 'sampler starts and reports its mode', `pid ${status.pid}`)

  // Let the startup burst (pre-existing windows) finish before measuring.
  await sleep(3000)
  const baseline = (await watch.execute({ action: 'tail', limit: 300 })).entries
  record(baseline.some(entry => entry.baseline === true) || baseline.length === 0,
    'pre-existing windows are marked as baseline', `${baseline.filter(e => e.baseline === true).length} baseline entries`)
  record(baseline.every(entry => entry.event !== undefined || typeof entry.exe === 'string'),
    'every capture carries an owner identity')

  // 1) a ~1s window from a console-less parent must be caught.
  flushBefore = Date.now()
  flashWindow(1)
  await sleep(3000)
  let entries = (await watch.execute({ action: 'tail', limit: 300 })).entries
  const caught = fresh(entries).filter(entry => entry.exe === 'cmd.exe' || String(entry.title).toLowerCase().includes('cmd.exe'))
  record(caught.length > 0, 'catches a visible console window from a console-less parent',
    caught.length > 0 ? `${caught[0].exe} · ${caught[0].path || '(path n/a)'}` : 'nothing captured')
  record(caught.some(entry => String(entry.chain).includes('wscript')), 'parent chain names wscript.exe',
    caught.length > 0 ? caught[0].chain : '')
  record(caught.some(entry => typeof entry.path === 'string' && entry.path.toLowerCase().endsWith('cmd.exe')),
    'full exe path is resolved for the owner')

  // 2) the plugin's own style — a hidden spawn — must NOT be caught.
  const beforeHidden = fresh((await watch.execute({ action: 'tail', limit: 300 })).entries).length
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'exit'], { windowsHide: true, stdio: 'ignore' })
  await sleep(2000)
  const afterHidden = fresh((await watch.execute({ action: 'tail', limit: 300 })).entries).length
  record(afterHidden === beforeHidden, 'a windowsHide spawn produces no capture (plugin obeys its own rule)',
    `${beforeHidden} -> ${afterHidden}`)

  // 3) short flashes: the WMI-era version caught 0/4 because each capture blocked
  //    the loop for ~2.5s. Report the rate; only the 1s case above gates.
  const beforeShort = fresh((await watch.execute({ action: 'tail', limit: 300 })).entries)
    .filter(entry => String(entry.title).includes('cmd.exe')).length
  for (let i = 0; i < 4; i++) {
    flashWindow(0)
    await sleep(1500)
  }
  const afterShort = fresh((await watch.execute({ action: 'tail', limit: 300 })).entries)
    .filter(entry => String(entry.title).includes('cmd.exe')).length
  const shortCaught = afterShort - beforeShort
  console.log(`NOTE  ~30ms flashes: ${shortCaught}/4 captured at a 40ms poll`)
  record(shortCaught >= 2, 'catches most short flashes too (the blocked-loop regression)', `${shortCaught}/4`)

  // 4) mode switching at runtime.
  const switched = await watch.execute({ action: 'start', mode: 'all' })
  record(switched.running && switched.mode === 'all', 'can switch to mode "all" at runtime', `mode ${switched.mode}`)
  await watch.execute({ action: 'start', mode: 'console' })

  const stopped = await watch.execute({ action: 'stop' })
  record(stopped.running === false, 'sampler stops')
  await sleep(600)
  const afterStop = await watch.execute({ action: 'status' })
  record(afterStop.running === false, 'status agrees the sampler is down')

  // ------------------------------------------------------------- arg guards
  let threw = false
  try {
    plugin.parseWatchArgs({ action: 'nope' })
  } catch {
    threw = true
  }
  record(threw, 'rejects an unknown action')
  threw = false
  try {
    plugin.parseWatchArgs({ mode: 'sometimes' })
  } catch {
    threw = true
  }
  record(threw, 'rejects an unknown mode')
  threw = false
  try {
    plugin.parseScanArgs({ limit: 0.5 })
  } catch {
    threw = true
  }
  record(threw, 'rejects a non-integer limit')

  const logText = existsSync(join(logDir, 'popups.jsonl')) ? readFileSync(join(logDir, 'popups.jsonl'), 'utf8') : ''
  record(logText.includes('watch-start') && logText.includes('watch-stop'),
    'the log records its own start and stop boundaries (graceful stop, not a kill)')
}

let flushBefore = 0
try {
  await main()
} catch (error) {
  console.error(`FAIL  harness crashed — ${error.stack ?? error.message}`)
  failures.push('harness')
} finally {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {}
}

console.log(failures.length === 0 ? '\nALL PASS' : `\n${failures.length} FAILED: ${failures.join(', ')}`)
process.exit(failures.length === 0 ? 0 : 1)
