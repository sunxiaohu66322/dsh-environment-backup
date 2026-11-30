/**
 * `wechat_send` — deliver files or text to a WeChat (微信 4.x, Weixin.exe) chat,
 * defaulting to 文件传输助手, as a native DSH Host tool.
 *
 * Why a Host tool: sending needs a *running* WeChat window driven through
 * Windows UI Automation, so it must run on this machine, outside any sandbox,
 * and every session should reach it without knowing the script's path.
 *
 * The actual driving lives in `微信工具\wx_send.py` (+ `wxlib.py`) and is NOT
 * duplicated here — this bundle only validates arguments, runs that script, and
 * reports its verdict. The sender owns the invariants that took a whole session
 * to establish:
 *
 *   - File transfer is CF_HDROP on the clipboard plus a real `{Ctrl}v`.
 *     `uiautomation`'s SendKeys syntax is `{Ctrl}v`; the earlier `^v` spelling
 *     was typed literally, which is why one round of work wrongly concluded
 *     "pasting a file does not work on 4.1.13".
 *   - The attached file is an embedded object: UIA exposes no card node, only
 *     U+FFFC inside the input field's value. Verification checks that.
 *   - Real keystrokes go to the FOREGROUND window, so the sender first raises
 *     WeChat and refuses to paste when it cannot — a paste into the wrong
 *     window is worse than a failure.
 *   - WeChat's own 「选择文件」 dialog disables the main window; the sender
 *     closes leftovers before doing anything.
 *   - Reaching a chat that is not in the sidebar means the search box: focus it,
 *     set the name, then CLICK the exactly-matching result. Posting Enter to the
 *     drop-down does not select anything, and typing without confirmed focus
 *     lands in the message composer — where a later Enter would send it.
 *   - Success means a NEW message appeared (the list grew / the tail changed);
 *     finding the same file name in the list would also match a previous send.
 *   - A non-empty composer aborts the send rather than mailing the user's draft.
 *   - A locked screen forbids synthetic input, so files need an unlocked
 *     desktop; Enter itself is posted, so text still goes out when WeChat is
 *     merely behind other windows or minimized.
 *
 * Real messages leave this machine: the tool is a delivery action, not a dry
 * run. `dryRun` exists for self-checks.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'wechat'
export const inject = ['tools', 'systemPrompt']

/** Where the user expects casual notes to land. */
const DEFAULT_TO = '文件传输助手'
/** The verified sender lives in the workspace, next to its probes. */
const DEFAULT_SENDER_DIR = String.raw`G:\Users\Administrator\Documents\deepseek-harness\default-workspace\微信工具`
/** Pinned because the Host process may not inherit a PATH with python on it. */
const DEFAULT_PYTHON = String.raw`F:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe`
/** A 330 KB attachment took ~5s end to end; the budget covers WeChat being slow. */
const DEFAULT_TIMEOUT_MS = 120000
const MIN_TIMEOUT_MS = 10000
const MAX_TIMEOUT_MS = 600000
/** One paste carries every file at once; a long list is a mistake, not a batch. */
const MAX_FILES = 20

function argError(message) {
  throw new Error(`wechat_send: ${message}`)
}

/** Validate raw model arguments into the internal input shape. */
export function parseArgs(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) argError('arguments must be an object')
  const files = raw.files === undefined ? [] : raw.files
  if (!Array.isArray(files)) argError('files must be an array of absolute paths')
  if (files.length > MAX_FILES) argError(`files must hold at most ${MAX_FILES} paths`)
  for (const file of files) {
    if (typeof file !== 'string' || file.trim().length === 0) argError('every entry of files must be a non-empty path')
  }
  const text = raw.text
  if (text !== undefined && (typeof text !== 'string' || text.length === 0)) {
    argError('text must be a non-empty string when given')
  }
  const dryRun = raw.dryRun === true
  // A dry run sends nothing, so it is also the way to check the target chat and
  // the input channel before composing anything.
  if (files.length === 0 && text === undefined && !dryRun) argError('give files, text, or both')
  const to = raw.to === undefined ? DEFAULT_TO : raw.to
  if (typeof to !== 'string' || to.trim().length === 0) argError('to must be a non-empty chat name when given')
  return {
    to: to.trim(),
    files: files.map(file => file.trim()),
    ...(text !== undefined ? { text } : {}),
    dryRun,
  }
}

/** A short, quotable tail of the sender's own log. */
export function tail(text, limit = 900) {
  const flat = text.replace(/\r/g, '').trimEnd()
  return flat.length > limit ? `…${flat.slice(-limit)}` : flat
}

/** Build the sender's argv; `--opt=value` keeps a leading dash inside the value. */
export function buildArgv(script, input) {
  const argv = [script, `--to=${input.to}`]
  if (input.files.length > 0) argv.push('--file', ...input.files)
  if (input.text !== undefined) argv.push(`--text=${input.text}`)
  if (input.dryRun) argv.push('--dry-run')
  return argv
}

/** What the user sees on the tool card. */
export function targetLabel(input) {
  if (input.files.length === 0) return `文本 → ${input.to}`
  const names = input.files.map(file => file.split(/[\\/]/).pop())
  const head = names.slice(0, 2).join('、')
  return `${head}${names.length > 2 ? ` 等 ${names.length} 个` : ''} → ${input.to}`
}

export function formatResult(input, value) {
  if (value.dryRun) return `微信自检通过：目标会话「${value.to}」，未发送任何内容。\n\n${tail(value.log, 500)}`
  const what = input.files.length > 0
    ? `${input.files.length} 个文件${input.text !== undefined ? ' + 文本' : ''}`
    : '文本'
  return `已通过微信把${what}发给「${value.to}」。\n\n${tail(value.log, 600)}`
}

/** Run the sender and capture its log. Never throws on a non-zero exit. */
function runSender(python, argv, { cwd, killMs, signal }) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(python, argv, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (cause) {
      reject(new Error(`wechat_send: 启动 Python 失败（${python}）— ${cause.message}`))
      return
    }
    const chunks = []
    const collect = buffer => chunks.push(buffer.toString('utf8'))
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      child.kill()
    }, killMs)
    const onAbort = () => child.kill()
    if (signal?.aborted === true) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (cause) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(new Error(`wechat_send: 无法运行 ${python} — ${cause.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ code: code ?? -1, log: chunks.join(''), killed })
    })
  })
}

function clampTimeout(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS
  return Math.min(Math.max(Math.round(value), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS)
}

/**
 * Register the `wechat_send` tool.
 *
 * @param ctx - the plugin context (owns `tools` and `systemPrompt`).
 * @param config - optional `senderDir`, `pythonExe`, `timeoutMs` overrides.
 */
export function apply(ctx, config = {}) {
  const senderDir = typeof config.senderDir === 'string' && config.senderDir.length > 0
    ? config.senderDir
    : DEFAULT_SENDER_DIR
  const script = join(senderDir, 'wx_send.py')
  const python = typeof config.pythonExe === 'string' && existsSync(config.pythonExe)
    ? config.pythonExe
    : (existsSync(DEFAULT_PYTHON) ? DEFAULT_PYTHON : 'python')
  const timeoutMs = clampTimeout(config.timeoutMs)

  ctx.tools.register({
    name: 'wechat_send',
    description: 'Send files and/or text to a WeChat (微信) chat on this machine — default target 文件传输助手. '
      + 'Drives the running Weixin.exe through Windows UI Automation: it switches to the named chat (from the sidebar, '
      + 'or by search when the chat is not there), attaches the files, presses send, then re-reads the chat to confirm. '
      + 'Files go first, each as its own message; text, when given, follows as one more message. '
      + 'Use it whenever the user says 发到微信 / 发给文件传输助手 / 微信发我 / 把这个发到微信, including "写完了直接发我微信". '
      + 'Absolute local paths only (a workspace-relative path must be resolved first). '
      + 'This sends REAL messages — it is delivery, not a draft, so run it only when the user asked for the send. '
      + 'The screen must be unlocked for attachments; while locked, text alone can still reach the chat that is already open. '
      + 'A switch or paste it cannot verify aborts instead of guessing, and the refusal is reported with the sender\'s own log.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        to: {
          type: 'string',
          description: `Target chat name exactly as it appears in WeChat, e.g. 文件传输助手 or a contact/group name; a chat missing from the sidebar is found by search. Default ${DEFAULT_TO}.`,
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: `Absolute paths of local files to attach (max ${MAX_FILES}); each file arrives as its own message.`,
        },
        text: {
          type: 'string',
          description: 'Optional text, sent as one more message after the files (or on its own when no files are given).',
        },
        dryRun: {
          type: 'boolean',
          description: 'Self-check only: verify the target chat and the input channel without sending anything. Default false.',
        },
      },
    },
    timeoutMs: timeoutMs + 15000,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok', 'to', 'files', 'dryRun', 'log'],
        properties: {
          ok: { type: 'boolean' },
          to: { type: 'string' },
          files: { type: 'array', items: { type: 'string' } },
          dryRun: { type: 'boolean' },
          log: { type: 'string' },
        },
      },
      render: (args, value) => [{ type: 'text', text: formatResult(parseArgs(args), value) }],
    },
    async execute(args, exec) {
      const input = parseArgs(args)
      if (!existsSync(script)) {
        throw new Error(`wechat_send: 找不到发送脚本 ${script}。`
          + `把 senderDir 指到含 wx_send.py / wxlib.py 的目录（当前 ${senderDir}）。`)
      }
      const argv = buildArgv(script, input)
      const result = await runSender(python, argv, {
        cwd: senderDir,
        killMs: timeoutMs,
        signal: exec?.signal,
      })
      if (result.killed) {
        throw new Error(`wechat_send: 发送在 ${timeoutMs}ms 内没有结束，已中止。\n${tail(result.log)}`)
      }
      if (result.code !== 0) {
        throw new Error(`wechat_send: 发送失败（退出码 ${result.code}）。\n${tail(result.log)}`)
      }
      return {
        ok: true,
        to: input.to,
        files: input.files,
        dryRun: input.dryRun,
        log: result.log,
      }
    },
    presentCall: args => ({
      card: 'generic',
      title: `微信: ${targetLabel(parseArgs(args))}`,
      kind: 'send',
      rawInput: targetLabel(parseArgs(args)),
    }),
  })

  // Routing, not description text: an agent that never learns this tool exists
  // writes the file to disk and tells the user to send it themselves.
  ctx.systemPrompt.section({
    name: 'tool:wechat-send',
    order: 1395,
    text: ({ scope }) => ctx.tools.get('wechat_send', scope) === undefined
      ? ''
      : '微信投递：用户说「发到微信 / 发到文件传输助手 / 微信发我」时用 `wechat_send`（可带文件绝对路径与一段文本，'
        + '默认发「文件传输助手」）。它是真发送，不是草稿；屏幕锁定时发不了文件——先告诉用户解锁，或改发文本。',
  })
}
