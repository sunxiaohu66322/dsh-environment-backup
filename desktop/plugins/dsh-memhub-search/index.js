/**
 * `memhub_search`: search the host 记忆管家 (memory-hub) — the cross-agent
 * conversation archive that lives on 192.168.0.101:8791 — as a native DSH Host
 * tool.
 *
 * Why this exists as its own tool: the hub is a DIFFERENT store from everything
 * else the session can already reach. `brain-bridge` reads the curated note
 * library (I:\.hermes\memories + Obsidian); `graph-memory` recalls this DSH
 * session's own prior turns. Neither can answer "what did I do in Codex last
 * month" or "which conversation decided X" — the hub holds every agent's turns
 * (codex / dsh / claude_code / zcode / hermes / trae, ~175k rows) plus the facts
 * and memories distilled from them. Before this tool, an agent asked to find
 * something there had no direct path and fell back to reading note files.
 *
 * The bundle is dependency-free (node builtins + global fetch) and registers a
 * RAW JSON-Schema tool definition, because an out-of-tree bundle cannot resolve
 * `@deepseek-ai/dsh-tools` — the profile's `node_modules` carries no
 * `@deepseek-ai` scope. It therefore validates its own arguments.
 *
 * Behaviours measured against the live hub before being written down:
 *   - `GET /api/hybrid_search` is the fused retriever: FTS5 top-30 + vector
 *     top-30, merged, scored by RRF (k=60), then reranked by
 *     importance/recency. It is the one endpoint worth wiring a tool to.
 *   - the GET endpoints answer WITHOUT the auth token (verified 200 with no
 *     header); only ingest/memory-write paths want `X-Auth-Token`. The token is
 *     therefore an optional config value, not a required one.
 *   - `limit` is clamped to 50 server-side rather than rejected, and `count` in
 *     the response is the number of rows RETURNED, not the number of matches —
 *     so a saturated `count` means "raise the limit and look again", never
 *     "there are exactly this many".
 *   - `scope=all` mixes turns/facts/memories, and condensed facts routinely
 *     outrank raw turns under RRF. `scope=turns` is what yields conversation
 *     原文, which is why the tool description spells that out.
 *   - an unknown `scope` is accepted by the server and quietly returns 0 rows,
 *     so the enum is enforced here instead.
 *   - a cold page cache made the first query after a host reboot take ~36s
 *     (warm: 15-25ms), which is why the default timeout is generous.
 */

/** Where the memory hub answers; the bundle config can repoint it. */
const DEFAULT_BASE_URL = 'http://192.168.0.101:8791'
/** Retrieval scopes the hub accepts. An unknown value would silently return 0. */
const SCOPES = ['all', 'turns', 'facts', 'memories']
/** Enough context to judge a hit without spending the whole context window. */
const DEFAULT_LIMIT = 8
/** Server-side clamp; asking for more is silently truncated, so refuse instead. */
const MAX_LIMIT = 50
/** Cold page cache after a host reboot measured ~36s; warm is 15-25ms. */
const DEFAULT_TIMEOUT_MS = 25000
const MIN_TIMEOUT_MS = 2000
const MAX_TIMEOUT_MS = 120000

export const name = 'memhub-search'
export const inject = ['tools', 'systemPrompt']

/** Raise a plain `Error` — an ordinary tool argument error the model can retry. */
function argError(message) {
  throw new Error(`memhub_search: ${message}`)
}

/**
 * Validate raw model arguments into the internal input shape.
 *
 * @param raw - untrusted tool arguments.
 * @returns the accepted input, with defaults applied.
 */
export function parseArgs(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) argError('arguments must be an object')
  const query = raw.query
  if (typeof query !== 'string') argError('query must be a string')
  if (query.trim().length === 0) argError('query must be a non-empty string')
  const scope = raw.scope === undefined ? 'all' : raw.scope
  if (typeof scope !== 'string' || !SCOPES.includes(scope)) {
    argError(`scope must be one of ${SCOPES.join(', ')}`)
  }
  let limit = DEFAULT_LIMIT
  if (raw.limit !== undefined) {
    if (typeof raw.limit !== 'number' || !Number.isInteger(raw.limit)) argError('limit must be an integer')
    if (raw.limit < 1 || raw.limit > MAX_LIMIT) argError(`limit must be between 1 and ${MAX_LIMIT}`)
    limit = raw.limit
  }
  const agent = raw.agent
  if (agent !== undefined && (typeof agent !== 'string' || agent.trim().length === 0)) {
    argError('agent must be a non-empty string when given')
  }
  return { query, scope, limit, ...(agent !== undefined ? { agent: agent.trim() } : {}) }
}

/**
 * Build the request URL.
 *
 * @param baseUrl - hub origin.
 * @param input - validated arguments.
 * @returns the absolute URL to fetch.
 */
export function buildUrl(baseUrl, input) {
  const url = new URL('/api/hybrid_search', baseUrl)
  url.searchParams.set('q', input.query)
  url.searchParams.set('scope', input.scope)
  url.searchParams.set('limit', String(input.limit))
  if (input.agent !== undefined) url.searchParams.set('agent', input.agent)
  return url.toString()
}

/** Render a unix-seconds timestamp (may be fractional) as ISO-8601 UTC. */
export function unixToIso(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return ''
  const date = new Date(seconds * 1000)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

/** Normalize one ISO timestamp, dropping anything unparseable. */
function isoOrEmpty(value) {
  if (typeof value !== 'string') return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

/**
 * Flatten one hub result row into the uniform shape the renderer and the output
 * schema share. Field names differ per scope (`preview` for turns, `fact` for
 * facts, `content`/`memory`/`text` for memories), and the hub may grow new ones,
 * so every read is defensive: an unrecognized row degrades to a labelled
 * placeholder instead of throwing away the hit.
 *
 * @param row - one element of the hub's `results` array.
 * @param index - the row's position, used as an id fallback.
 * @returns the normalized item.
 */
export function normalizeRow(row, index) {
  const source = row !== null && typeof row === 'object' ? row : {}
  const kind = typeof source.type === 'string' && source.type.length > 0 ? source.type : 'item'
  const id = typeof source.id === 'number' && Number.isInteger(source.id) ? source.id : index
  const text = [
    source.preview,
    source.fact,
    source.content,
    source.memory,
    source.text,
    source.summary,
  ].find(value => typeof value === 'string' && value.trim().length > 0)
  const when = isoOrEmpty(source.ts_iso) || unixToIso(source.created_at) || unixToIso(source.ts_unix)
  const agent = typeof source.agent === 'string' ? source.agent : ''
  const category = typeof source.category === 'string' ? source.category : ''
  const role = typeof source.role === 'string' ? source.role : ''
  return {
    kind,
    id,
    when,
    agent,
    category,
    role,
    text: typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '(row had no text field)',
  }
}

/** 把查询切成用于「相关性下限」判断的词元；长度 <2 的碎片（单字、标点残留）丢掉。 */
function queryTokens(query) {
  return query
    .toLowerCase()
    .split(/[\s,，、。：:;；/|()[\]{}"'“”‘’!?！？—\-_+*=<>]+/)
    .map(token => token.trim())
    .filter(token => token.length >= 2)
}

/**
 * 相关性下限（2026-10-22 修）。
 *
 * 缺陷：服务端是全文+向量融合召回，语义沾边就会返回，而且**凑满 limit 也不拒绝**
 * —— 实测查「验证等级 L1 L2 L3」返回了「用 ls 验证文件」「Vite 9131 端口」
 * 这类完全不相关的行，读的人很容易把「凑满 5 条」当成「就是这 5 条」。
 *
 * 修法：**不做硬过滤**（同义表述会被误杀，召回率比噪声更难补），只做软标注：
 * 命中查询词元的正常排前，一条都没命中的打 `weak: true` 排后面；
 * 如果全是弱匹配，渲染层会明确说「以下全部未命中查询关键词，不能当证据用」。
 *
 * @param items - normalized rows, in server order.
 * @param query - the raw query string.
 * @returns the reordered items plus the weak-match count.
 */
export function markRelevance(items, query) {
  const tokens = queryTokens(query)
  if (tokens.length === 0) return { items, weak: 0, total: items.length }
  const scored = items.map((item, index) => {
    const text = item.text.toLowerCase()
    const hits = tokens.filter(token => text.includes(token)).length
    return { item, index, hits }
  })
  const strong = scored.filter(entry => entry.hits > 0)
  const weak = scored.filter(entry => entry.hits === 0)
  const ordered = [...strong, ...weak].map((entry) => (
    entry.hits === 0 ? { ...entry.item, weak: true } : { ...entry.item, weak: false }
  ))
  return { items: ordered, weak: weak.length, total: items.length }
}

/** `2026-10-02T15:08:36Z` -> `2026-10-02 15:08:36`; empty stays empty. */
function shortTime(iso) {
  return iso.length >= 19 ? iso.slice(0, 19).replace('T', ' ') : iso
}

/** Build the model-facing text for one completed search. */
export function formatResult(input, items) {
  if (items.length === 0) {
    return `记忆管家 没有匹配「${input.query}」的记录（scope=${input.scope}）。\n`
      + '这是空结果，不是错误：换个关键词（中文分词会分掉长短语）、'
      + '或把 scope 换成 `turns` 直接搜对话原文。'
  }
  const header = `记忆管家「${input.query}」· scope=${input.scope} · ${items.length} 条`
  const lines = items.map((item) => {
    const tags = [item.kind, String(item.id)]
    if (item.agent.length > 0) tags.push(item.agent)
    if (item.role.length > 0) tags.push(item.role)
    if (item.category.length > 0) tags.push(item.category)
    const weakMark = item.weak === true ? '[弱匹配] ' : ''
    return `[${tags.join(' · ')}${item.when.length > 0 ? ` · ${shortTime(item.when)}` : ''}] ${weakMark}${item.text}`
  })
  const saturation = items.length >= input.limit && items.length >= MAX_LIMIT
    ? '\n\n(已达服务端上限 50 条；要更全就换更具体的关键词。)'
    : ''
  const weakCount = items.filter(item => item.weak === true).length
  let weakNote = ''
  if (weakCount > 0 && weakCount === items.length) {
    weakNote = '\n\n⚠ 以上全部未命中查询关键词（只是语义相近），**不能当作「我这样说过 / 定过」的证据**。'
      + '换更具体的词，或把 scope 改成 `turns` 直接搜对话原文。'
  } else if (weakCount > 0) {
    weakNote = `\n\n(其中 ${weakCount} 条未命中查询关键词，已标 [弱匹配] 排在后面，不要当结论用。)`
  }
  return `${header}\n\n${lines.join('\n')}${weakNote}${saturation}`
}

/** Turn a non-2xx response body into a short, quotable snippet. */
function bodySnippet(text) {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > 200 ? `${flat.slice(0, 200)}…` : flat
}

/**
 * Register the `memhub_search` tool.
 *
 * @param ctx - the plugin context (owns `tools` and `systemPrompt`).
 * @param config - optional `baseUrl`, `token`, `timeoutMs` overrides.
 */
export function apply(ctx, config = {}) {
  const baseUrl = typeof config.baseUrl === 'string' && config.baseUrl.length > 0
    ? config.baseUrl.replace(/\/+$/, '')
    : DEFAULT_BASE_URL
  const token = typeof config.token === 'string' && config.token.length > 0 ? config.token : ''
  const timeoutMs = clampTimeout(config.timeoutMs)

  const request = async (url, signal) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const onAbort = () => controller.abort()
    if (signal?.aborted === true) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    try {
      return await fetch(url, {
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          ...(token.length > 0 ? { 'X-Auth-Token': token } : {}),
        },
      })
    } catch (cause) {
      if (signal?.aborted === true) throw cause
      if (controller.signal.aborted) {
        throw new Error(`memhub_search: 记忆管家在 ${timeoutMs}ms 内没有响应（${baseUrl}）。`
          + '首次查询遇冷页缓存可能较慢；若持续无响应，检查 101 上的 memory-steward-api 是否在运行。')
      }
      throw new Error(`memhub_search: 连不上记忆管家 ${baseUrl} — ${cause.message}. `
        + 'On 101: `sudo -n systemctl status memory-steward-api`.')
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  ctx.tools.register({
    name: 'memhub_search',
    description: 'Search the host 记忆管家 (memory-hub) on 192.168.0.101:8791 — the cross-agent archive of EVERY agent\'s past conversations '
      + '(codex / dsh / claude_code / zcode / hermes / trae, ~175k turns) plus the facts and memories distilled from them. '
      + 'This is a DIFFERENT store from `brain-bridge` (the curated note library I:\\.hermes\\memories + Obsidian) and from `graph-memory` (this session\'s own recall): '
      + 'reach for `memhub_search` whenever the question is about what was done or said in some OTHER session or another tool — "以前我们聊过什么", "我什么时候说过 X", '
      + '"那个项目当时是怎么定的", "别的工具里做过吗". '
      + 'Retrieval is hybrid: full-text (FTS5) and semantic (vector) candidates fused by RRF, so keyword and paraphrase both work. '
      + '`scope: "all"` (default) mixes condensed facts with raw turns and facts often outrank turns; use `scope: "turns"` to get conversation 原文, '
      + '`scope: "facts"` for distilled statements, `scope: "memories"` for the memory layer. '
      + 'An empty result is not an error — the hub tokenizes Chinese, so try a shorter keyword before concluding nothing exists.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description: 'What to look for, in Chinese or English. A short keyword phrase retrieves best — the hub tokenizes, so a long sentence can split into noise.',
        },
        scope: {
          type: 'string',
          enum: SCOPES,
          description: 'Which layer to search. "all" (default) mixes everything; "turns" returns raw conversation excerpts (best for "what did we actually say"); '
            + '"facts" returns distilled statements with category and importance; "memories" the memory layer.',
        },
        limit: {
          type: 'integer',
          description: `Maximum rows to return, 1–${MAX_LIMIT}. Default ${DEFAULT_LIMIT}. The server clamps at ${MAX_LIMIT}, so larger values are rejected here.`,
        },
        agent: {
          type: 'string',
          description: 'Restrict turn results to one agent: codex, dsh, claude_code, zcode, hermes, or trae. Omit to search all agents.',
        },
      },
    },
    timeoutMs: timeoutMs + 5000,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['count', 'items'],
        properties: {
          count: { type: 'integer' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['kind', 'id', 'when', 'agent', 'category', 'role', 'text'],
              properties: {
                kind: { type: 'string' },
                id: { type: 'integer' },
                when: { type: 'string' },
                agent: { type: 'string' },
                category: { type: 'string' },
                role: { type: 'string' },
                text: { type: 'string' },
              },
            },
          },
        },
      },
      render: (args, value) => [{ type: 'text', text: formatResult(parseArgs(args), value.items) }],
    },
    async execute(args, exec) {
      const input = parseArgs(args)
      const response = await request(buildUrl(baseUrl, input), exec.signal)
      const body = await response.text()
      if (!response.ok) {
        throw new Error(`memhub_search: 记忆管家返回 HTTP ${response.status} — ${bodySnippet(body)}`)
      }
      let parsed
      try {
        parsed = JSON.parse(body)
      } catch {
        throw new Error(`memhub_search: 记忆管家返回的不是 JSON — ${bodySnippet(body)}`)
      }
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.error === 'string') {
        throw new Error(`memhub_search: 记忆管家报错 — ${parsed.error}`)
      }
      const rows = parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.results) ? parsed.results : []
      const raw = rows.slice(0, input.limit).map(normalizeRow)
      const { items } = markRelevance(raw, input.query)
      return { count: items.length, items }
    },
    presentCall: args => ({
      card: 'generic',
      title: `记忆管家: ${args.query}`,
      kind: 'search',
      rawInput: args.query,
    }),
  })

  // Routing, not description text. The three memory-facing routes each own a
  // store, and the failure mode this prevents is an agent answering "我以前说
  // 过…" out of the curated notes because it never learned the archive exists.
  // Order 1380 keeps it ahead of the file-search guidance at 1390.
  ctx.systemPrompt.section({
    name: 'tool:memhub-search',
    order: 1380,
    text: ({ scope }) => ctx.tools.get('memhub_search', scope) === undefined
      ? ''
      : 'Recalling the past: three separate stores back that up, and picking the right one is the whole trick. '
        + '`memhub_search` covers the 记忆管家 — every agent\'s past conversations (codex, dsh, claude_code, zcode, hermes, trae) and the facts distilled '
        + 'from them; use it for anything about what was done or said in an earlier session or in another tool. '
        + '`brain-bridge` covers the curated note library and Obsidian vault; use it for written-down decisions, project archives, and iron rules. '
        + '`graph-memory` covers only this session\'s own recall. '
        + 'When a request says "以前 / 上次 / 之前那个 / 我当时 / 别的工具里", search `memhub_search` before concluding nothing is recorded.',
  })
}

/** Resolve the configured request budget, falling back to the default. */
function clampTimeout(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS
  return Math.min(Math.max(Math.round(value), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS)
}
