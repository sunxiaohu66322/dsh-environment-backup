/**
 * 火山方舟 Agent Plan「AFP 计费经济器」。
 *
 * 前身是 2026-09-05/06 的 `@deepseek-ai/dsh-llm-xunfei-optimize`（按次计费时代）。
 * 那个版本**从未生效**：两处 waterfall 监听签名写错，且「延迟工具调用合并轮次」
 * 在 DSH 里省不下任何东西（一个 step 里的工具调用本来就在同一次请求里）。
 * 现在对接的是火山 Agent Plan（按 token 折算 AFP），机理完全不同，本插件按新规则重排。
 *
 * ## 计费规则（[官方文档](https://docs.volcengine.com/docs/ark/agent-plan-personal-afp-credits-billing-rules?lang=zh)）
 *
 * ```
 * 单次请求 AFP = (输入 token × 输入系数 + 输出 token × 输出系数) / 10,000
 * deepseek-v4.1-flash：2.5 / 2.5，2026-09-15 ~ 10-30 18:00 限时 5 折 → 1.25 / 1.25
 * 套餐额度（Medium 档：标价 200 元/月，2026-10-08 首月实付 100 元）：月 100,000 / 周 35,000 / 5 小时 10,000 AFP
 * ```
 *
 * **关键事实：抵扣系数不区分缓存命中**（表里只有输入、输出两个系数，没有 cached 一档）
 * —— 所以套餐内**前缀缓存不省 AFP**，只省延迟。凡是「每一步重发整段上下文」的用法，
 * 每一步都是全价。这决定了省钱的唯一路径：**少跑步数 × 每步上下文更小**。
 *
 * ## 本插件做两件事
 *
 * 1. **规则段**（恒定文本，排在提示词最前面）：把「一次装满 / 一步多调 / 不空转 /
 *    该问的一次问完」钉在最前，并写明套餐内特有的三条坑（缓存不打折、按次附加服务
 *    极贵、v4-pro 系数是 flash 的 4.4 倍）。
 * 2. **实时计费段**（每步现算，排在提示词队尾）：从 `llm/stream` 的 `usage` 块里取
 *    真实 token 数，算本轮 AFP 与 5 小时额度占比，超线提醒收尾。
 *
 * 两段分开是为了一件与钱无关的事：恒定段放最前、易变段放最后，前缀缓存才能命中
 * （省的是延迟）。这不让 AFP 变少，但让每一步更快。
 *
 * @module @local/dsh-call-optimize
 */

/** Cordis 插件名。 */
export const name = 'call-optimize'

/** 注册提示词段要 `systemPrompt`，计费要从 `llm` 的事件上取。 */
export const inject = ['systemPrompt', 'llm']

/** 恒定规则段（站在最前面）。 */
export const RULES_SECTION = 'cost:call-economy'

/** 实时计费段（站在队尾，每步都在变）。 */
export const LIVE_SECTION = 'cost:call-economy-live'

/** 套餐档位 → 额度与价格（[套餐概览](https://docs.volcengine.com/docs/ark/agent-plan-personal-plan-overview?lang=zh)）。 */
export const PLANS = {
  small: { yuan: 40, month: 20_000, week: 7_000, fiveHour: 2_000, day: 10_000 },
  medium: { yuan: 200, month: 100_000, week: 35_000, fiveHour: 10_000, day: 50_000 },
  large: { yuan: 500, month: 250_000, week: 87_500, fiveHour: 25_000, day: 125_000 },
  max: { yuan: 1_000, month: 500_000, week: 175_000, fiveHour: 50_000, day: 250_000 },
}

/**
 * 模型抵扣系数（`input`/`output`）。`deepseek-v4.1-flash` 取 2026-10-30 前的 5 折值。
 * @see https://docs.volcengine.com/docs/ark/agent-plan-personal-model-discount?lang=zh
 */
export const MODEL_COEFFICIENTS = {
  'deepseek-v4.1-flash': { input: 1.25, output: 1.25 },
  'deepseek-v4-flash': { input: 0.5, output: 0.5 },
  'glm-5.3-flash': { input: 0.5, output: 0.5 },
  'doubao-seed-2.0-mini': { input: 0.25, output: 0.25 },
  'doubao-seed-2.1-lite': { input: 0.5, output: 0.5 },
  'doubao-seed-2.1-pro': { input: 2.5, output: 2.5 },
  'deepseek-v4-pro': { input: 5.5, output: 5.5 },
  'kimi-k3': { input: 10, output: 10 },
}

/** 默认配置。 */
const DEFAULTS = {
  enabled: true,
  /** 套餐档位，决定额度与换算价。 */
  plan: 'medium',
  /** 实付月费（元）。缺省用套餐标价；优惠期必须填，否则元数按标价高估一倍。 */
  planYuan: undefined,
  /** 认不出模型时的兜底系数。 */
  model: 'deepseek-v4.1-flash',
  /**
   * 缓存命中的输入 token 折扣。**默认 1 = 不打折**，因为 AFP 表里输入只有一个系数。
   * 若控制台实测证明缓存命中按 4 折抵扣，把这个值改成 0.4。
   */
  cacheReadDiscount: 1,
  /** 本轮 AFP 超过这个数就提醒收尾。 */
  warnAfterAfp: 400,
  /** 是否渲染实时计费段。 */
  showMeter: true,
  /** 两段的排序：恒定段紧跟部署人格，实时段贴到队尾。 */
  liveSectionAtTail: true,
}

/** 计数表最多留多少个会话。 */
const MAX_TRACKED_SESSIONS = 200

/**
 * 会话 → 计费状态。`llm/stream` 记账，`agent/pre-step` 在新一轮开始时清零「本轮」。
 * @type {Map<string, { turn: number, calls: number, input: number, cache: number, output: number, afp: number, totalCalls: number, totalAfp: number }>}
 */
const stats = new Map()

/** 恒定规则段正文。刻意短：它站在最前面，不许把后面的内容挤进注意力死区。 */
const RULES = [
  '## 少花 AFP（本机接口按 token 折算计费）',
  '',
  '火山 Agent Plan 按 **token 折算 AFP** 计费：`AFP = (输入 token × 系数 + 输出 token × 系数) / 10000`。',
  '**每一步都要把整段上下文重发一次，且套餐内缓存命中不打折** —— 所以省钱只有两条路：**步数更少、每步更小**。',
  '',
  '1. **一次装满**：主人给了目标，就把相关的读、搜、跑、写**并在尽可能少的几步**里做完。',
  '   不要「列目录 → 等一轮 → 读文件 → 等一轮 → 再动手」——互不依赖的动作并在同一条消息里发出去。',
  '2. **一步多调**：彼此不依赖的工具调用**必须同一轮发**（一次读多个文件 / 一次跑多条命令 / 一次搜多个词）。',
  '   只有后一步真要靠前一步的结果时才分轮。',
  '3. **不空转**：不做没有产出的试探性调用；同一文件同一段不重复读；不为「再确认一下」多跑一轮。',
  '4. **该问的一次问完**：确实缺东西到干不了，就**一次把要的东西列全**；不缺就直接做完。',
  '5. **别乱开按次计费的附加服务**（它们与 token 无关，单价极高）：豆包搜索 5 AFP/次、',
  '   专业数据集 12 AFP/次、Agent 记忆 5 AFP/小时。一次搜索 ≈ 4 万输入 token 的钱。',
  '6. **别把模型切到 deepseek-v4-pro**（系数 5.5，是 v4.1-flash 的 4.4 倍）；必须切时先说明理由。',
  '',
  '**收尾干脆**：活干完就交付，不要为「更稳妥」把早已验证过的东西再验一遍。',
].join('\n')

/**
 * 解析该次调用使用的模型系数。
 * @param options - `llm/stream` 的请求选项。
 * @param cfg - 生效配置。
 * @returns 输入与输出系数。
 */
export function coefficientsOf(options, cfg) {
  const id = typeof options?.model === 'string' ? options.model : undefined
  const hit = id === undefined ? undefined : MODEL_COEFFICIENTS[id]
  if (hit !== undefined) return hit
  return MODEL_COEFFICIENTS[cfg.model] ?? MODEL_COEFFICIENTS['deepseek-v4.1-flash']
}

/**
 * 一次 provider usage → 计费口径的 token 与 AFP。
 *
 * `usage.inputTokens` 不含缓存部分（`total = input + cacheRead + cacheWrite + output`），
 * 所以三者要分开按各自系数累加。
 *
 * @param usage - provider 回报的用量。
 * @param coefficients - 该次调用的输入/输出系数。
 * @param cacheReadDiscount - 缓存命中的输入折扣。
 * @returns `{ input, cache, output, afp }`。
 */
export function measure(usage, coefficients, cacheReadDiscount) {
  const input = usage?.inputTokens ?? 0
  const cache = (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0)
  const output = usage?.outputTokens ?? 0
  const afp = (input * coefficients.input
    + cache * coefficients.input * cacheReadDiscount
    + output * coefficients.output) / 10_000
  return { input, cache, output, afp }
}

/**
 * 把 token 数写成中文可读串。
 * @param n - token 数。
 * @returns 可读串。
 */
export function formatTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 10_000) return String(Math.round(n))
  if (n < 100_000) return `${(n / 10_000).toFixed(1)}万`
  return `${(n / 10_000).toFixed(0)}万`
}

/**
 * 把 AFP 写成可读串。
 * @param afp - AFP 数。
 * @returns 可读串。
 */
export function formatAfp(afp) {
  if (!Number.isFinite(afp) || afp <= 0) return '0'
  return afp < 100 ? afp.toFixed(1) : String(Math.round(afp))
}

/**
 * 换算单价：1 AFP 值多少元（按月费 / 月额度）。
 *
 * `planYuan` 是**实付**月费，用来反映优惠价：Medium 档标价 200 元，
 * 2026-10-08 首月实付 100 元（邀请活动 2.5 折）→ 换算价从 0.002 降到 0.001 元/AFP。
 * 不填 `planYuan` 就按标价算，会把元数高估一倍。
 *
 * @param cfg - 生效配置。
 * @returns 元 / AFP。
 */
export function yuanPerAfp(cfg) {
  const plan = PLANS[cfg.plan] ?? PLANS.medium
  const yuan = Number.isFinite(cfg.planYuan) ? cfg.planYuan : plan.yuan
  return yuan / plan.month
}

/** @returns 生效的套餐档位。 */
function planOf(cfg) {
  return PLANS[cfg.plan] ?? PLANS.medium
}

/** @returns 会话状态，缺则新建。 */
function stateOf(sessionId) {
  let entry = stats.get(sessionId)
  if (entry === undefined) {
    entry = { turn: 0, calls: 0, input: 0, cache: 0, output: 0, afp: 0, totalCalls: 0, totalAfp: 0 }
    stats.set(sessionId, entry)
    if (stats.size > MAX_TRACKED_SESSIONS) {
      const oldest = stats.keys().next().value
      if (oldest !== undefined) stats.delete(oldest)
    }
  }
  return entry
}

/**
 * 记一笔（`sign` 为 -1 时用于撤销同一次调用里较早的 usage 回报）。
 * @param sessionId - 会话 id。
 * @param sample - `measure()` 的结果。
 * @param sign - +1 记账 / -1 冲销。
 */
function account(sessionId, sample, sign) {
  const entry = stateOf(sessionId)
  entry.input += sign * sample.input
  entry.cache += sign * sample.cache
  entry.output += sign * sample.output
  entry.afp += sign * sample.afp
  entry.totalAfp += sign * sample.afp
}

/**
 * 渲染恒定规则段。
 * @returns 段落正文。
 */
export function renderRules() {
  return `${RULES}\n`
}

/**
 * 渲染实时计费段。
 * @param state - 会话计费状态，未知时为 undefined。
 * @param cfg - 生效配置。
 * @returns 段落正文。
 */
export function renderMeter(state, cfg) {
  if (!cfg.showMeter) return ''
  const plan = planOf(cfg)
  const rate = yuanPerAfp(cfg)
  const head = `## 本轮计费（火山 Agent Plan · ${cfg.plan} 档 · ${cfg.model}）`
  if (state === undefined) {
    // 正常路径上 `agent/pre-step` 已经先建过账，所以这里只在会话外装配时命中。
    return [head, '', '- 本轮尚未产生调用。', ''].join('\n')
  }
  const share = plan.fiveHour > 0 ? (state.afp / plan.fiveHour) * 100 : 0
  const lines = [
    head,
    '',
    `- 本轮：${state.calls} 次模型调用 · 输入 ${formatTokens(state.input + state.cache)} tok`
      + `（其中缓存命中 ${formatTokens(state.cache)}）· 输出 ${formatTokens(state.output)} tok`,
    `- **本轮 AFP ≈ ${formatAfp(state.afp)}**（≈ ${(state.afp * rate).toFixed(3)} 元）`
      + ` ＝ 5 小时额度（${formatTokens(plan.fiveHour)}）的 ${share.toFixed(1)}%`,
    `- 本会话累计：${state.totalCalls} 次调用 · ≈ ${formatAfp(state.totalAfp)} AFP`
      + ` ＝ 月额度（${formatTokens(plan.month)}）的 ${((state.totalAfp / plan.month) * 100).toFixed(1)}%`,
  ]
  if (state.afp >= cfg.warnAfterAfp) {
    lines.push(
      `- ⚠️ 本轮已花 ${formatAfp(state.afp)} AFP（超过提醒线 ${cfg.warnAfterAfp}）。`
        + '剩余工作请合并到尽可能少的步骤里，尽快收尾并交付。',
    )
  }
  lines.push('')
  return lines.join('\n')
}

/**
 * 解析规则段的排序：紧跟部署人格之后（行为类约束要站在最前面）。
 * @param ctx - 宿主上下文。
 * @returns 排序值；宿主形态意外时兜底 1。
 */
function rulesOrder(ctx) {
  try {
    const base = ctx.systemPrompt?.getSectionOrder?.('DEPLOYMENT_PERSONA_PREFIX')
    if (typeof base === 'number' && Number.isFinite(base)) return base + 1
  } catch {
    // 落到兜底
  }
  return 1
}

/**
 * 解析实时段的排序：贴到队尾（`HARNESS_SOURCE` 之前），这样它每步变动的字数
 * 不会把前面的前缀缓存打掉。
 * @param ctx - 宿主上下文。
 * @param cfg - 生效配置。
 * @returns 排序值。
 */
function meterOrder(ctx, cfg) {
  if (!cfg.liveSectionAtTail) return rulesOrder(ctx) + 1
  try {
    const tail = ctx.systemPrompt?.getSectionOrder?.('HARNESS_SOURCE')
    if (typeof tail === 'number' && Number.isFinite(tail)) return tail - 1
  } catch {
    // 落到兜底
  }
  return rulesOrder(ctx) + 1
}

/**
 * 取提示词段渲染时的会话 id。
 * @param context - 每次装配的上下文。
 * @returns 会话 id 串，取不到时 undefined。
 */
function sessionIdOf(context) {
  const id = context?.agent?.session?.id
  return id === undefined || id === null ? undefined : String(id)
}

/**
 * 挂载：注册两段提示词 + 装计费监听。
 *
 * 两个监听都是 waterfall，**必须把 `next()` 的结果原样交下去**；
 * 返回 undefined 会把下游（模型调用本身）整条短掉 —— 原插件正是死在这一类错误上。
 *
 * @param ctx - 宿主上下文。
 * @param config - 可选配置，见 `DEFAULTS`。
 */
export function apply(ctx, config = {}) {
  const cfg = { ...DEFAULTS, ...(config ?? {}) }
  if (!cfg.enabled) {
    ctx.logger?.info?.('[call-optimize] 已禁用')
    return
  }

  // 注册失败绝不许把 DSH 的启动拖垮：段挂了就只丢提示词，计费监听照常装。
  try {
    ctx.effect(
      () =>
        ctx.systemPrompt.section({
          name: RULES_SECTION,
          order: rulesOrder(ctx),
          interpolate: false,
          text: () => renderRules(),
        }),
      'call-optimize.rules-section()',
    )
    ctx.effect(
      () =>
        ctx.systemPrompt.section({
          name: LIVE_SECTION,
          order: meterOrder(ctx, cfg),
          interpolate: false,
          text: context => renderMeter(stats.get(sessionIdOf(context)), cfg),
        }),
      'call-optimize.live-section()',
    )
  } catch (error) {
    ctx.logger?.warn?.(`[call-optimize] 提示词段注册失败，仅计费生效：${error?.message ?? error}`)
  }

  // 每一次模型流式调用 = 一次计费。包一层，从 `usage` 块里取真实 token 数。
  ctx.on('llm/stream', (options, next) => {
    const raw = options?.sessionId
    const sessionId = raw === undefined || raw === null ? undefined : String(raw)
    const inner = next()
    if (sessionId === undefined) return inner
    const coefficients = coefficientsOf(options, cfg)
    stateOf(sessionId).calls += 1
    stateOf(sessionId).totalCalls += 1
    return (async function* metered() {
      // 同一次调用可能回报多次 usage，按最后一次算：先冲销上一次的记账。
      let pending
      for await (const chunk of inner) {
        if (chunk?.type === 'usage') {
          if (pending !== undefined) account(sessionId, pending, -1)
          pending = measure(chunk.usage, coefficients, cfg.cacheReadDiscount)
          account(sessionId, pending, 1)
        }
        yield chunk
      }
    })()
  })

  // 轮次边界：`step === 1` 说明这是新一轮的第一步，把「本轮」清零。
  ctx.on('agent/pre-step', (payload, next) => {
    const raw = payload?.agent?.session?.id
    if (raw !== undefined && raw !== null) {
      const sessionId = String(raw)
      const entry = stateOf(sessionId)
      if (payload.step === 1 || entry.turn !== payload.turn) {
        entry.turn = payload.turn
        entry.calls = 0
        entry.input = 0
        entry.cache = 0
        entry.output = 0
        entry.afp = 0
      }
    }
    return next()
  })

  ctx.logger?.info?.(
    `[call-optimize] 已挂载：${RULES_SECTION} + ${LIVE_SECTION}，`
      + `${cfg.plan} 档，提醒线 ${cfg.warnAfterAfp} AFP`,
  )
}
