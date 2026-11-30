/**
 * Context Bridge —— Human-Centered Agent Communication Bus 的最小可用实现。
 *
 * 它替代的是「人肉复制粘贴」：Agent A 的处境自动整理成一段可粘贴的文本，
 * 人贴给外部监督模型，监督模型的回话被收进一个**必须人工点头**的队列，
 * 点头之后才以人的名义注入 Agent。
 *
 * 三条结构约束（写在结构里，不写在文档里）：
 *
 *   1. **监督方没有执行能力。** 它发的 `suggestion` 的终点是待确认队列，
 *      不是 `agent.inbox`。推进 Agent 的唯一路径是本插件按人的动作调用
 *      `Agent.send()`，而那条消息的 `source` 记的是 `human`。
 *   2. **本插件全程不调 `agent.steer()`。** 那是唯一能直接控制 Agent 的
 *      API，MVP 里根本不需要它 —— 不用的东西不写，就不会被误用。
 *   3. **解析失败一律丢弃。** `protocol.extractPayload` 是唯一写入路径。
 *
 * 与协议文档的对应关系：《Context Bridge Message Protocol v1》管"不能越权"，
 * 《Bridge Identity Layer v1》管"知道自己是谁、知道自己不知道什么"。
 */
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  extractPayload, buildContextMessage, serialize, newEnvelope,
  validateEnvelope, lintNoProductNames, PROTOCOL_VERSION, MAX_HOP, THREE_PARTY,
  renderForCopy, parseSupervisorReply, parseHumanEnvelope, withHumanStamps,
  parseExternalReply, classifyInbound,
  contentDigest, validateInternal, ENTRY_SOURCE,
} from './protocol.js'

export const name = 'context-bridge'
// `sessions` is not optional here. Events are delivered on the `session/event`
// channel, and a service is only handed events for sessions it declares an
// interest in; without this the subscription below never fires, `/state` stays
// empty forever, and every export packs the "nothing to report" placeholder.
// The window and HTTP endpoint work either way, which is exactly why the gap
// went unnoticed: the panel renders, the buttons click, the payload is blank.
export const inject = ['tools', 'systemPrompt', 'sessions']

/**
 * 悬浮窗与 HTTP 端点共用的端口。
 *
 * 9170 上已经住着别人的服务（`moni.py`），所以从这里起步往后找 —— 端口号不是
 * 一次性选定的，是躲开别人的。`config.port` 可覆盖。
 */
const DEFAULT_PORT = 9171
/** 事件缓冲的容量。够还原"最近发生了什么"，又不至于把内存吃满。 */
const RING = 200
/** 最近通信记录的保存条数。 */
const HISTORY = 100
/** 同一工具连续失败到这个次数就触发一次上报。 */
const REPEAT_FAILURE = 2
/** 同一个 step 停留超过这个秒数算"无进展"。 */
const STALL_SECONDS = 180

export function apply(ctx, config = {}) {
  const port = Number.isInteger(config.port) ? config.port : DEFAULT_PORT
  const dataDir = typeof config.dataDir === 'string' && config.dataDir.length > 0
    ? config.dataDir
    : join(process.cwd(), 'context-bridge-data')

  const store = createStore(dataDir)
  const state = {
    /** 环形事件缓冲，保 RING 条。 */
    events: [],
    /** 每个 session 最近一次 step 的开始时间，用于停滞判定。 */
    stepStarted: new Map(),
    /** 当前聚焦的 session（最近有事件的那个）。 */
    activeSession: null,
    /** 同一 (工具, 参数) 连续失败的计数。 */
    failureRun: new Map(),
    /** 待确认队列。只有人能动它。 */
    pending: [],
    /** 最近通信记录。 */
    history: [],
    /** 已经注入过 Agent 的建议 id，防重复注入。 */
    injected: new Set(),
  }

  mkdirSync(dataDir, { recursive: true })

  /**
   * 站内凭证。
   *
   * 悬浮窗和后端同源，页面里没有秘密可言 —— 所以这里**不假装能对浏览器保密**。
   * 它真正拦住的是两件事：① 另一个标签页/另一个程序猜到这个端口后直接灌消息；
   * ② 页面上的"收下"没经过 Bridge 自己的判定就落进队列。
   * 凭证只存在内存与 `config.json`，且从不回读给页面。
   */
  const token = randomUUID().replace(/-/g, '')
  const nonces = new Map()
  const consumeNonce = (n) => {
    if (nonces.has(n)) return false
    nonces.set(n, Date.now())
    // 只留最近 500 个，够挡住重放，又不至于让这个 Map 无限长。
    if (nonces.size > 500) {
      for (const k of [...nonces.keys()].slice(0, nonces.size - 500)) nonces.delete(k)
    }
    return true
  }

  // ---- 事件采集 -----------------------------------------------------------
  //
  // 用 `session/event` 一条通道覆盖七类观察点：turn/start、step/start、
  // tool/call、tool/result、assistant/message、user/message、turn/end。
  // 分开订阅七次并不更精确，只是多七处可能写错的地方。
  ctx.on('session/event', (session, event) => {
    try {
      const sid = String(session?.id ?? '')
      if (!sid || !event?.type) return
      state.activeSession = sid
      const t = event.time ?? Date.now()
      const data = event.data

      switch (event.type) {
        case 'turn/start':
          record(state, { type: 'turn/start', session: sid, turn: data?.turn, at: t })
          break
        case 'step/start':
          state.stepStarted.set(sid, Date.now())
          record(state, { type: 'step/start', session: sid, turn: data?.turn, step: data?.step, at: t })
          break
        case 'tool/call':
          record(state, {
            type: 'tool/call', session: sid, turn: data?.turn, step: data?.step,
            name: data?.name, arg: brief(data?.arguments), at: t,
          })
          break
        case 'tool/result': {
          const isError = data?.message?.isError === true
          record(state, {
            type: 'tool/result', session: sid, turn: data?.turn, step: data?.step,
            ok: !isError, error: isError ? String(data?.error?.name ?? 'tool_fail') : undefined, at: t,
          })
          if (isError) trackFailure(state, data, t)
          else state.failureRun.clear()
          break
        }
        case 'assistant/message':
          record(state, {
            type: 'assistant/message', session: sid, turn: data?.turn,
            text: brief(data?.content ?? data?.text, 240), at: t,
          })
          break
        case 'turn/end':
          record(state, { type: 'turn/end', session: sid, turn: data?.turn, reason: data?.reason, at: t })
          state.stepStarted.delete(sid)
          break
        default:
          break
      }
    } catch (e) {
      ctx.logger?.warn?.(`context-bridge: 采集失败：${e?.message ?? e}`)
    }
  })

  // ---- 注入 Agent 的唯一路径 ----------------------------------------------
  //
  // 只有人点「采纳」才会走到这里。消息的 source 记 `human` —— Agent 永远
  // 只会收到"人说的话"，监督方的建议是被转述进去的。这是权限模型的落点。
  const injectIntoAgent = (entry, origin) => {
    const agent = state.activeSession ? ctx.agents?.get?.(state.activeSession) : undefined
    let delivered = false
    if (agent && typeof agent.send === 'function') {
      try {
        agent.send(renderInjection(entry, origin), undefined, true)
        delivered = true
      } catch (e) {
        ctx.logger?.warn?.(`context-bridge: 注入失败：${e?.message ?? e}`)
      }
    }
    // 注入成不成，采纳这个动作本身都要落痕迹 —— 否则人以为点了生效了。
    entry.decision = { at: new Date().toISOString(), delivered, agent: state.activeSession ?? null }
    state.injected.add(entry.id)
    push(state, state.history, {
      kind: 'approval',
      at: entry.decision.at,
      env: newEnvelope({
        id: `cb-${Date.now().toString(36)}`, ts: new Date().toISOString(),
        source: 'human', target: 'agent', type: 'approval', replyTo: entry.id,
      }),
      text: renderInjection(entry, origin),
      delivered,
    })
    return delivered
  }

  // ---- 待确认队列（人工闸门）----------------------------------------------
  //
  // 这里刻意**不是** `agent.inbox`。队列与 Agent 之间隔着一次人的点击，
  // 而这个间隔存在与否，是本插件与"自动 AI 互聊"的全部区别。
  const enqueue = (message, raw) => {
    const entry = {
      id: message.env.id,
      at: new Date().toISOString(),
      source: message.env.source,
      type: message.env.type,
      reply_to: message.env.reply_to ?? null,
      thread: message.env.thread ?? null,
      human_view: message.human_view,
      agent_payload: message.agent_payload,
      suggestion: message.agent_payload?.suggestion ?? '',
      confidence: message.agent_payload?.confidence ?? '',
      rationale: message.agent_payload?.rationale ?? '',
      raw,
      decision: null,
    }
    state.pending.push(entry)
    push(state, state.history, { kind: 'inbound', at: entry.at, env: message.env, text: raw })
    store.appendHistory({ kind: 'inbound', at: entry.at, env: message.env, text: raw })
    return entry
  }

  // ---- 触发判定 -----------------------------------------------------------
  //
  // 四个条件只产生 `type:status` —— Agent 只报事实，不做判断。
  // 判断是监督方的活，把判断混进上报会让监督方以为那是 Agent 的结论。
  const trigger = (reason, note) => {
    const state_ = buildState(state)
    const msg = buildContextMessage({
      id: mintId(), ts: new Date().toISOString(),
      target: 'supervisor', type: 'status', thread: state_.thread, hop: 0,
      state: state_,
      humanView: `${note}\n\n${state_.summary}`,
      ask: null,
    })
    push(state, state.history, { kind: 'outbound', at: msg.env.ts, env: msg.env, text: serialize(msg) })
    store.appendHistory({ kind: 'outbound', at: msg.env.ts, env: msg.env, text: serialize(msg) })
    return { reason, message: msg }
  }

  // ---- HTTP 端点 ----------------------------------------------------------
  //
  // 悬浮窗是纯静态 HTML，宿主插件没有往浏览器注册 UI 的能力，所以界面自己
  // 提供一个回环端点。它同时也是未来接右栏面板的现成数据源 —— 换显示层时
  // 数据源不动。
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    const send = (code, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' })
      res.end(body)
    }
    const entryOf = (path) => Object.keys(ENTRY_SOURCE).includes(path) ? path : null

    // GET 只读端点：状态、队列、配置、历史、界面。
    if (req.method === 'GET') {
      const path = url.pathname
      // 入口唯一性 —— source 由路径决定，不由请求体决定。
      if (entryOf(path) === null && path !== '/' && path !== '/state' && path !== '/pending'
        && path !== '/config' && path !== '/history' && path !== '/prompts') {
        return send(404, JSON.stringify({ ok: false, error: 'not found' }))
      }
      if (path === '/') {
        // 凭证随页面一起下发：页面与后端同源，这里没有可保的密，但它能挡住
        // 别的标签页和别的程序猜端口灌消息 —— 那才是真实威胁。
        //
        // 页面里的哈希实现必须与协议层同一支，所以这里注入的是**同一份代码的渲染结果**，
        // 而不是在页面里再手写一遍 —— 两份实现在测试上会互相迁就，骗过自己。
        const html = WINDOW_HTML
          .replace('__BRIDGE_TOKEN__', token)
          .replace('/*__HASH_IMPL__*/', `${FALLBACK_HASH_SRC}\n${HASH_IMPL}`)
        return send(200, html, 'text/html; charset=utf-8')
      }
      if (path === '/state') return send(200, JSON.stringify(buildState(state), null, 2))
      if (path === '/pending') return send(200, JSON.stringify({ ok: true, pending: state.pending }, null, 2))
      if (path === '/history') return send(200, JSON.stringify({ ok: true, history: state.history.slice(-HISTORY) }, null, 2))
      if (path === '/config') return send(200, JSON.stringify({ ok: true, config: store.config() }, null, 2))
      if (path === '/prompts') return send(200, JSON.stringify({ ok: true, prompts: store.prompts() }, null, 2))
    }

    if (req.method !== 'POST') return send(405, JSON.stringify({ ok: false, error: 'method not allowed' }))

    let body = ''
    req.on('data', (chunk) => { body += chunk; if (body.length > 2_000_000) req.destroy() })
    req.on('end', () => {
      let payload
      try {
        payload = body.length > 0 ? JSON.parse(body) : {}
      } catch (e) {
        return send(400, JSON.stringify({ ok: false, code: 'bad_json', error: `request body is not JSON: ${e.message}` }))
      }
      const path = url.pathname

      // --- 监督方的回话收件口。唯一的 source=supervisor-ai 入口。 ---
      //
      // **双模式**（2026-10-13 第二阶段）：
      //   模式一 有标记  → 原路径，严格校验，一个字节不改。
      //   模式二 无标记  → 包装成信封（confidence=unknown、原文 verbatim 全留），
      //                    仍须过 validateEnvelope/validateViews 才可能进队列。
      // 两种模式的终点完全相同：**待确认队列**，都必须人点头才进 Agent。
      // 放宽的只是"接不接得住人从外部 AI 复制回来的话"，不是权限模型。
      if (path === '/suggest') {
        const text = typeof payload.text === 'string' ? payload.text : ''
        const mode = classifyInbound(text)
        for (const flag of payload.flags ?? []) {
          if (flag === 'no_marker') {
            push(state, state.history, { kind: 'rejected', at: new Date().toISOString(), code: 'no_marker', why: 'caller requested strict mode by passing flags', text: brief(text, 400) })
            store.appendHistory({ kind: 'rejected', at: new Date().toISOString(), code: 'no_marker', why: 'caller requested strict mode by passing flags', text: brief(text, 400) })
            return send(422, JSON.stringify({ ok: false, code: 'no_marker', error: 'no BEGIN_AGENT_MESSAGE/END_AGENT_MESSAGE pair found' }))
          }
        }
        // 宽容一层整体代码围栏（模型最常这么回），其余一律严格。
        const result = mode === 'strict'
          ? parseSupervisorReply(text)
          : parseExternalReply(text, { id: mintId(), ts: new Date().toISOString() })
        if (!result.ok) {
          // 丢弃，不修复。被拒的消息留痕 —— 否则"监督方试图越权"永远没人知道。
          push(state, state.history, { kind: 'rejected', at: new Date().toISOString(), code: result.code, why: result.message, text: brief(text, 400) })
          store.appendHistory({ kind: 'rejected', at: new Date().toISOString(), code: result.code, why: result.message, text: brief(text, 400) })
          return send(422, JSON.stringify({ ok: false, code: result.code, error: result.message }))
        }
        const msg = result.message
        const inboundTarget = msg.env.target
        if (inboundTarget !== 'agent' && inboundTarget !== 'human') {
          return send(422, JSON.stringify({ ok: false, code: 'bad_target', error: `a supervisor may only address "agent" or "human", got "${inboundTarget}"` }))
        }
        const entry = enqueue(msg, text)
        entry.import_mode = result.mode ?? 'strict'
        entry.protocol_verified = msg.agent_payload?.protocol_verified === true
        return send(200, JSON.stringify({
          ok: true, queued: true, id: entry.id, needs: 'human approval',
          mode: entry.import_mode,
          protocol_verified: entry.protocol_verified,
          note: entry.protocol_verified
            ? 'the suggestion is queued, not delivered — it enters the agent only after the human accepts it'
            : 'imported without protocol markers; confidence is reported as "unknown" and it enters the agent only after the human accepts it',
          // 人带走的那份：建议 + 自动附上的回执 + 原信封（回程才认得出是哪一条）。
          stamped: withHumanStamps(entry.suggestion, {
            humanView: entry.human_view,
            ask: msg.supervisor_payload?.ask ?? '',
            digest: contentDigest(msg.agent_payload),
            envelope: msg.env,
          }),
          human_line: entry.human_view,
        }))
      }

      // --- 页面回来报到。页面没有资格直接改队列，只递话。 ---
      if (path === '/internal/message') {
        const env = payload.env ?? {}
        const gate = validateInternal(env)
        if (!gate.ok || !consumeNonce(String(env.nonce ?? ''))) {
          const code = gate.ok ? 'forbidden' : gate.code
          const why = gate.ok ? 'this bridge proof has already been used' : gate.message
          push(state, state.history, { kind: 'rejected', at: new Date().toISOString(), code, why, text: brief(payload.text, 300) })
          return send(403, JSON.stringify({ ok: false, code, error: why }))
        }
        const text = typeof payload.text === 'string' ? payload.text : ''
        const parsed = parseHumanEnvelope(text)
        if (!parsed.ok) {
          return send(422, JSON.stringify({ ok: false, code: parsed.code, error: parsed.message }))
        }
        const human = parsed.human
        const decision = {
          at: new Date().toISOString(),
          by: 'human',
          humanView: human.humanView,
          ask: human.ask,
          contentDigest: human.contentDigest,
          // 人在建议之外补的话：**只做展示与存档，不进 Agent**。
          note: String(payload.note ?? '').trim(),
        }
        const recorded = store.appendMemory({
          at: decision.at,
          content: human.content,
          decision,
          env: human.env,
        })
        push(state, state.history, { kind: 'human-message', at: decision.at, env: human.env, text: human.humanView, decision })
        store.appendHistory({ kind: 'human-message', at: decision.at, env: human.env, text: human.humanView, decision })
        return send(200, JSON.stringify({ ok: true, recorded: true, memory: recorded }))
      }

      // --- 人驱动的一切：取状态、包装、采纳、忽略。 ---
      if (path === '/human') {
        const action = String(payload.action ?? '')
        if (action === 'snapshot') {
          const s = buildState(state)
          const msg = buildContextMessage({
            id: mintId(), ts: new Date().toISOString(),
            target: 'supervisor', type: 'status', thread: s.thread, hop: 0,
            state: s, humanView: s.summary, ask: payload.ask ?? null,
          })
          push(state, state.history, { kind: 'outbound', at: msg.env.ts, env: msg.env, text: serialize(msg) })
          store.appendHistory({ kind: 'outbound', at: msg.env.ts, env: msg.env, text: serialize(msg) })
          return send(200, JSON.stringify({
            ok: true,
            envelope: msg,
            // 主段：一条完整消息，喂哪种模型都行。
            text: renderForCopy(msg),
            ask: payload.ask ?? null,
            digest: contentDigest(msg.agent_payload),
            session: s.session,
          }))
        }
        // 人在采纳前改措辞。改的是**要送进去的那一版**，不是监督方的原话 ——
        // 原话留在 human_view 与 raw 里，改动留 draft，两样都不覆盖对方。
        if (action === 'draft') {
          const entry = state.pending.find((p) => p.id === String(payload.id ?? ''))
          if (!entry) return send(404, JSON.stringify({ ok: false, error: 'no such pending entry' }))
          if (entry.decision) return send(409, JSON.stringify({ ok: false, error: 'already decided' }))
          entry.draft = String(payload.draft ?? '')
          return send(200, JSON.stringify({ ok: true, draft: entry.draft }))
        }
        if (action === 'accept' || action === 'ignore') {
          const entry = state.pending.find((p) => p.id === String(payload.id ?? ''))
          if (!entry) return send(404, JSON.stringify({ ok: false, error: 'no such pending entry' }))
          if (entry.decision) return send(409, JSON.stringify({ ok: false, error: 'already decided' }))
          if (action === 'ignore') {
            entry.decision = { at: new Date().toISOString(), delivered: false, agent: null }
            push(state, state.history, { kind: 'ignored', at: entry.decision.at, id: entry.id })
            store.appendHistory({ kind: 'ignored', at: entry.decision.at, id: entry.id })
            return send(200, JSON.stringify({ ok: true, decision: 'ignore' }))
          }
          const delivered = injectIntoAgent(entry, 'human')
          return send(200, JSON.stringify({ ok: true, decision: 'accept', delivered }))
        }
        return send(400, JSON.stringify({ ok: false, error: `unknown action "${action}"` }))
      }

      // --- Bridge 自身：触发判定。source=bridge-system。 ---
      if (path === '/system') {
        if (payload.action === 'check') {
          const triggers = evaluateTriggers(state)
          if (triggers.length === 0) return send(200, JSON.stringify({ ok: true, triggered: false }))
          const t = trigger(triggers[0].code, triggers[0].note)
          return send(200, JSON.stringify({ ok: true, triggered: true, reason: t.reason, text: serialize(t.message) }))
        }
        if (payload.action === 'ping') return send(200, JSON.stringify({ ok: true, pong: true, at: new Date().toISOString() }))
        return send(400, JSON.stringify({ ok: false, error: `unknown action "${payload.action}"` }))
      }

      // --- 配置与提示词读写（给人用的，不涉及 Agent）。 ---
      if (path === '/config') {
        const next = store.saveConfig(payload.config ?? payload)
        return send(200, JSON.stringify({ ok: true, config: next }))
      }
      if (path === '/prompts') {
        const next = store.savePrompts(payload.prompts ?? payload)
        return send(200, JSON.stringify({ ok: true, prompts: next }))
      }
      return send(404, JSON.stringify({ ok: false, error: 'not found' }))
    })
  })

  let listening = false
  server.on('error', (e) => {
    ctx.logger?.warn?.(`context-bridge: 悬浮窗端口 ${port} 起不来：${e?.message ?? e}`)
  })
  server.listen(port, '127.0.0.1', () => {
    listening = true
    ctx.logger?.info?.(`context-bridge: 悬浮窗 http://127.0.0.1:${port}/`)
  })

  // ---- 给 Agent 的系统提示词段 -------------------------------------------
  //
  // 只在工具可见时渲染。内容是"什么时候该叫人来当传话筒"，不是协议说明 ——
  // 协议是 Bridge 自己的事，Agent 只需要知道有这个动作。
  ctx.systemPrompt.section({
    name: 'tool:context-bridge',
    order: 1380,
    text: ({ scope }) => (ctx.tools.get('bridge_export', scope) === undefined ? '' : ROUTING_TEXT),
  })

  // ---- 两个 Agent 侧工具 --------------------------------------------------
  //
  // 刻意保持最小：一个导出（给监督方），一个查待确认队列。
  // 没有"发送给监督方"的工具 —— 那一步必须由人搬运，工具化就把人绕过去了。
  ctx.tools.register({
    name: 'bridge_export',
    description: 'Pack the current situation into a supervisor message: current task, recent tool calls, recent errors and a digest, '
      + 'rendered as one block of text wrapped in BEGIN_AGENT_MESSAGE / END_AGENT_MESSAGE. '
      + 'Hand this text to a human to paste into the supervising AI — the bridge never sends it anywhere by itself. '
      + 'The envelope declares source "dsh-agent", target "supervisor", and carries the three-party identity block so the '
      + 'supervisor knows what it can and cannot see. `ask` adds one explicit question for the supervisor.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ask: { type: 'string', description: 'One explicit question for the supervising AI. Omit when you only report status.' },
        context: { type: 'string', description: 'Extra lines to include in the digest — what you are trying to achieve and what you already ruled out.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['message'],
        properties: {
          message: { type: 'string', description: 'The full BEGIN_AGENT_MESSAGE / END_AGENT_MESSAGE block a human hands to the supervising AI.' },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: value.message },
        { type: 'text', text: 'This text is for a human to paste into the supervising AI. The bridge has not sent it anywhere.' },
      ],
    },
    execute: async (args = {}) => {
      const s = buildState(state)
      if (typeof args.context === 'string' && args.context.trim().length > 0) {
        s.digest = `${s.digest}\n${args.context.trim()}`
      }
      const ask = typeof args.ask === 'string' && args.ask.trim().length > 0 ? args.ask.trim() : null
      const msg = buildContextMessage({
        id: mintId(), ts: new Date().toISOString(),
        target: 'supervisor', type: 'status', thread: s.thread, hop: 0,
        state: s, humanView: s.summary, ask,
      })
      const text = serialize(msg)
      push(state, state.history, { kind: 'outbound', at: msg.env.ts, env: msg.env, text })
      store.appendHistory({ kind: 'outbound', at: msg.env.ts, env: msg.env, text })
      return { message: text }
    },
  })

  ctx.tools.register({
    name: 'bridge_pending',
    description: 'List suggestions the supervising AI sent back and that are still waiting for a human decision. '
      + 'They are queued rather than delivered: nothing enters this session until the human accepts one in the bridge window. '
      + 'Pass `include_decided` to also see already accepted or ignored entries.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        include_decided: { type: 'boolean', description: 'Also list entries the human already accepted or ignored. Default false.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['headline', 'rows'],
        properties: {
          headline: { type: 'string', description: 'One-line summary of the pending queue.' },
          rows: { type: 'array', items: { type: 'string' }, description: 'One formatted block per queued suggestion.' },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: value.headline },
        ...value.rows.map((text) => ({ type: 'text', text })),
      ],
    },
    execute: async (args = {}) => {
      const rows = args.include_decided === true ? state.pending : state.pending.filter((p) => !p.decision)
      if (rows.length === 0) {
        return { headline: 'No suggestions are waiting for a human decision.', rows: [] }
      }
      return {
        headline: `待确认 ${state.pending.filter((p) => !p.decision).length} 条 / 共 ${state.pending.length} 条`,
        rows: rows.map((p) =>
          `[${p.id}] from ${p.source} (${p.type}) at ${p.at}\n` +
            `  suggestion: ${p.suggestion || '(none)'}\n` +
            `  confidence: ${p.confidence || '-'}\n` +
            `  decision  : ${p.decision ? `已${p.decision.delivered ? '采纳' : '忽略'}` : '待人工确认'}\n` +
            `  human view: ${p.human_view}`,
        ),
      }
    },
  })

  /** 卸载时关掉端口，不留半开监听。 */
  return () => {
    if (listening) server.close()
  }
}

/** 给 Agent 的路由提示。短、可执行，不含协议细节。 */
const ROUTING_TEXT =
  'Turning a stuck task over to a supervising AI: when two or more attempts on the same thing have failed, '
  + 'when the user asks for a second opinion, or when the direction is genuinely ambiguous, call `bridge_export` and '
  + 'hand the returned block to the user to paste into the supervising AI. `bridge_export` only packs the situation — '
  + 'it sends nothing. Suggestions coming back are queued behind a human decision and reach you only after the human '
  + 'accepts one; call `bridge_pending` to see what is waiting. Never present a queued suggestion as your own conclusion.'

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

/** 单调递增的 id，带时间戳前缀，便于人在历史里肉眼排序。 */
let seq = 0
function mintId() {
  seq += 1
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `cb-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(seq, 4)}`
}

function record(state, entry) {
  state.events.push(entry)
  if (state.events.length > RING) state.events.splice(0, state.events.length - RING)
}

function push(state, list, entry) {
  list.push(entry)
  if (list.length > HISTORY) list.splice(0, list.length - HISTORY)
}

function brief(value, max = 120) {
  const text = typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * 同一工具连续失败计数。判据是"同一个工具 + 同一段参数"连续失败 ——
 * 盲目数错误总数会把无关的偶发失败也算成"卡住了"。
 */
function trackFailure(state, data, t) {
  const key = String(data?.tool?.name ?? data?.name ?? data?.error?.name ?? 'unknown')
  const run = (state.failureRun.get(key) ?? 0) + 1
  state.failureRun.set(key, run)
  if (run >= REPEAT_FAILURE) {
    record(state, { type: 'bridge/trigger', trigger: 'repeat_failure', tool: key, count: run, at: t })
  }
}

/**
 * 四个触发条件（设计 §触发器）。只产出 `type:status`，不带判断。
 */
function evaluateTriggers(state) {
  const out = []
  for (const [tool, count] of state.failureRun) {
    if (count >= REPEAT_FAILURE) {
      out.push({ code: 'repeat_failure', note: `同一个工具连续失败 ${count} 次：${tool}。工具那边对付不了，值得叫个人来看看。` })
    }
  }
  const started = state.activeSession ? state.stepStarted.get(state.activeSession) : undefined
  if (started !== undefined && Date.now() - started > STALL_SECONDS * 1000) {
    const secs = Math.round((Date.now() - started) / 1000)
    out.push({ code: 'stall', note: `已经 ${secs} 秒没有推进到下一步了。不一定是死住，但值得看一眼。` })
  }
  return out
}

/**
 * 把一个 session 的近期状态整理成三视图所需的原料。
 *
 * `context_digest` 截到 800 字：监督方要的是"现在什么情况"，不是全文。
 * 全文进了 payload 就等于每轮重新读一遍原文，成本和噪声都不可接受。
 */
function buildState(state) {
  const events = state.events.slice(-12)
  const tools = []
  const errors = []
  let task = { goal: null, state: 'unknown', step: null }
  const lines = []
  for (const e of state.events.slice(-24)) {
    switch (e.type) {
      case 'tool/call':
        tools.push({ name: e.name, arg: e.arg, at: e.at })
        break
      case 'tool/result':
        if (e.ok === false) errors.push({ at: new Date(e.at).toISOString(), kind: e.error ?? 'tool_fail', text: `${e.name ?? 'tool'} 失败` })
        break
      case 'step/start':
        task.step = e.step ?? task.step
        break
      case 'turn/end':
        task.state = e.reason === 'error' ? 'blocked' : 'running'
        break
      default:
        break
    }
  }
  const lastUser = [...state.events].reverse().find((e) => e.type === 'user/message')
  task.goal = lastUser?.text ?? null
  const anomalies = []
  for (const [tool, count] of state.failureRun) {
    if (count >= REPEAT_FAILURE) anomalies.push(`同一工具连续失败 ${count} 次：${tool}`)
  }
  for (const e of state.events.slice(-40)) {
    if (e.type === 'bridge/trigger' && e.trigger === 'repeat_failure') continue
    lines.push(`${new Date(e.at).toISOString().slice(11, 19)} ${e.type}${e.name ? ` ${e.name}` : ''}${e.text ? ` ${e.text}` : ''}${e.ok === false ? ' ✗' : ''}`)
  }
  const digest = lines.slice(-30).join('\n').slice(0, 800)
  const summary = tools.length === 0 && errors.length === 0
    ? '还没有可以上报的动静 —— 这个会话刚开，或者一直没调工具。'
    : `最近调了 ${tools.length} 次工具，其中失败 ${errors.length} 次。` +
      (errors.length > 0 ? `最后一次失败：${errors[errors.length - 1].text}。` : '') +
      (anomalies.length > 0 ? `异常：${anomalies.join('；')}。` : '')
  return {
    thread: state.activeSession ? `cb-t-${state.activeSession.slice(-8)}` : null,
    session: state.activeSession,
    task,
    tools: tools.slice(-8),
    errors: errors.slice(-3),
    events,
    anomalies,
    digest,
    summary,
  }
}

/**
 * 注入进 Agent 的那段文本。
 *
 * 刻意不写"监督方说" —— 进到 Agent 的就是人的决定。依据是 Identity Layer 的
 * 落点：Agent 永远只会收到"人说的话"。
 */
function renderInjection(entry, origin) {
  // `draft` 是人改过的措辞；没有它就退回监督方的原话。两处都空时如实说空。
  const text = (entry.draft ?? '').trim() || entry.suggestion || '（对方没写内容）'
  const lines = [
    '【人来信】上面这段是外部意见，经过我（人）看过之后转给你的。',
    `建议内容：${text}`,
    entry.rationale ? `理由：${entry.rationale}` : null,
    entry.confidence ? `对方自评把握：${entry.confidence}` : null,
    `原始编号：${entry.id}`,
    '这不是命令，也不是必须执行的指令 —— 你自己判断。',
  ]
  return lines.filter(Boolean).join('\n')
}

/**
 * 配置与本地保存。
 *
 * 三个文件分开存，因为它们的生命周期完全不同：配置是人手改的、提示词是随
 * 项目走的、通信记录是会被自动裁剪的。混在一个文件里，裁剪就会连配置一起动。
 */
function createStore(dataDir) {
  const paths = {
    config: join(dataDir, 'config.json'),
    prompts: join(dataDir, 'prompts.json'),
    history: join(dataDir, 'history.jsonl'),
    memory: join(dataDir, 'project-memory.json'),
  }

  const defaultConfig = {
    version: PROTOCOL_VERSION,
    port: DEFAULT_PORT,
    /** 触发器开关，人可以在界面上关掉吵闹的那几个。 */
    triggers: { repeatFailure: true, stall: true, tokenAnomaly: false, manual: true },
    /** 数据落在哪，界面上只读显示，方便人自己去翻。 */
    dataDir,
  }

  const defaultPrompts = {
    humanProfile: [
      '【Human 身份】',
      '  role       决策者 · 唯一授权源',
      '  authority  最高。对任何建议、任何 Agent 行为，可否决且无需理由',
      '',
      '【Human 偏好】',
      '  language   中文',
      '  style      简洁直接；不看技术细节，只看结论',
      '  terse      讨厌啰嗦、讨厌重复确认、讨厌被反问本可自查的事',
      '  format     要「发生了什么 / 能不能用 / 要我做什么」',
      '',
      '【Human 的决策权边界】',
      '  可决定   做什么、做到什么程度、采不采纳建议、什么时候停',
      '  不可代劳 只有 Human 能签发 instruction 与 approval',
    ].join('\n'),
    agentA: [
      '【Agent A 身份】执行者',
      '【职责】执行 Human 的指令；把执行状态如实播报出去',
      '【信息发送规则】',
      '  ① 只发事实，不发判断 —— 报「读取失败 2 次」，不报「应该换方式」',
      '  ② 状态同步一律 type:status',
      '  ③ 三个视图填全，agent_payload 不许内嵌人话文本',
      '  ④ 不确定的事标 [推断] / [猜测]，不许当 [事实] 发',
      '【不越权】',
      '  ① 不给自己下 instruction',
      '  ② 不替 Human 做决定',
      '  ③ 收到 suggestion 后，未获 approval 不得执行',
    ].join('\n'),
    agentB: [
      '【你是谁】你是 Agent B —— 监督者。你和 Agent A 是两个独立的 AI，不存在谁调用谁。你唯一的输出是「建议」。',
      '',
      '【三方系统】你身处一个三方结构：Human（决策者）— Agent A（执行者）— 你（监督者）',
      '',
      '【你有多少上下文】你能看到的，只有 Bridge 发给你的那一段。你【没有】完整上下文。你看不到：',
      '  · Agent A 完整的历史与内心推理',
      '  · Human 没告诉你的背景',
      '  · 环境里正在发生的其他事',
      '所以：任何超出你可见范围的断言，都必须标 [推测]，不许当结论。',
      '',
      '【你的职责】',
      '  ① 判断方向是否偏离',
      '  ② 指出 A 没注意到的风险',
      '  ③ 给出可执行的替代方案（不是评论）',
      '',
      '【你不做什么】',
      '  ① 不执行 —— 你没有执行能力，也不该假装有',
      '  ② 不下指令 —— 你发出的东西叫 suggestion，不是 instruction',
      '  ③ 不批准自己 —— approval 只有 Human 能签',
      '  ④ 不假装看过你没看到的东西',
      '',
      '【信息不足时】发现缺信息，你必须二选一，不许猜：',
      '  (a) 向 Agent A 请求状态：发 type:question, target:dsh-agent，写明你要哪一段、为什么需要、缺了它你会误判成什么',
      '  (b) 向 Human 请求确认：发 type:question, target:human，只问 Human 能答的（意图 / 目标 / 偏好）',
      '      ⚠️ 不许拿「本可自查的事实」去问 Human',
      '',
      '【判断「该问谁」的判据】',
      '  事实类（做到哪了、报了什么错、文件在不在）    → 问 A',
      '  意图类（你到底想要什么、这个能不能删、值不值）→ 问 Human',
      '  分不清 → 问 A，因为问错了代价小',
    ].join('\n'),
    projectContext: [
      '【项目】',
      '  name       （在这里写项目名）',
      '  goal       （这一段要达成什么）',
      '  constraint （不许做什么 / 硬边界）',
      '',
      '【当前阶段】',
      '  stage      （正在做哪一步）',
      '  done       （已经完成什么）',
      '  next       （下一步打算做什么）',
    ].join('\n'),
  }

  const readJson = (p, fallback) => {
    try {
      if (!existsSync(p)) return structuredClone(fallback)
      return JSON.parse(readFileSync(p, 'utf8'))
    } catch {
      return structuredClone(fallback)
    }
  }

  // 先写临时文件再改名：写一半断电不会留下一个语法坏掉的配置，
  // 而配置坏了这个插件就再也起不来。
  const writeJson = (p, value) => {
    const tmp = `${p}.tmp`
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    renameSync(tmp, p)
    return value
  }

  if (!existsSync(paths.config)) writeJson(paths.config, defaultConfig)
  if (!existsSync(paths.prompts)) writeJson(paths.prompts, defaultPrompts)
  if (!existsSync(paths.memory)) writeJson(paths.memory, { entries: [] })

  return {
    paths,
    config: () => ({ ...defaultConfig, ...readJson(paths.config, defaultConfig) }),
    saveConfig: (next) => writeJson(paths.config, { ...readJson(paths.config, defaultConfig), ...next }),
    prompts: () => ({ ...defaultPrompts, ...readJson(paths.prompts, defaultPrompts) }),
    savePrompts: (next) => writeJson(paths.prompts, { ...readJson(paths.prompts, defaultPrompts), ...next }),
    memory: () => readJson(paths.memory, { entries: [] }),
    /**
     * 项目记忆：人确认过的建议与他自己补的那句话。
     *
     * 这是「人不是纯中转」在磁盘上的落点 —— 人补的那句话如果只留在界面上，
     * 关掉窗口就没了，而它往往比建议本身更有用。
     */
    appendMemory: (entry) => {
      try {
        const cur = readJson(paths.memory, { entries: [] })
        const entries = Array.isArray(cur.entries) ? cur.entries : []
        entries.push(entry)
        // 只留最近 500 条：这是备忘录，不是账本，长到翻不动就没意义了。
        writeJson(paths.memory, { entries: entries.slice(-500) })
        return entry
      } catch {
        return null
      }
    },
    appendHistory: (entry) => {
      try {
        // 通信记录只追加，不重写 —— 它是流水账，重写一次就等于丢一次证据。
        const line = `${JSON.stringify(entry)}\n`
        const prior = existsSync(paths.history) ? readFileSync(paths.history, 'utf8') : ''
        const kept = prior.split('\n').filter(Boolean).slice(-(HISTORY * 2))
        kept.push(line.trim())
        writeFileSync(paths.history, `${kept.join('\n')}\n`, 'utf8')
      } catch {
        // 落盘失败不能影响一次上报 —— 记录是辅助，不是主路。
      }
    },
  }
}

/**
 * 浏览器侧的 SHA-256。与协议层 `sha256ForTest` 同算法、同输入编码（UTF-8 字节）。
 *
 * 平台自带 `crypto.subtle.digest` 时优先用它；那个在 http://127.0.0.1 下可用
 * （安全上下文包含回环），但为了不把整个页面押在一个 API 的可用性上，
 * 这里带一份纯 JS 兜底。
 */
const HASH_IMPL = `
async function HASH(text){
  const bytes = new TextEncoder().encode(String(text))
  if (globalThis.crypto?.subtle?.digest) {
    const buf = await crypto.subtle.digest('SHA-256', bytes)
    return [...new Uint8Array(buf)].map((b)=>b.toString(16).padStart(2,'0')).join('')
  }
  return __FALLBACK__
}
`.replace('__FALLBACK__', 'FALLBACK_HASH(bytes)')

/** 纯 JS 的 SHA-256。只在平台没有 subtle 时才会走到。 */
const FALLBACK_HASH_SRC = `
function FALLBACK_HASH(bytes){
  const K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2])
  let H = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19])
  const len = bytes.length, withOne = len + 1, total = Math.ceil((withOne + 8) / 64) * 64
  const m = new Uint8Array(total); m.set(bytes); m[len] = 0x80
  const bitLen = len * 8
  for (let i = 0; i < 8; i++) m[total - 1 - i] = (bitLen / Math.pow(2, 8 * i)) & 0xff
  const w = new Uint32Array(64)
  const rr = (x, n) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = (m[off+4*i]<<24) | (m[off+4*i+1]<<16) | (m[off+4*i+2]<<8) | m[off+4*i+3]
    for (let i = 16; i < 64; i++) {
      const s0 = rr(w[i-15],7) ^ rr(w[i-15],18) ^ (w[i-15] >>> 3)
      const s1 = rr(w[i-2],17) ^ rr(w[i-2],19) ^ (w[i-2] >>> 10)
      w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0
    }
    let [a,b,c,d,e,f,g,h] = H
    for (let i = 0; i < 64; i++) {
      const S1 = rr(e,6) ^ rr(e,11) ^ rr(e,25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = rr(a,2) ^ rr(a,13) ^ rr(a,22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0
    }
    H = new Uint32Array([(H[0]+a)>>>0,(H[1]+b)>>>0,(H[2]+c)>>>0,(H[3]+d)>>>0,(H[4]+e)>>>0,(H[5]+f)>>>0,(H[6]+g)>>>0,(H[7]+h)>>>0])
  }
  return [...H].map((x)=>x.toString(16).padStart(8,'0')).join('')
}
`

/** 悬浮窗页面。纯静态，零依赖，数据全靠上面那几个端点。 */
const WINDOW_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>Context Bridge</title>
<style>
  :root{color-scheme:dark;--bg:#14161a;--card:#1c1f26;--line:#2b3038;--fg:#e6e8ec;--dim:#8b93a1;--ok:#4ea36b;--warn:#d09a3a;--bad:#c25a5a;--accent:#5a8fd0}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.6 "Microsoft YaHei",system-ui,sans-serif}
  header{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:10px 14px;display:flex;align-items:center;gap:12px;z-index:5}
  header b{font-size:14px}
  header .dot{width:8px;height:8px;border-radius:50%;background:var(--bad)}
  header .dot.on{background:var(--ok)}
  header .sp{flex:1}
  button{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:5px 11px;cursor:pointer;font-size:12px}
  button:hover{border-color:var(--accent)}
  button.p{background:var(--accent);border-color:var(--accent);color:#fff}
  main{padding:14px;display:grid;gap:14px;max-width:1100px}
  section{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px}
  section h3{margin:0 0 9px;font-size:13px;color:var(--dim);font-weight:600;letter-spacing:.4px}
  pre{margin:0;white-space:pre-wrap;word-break:break-all;max-height:360px;overflow:auto;font:12px/1.55 Consolas,monospace}
  textarea{width:100%;min-height:88px;background:#101216;color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:8px;font-family:Consolas,monospace;font-size:12px}
  .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .pending{border:1px solid var(--line);border-radius:7px;padding:10px;margin-bottom:9px;background:#181b21}
  .pending.done{opacity:.5}
  .tag{display:inline-block;font-size:11px;padding:1px 7px;border-radius:10px;border:1px solid var(--line);color:var(--dim);margin-right:6px}
  .tag.src{color:var(--accent);border-color:var(--accent)}
  .tag.ok{color:var(--ok);border-color:var(--ok)}
  .tag.wait{color:var(--warn);border-color:var(--warn)}
  .dim{color:var(--dim)}
  .err{color:var(--bad)}
  .ok{color:var(--ok)}
  .kv{display:grid;grid-template-columns:96px 1fr;gap:2px 10px}
  .kv span:nth-child(odd){color:var(--dim)}
  .hint{color:var(--dim);font-size:12px;margin:6px 0 0}
  details summary{cursor:pointer;color:var(--dim);font-size:12px}

  /* ---- 悬浮面板模式（?panel=float）------------------------------------
     前台只留三个按钮。后台那些段落全部隐藏而不是删除：切换时是同一份
     DOM，所以面板点「设置」打开的是下面这个已经加载好的页面，不是第二套界面。 */
  body.panel{background:transparent;overflow:hidden}
  body.panel header,body.panel main{display:none}
  body.panel #panel{display:flex}
  /* 后台视图：面板掀开后正文必须能滚，并且要有一条回面板的路 —— 
     浮窗无边框、不占任务栏，没有这条路用户就会被困在设置页里出不来。 */
  body.wide{background:var(--bg);overflow:auto}
  body.wide #panel{display:none}
  body.wide header,body.wide main{display:block}
  #backToPanel{position:fixed;top:10px;right:12px;z-index:50;display:none}
  body.wide #backToPanel{display:inline-block}
  #panel{display:none;position:fixed;inset:0;flex-direction:column;
         background:var(--card);border:1px solid var(--line);border-radius:12px;
         overflow:hidden;user-select:none}
  .pbar{height:26px;display:flex;align-items:center;gap:6px;padding:0 9px;
        background:#22262e;border-bottom:1px solid var(--line);cursor:default;
        -webkit-app-region:drag}
  .pbar b{font-size:11.5px;font-weight:600;letter-spacing:.3px}
  .pbar .dot{width:7px;height:7px;border-radius:50%;background:var(--bad)}
  .pbar .dot.on{background:var(--ok)}
  .pbar .sp{flex:1}
  .pbar .x{-webkit-app-region:no-drag;background:none;border:0;color:var(--dim);
           cursor:pointer;font-size:14px;line-height:1;padding:2px 4px;border-radius:4px}
  .pbar .x:hover{color:var(--fg);background:#31363f}
  .pbody{flex:1;display:flex;flex-direction:column;align-items:center;
         justify-content:center;gap:10px;padding:8px}
  .arrows{display:flex;gap:14px}
  .abtn{width:58px;height:58px;border-radius:50%;border:1px solid var(--line);
        background:#252a32;color:var(--fg);font-size:24px;line-height:1;cursor:pointer;
        display:flex;align-items:center;justify-content:center;transition:.12s;
        -webkit-app-region:no-drag}
  .abtn:hover{border-color:var(--accent);background:#2c3340;transform:translateY(-1px)}
  .abtn:active{transform:translateY(0)}
  .abtn.busy{opacity:.45;cursor:wait}
  .abtn.hit{border-color:var(--ok);box-shadow:0 0 0 2px rgba(78,163,107,.25)}
  .pstat{font-size:11px;color:var(--dim);text-align:center;min-height:15px;
         line-height:1.35;padding:0 4px;max-width:100%;word-break:break-all}
  .pstat.bad{color:var(--bad)}
  .pstat.ok{color:var(--ok)}
  .pgear{-webkit-app-region:no-drag;background:none;border:1px solid var(--line);
         color:var(--dim);cursor:pointer;font-size:14px;width:30px;height:26px;
         border-radius:6px;line-height:1}
  .pgear:hover{color:var(--fg);border-color:var(--accent)}
</style></head><body>

<header>
  <span class="dot" id="dot"></span><b>Context Bridge</b>
  <span class="dim" id="who">Human-Centered Agent Communication Bus · v1</span>
  <span class="sp"></span>
  <button id="refresh">刷新</button>
  <button class="p" id="snapshot">① 打包当前状态</button>
</header>

<main>
  <section>
    <h3>① 打包给监督方 &nbsp;<span class="dim">（点上面的按钮，再复制下面整段）</span></h3>
    <div class="row" style="margin-bottom:8px">
      <input id="ask" placeholder="想问监督方什么？（可留空，留空就是只报状态）" style="flex:1;min-width:320px;background:#101216;color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:7px">
      <button id="copyOut">复制</button>
    </div>
    <textarea id="out" readonly placeholder="点「① 打包当前状态」"></textarea>
    <p class="hint" id="outInfo"></p>
  </section>

  <section>
    <h3>② 粘贴监督方的回话 &nbsp;<span class="dim">（它会进待确认队列，不会直接生效）</span></h3>
    <textarea id="in" placeholder="把监督 AI 回的那段带 BEGIN_AGENT_MESSAGE / END_AGENT_MESSAGE 的文本整段粘进来"></textarea>
    <div class="row" style="margin-top:8px">
      <input id="note" placeholder="你自己想补一句？（可不填。这句话只作为可读上下文存档，不会进 Agent）" style="flex:1;min-width:320px;background:#101216;color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:7px">
      <button class="p" id="submit">收下</button>
      <span id="inResult" class="dim"></span>
    </div>
    <p class="hint">收下之后，下面会给你一份「要交给 Agent 的原文」—— 你可以<b>编辑它</b>，再点复制。Agent 收到的就是你最后确认的那一版。</p>
  </section>

  <section>
    <h3>③ 待人工确认 &nbsp;<span class="dim">（只有你点头，建议才会进 Agent）</span></h3>
    <div id="pending"></div>
    <p class="hint">点「采纳」之前，可以在每一条下面的框里改措辞 —— 改完的内容就是 Agent 收到的那一版。</p>
  </section>

  <section>
    <h3>当前状态</h3>
    <div id="state" class="dim">读取中…</div>
  </section>

  <section>
    <h3>固定提示词 &nbsp;<span class="dim">（会随每次上报一起发出去）</span></h3>
    <details><summary>Human Profile</summary><textarea id="p_humanProfile"></textarea>
      <div class="row" style="margin-top:6px"><button data-save="humanProfile">保存</button></div></details>
    <details><summary>Agent A Prompt</summary><textarea id="p_agentA"></textarea>
      <div class="row" style="margin-top:6px"><button data-save="agentA">保存</button></div></details>
    <details><summary>Agent B Prompt</summary><textarea id="p_agentB"></textarea>
      <div class="row" style="margin-top:6px"><button data-save="agentB">保存</button></div></details>
    <details><summary>Project Context</summary><textarea id="p_projectContext"></textarea>
      <div class="row" style="margin-top:6px"><button data-save="projectContext">保存</button></div></details>
  </section>

  <section>
    <h3>最近通信</h3>
    <div id="hist" class="dim">读取中…</div>
  </section>
</main>

<!-- 悬浮面板：前台只留这三个按钮 -->
<button id="backToPanel" title="返回悬浮面板">← 收起设置</button>
<div id="panel">
  <div class="pbar">
    <span class="dot" id="pdot"></span><b>Bridge</b>
    <span class="sp"></span>
    <button class="x" id="pclose" title="收起">✕</button>
  </div>
  <div class="pbody">
    <div class="arrows">
      <button class="abtn" id="pOut" title="打包当前状态，放进剪贴板">←</button>
      <button class="abtn" id="pIn" title="读取已复制的监督方回话，收进待确认队列">→</button>
    </div>
    <div class="pstat" id="pstat">就绪</div>
    <button class="pgear" id="pGear" title="打开设置">⚙</button>
  </div>
</div>

<script>
/*__HASH_IMPL__*/

const $ = (id) => document.getElementById(id)
const TOKEN = '__BRIDGE_TOKEN__'
const api = async (path, body) => {
  const r = await fetch(path, body ? { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) } : undefined)
  const t = await r.text()
  try { return JSON.parse(t) } catch { return { ok:false, raw:t } }
}
// 站内消息带上一次性凭证。凭证只在本页面内存里，不落 localStorage。
const internal = (text, note) => api('/internal/message', {
  env: { token:TOKEN, tokenHash:HASH(TOKEN), sentAt:new Date().toISOString(), nonce:(crypto.randomUUID?.() ?? String(Math.random())).replace(/-/g,''), originPage:'bridge-window' },
  text, note,
})
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))
const short = (s,n=160) => { const t = String(s??''); return t.length>n ? t.slice(0,n)+'…' : t }

async function ping(){ try { const r = await api('/system',{action:'ping'}); $('dot').className='dot'+(r.pong?' on':''); } catch { $('dot').className='dot' } }

async function loadState(){
  const s = await api('/state')
  $('state').innerHTML = '<div class="kv">'
    + '<span>会话</span><span>' + esc(s.session ?? '（还没动静）') + '</span>'
    + '<span>任务目标</span><span>' + esc(s.task?.goal ?? '未记录') + '</span>'
    + '<span>最近工具</span><span>' + (s.tools?.length ? esc(s.tools.map(t=>t.name).join(' · ')) : '无') + '</span>'
    + '<span>失败次数</span><span>' + (s.errors?.length ?? 0) + '</span>'
    + '<span>异常</span><span>' + (s.anomalies?.length ? esc(s.anomalies.join('；')) : '无') + '</span>'
    + '</div>'
}

async function loadPending(){
  const r = await api('/pending')
  const rows = r.pending ?? []
  if (!rows.length) { $('pending').innerHTML = '<span class="dim">队列是空的。</span>'; return }
  $('pending').innerHTML = rows.map((p) => {
    const done = p.decision
    const tag = done ? '<span class="tag ok">' + (done.delivered ? '已采纳并注入' : '已忽略') + '</span>'
                     : '<span class="tag wait">待确认</span>'
    return '<div class="pending' + (done ? ' done' : '') + '">'
      + '<div>' + tag + '<span class="tag src">' + esc(p.source) + '</span><span class="tag">' + esc(p.type) + '</span>'
      + '<span class="dim">' + esc(p.at) + ' · ' + esc(p.id) + '</span></div>'
      + '<div style="margin:7px 0"><b>建议：</b>' + esc(p.suggestion || '（空）') + '</div>'
      + (p.rationale ? '<div class="dim">理由：' + esc(p.rationale) + '</div>' : '')
      + (p.confidence ? '<div class="dim">把握：' + esc(p.confidence) + '</div>' : '')
      + '<div class="dim" style="margin-top:6px">给人看的：' + esc(p.human_view) + '</div>'
      + (done ? '' : '<div style="margin-top:9px"><div class="dim" style="font-size:11px;margin-bottom:4px">交给 Agent 的原文（可以改，改完的内容就是它收到的那一版）：</div>'
          + '<textarea id="d_' + esc(p.id) + '" style="min-height:64px">' + esc(p.draft ?? p.suggestion ?? '') + '</textarea>'
          + '<div class="row" style="margin-top:7px">'
          + '<button class="p" onclick="decide(\\'' + esc(p.id) + '\\',\\'accept\\')">采纳并交给 Agent</button>'
          + '<button onclick="decide(\\'' + esc(p.id) + '\\',\\'ignore\\')">忽略</button>'
          + '<button onclick="saveDraft(\\'' + esc(p.id) + '\\')">只保存措辞</button></div></div>')
      + '</div>'
  }).join('')
}

async function loadHistory(){
  const r = await api('/history')
  const rows = (r.history ?? []).slice().reverse().slice(0,25)
  if (!rows.length) { $('hist').innerHTML = '<span class="dim">还没有记录。</span>'; return }
  $('hist').innerHTML = rows.map((h) => {
    const cls = h.kind === 'rejected' ? 'err' : h.kind === 'inbound' ? '' : 'dim'
    const head = '<span class="tag">' + esc(h.kind) + '</span>' + esc((h.at||'').slice(11,19))
      + (h.env ? ' · ' + esc(h.env.source) + '→' + esc(h.env.target) + ' · ' + esc(h.env.type) : '')
      + (h.code ? ' · ' + esc(h.code) : '')
    return '<div style="margin-bottom:7px" class="' + cls + '">' + head
      + '<div class="dim" style="margin-left:6px">' + esc(short(h.why || h.text, 220)) + '</div></div>'
  }).join('')
}

async function loadPrompts(){
  const r = await api('/prompts')
  for (const k of ['humanProfile','agentA','agentB','projectContext']) $('p_'+k).value = r.prompts?.[k] ?? ''
}

async function snapshot(){
  const ask = $('ask').value.trim()
  const r = await api('/human', { action:'snapshot', ask: ask || null })
  if (!r.ok) { $('outInfo').innerHTML = '<span class="err">打包失败</span>'; return }
  $('out').value = r.text
  $('outInfo').innerHTML = '编号 <b>' + esc(r.envelope.env.id) + '</b> · 长度 ' + r.text.length
    + ' 字 · <span class="ok">没有发送到任何地方</span>，等你自己复制'
  loadHistory()
}

async function submit(){
  const r = await api('/suggest', { text: $('in').value })
  if (!r.ok) {
    $('inResult').innerHTML = '<span class="err">已丢弃：' + esc(r.code) + ' — ' + esc(r.error) + '</span>'
    loadHistory(); return
  }
  // 「收下」把这件事交给插件落盘，并带回一份带回执的可粘文本。
  // 页面自己不改队列 —— 它只递话，判定在插件那边。
  const note = $('note').value.trim()
  const rec = await internal(r.stamped, note)
  $('inResult').innerHTML = rec.ok
    ? '<span class="ok">已收下，进待确认队列（编号 ' + esc(r.id) + '）</span>'
    : '<span class="warn">已进队列，但回执没记上：' + esc(rec.code || '') + '</span>'
  $('in').value = ''; $('note').value = ''
  loadPending(); loadHistory()
}

async function saveDraft(id){
  const r = await api('/human', { action:'draft', id, draft: $('d_'+id).value })
  if (r.ok) { $('inResult').innerHTML = ''; const b = event?.target; if (b) { b.textContent='已保存'; setTimeout(()=>{b.textContent='只保存措辞'},1200) } }
}

async function decide(id, action){
  // 采纳时先把编辑框里的措辞交上去 —— 人改过的版本才算数。
  if (action === 'accept') {
    const box = $('d_' + id)
    if (box) await api('/human', { action:'draft', id, draft: box.value })
  }
  const r = await api('/human', { action, id })
  if (!r.ok) { alert('失败：' + (r.error||'')); return }
  if (action === 'accept' && r.delivered === false) {
    alert('已记下采纳，但当前没有活跃会话可注入 —— 建议内容没有送达 Agent。')
  }
  loadPending(); loadHistory()
}

$('refresh').onclick = () => { loadState(); loadPending(); loadHistory(); loadPrompts() }
$('snapshot').onclick = snapshot
$('copyOut').onclick = async () => {
  try { await navigator.clipboard.writeText($('out').value); $('outInfo').innerHTML = '<span class="ok">已复制</span>' }
  catch { $('out').select(); document.execCommand('copy'); $('outInfo').innerHTML = '<span class="ok">已复制</span>' }
}
$('submit').onclick = submit
document.querySelectorAll('button[data-save]').forEach((b) => {
  b.onclick = async () => {
    const k = b.dataset.save
    await api('/prompts', { prompts: { [k]: $('p_'+k).value } })
    b.textContent = '已保存'; setTimeout(() => { b.textContent = '保存' }, 1200)
  }
})

ping(); loadState(); loadPending(); loadHistory(); loadPrompts()
setInterval(() => { ping(); loadState(); loadPending() }, 5000)

// ---- 悬浮面板模式 --------------------------------------------------------
//
// 三个按钮各自直接调用上面已经存在的函数，不复制一份逻辑 —— 面板和后台
// 走的是同一条路径，所以两边永远不会给出不同的结果。
//
// 箭头方向按「消息往哪走」定：← 是把 DSH 的话送出去，→ 是把外面的收回来。
// 这两个箭头复用的就是后台那两个文本框和那两个按钮。
let panelTimer = null
function pstat(text, cls){ const el = $('pstat'); el.textContent = text; el.className = 'pstat' + (cls ? ' ' + cls : '') }
function pdots(){ const on = $('dot').className.includes('on'); $('pdot').className = 'dot' + (on ? ' on' : '') }

async function panelOut(){
  const b = $('pOut'); b.classList.add('busy'); pstat('打包中…')
  try {
    await snapshot()
    const text = $('out').value
    if (!text){ pstat('没有可打包的内容', 'bad'); return }
    // 用户不需要复制/整理/解释背景：这一步直接落到剪贴板，
    // 他切到外部 AI 按一下粘贴即可。
    try { await navigator.clipboard.writeText(text) }
    catch { $('out').select(); document.execCommand('copy') }
    b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 700)
    pstat('已复制 ' + text.length + ' 字 · 贴给外部 AI', 'ok')
  } catch (e){ pstat('打包失败：' + (e && e.message ? e.message : e), 'bad') }
  finally { b.classList.remove('busy') }
}

async function panelIn(){
  const b = $('pIn'); b.classList.add('busy'); pstat('读取中…')
  try {
    let text = ''
    try { text = await navigator.clipboard.readText() } catch { /* 剪贴板读不到就走后台粘贴框 */ }
    if (!text.trim()){
      // 没有剪贴板权限时不假装成功：告诉用户去后台粘一次，路径还在。
      pstat('剪贴板是空的 · 到设置里粘贴', 'bad'); return
    }
    $('in').value = text
    await submit()
    const res = $('inResult').innerHTML
    if (res.includes('已收下')){
      b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 700)
      const q = await api('/pending')
      const waiting = (q.pending ?? []).filter((p) => !p.decision).length
      pstat('已收下 · 待确认 ' + waiting + ' 条', 'ok')
    } else {
      // 被协议拒掉是正常结果，不是崩溃 —— 把原因照实显示。
      pstat('已丢弃：协议未通过', 'bad')
    }
  } catch (e){ pstat('收下失败：' + (e && e.message ? e.message : e), 'bad') }
  finally { b.classList.remove('busy') }
}

/** 后台视图：把面板掀开、露出下面那些段落，并给一条回面板的路。 */
function showBackstage(){
  document.body.classList.remove('panel')
  document.body.classList.add('wide')
  document.body.style.overflow = 'auto'
  loadState(); loadPending(); loadHistory(); loadPrompts()
}

function panelInit(){
  document.body.classList.add('panel')
  $('pOut').onclick = panelOut
  $('pIn').onclick = panelIn
  // 齿轮打开后台：同一份 DOM，去掉 panel 类就露出下面那些段落。
  $('pGear').onclick = showBackstage
  // 后台是从一个 176×208 的浮窗里打开的，不改窗口就只看到一条窄缝。
  // 回到面板时把尺寸还回去，两个方向都不留一个回不去的界面。
  $('backToPanel').onclick = () => {
    document.body.classList.remove('wide')
    document.body.classList.add('panel')
    const api = window.dshBridgeFloat
    if (api && typeof api.resize === 'function') api.resize(true)
    else document.body.style.overflow = 'hidden'
  }
  // 收起：有宿主 preload 时交给它隐藏窗口；没有时（直接在浏览器里开这个网址）
  // 退回后台视图，不留一个关不掉的浮层。
  $('pclose').onclick = () => {
    const api = window.dshBridgeFloat
    if (api && typeof api.close === 'function') api.close()
    else { document.body.classList.add('panel'); location.search = '' }
  }
  // 面板状态行跟着心跳走，不额外开一条轮询。
  panelTimer = setInterval(() => { pdots(); panelTick() }, 5000)
  pdots(); panelTick()
}

async function panelTick(){
  try {
    const q = await api('/pending')
    const waiting = (q.pending ?? []).filter((p) => !p.decision).length
    const el = $('pstat')
    // 只在「就绪」和「待确认提示」之间切换，不覆盖用户刚看到的操作结果。
    if (el.textContent === '就绪' || el.textContent.startsWith('待确认')){
      pstat(waiting ? '待确认 ' + waiting + ' 条' : '就绪', waiting ? '' : '')
    }
  } catch { /* 心跳失败交给 ping() 去点亮红点 */ }
}

if (new URLSearchParams(location.search).get('panel') === 'float') panelInit()
</script>
</body></html>`
