/**
 * @local/dsh-notify —— DSH 回合结束 → 本机通知中继(127.0.0.1:8899) → 邮件/微信 → 手机
 *
 * 为什么不用现成的 dsh-notify-center（0.2.2）：
 * 它在本机装了、配置在、模块可加载，但 14.5 小时内
 *   · 没有产生过任何 Windows 通知（wpndatabase.db 里 0 条属于 DSH）
 *   · 没有向中继发出过任何一次 POST（中继 /state 显示 收到=0）
 * 它的运行状态完全被 DSH 宿主吞掉，外面看不见，所以换成这份能自证的实现：
 * 加载、每次收到的事件、每次投递的结果，全部落到 插件日志.txt。
 *
 * 职责边界：本插件只把事件变成一次 POST。门槛 / 限流 / 通道选择（推送→邮件→微信）
 * 全部由中继负责，这里不做第二套判断。
 */
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

export const name = 'dsh-notify'
export const inject = ['sessions', 'agents']

const DEFAULT_RELAY = 'http://127.0.0.1:8899/notify'
const DEFAULT_LOG = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\通知中继\\插件日志.txt'
const DEFAULT_KINDS = ['completed', 'error', 'approval', 'blocked', 'max-tokens', 'interrupted']
/**
 * `TurnEndReasonMap` 的完整键集（`packages/core/session/src/types.ts:201`）。
 * 少一个键都别写死 —— `kindOf` 会把不认识的一律退成 `error`，
 * 于是「fork 收尾」「崩后补收尾」这类**不该打扰人**的原因会伪装成任务失败发出去。
 */
const KINDS = ['completed', 'aborted', 'blocked', 'error', 'max-tokens', 'interrupted', 'forked']
/** 正常收尾：不是失败，别报成错误。 */
const OK_KINDS = new Set(['completed', 'forked'])
const LOG_LIMIT = 512 * 1024
/** 单次投递携带的回复上限（字符）。中继还要再按「邮件正文上限字」二次裁剪。 */
const REPLY_LIMIT = 60000

function stamp() {
  const d = new Date()
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function makeLogger(path) {
  let ready = false
  return text => {
    try {
      if (!ready) { mkdirSync(dirname(path), { recursive: true }); ready = true }
      try { if (statSync(path).size > LOG_LIMIT) renameSync(path, `${path}.old`) } catch {}
      appendFileSync(path, `[${stamp()}] ${text}\n`, 'utf8')
    } catch {}
  }
}

function textOf(content) {
  let out = ''
  for (const block of content ?? []) {
    if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') out += block.text
  }
  return out
}

/**
 * 会话的事件表。
 *
 * ⚠️ 2026-10-04 修的坑：这里原来读的是 `session.events` —— **Session 根本没有这个
 * 属性**（`packages/core/session/src/index.ts` 里只有 `snapshotEvents()` 方法）。
 * 于是 titleOf / promptOf / replyOf 三个函数全部走了兜底分支，主人收到的邮件里
 * 只有「未命名会话」，没有对话名、没有提问、没有正文。而当时的测试用的是**我自己
 * 编的假会话对象**（带了 events 数组），所以全过 —— 测的是假设，不是现实。
 *
 * `snapshotEvents()` 在 DSH 里标记为 deprecated（理由是热路径上的同步读），但它是
 * 仓库自己（session-title 等）仍在用的既有读法，且我们每回合只在 turn/end 读一次。
 * 中继那边另外还会直接读落盘日志兜底，见 通知中继/会话读取.py。
 */
function eventsOf(session) {
  try {
    if (typeof session?.snapshotEvents === 'function') return session.snapshotEvents()
    if (Array.isArray(session?.events)) return session.events   // 兼容旧形状
  } catch {}
  return []
}

function titleOf(session) {
  const events = eventsOf(session)
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type === 'session/title' && event.data?.title?.trim()) return event.data.title.trim()
  }
  for (const event of events) {
    if (event?.type !== 'user/message') continue
    const text = textOf(event.data?.content).replace(/\s+/g, ' ').trim()
    if (text) return text.length > 80 ? `${text.slice(0, 79)}…` : text
  }
  // 会话名不许回落到 session-xxxx 这种 id：主人明确说过那串代码对他没有意义
  return '未命名会话'
}

/** 会话里最后一条真人用户消息 —— 中继拿它当「这轮问了什么」。 */
function promptOf(session) {
  const events = eventsOf(session)
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type !== 'user/message') continue
    // 只认真人输入：agent.inject / goal 续跑 / 文件变更通知都不是主人说的话
    if (event.data?.source?.kind !== 'user') continue
    const text = textOf(event.data?.content).replace(/\s+/g, ' ').trim()
    if (text) return text.length > 200 ? `${text.slice(0, 199)}…` : text
  }
  return ''
}

/**
 * 本轮最终回复的正文。
 *
 * 一个回合里会有多条 assistant/message（每次工具调用前后各一条），只有最后一条
 * 带正文的是「回答」。所以从尾部往前找第一条有文字的就停 —— 拼接会把中途的过程
 * 叙述一起带上，那不是主人要看的。
 */
function replyOf(session, turn) {
  const events = eventsOf(session)
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]
    if (event?.type !== 'assistant/message') continue
    if (turn !== undefined && event.data?.turn !== turn) continue
    const text = textOf(event.data?.message?.content).trim()
    if (text) return text.length > REPLY_LIMIT ? text.slice(0, REPLY_LIMIT) : text
  }
  return ''
}

function kindOf(reason) {
  const kind = reason?.kind
  return KINDS.includes(kind) ? kind : 'error'
}
export function apply(ctx, config = {}) {
  const relay = String(config.中继 || DEFAULT_RELAY)
  const logPath = String(config.日志 || DEFAULT_LOG)
  const kinds = new Set(config.关心事件 || DEFAULT_KINDS)
  const rootsOnly = config.只要根会话 === true
  const log = makeLogger(logPath)
  const startedAt = new Map()

  log(`插件已加载 · 中继=${relay} · 关心=${[...kinds].join('/')} · 只要根会话=${rootsOnly}`)

  async function deliver(envelope) {
    if (!kinds.has(envelope.kind)) {
      log(`跳过 ${envelope.kind}（不在关心列表）：${envelope.title}`)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 5000)
    try {
      const response = await fetch(relay, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: `${envelope.title} · ${envelope.kind}`,
          kind: envelope.kind,
          title: envelope.title,
          prompt: envelope.prompt,
          reply: envelope.reply,
          sessionId: envelope.sessionId,
          turn: envelope.turn,
          durationMs: envelope.durationMs,
          root: envelope.root,
          time: new Date(envelope.time).toISOString(),
        }),
        signal: controller.signal,
      })
      log(`已投递 ${envelope.kind} HTTP ${response.status}｜${envelope.title}`)
    } catch (error) {
      log(`投递失败 ${envelope.kind}：${error?.name ?? ''} ${error?.message ?? error}｜${envelope.title}`)
    } finally {
      clearTimeout(timer)
    }
  }

  ctx.on('session/event', (session, event) => {
    const sessionId = String(session?.id ?? '')
    if (!sessionId) return

    if (event.type === 'turn/start') { startedAt.set(sessionId, event.time); return }
    if (event.type !== 'turn/end' && event.type !== 'approval/asked') return

    const agent = ctx.agents?.get?.(session.id)
    const root = Boolean(agent) && Boolean(ctx.agents?.roots?.()?.includes(agent))

    if (rootsOnly && !root) { log(`跳过非根会话的 ${event.type}：${sessionId}`); return }

    if (event.type === 'approval/asked') {
      void deliver({
        kind: 'approval', sessionId, turn: 0, title: titleOf(session),
        prompt: promptOf(session), reply: '',
        durationMs: undefined, root, time: event.time,
      })
      return
    }

    const started = startedAt.get(sessionId)
    startedAt.delete(sessionId)
    const turn = event.data?.turn
    const kind = kindOf(event.data?.reason)
    // `forked` 是 fork 建种子时给源会话补的收尾标记（`types.ts:228` 明写
    // "only fork seeds carry this marker —— the loop never emits it"）。
    // 它不是失败、也不是真收尾，拿它通知人就是纯噪音，所以本地就丢掉。
    if (kind === 'forked') { log(`跳过 forked（fork 种子收尾，非真实回合）：${sessionId}`); return }
    void deliver({
      kind,
      sessionId,
      turn,
      title: titleOf(session),
      prompt: promptOf(session),
      reply: replyOf(session, turn),
      durationMs: started ? Math.max(0, event.time - started) : undefined,
      root,
      time: event.time,
    })
  })

  log('已挂上 session/event 监听')
}
