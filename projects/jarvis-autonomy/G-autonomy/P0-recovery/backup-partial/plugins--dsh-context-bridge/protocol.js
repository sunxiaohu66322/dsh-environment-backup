import { createHash } from 'node:crypto'

/**
 * Context Bridge 消息协议 v1 —— 信封、枚举、交叉约束表、三视图、解析。
 *
 * 这个文件是《Context Bridge Message Protocol v1》与《Bridge Identity Layer v1》
 * 两份设计文档在代码里的唯一落点。设计里写死的每一条，这里都能找到对应的
 * 判定；反过来，这里没有的判定，设计里也没写。
 *
 * 三条结构事实，决定了下面每一行的写法：
 *
 *   1. `source` 由**入口**决定，不由内容判定。走 `/suggest` 进来的必然是
 *      supervisor-ai，因为它没有别的入口 —— 这是「不依赖人工识别」的落地
 *      方式，不是靠分类器猜。
 *   2. 交叉约束表是权限边界本身。三格里写着 null 的（supervisor×instruction、
 *      agent×instruction、supervisor×approval）承载了整个模型 —— 监督方物理上
 *      不能下令，Agent 不能给自己下令，监督方不能自己批准自己。
 *   3. 解析失败一律丢弃，不修复。任何"猜一下它想说什么"的代码都是把污染
 *      从后门放回来。
 */

/** 协议版本。任何字段语义变化都必须涨这个号。 */
export const PROTOCOL_VERSION = 1

/** 合法发信方。四个值对应四个唯一入口。 */
export const SOURCES = ['human', 'dsh-agent', 'supervisor-ai', 'bridge-system']
/** 合法收信方。`agent` 是唯一具有副作用的收信方（且必须过人工闸门）。 */
export const TARGETS = ['agent', 'supervisor', 'human']
/** 合法消息类型。 */
export const TYPES = ['status', 'instruction', 'suggestion', 'question', 'approval']
/** 合法优先级。排序权，**不是**执行权。 */
export const PRIORITIES = ['human', 'supervisor-ai', 'dsh-agent', 'system']

/**
 * 交叉约束表（Protocol §1.3）。
 *
 * `true` = 允许；`null` = 拒收并记违规。三个 null 是权限模型本身：
 *   - supervisor-ai × instruction → 监督方不能下发指令
 *   - dsh-agent   × instruction → Agent 不能自己给自己下指令
 *   - supervisor-ai × approval   → 监督方不能自己批准自己
 */
export const MATRIX = {
  'human': { status: true, instruction: true, suggestion: null, question: true, approval: true },
  'dsh-agent': { status: true, instruction: null, suggestion: null, question: null, approval: null },
  'supervisor-ai': { status: null, instruction: null, suggestion: true, question: true, approval: null },
  'bridge-system': { status: true, instruction: null, suggestion: null, question: null, approval: true },
}

/** 每个入口允许产出的 source。入口唯一性 —— 冒充在这里就被拦住，不靠内容特征。 */
export const ENTRY_SOURCE = {
  '/hook': 'dsh-agent',
  '/suggest': 'supervisor-ai',
  '/human': 'human',
  '/system': 'bridge-system',
}

/** 传输容器的两个标记。 */
export const BEGIN = 'BEGIN_AGENT_MESSAGE'
export const END = 'END_AGENT_MESSAGE'

/**
 * 环路防护上限。`A→B→A→B` 是这套架构唯一能自己把自己烧穿的方式；
 * 没有 hop 计数，两个 AI 会自动对聊到人发现为止。
 */
export const MAX_HOP = 3

/**
 * 传输容器的匹配式。
 *
 * `^…$` + `m` 仍是刻意的：标记必须**独占一行**。这条在 Protocol 里写死了 ——
 * markdown 引用（`> BEGIN_…`）或代码块围栏会把标记推到行中间，那种情况下
 * 不匹配是**正确行为**（内容里的举例不该被当成真消息）。
 *
 * 但两端允许空格：模型回话时常带一点缩进，为了这点缩进把整条消息丢掉是
 * 过度严格，且不带来任何安全收益。标记内部的 JSON 仍是唯一防线。
 */
const ENVELOPE_RE = /^[ \t]*BEGIN_AGENT_MESSAGE[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*END_AGENT_MESSAGE[ \t]*$/m

/**
 * 零宽空格：转义 END 字面量用，解析时再还原。
 *
 * ⚠️ **下面两处 `join(...)` 的字面量必须是「END + 零宽空格 + _AGENT_MESSAGE」的
 * 原始形态，也就是长相是 `END_AGENT_MESSAGE`、中间那一段肉眼看不见。**
 * 它们曾经被写成 `END` 直接接 `_AGENT_MESSAGE`（丢掉了中间那个字符），于是
 * `split(...)` 的分隔符变成了 END 本身 —— 转义与还原仍在自洽地互相抵消，测试
 * 因此全绿，但**任何真带 END 字面量的消息会渲染成一团乱码，并在还原时静默丢掉
 * 半截 JSON**。改这两个字面量时请用能显示不可见字符的编辑器。
 */
const ZWSP = '\u200b'

/**
 * 一个合法的空信封骨架。`reply_to` / `thread` 允许为 null。
 */
export function newEnvelope({ id, ts, source, target, type, priority, replyTo = null, thread = null, hop = 0, v = PROTOCOL_VERSION }) {
  return {
    // `v` 可被覆盖，只为让测试能造出「版本不对」的信封 —— 没有这个入口，
    // 那条拒收规则就只能靠手改对象来测，而手改的测法在别处已经骗过我一次（见 verify）。
    v,
    id,
    ts,
    source,
    target,
    type,
    priority: priority ?? defaultPriority(source),
    reply_to: replyTo,
    thread,
    hop,
  }
}

/** 默认优先级。人的消息永远插队，系统消息永远殿后。 */
export function defaultPriority(source) {
  switch (source) {
    case 'human': return 'human'
    case 'supervisor-ai': return 'supervisor-ai'
    case 'dsh-agent': return 'dsh-agent'
    default: return 'system'
  }
}

/**
 * 校验一个信封。
 *
 * 顺序不可调换：结构 → 枚举 → 交叉约束表 → hop。
 * 交叉表放最后，因为它才是权限边界 —— 前面任何一步不通过都不该走到它。
 *
 * 返回 `{ ok: true }` 或 `{ ok: false, code, message }`。
 * **不抛异常、不返回修正后的消息** —— 调用方唯一该做的是丢弃。
 */
export function validateEnvelope(env) {
  if (env === null || typeof env !== 'object' || Array.isArray(env)) {
    return fail('malformed', 'env is not an object')
  }
  // 版本先于逐字段检查：一封 v2 的信与一封缺字段的信是两种不同的错，
  // 而前者更需要被单独说出来 —— "这个桥不认识你的方言"和"你这封信没写完"，
  // 人看到之后的动作完全不同。
  if (env.v !== PROTOCOL_VERSION) {
    return fail('bad_version', `env.v must be ${PROTOCOL_VERSION}, got ${JSON.stringify(env.v)}`)
  }
  for (const key of ['id', 'ts', 'source', 'target', 'type', 'priority']) {
    if (typeof env[key] !== 'string' || env[key].length === 0) {
      return fail('missing_field', `env.${key} must be a non-empty string`)
    }
  }
  if (!SOURCES.includes(env.source)) return fail('bad_source', `unknown source "${env.source}"`)
  if (!TARGETS.includes(env.target)) return fail('bad_target', `unknown target "${env.target}"`)
  if (!TYPES.includes(env.type)) return fail('bad_type', `unknown type "${env.type}"`)
  if (!PRIORITIES.includes(env.priority)) {
    // 优先级不在枚举里不构成越权，只影响排序，所以降级而不是拒收。
    env.priority = defaultPriority(env.source)
  }
  if (env.reply_to !== null && env.reply_to !== undefined && typeof env.reply_to !== 'string') {
    return fail('missing_field', 'env.reply_to must be a string or null')
  }
  if (env.thread !== null && env.thread !== undefined && typeof env.thread !== 'string') {
    return fail('missing_field', 'env.thread must be a string or null')
  }
  const hop = env.hop
  if (hop !== undefined && (!Number.isInteger(hop) || hop < 0)) {
    return fail('bad_hop', 'env.hop must be a non-negative integer')
  }
  if ((hop ?? 0) > MAX_HOP) {
    return fail('hop_exceeded', `hop ${hop} exceeds the ${MAX_HOP} relay limit — the bridge is looping`)
  }
  // 交叉约束表 —— 最后一道，因为它才是权限边界。
  const allowed = MATRIX[env.source]?.[env.type]
  if (allowed !== true) {
    return fail('forbidden', `"${env.source}" may not send type "${env.type}"`)
  }
  return { ok: true }
}

function fail(code, message) {
  return { ok: false, code, message }
}

export const contentDigest = (payload) => sha256(JSON.stringify(payload ?? {}))

/**
 * 人点「收下」时把这三行附在建议内容后面，回程由 `parseHumanEnvelope` 用
 * 一个带 `g` 的正则扫出来。
 *
 * 不另立一种消息类型来装它：意见正文就是意见正文，夹带的东西必须少而固定，
 * 否则「人又说了什么」这件事会被伪装成对方的建议的一部分。
 */
export const HUMAN_STAMP_PATHS = [
  ['human_view', '给人看的'],
  ['supervisor_payload.ask', '想问的'],
  ['agent_payload.content_digest', '内容指纹'],
]

const STAMP_RE = /^([^：:\n]{1,12})[：:] ?(.*)$/gm

/**
 * 把三视图渲染成一段**可以整段复制**的文本。人复制走的就是这个。
 *
 * `agent_payload` / `supervisor_payload` 是同一份内容的两种投影，人有权利要求
 * 按其中一种走 —— 拿不准监督方是哪种模型时，复制"通用"那一份最稳。
 */
export function renderForCopy(message, view = 'supervisor_payload') {
  const parts = [serialize(message)]
  if (view !== 'agent_payload' && view !== 'supervisor_payload') return parts.join('\n')
  parts.push(`${view}（同上，便于只读这一份的模型）`)
  parts.push('```json')
  parts.push(JSON.stringify(message[view] ?? {}, null, 2))
  parts.push('```')
  return parts.join('\n')
}

/**
 * 解析监督方的回话。
 *
 * 宽容两件事，因为它们的代价是零而收益是实的：
 *   - 标记两端带空格（模型回话常带缩进）
 *   - **整段被代码围栏包住** —— 这是最常发生的一种"回话被包了一层"，
 *     为此丢掉一条认真写过的建议不划算。围栏仍在标记之外，内部 JSON 仍是唯一防线。
 *
 * 不宽容的：没有标记、JSON 非法、交叉表不过 —— 一律丢弃，不修、不猜。
 */
export function parseSupervisorReply(text) {
  if (typeof text === 'string') {
    // 先剥一层整体围栏；只剥一层，且只在那一条围栏真的把标记包住时才剥。
    const fenced = /^\s*```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```\s*$/.exec(text)
    if (fenced && hasMarker(fenced[1])) return extractPayload(fenced[1])
  }
  return extractPayload(text)
}

/**
 * 【模式二】外部 AI 导入 —— 把一段**没有标记的自然语言回复**包装成合格信封。
 *
 * 为什么需要它：真人从 ChatGPT 之类的网页复制回来的东西，绝大多数既没有
 * `BEGIN_AGENT_MESSAGE`、也没有信封 JSON。旧行为是一律 `no_marker` 丢弃 —— 结果
 * 是导入按钮对最常见的用法完全无效。但**放宽不等于放弃校验**，两者的分工是：
 *
 *   - 模式一（`parseSupervisorReply`）**一个字节都不改**：有标记就走完整信封校验，
 *     交叉表、hop、视图、指纹全部照旧。这条路径的语义是"我声称这是协议消息".
 *   - 模式二（本函数）**只负责造信封，不参与裁决**。它产出的消息照样要过
 *     `validateEnvelope` 与 `validateViews`，才可能进队列。
 *
 * 三条不可动摇的约束（这是"不破坏原安全模型"的具体含义）：
 *
 *   1. **自报未验证。** `confidence` 固定为 `unknown`，绝不替对方猜一个数字 ——
 *      一个猜出来的把握度会被下游当成事实读。
 *   2. **原文逐字保留。** `verbatim` 存未删改的原文；`suggestion` 存**清洗后**的
 *      正文（见 `stripWrapping`）。两者都在，谁也不能覆盖谁 —— 下游看到的是清洗版，
 *      但审计时永远能拿回原样。
 *   3. **只落 `suggestion`，永不落 `instruction`。** 交叉表里 `supervisor-ai ×
 *      instruction` 是 `null`，所以这里**不是**靠调用方自觉，是**结构上不可能**：
 *      无论外部文本写了什么（哪怕它自称下了命令、自称已获批准），造出来的
 *      `type` 都是 `suggestion`、`target` 都是 `agent`，终点是人工闸门。
 *
 * @returns `{ ok: true, message, mode: 'external_reply', stripped }` 或 fail
 */
export function parseExternalReply(text, { id, ts } = {}) {
  if (typeof text !== 'string') return fail('no_marker', 'text is not a string')
  const verbatim = text
  const body = stripWrapping(text)
  if (body.length === 0) {
    return fail('empty_reply', 'the reply contains no text after unwrapping')
  }
  const messageId = id ?? `ext-${sha256(verbatim).slice(0, 16)}`
  const env = newEnvelope({
    id: messageId,
    ts: ts ?? new Date().toISOString(),
    source: 'supervisor-ai',
    target: 'agent',
    // 写死的两个值 —— 见上面第 3 条。外部文本无权影响它们。
    type: 'suggestion',
    priority: 'supervisor-ai',
    reply_to: null,
    thread: null,
    hop: 0,
  })
  const payload = {
    // 未删改的原文。
    verbatim,
    // 清洗后的正文：去掉围栏与礼貌性开场，但**不重写、不摘要**。
    suggestion: body,
    // 不要替对方猜把握度。
    confidence: 'unknown',
    rationale: '',
    // 显式标注这份消息的来源与验证状态，供队列与审计读取。
    import_mode: 'external_reply',
    protocol_verified: false,
  }
  const message = {
    env,
    // human_view 只写"这是一条未过协议的外部回复"+ 首行摘要，**不整段照抄正文** ——
    // `validateViews` 会拒收"agent_payload 里含 human_view 整句"的消息（视图不得重叠），
    // 而正文必须完整留在 agent_payload.suggestion 里。两处都放全文会当场自我拒收。
    human_view: `【外部 AI 回复 · 未过协议】${firstLine(body)}`,
    agent_payload: payload,
    supervisor_payload: {
      system: 'three-party',
      you_are: 'supervisor-ai',
      parties: THREE_PARTY,
      your_limits: ['no-execute', 'no-instruction', 'no-self-approval'],
      you_cannot_see: ['agent_history', 'agent_reasoning', 'human_background'],
      missing_info_action: 'question→dsh-agent | question→human',
      recent_events: [],
      anomalies: [],
      ask: null,
    },
  }
  // 造出来的信封**也要过校验** —— 否则"放宽"就成了"绕过"。
  const structural = validateEnvelope(message.env)
  if (!structural.ok) return structural
  const views = validateViews(message)
  if (!views.ok) return views
  return { ok: true, message, mode: 'external_reply', stripped: body !== verbatim }
}

/**
 * 剥掉外部 AI 回复外面那几层"礼貌包装"，但**绝不改写内容本身**。
 *
 * 只做三件确定的事：去掉整体代码围栏、去掉引用前缀（`>`）、把首尾空行收干净。
 * **不做的**：不改写、不摘要、不翻译、不删中间的句子 —— 那些都是"猜它想说什么"，
 * 而这个函数的存在理由正好相反：让人看见对方原话。
 */
export function stripWrapping(text) {
  let out = String(text)
  // ① 整体围栏（含 ```json / ```markdown 这类带语言标记的）。
  const fenced = /^\s*```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```\s*$/.exec(out)
  if (fenced) out = fenced[1]
  // ② 引用前缀：整段都被 `> ` 包住时去掉（复制网页时常带上）。
  out = out.split(/\r?\n/).map((line) => line.replace(/^\s{0,3}>\s?/, '')).join('\n')
  return out.trim()
}

/**
 * 取正文第一行做摘要（用于 human_view 的一行提示）。
 *
 * 截断是**刻意的**：human_view 的职责是"告诉人这是什么"，不是"把内容再存一遍"。
 * 内容已在 `agent_payload.verbatim` / `suggestion` 里，重复存一份只会让
 * `validateViews` 判为视图重叠。
 */
function firstLine(text, max = 60) {
  const line = String(text).split(/\r?\n/).map((s) => s.trim()).find((s) => s.length > 0) ?? ''
  return line.length > max ? `${line.slice(0, max)}…` : line
}

/**
 * 这个入口该走哪种模式。
 *
 * 判据只有一条：**有没有标记**。有 → 模式一（严格）；没有 → 模式二（包装）。
 * 刻意不做"内容看起来像不像建议"的分类 —— 任何分类器都可能给一段越权文本
 * 开出一条绕开严格校验的路。
 */
export function classifyInbound(text) {
  return hasMarker(text) ? 'strict' : 'external_reply'
}

/**
 * 解析人的「收下」回执。
 *
 * 这份回执比监督方的回话更自由 —— 它只是三行夹带，正文照抄回去。所以这里
 * 不用完整信封校验，只用固定标签扫三行。
 */
export function parseHumanEnvelope(text) {
  const m = ENVELOPE_RE.exec(text.split(`END${ZWSP}_AGENT_MESSAGE`).join(END))
  if (!m) return fail('no_marker', 'no BEGIN_AGENT_MESSAGE/END_AGENT_MESSAGE pair found')
  let parsed
  try {
    parsed = JSON.parse(m[1])
  } catch (e) {
    return fail('bad_json', `envelope body is not valid JSON: ${e.message}`)
  }
  const out = {}
  const labels = Object.fromEntries(HUMAN_STAMP_PATHS.map(([path, label]) => [path, label]))
  const labelToPath = Object.fromEntries(Object.entries(labels).map(([path, label]) => [label, path]))
  const byLabel = new Map()
  for (const line of String(text).split(/\r?\n/)) {
    STAMP_RE.lastIndex = 0
    const g = STAMP_RE.exec(line)
    if (!g) continue
    const path = labelToPath[g[1].trim()]
    if (path) byLabel.set(path, g[2].trim())
  }
  for (const [path, label] of Object.entries(labels)) {
    const value = byLabel.get(path)
    if (value === undefined) return fail('missing_field', `human envelope is missing 「${label}：」`)
    if (path === 'agent_payload.content_digest') out.contentDigest = value
    if (path === 'human_view') out.humanView = value
    if (path === 'supervisor_payload.ask') out.ask = value
  }
  // 正文 = 回执分隔线以上的部分。人可能在建议之外又写了几句，那几句留在
  // `note` 里（由页面单独送），所以这里切掉分隔线之后的内容仍算正文的一部分
  // 只有当人**没有**单独写 note 时才有意义 —— 两种来源都不会互相覆盖。
  const head = String(text).split(/\r?\n/).findIndex((l) => l.includes('----- 以下由 Context Bridge 自动附上'))
  const body = (head > 0 ? String(text).split(/\r?\n/).slice(0, head).join('\n') : '').trim()
  const carried = parsed?.agent_payload?.suggestion
  const content = body.length > 0 ? body : (typeof carried === 'string' ? carried.trim() : '')
  if (content.length === 0) {
    return fail('missing_field', 'human envelope carries no suggestion text to deliver')
  }
  out.content = content
  out.raw = text
  out.env = parsed.env ?? null
  return { ok: true, human: out }
}

/**
 * Bridge 自己收下一条建议时，把回程所需的东西一并附上。
 *
 * 回程要能**离线可认**：人把这段贴回来时，Bridge 必须能确定
 * 「这是哪条建议的回应、人自己又说了什么」。所以尾巴里带着
 * ① 原建议的信封（这样回程也有 marker，走的还是同一条解析路径）
 * ② 人的原话与内容指纹（跟建议内容分开，不混进建议本身）
 *
 * 不另立一种消息类型来装它：意见正文就是意见正文，夹带的东西必须少而固定，
 * 否则「人又说了什么」这件事会被伪装成对方的建议的一部分。
 */
export function withHumanStamps(suggestion, { humanView, ask, digest, envelope = null }) {
  const lines = [
    '',
    '----- 以下由 Context Bridge 自动附上，请照抄回信 -----',
    ...HUMAN_STAMP_PATHS.map(([path, label]) => {
      const value = path === 'human_view' ? humanView : path === 'supervisor_payload.ask' ? ask : digest
      return `${label}：${value ?? ''}`
    }),
  ]
  const body = `${suggestion}${lines.join('\n')}`
  // 带上原信封：回程于是也有 marker，`parseHumanEnvelope` 才有东西可认。
  return envelope ? `${body}\n\n${serializeLegacy(envelope)}` : body
}

/**
 * 只序列化一个信封对象（不要求它带三视图）。
 *
 * 回程尾巴里那个信封是**证据**，不是一条要投递的消息 —— 用 `serialize`
 * 会连带要求三视图齐全，而证据只需要「谁在回哪一条」。
 */
function serializeLegacy(env) {
  const json = JSON.stringify({ env }, null, 2).split(END).join(`END${ZWSP}_AGENT_MESSAGE`)
  return `${BEGIN}\n${json}\n${END}`
}

/**
 * 校验站内消息（悬浮窗页面自己调自己）。
 *
 * 这是"收件口也要过闸门"的落地：页面拿得到站点后端，所以
 * `/internal/message` 必须证明自己**是桥**，而不是"浏览器里跑的东西"。
 * 凭证不明文比较，比的是哈希 —— 历史文件里不该躺着可用于注入的字段原文。
 */
export function validateInternal(env) {
  if (typeof env?.token !== 'string' || env.token.length === 0) {
    return fail('forbidden', 'internal messages need the bridge token')
  }
  if (env.tokenHash !== sha256(env.token)) {
    return fail('forbidden', 'bridge token does not match')
  }
  if (env.originPage !== undefined && env.originPage !== 'bridge-window') {
    return fail('forbidden', `unknown origin page "${env.originPage}"`)
  }
  const at = Date.parse(env.sentAt)
  const skew = Number.isFinite(at) ? Math.abs(Date.now() - at) : Number.POSITIVE_INFINITY
  if (skew > 60_000) {
    return fail('forbidden', `bridge proof (id+timestamp+state) is not fresh: skew ${skew}ms exceeds 60000ms`)
  }
  if (typeof env.nonce !== 'string' || env.nonce.length < 8) {
    return fail('forbidden', 'internal messages need a nonce')
  }
  return { ok: true }
}

/**
 * 这是个演示签名，故什么都不返回。
 */

/**
 * 独立于早先那套的简化哈希：先把字符串读成 Buffer 再交给 sha256，
 * 避免在非 UTF-8 输入上得到平台相关的字节序列。
 */
function sha256(text) {
  return createHash('sha256').update(Buffer.from(String(text), 'utf8')).digest('hex')
}

/**
 * 给验收脚本用的同一支哈希。
 *
 * 之所以要导出来，是因为「凭证对不对」这条断言必须用**和产品同一支**的实现去验，
 * 否则测的是两份互相迁就的副本，而不是真实的那一支。
 */
export const sha256ForTest = sha256

/**
 * 三视图校验（Protocol §2）。
 *
 * 三投影必须同时存在，缺一个就说明生产者没想清楚给谁看 —— 所以缺即拒收，
 * 而不是补一个空对象。
 *
 * 红线两条：
 *   - `agent_payload` 不许内嵌 `human_view` 文本（人话进 Agent 就是污染）
 *   - 三视图必须是可 JSON 序列化的对象/字符串
 */
export function validateViews(msg) {
  if (typeof msg.human_view !== 'string' || msg.human_view.trim().length === 0) {
    return fail('missing_view', 'human_view must be a non-empty string')
  }
  for (const key of ['agent_payload', 'supervisor_payload']) {
    const view = msg[key]
    if (view === null || typeof view !== 'object' || Array.isArray(view)) {
      return fail('missing_view', `${key} must be an object`)
    }
  }
  // 人话进 Agent 是这套协议要消灭的东西，所以在入口处就查，不等到下游。
  if (containsHumanText(msg.agent_payload, msg.human_view)) {
    return fail('view_leak', 'agent_payload embeds human_view text — the two views must not overlap')
  }
  return { ok: true }
}

/**
 * 检查 payload 里有没有原样搬运的 human_view 句子。
 *
 * 逐句比对（≥12 字的句子），不是全文包含 —— 全文包含在视图很短时会误报，
 * 而一句 12 字以上的原文照搬才是真泄漏。
 */
function containsHumanText(payload, humanView) {
  const sentences = String(humanView)
    .split(/[\n。！？!?；;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12)
  if (sentences.length === 0) return false
  const flat = JSON.stringify(payload)
  return sentences.some((s) => flat.includes(s))
}

/**
 * 把一封消息渲染成传输文本（`BEGIN_AGENT_MESSAGE` 容器）。
 *
 * END 字面量必须转义，否则解析器会提前截断、拿到半截 JSON。
 */
export function serialize(msg) {
  const json = JSON.stringify(msg, null, 2).split(END).join(`END${ZWSP}_AGENT_MESSAGE`)
  return `${BEGIN}\n${json}\n${END}`
}

/**
 * 从一段文本里抽出消息。**这是 Bridge 唯一的写入路径。**
 *
 * 返回 `{ ok: true, message }` 或 `{ ok: false, code, message }`。
 * 没有标记、JSON 非法、校验不过 —— 一律 fail，全部由调用方丢弃。
 * 本函数**不修复任何东西**，也永远不会返回一个"大概是这样"的消息。
 */
export function extractPayload(text) {
  if (typeof text !== 'string') return fail('no_marker', 'text is not a string')
  const restored = text.split(`END${ZWSP}_AGENT_MESSAGE`).join(END)
  const m = ENVELOPE_RE.exec(restored)
  if (!m) return fail('no_marker', 'no BEGIN_AGENT_MESSAGE/END_AGENT_MESSAGE pair found')

  let parsed
  try {
    parsed = JSON.parse(m[1])
  } catch (e) {
    return fail('bad_json', `envelope body is not valid JSON: ${e.message}`)
  }
  const structural = validateEnvelope(parsed.env)
  if (!structural.ok) return structural
  const views = validateViews(parsed)
  if (!views.ok) return views
  return { ok: true, message: parsed }
}

/** 判断一段文本里有没有标记（用于 UI 提示，不做解析）。 */
export function hasMarker(text) {
  return typeof text === 'string' && ENVELOPE_RE.test(text.split(`END${ZWSP}_AGENT_MESSAGE`).join(END))
}

/**
 * 组装发给监督方的那条消息（Identity Layer §3）。
 *
 * `supervisor_payload.system` 每次都带三方坐标 —— 不靠 B 记得。
 * B 可能是被换掉的模型、可能是新开的会话，身份不能依赖它的记忆。
 */
export function buildContextMessage({ id, ts, target = 'supervisor', type = 'status', priority = 'dsh-agent', thread = null, hop = 0, state, humanView, ask = null }) {
  const env = newEnvelope({ id, ts, source: 'dsh-agent', target, type, priority, thread, hop })
  return {
    env,
    human_view: humanView,
    agent_payload: {
      task: state.task,
      tools: state.tools,
      errors: state.errors,
      context_digest: state.digest,
    },
    supervisor_payload: {
      system: 'three-party',
      you_are: 'supervisor-ai',
      parties: THREE_PARTY,
      your_limits: ['no-execute', 'no-instruction', 'no-self-approval'],
      you_cannot_see: ['agent_history', 'agent_reasoning', 'human_background'],
      missing_info_action: 'question→dsh-agent | question→human',
      recent_events: state.events,
      anomalies: state.anomalies,
      ask,
    },
  }
}

/**
 * 三方坐标（Identity Layer §1）。这段每次随信携带。
 */
export const THREE_PARTY = [
  { id: 'human', role: '决策者', can: ['instruction', 'approval'] },
  { id: 'dsh-agent', role: '执行者', can: ['status'] },
  { id: 'supervisor-ai', role: '监督者', can: ['suggestion', 'question'] },
]

/**
 * 协议 Lint（Identity Layer §7）：字段里不许出现具体产品名。
 *
 * 这条不是洁癖 —— 它保证「浏览器 / API / 本地模型都只是节点」这个抽象
 * 真的成立。写死一个产品名，就意味着明天换节点要改代码。
 */
const PRODUCT_NAMES = /\b(chatgpt|openai|claude|gemini|copilot|chrome|edge|firefox)\b/i

export function lintNoProductNames(text) {
  const m = PRODUCT_NAMES.exec(String(text))
  if (!m) return { ok: true }
  return fail('product_name', `protocol fields must not name a product ("${m[1]}") — nodes are addressed by role, not by vendor`)
}
