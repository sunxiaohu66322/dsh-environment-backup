/**
 * `nowindow_watch` / `nowindow_scan`: find out which program keeps popping a
 * console (black box) window on this Windows host, and close the source for good.
 *
 * Why this exists as a tool rather than a one-off: the same complaint has come
 * back three times (2026-07-21, 2026-07-23, 2026-10-03) and every round started
 * from zero. Two halves, both measured on this host:
 *
 *   watch — a hidden PowerShell sampler records every visible window that
 *   appears in the console classes, with owner exe, command line and parent
 *   chain. The flashing process usually lives ~0.1 s, so a process poll misses
 *   it while a 40 ms window poll catches it; the parent chain is what turns
 *   "something flashed" into "pythonw PID x -> tasklist.exe".
 *
 *   scan — a static sweep for spawn sites that forgot the no-window flag. The
 *   opposite failure mode of the watcher: it finds the next flash before it
 *   happens. Windows rule that drives every rule in RULES: a process that has
 *   no console of its own gives a *visible* console to every console program it
 *   spawns. Not flashing has to be asked for explicitly.
 *
 * The plugin obeys its own rule: every child it starts uses `windowsHide: true`
 * (Node's CREATE_NO_WINDOW), and the sampler itself spawns nothing.
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_DIR = fileURLToPath(new URL('.', import.meta.url))
const WATCH_SCRIPT = join(PLUGIN_DIR, 'watch-console.ps1')
const POWERSHELL = 'powershell.exe'

/**
 * Where the sampler writes. `logs/nowindow` under this workspace keeps the
 * evidence next to the workspace it is usually about, and stays out of the
 * plugin source tree; `logDir` overrides it.
 */
const DEFAULT_LOG_DIR = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\logs\\nowindow'
/** Poll period. A window shorter than this can be missed; ~100 ms flashes survive it. */
const DEFAULT_INTERVAL_MS = 40
const MIN_INTERVAL_MS = 20
const MAX_INTERVAL_MS = 500
const DEFAULT_TAIL = 30
const MAX_TAIL = 500
const DEFAULT_SCAN_LIMIT = 60
const MAX_SCAN_LIMIT = 500
/** Waits for `watch.pid` to appear: Add-Type compiles the C# helper on first start. */
const READY_TIMEOUT_MS = 15000
const READY_POLL_MS = 250
/** Static-scan budget: big trees are truncated rather than walked forever. */
const MAX_SCAN_FILES = 4000
const MAX_SCAN_BYTES = 512 * 1024
const MAX_STATEMENT_LINES = 15
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.venv', 'venv', 'site-packages', '__pycache__', 'dist', 'build',
  '.next', 'target', '.cache', '.pnpm', '.smart-env', '.obsidian', 'env',
])

/**
 * Spawn sites that can pop a console window, keyed by language. A rule fires
 * when `re` matches a statement, `ok` does NOT match it, and `bad` (when given)
 * DOES. Each `hint` is the fix, not a description of the problem.
 */
const RULES = [
  {
    id: 'py-spawn-without-no-window',
    severity: 'high',
    ext: ['.py'],
    re: /\bsubprocess\.(?:Popen|run|call|check_call|check_output)\(|\bos\.(?:system|popen)\(/,
    ok: /CREATE_NO_WINDOW|creationflags|DETACHED_PROCESS|windowsHide\s*=\s*True|startupinfo/i,
    hint: '加 creationflags=subprocess.CREATE_NO_WINDOW（0x08000000）。父进程自身没有控制台时，Windows 会给子进程新建一个可见控制台窗口。',
  },
  {
    id: 'py-detached-plus-no-window',
    severity: 'high',
    ext: ['.py'],
    re: /DETACHED_PROCESS/,
    bad: /CREATE_NO_WINDOW/,
    hint: 'CREATE_NO_WINDOW 与 DETACHED_PROCESS 不应并用（MSDN）：组合后可能留下孤儿 conhost，反而触发闪窗。只保留 CREATE_NO_WINDOW。',
  },
  {
    id: 'windowstyle-hidden-over-cmd',
    severity: 'medium',
    ext: ['.py', '.ps1', '.bat', '.cmd', '.vbs', '.js', '.mjs', '.md', '.txt'],
    re: /-WindowStyle\s+Hidden/i,
    bad: /\bcmd(?:\.exe)?\s+\/c|\bwscript\b|\bcscript\b/i,
    hint: '-WindowStyle Hidden 只作用于 powershell 进程本身，外层 cmd.exe 的窗口照样闪；VBS 的 Run(..., 0, False) 也只隐藏直接子进程，里面的 powershell 仍会建 conhost。彻底做法是去掉中间层，用 pythonw.exe 直接启动脚本。',
  },
  {
    id: 'py-openssh-client',
    severity: 'medium',
    ext: ['.py'],
    re: /["'](?:ssh|scp|sftp)(?:\.exe)?["']/,
    ok: /paramiko/i,
    hint: 'Windows OpenSSH 的 ssh.exe / scp.exe 即使带 CREATE_NO_WINDOW 也会闪 conhost（已知行为）。改用库调用（paramiko）。',
  },
  {
    id: 'js-spawn-without-windows-hide',
    severity: 'high',
    ext: ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'],
    re: /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(/,
    ok: /windowsHide\s*:\s*true/,
    hint: 'Node 的 child_process 默认不隐藏窗口：加 windowsHide: true（等价 CREATE_NO_WINDOW）。',
  },
  {
    id: 'ps1-start-process-without-hidden',
    severity: 'high',
    ext: ['.ps1'],
    re: /\bStart-Process\b/,
    ok: /-WindowStyle\s+Hidden|-NoNewWindow/,
    hint: 'Start-Process 默认新建窗口：加 -WindowStyle Hidden（或 -NoNewWindow）。',
  },
  {
    id: 'bat-launched-from-console-less-parent',
    severity: 'low',
    ext: ['.bat', '.cmd'],
    re: /^\s*start\b/i,
    hint: '.bat 自身就是控制台程序：由无控制台的父进程（pythonw / 计划任务宿主）直接调用必然闪窗。可靠做法是不再由无控制台父进程调 .bat，改成 pythonw 直启脚本，或用 VBS 的 Run(..., 0, False) 包一层。',
  },
]

/** Raise a plain error the model can react to. */
function argError(message) {
  throw new Error(`nowindow: ${message}`)
}

function clampInt(value, fallback, min, max) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value)) argError('integer argument expected')
  return Math.min(Math.max(value, min), max)
}

/** Liveness of a pid from this process: signal 0 throws ESRCH when it is gone. */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** Read the sampler's own pid file, if any. */
function readWatchPid(pidPath) {
  if (!existsSync(pidPath)) return undefined
  const raw = readFileSync(pidPath, 'utf8').trim()
  const pid = Number.parseInt(raw, 10)
  return Number.isInteger(pid) && pid > 0 ? pid : undefined
}

function readJsonl(path, limit) {
  if (!existsSync(path)) return []
  const text = readFileSync(path, 'utf8')
  const lines = text.split(/\r?\n/).filter(line => line.trim().length > 0)
  const slice = lines.slice(-limit)
  const records = []
  for (const line of slice) {
    try {
      records.push(JSON.parse(line.replace(/^\uFEFF/, '')))
    } catch {
      // A torn last line during rotation is expected; the rest still counts.
    }
  }
  return records.reverse()
}

/** Format a millisecond age as the host log lines render it. */
function age(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '?'
  if (ms < 60000) return `${Math.round(ms / 1000)}s`
  if (ms < 3600000) return `${Math.round(ms / 60000)}min`
  return `${(ms / 3600000).toFixed(1)}h`
}

/**
 * Join the statement a match belongs to, so a multi-line call still sees its own
 * `creationflags=`. Bracket depth is the whole heuristic: a spawn call that is
 * balanced on its first line is a one-line statement.
 */
function statementAt(lines, index, balance) {
  const first = lines[index]
  if (!balance) return first
  let depth = 0
  let opened = false
  const parts = []
  for (let i = index; i < lines.length && i < index + MAX_STATEMENT_LINES; i++) {
    const line = lines[i]
    parts.push(line)
    for (const char of line) {
      if (char === '(') {
        depth++
        opened = true
      } else if (char === ')') {
        depth--
      }
    }
    if (opened && depth <= 0) break
  }
  return parts.join('\n')
}

/** Walk a tree for scannable files, skipping dependency and build directories. */
function collectFiles(root, out) {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_SCAN_FILES) return
    const full = join(root, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      collectFiles(full, out)
      continue
    }
    if (!entry.isFile()) continue
    out.push(full)
  }
}

/** Scan one file and return its findings. */
function scanFile(file, limit) {
  const ext = extname(file).toLowerCase()
  const rules = RULES.filter(rule => rule.ext.includes(ext))
  if (rules.length === 0) return []
  let text
  try {
    if (statSync(file).size > MAX_SCAN_BYTES) return []
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const lines = text.split(/\r?\n/)
  const findings = []
  for (let i = 0; i < lines.length && findings.length < limit; i++) {
    for (const rule of rules) {
      if (!rule.re.test(lines[i])) continue
      const balance = ext === '.py' || ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.ts'
        || ext === '.mts' || ext === '.cts'
      const statement = statementAt(lines, i, balance)
      if (rule.ok !== undefined && rule.ok.test(statement)) continue
      if (rule.bad !== undefined && !rule.bad.test(statement)) continue
      findings.push({
        file,
        line: i + 1,
        rule: rule.id,
        severity: rule.severity,
        snippet: lines[i].trim().slice(0, 200),
        hint: rule.hint,
      })
      break
    }
  }
  return findings
}

const WATCH_ACTIONS = ['status', 'start', 'stop', 'tail', 'clear']

export const name = 'nowindow'
export const inject = ['tools', 'systemPrompt']

/** Validate the raw tool arguments of `nowindow_watch`. */
export function parseWatchArgs(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) argError('arguments must be an object')
  const action = raw.action ?? 'status'
  if (typeof action !== 'string' || !WATCH_ACTIONS.includes(action)) {
    argError(`action must be one of ${WATCH_ACTIONS.join(', ')}`)
  }
  if (raw.mode !== undefined && raw.mode !== 'console' && raw.mode !== 'all') {
    argError('mode must be "console" or "all"')
  }
  return { action, mode: raw.mode, limit: clampInt(raw.limit, DEFAULT_TAIL, 1, MAX_TAIL) }
}

/** Validate the raw tool arguments of `nowindow_scan`. */
export function parseScanArgs(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) argError('arguments must be an object')
  if (raw.path !== undefined && (typeof raw.path !== 'string' || raw.path.trim().length === 0)) {
    argError('path must be a non-empty string when given')
  }
  return { path: raw.path, limit: clampInt(raw.limit, DEFAULT_SCAN_LIMIT, 1, MAX_SCAN_LIMIT) }
}

/** Render a `nowindow_watch` result as the text the model reads. */
export function formatWatch(value) {
  const head = value.running
    ? `监听中 · PID ${value.pid} · 周期 ${value.intervalMs}ms · 模式 ${value.mode} · 日志 ${value.logFile}`
    : `未监听 · 日志 ${value.logFile}`
  const body = value.entries.length === 0
    ? '（无记录）'
    : value.entries.map(entry => {
      if (entry.event !== undefined) return `[${entry.t}] ${entry.event}${entry.pid === undefined ? '' : ` pid=${entry.pid}`}`
      const tag = entry.baseline === true ? '  (启动前就存在的窗口)' : ''
      return `[${entry.t}] ${entry.exe || '?'}  pid=${entry.pid}${tag}`
        + `\n    title: ${entry.title || '(空)'}`
        + (entry.path ? `\n    path:  ${entry.path}` : '')
        + (entry.chain ? `\n    chain: ${entry.chain}` : '')
    }).join('\n')
  return `${head}\n${value.note ? value.note + '\n' : ''}${body}`
}

/** Render a `nowindow_scan` result as the text the model reads. */
export function formatScan(value) {
  const summary = `扫描 ${value.files} 个文件 / ${value.root} · 命中 ${value.findings.length} 处`
    + `（high ${value.bySeverity.high} / medium ${value.bySeverity.medium} / low ${value.bySeverity.low}）`
  if (value.findings.length === 0) return `${summary}\n没有发现缺少 no-window 标志的启动点。`
  const rows = value.findings.map(finding => `[${finding.severity}] ${finding.file}:${finding.line}  (${finding.rule})`
    + `\n    ${finding.snippet}`
    + `\n    → ${finding.hint}`)
  return `${summary}${value.truncated ? '（已截断）' : ''}\n${rows.join('\n')}`
}

/**
 * @param ctx - the plugin context; `tools` and `systemPrompt` are injected.
 * @param config - optional `logDir`, `intervalMs`, `mode`, `scanRoot` overrides; `autoStart: true` opts
 *   back into sampling from plugin load (the default is off — this is an on-demand diagnostic).
 */
export function apply(ctx, config = {}) {
  const logDir = typeof config.logDir === 'string' && config.logDir.length > 0 ? config.logDir : DEFAULT_LOG_DIR
  const logFile = join(logDir, 'popups.jsonl')
  const pidPath = join(logDir, 'watch.pid')
  const stopPath = join(logDir, 'watch.stop')
  const psLog = join(logDir, 'watch.ps.log')
  const intervalMs = clampInt(config.intervalMs, DEFAULT_INTERVAL_MS, MIN_INTERVAL_MS, MAX_INTERVAL_MS)
  const mode = config.mode === 'all' ? 'all' : 'console'
  // Off by default: the sampler is a diagnostic switched on when the complaint
  // arrives, not a resident process. Sampling forever costs a 40 ms poll loop and
  // leaves every window it sees in the log; neither is wanted between incidents.
  const autoStart = config.autoStart === true

  const runningPid = () => {
    const pid = readWatchPid(pidPath)
    return pid !== undefined && pidAlive(pid) ? pid : undefined
  }

  /**
   * The sampler's own mode, read back from its start record. A status call must
   * report what is actually sampling, not what this process happens to be
   * configured with — the two differ after a `start` with an explicit mode.
   */
  const runningMode = () => {
    const start = readJsonl(logFile, 300).find(entry => entry.event === 'watch-start')
    return typeof start?.mode === 'string' ? start.mode : mode
  }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

  const startWatcher = async (requestedMode) => {
    const existing = runningPid()
    if (existing !== undefined) return { pid: existing, started: false }
    if (!existsSync(WATCH_SCRIPT)) {
      throw new Error(`nowindow_watch: 找不到采样脚本 ${WATCH_SCRIPT}`)
    }
    mkdirSync(logDir, { recursive: true })
    rmSync(pidPath, { force: true })
    rmSync(stopPath, { force: true })
    const out = openSync(psLog, 'a')
    const child = spawn(POWERSHELL, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', WATCH_SCRIPT,
      '-LogDir', logDir,
      '-ParentPid', String(process.pid),
      '-IntervalMs', String(intervalMs),
      '-Mode', requestedMode ?? mode,
    ], {
      // The plugin's own rule: a hidden parent must ask for a hidden child.
      windowsHide: true,
      detached: false,
      stdio: ['ignore', out, out],
    })
    closeSync(out)
    child.unref()
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      const pid = readWatchPid(pidPath)
      if (pid !== undefined && pidAlive(pid)) return { pid, started: true, spawnPid: child.pid }
      await sleep(READY_POLL_MS)
    }
    const tail = existsSync(psLog) ? readFileSync(psLog, 'utf8').slice(-1200) : ''
    throw new Error(`nowindow_watch: 采样脚本 ${READY_TIMEOUT_MS}ms 内没有就绪。${tail}`)
  }

  const stopWatcher = async () => {
    const pid = runningPid()
    if (pid === undefined) {
      rmSync(pidPath, { force: true })
      return { stopped: false }
    }
    // Ask first: a hard kill would skip the sampler's own finally block, so the
    // log would never record that it stopped. The stop file is checked every tick.
    try {
      writeFileSync(stopPath, '')
    } catch {
      // Falls through to the kill below, which is still an acceptable stop.
    }
    const deadline = Date.now() + 5000
    while (Date.now() < deadline && pidAlive(pid)) await sleep(100)
    if (pidAlive(pid)) {
      try {
        process.kill(pid)
      } catch {
        // Already gone between the liveness check and the kill.
      }
    }
    rmSync(pidPath, { force: true })
    rmSync(stopPath, { force: true })
    return { stopped: true, pid }
  }

  ctx.tools.register({
    name: 'nowindow_watch',
    description: 'Catch and attribute the console (black box) windows that keep popping up on this Windows host. '
      + 'A hidden sampler records every visible window in the console classes with its owner process, full exe path and parent chain — '
      + 'the flashing process usually lives about 0.1s, so this is the only way to learn what it was after the fact. '
      + 'Use it whenever the user says a black window keeps flashing, stealing focus, or that "some command window keeps popping up". '
      + 'The sampler runs only when asked: action="start", have the user reproduce the flash, then action="tail", and action="stop" once the source is found. '
      + '`action: "tail"` returns the newest captures (each entry names the owner exe, its full path and its parent chain, and `baseline: true` marks windows that existed before the sampler started); '
      + '`"status"` says whether the sampler is running; `"start"`/`"stop"`/`"clear"` manage it. '
      + 'Attribution is native (Toolhelp snapshot), not WMI, so the 40ms sampling loop is never blocked by a slow lookup — a WMI-based first version went blind for ~2.5s per capture and missed every short flash. '
      + `It never starts by itself and exits with DSH; a window shorter than ${DEFAULT_INTERVAL_MS}ms can still be missed.`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: WATCH_ACTIONS,
          description: 'status = is the sampler running (default); start = launch it; stop = end it; tail = newest captures; clear = truncate the log.',
        },
        limit: {
          type: 'integer',
          description: `How many log records to return for "tail", 1–${MAX_TAIL}. Default ${DEFAULT_TAIL}, newest first.`,
        },
        mode: {
          type: 'string',
          enum: ['console', 'all'],
          description: 'What the sampler records. "console" (default) = console window classes only, the black-box cases. '
            + '"all" = every newly appeared visible window, whatever its class — use it when a popup is being reported but nothing shows up in console mode (a dialog is a different class). '
            + 'Switching mode restarts the sampler.',
        },
      },
    },
    timeoutMs: READY_TIMEOUT_MS + 10000,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'action', 'running', 'pid', 'logFile', 'intervalMs', 'mode', 'entries', 'note'],
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          running: { type: 'boolean' },
          pid: { type: 'integer' },
          logFile: { type: 'string' },
          intervalMs: { type: 'integer' },
          mode: { type: 'string' },
          entries: { type: 'array', items: { type: 'object' } },
          note: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatWatch(value) }],
    },
    async execute(args) {
      const input = parseWatchArgs(args)
      let note = ''
      let entries = []
      if (input.action === 'start') {
        const wanted = input.mode ?? mode
        if (runningPid() !== undefined && runningMode() !== wanted) {
          await stopWatcher()
          const switched = await startWatcher(wanted)
          note = `已从 ${runningMode()} 切到 ${wanted} 模式重启采样（父进程 ${process.pid}）。`
          void switched
        } else {
          const result = await startWatcher(wanted)
          note = result.started
            ? `已启动采样（父进程 ${process.pid}，DSH 退出后自动结束，模式 ${wanted}）。`
            : `已在运行（模式 ${runningMode()}），未重复启动。`
        }
      } else if (input.action === 'stop') {
        const result = await stopWatcher()
        note = result.stopped ? `已停止 PID ${result.pid}。` : '本来就没有在跑。'
      } else if (input.action === 'clear') {
        mkdirSync(logDir, { recursive: true })
        writeFileSync(logFile, '')
        note = '日志已清空。'
      } else if (input.action === 'tail') {
        entries = readJsonl(logFile, input.limit)
        if (entries.length === 0) {
          note = runningPid() !== undefined
            ? '采样在跑，但还没有捕获到窗口 —— 说明这段时间没闪。'
            : '采样没在跑，所以没有记录：先 action="start" 再复现。'
        } else {
          note = '链上还活着的进程，用 pwsh 按 PID 取它的命令行即可定位到具体脚本：'
            + 'Get-CimInstance Win32_Process -Filter "ProcessId=<PID>" | Select-Object -ExpandProperty CommandLine'
        }
      }
      const pid = runningPid()
      return {
        ok: true,
        action: input.action,
        running: pid !== undefined,
        pid: pid ?? 0,
        logFile,
        intervalMs,
        mode: pid !== undefined ? runningMode() : (input.mode ?? mode),
        entries,
        note,
      }
    },
    presentCall: args => ({
      card: 'generic',
      title: `闪窗监听: ${args?.action ?? 'status'}`,
      kind: 'inspect',
      rawInput: String(args?.action ?? 'status'),
    }),
  })

  ctx.tools.register({
    name: 'nowindow_scan',
    description: 'Statically scan source trees for process-spawn sites that forgot the no-window flag — the preventive half of the console-window guard. '
      + 'Windows gives a *visible* console to every console program spawned by a parent that has no console of its own (pythonw, a scheduled-task host), so "does not flash" must be requested explicitly. '
      + 'Knows the Python (subprocess/os.system), Node (child_process), PowerShell (Start-Process) and .bat cases, plus the two traps measured on this host: CREATE_NO_WINDOW combined with DETACHED_PROCESS (orphan conhost) and Windows OpenSSH ssh.exe/scp.exe flashing even with the flag. '
      + 'Run it before writing new background-service code, and after any "what else might flash" question. '
      + 'Each finding carries the file, line, matched rule and the exact fix. Heuristic, not a proof: a parent that owns a console never flashes.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: {
          type: 'string',
          description: 'Directory to scan (absolute, or relative to the session workspace). Defaults to the current workspace.',
        },
        limit: {
          type: 'integer',
          description: `Maximum findings to return, 1–${MAX_SCAN_LIMIT}. Default ${DEFAULT_SCAN_LIMIT}.`,
        },
      },
    },
    timeoutMs: 120000,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'root', 'files', 'findings', 'bySeverity', 'truncated'],
        properties: {
          ok: { type: 'boolean' },
          root: { type: 'string' },
          files: { type: 'integer' },
          findings: { type: 'array', items: { type: 'object' } },
          bySeverity: { type: 'object' },
          truncated: { type: 'boolean' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: formatScan(value) }],
    },
    async execute(args, exec) {
      const input = parseScanArgs(args)
      const root = input.path ?? (typeof config.scanRoot === 'string' ? config.scanRoot : process.cwd())
      if (!existsSync(root)) throw new Error(`nowindow_scan: 路径不存在 ${root}`)
      const files = []
      collectFiles(root, files)
      const findings = []
      const bySeverity = { high: 0, medium: 0, low: 0 }
      let truncated = false
      for (const file of files) {
        exec?.signal?.throwIfAborted()
        if (findings.length >= input.limit) {
          truncated = true
          break
        }
        for (const finding of scanFile(file, input.limit - findings.length)) {
          findings.push(finding)
          bySeverity[finding.severity]++
        }
      }
      if (files.length >= MAX_SCAN_FILES) truncated = true
      return { ok: true, root, files: files.length, findings, bySeverity, truncated }
    },
    presentCall: args => ({
      card: 'generic',
      title: `闪窗隐患扫描: ${args?.path ?? '(工作区)'}`,
      kind: 'search',
      rawInput: String(args?.path ?? ''),
    }),
  })

  // Routing, not description text: without this the agent reaches for a fresh
  // ad-hoc EnumWindows script every time the complaint comes back, which is
  // exactly how 2026-07-21, 2026-07-23 and 2026-10-03 each started from zero.
  ctx.systemPrompt.section({
    name: 'tool:nowindow',
    order: 1392,
    text: ({ scope }) => ctx.tools.get('nowindow_watch', scope) === undefined
      ? ''
      : '闪窗（控制台黑框）：用户说「一直弹窗 / 黑框 / 闪窗 / 抢焦点」时，先 `nowindow_watch` action="start" 起采样'
        + '（它不会自己常驻，也不会自己启动），让用户复现一次，再 action="tail" 拿铁证 —— '
        + '每条记录带 owner 进程、全路径与父进程链，闪现 0.1 秒的进程也留痕；定位到源头后 action="stop" 收工。'
        + '再 `nowindow_scan` 扫出缺 no-window 标志的启动点。'
        + '判据：自身无控制台的父进程（pythonw / 计划任务宿主）spawn 控制台程序；'
        + '修法是 creationflags=subprocess.CREATE_NO_WINDOW（Node 用 windowsHide: true），'
        + 'VBS 的 Run(..., 0, False) 与 -WindowStyle Hidden 都盖不住内部子进程。',
  })

  if (autoStart) {
    // A sampler that only starts when asked is a sampler that is not running the
    // moment the window flashes. Failure here must not break plugin load.
    startWatcher().catch(error => {
      ctx.logger?.warn?.(`nowindow: 自动启动采样失败 — ${error.message}`)
    })
  }
}
