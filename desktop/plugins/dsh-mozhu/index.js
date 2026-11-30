/**
 * 墨枢 (PlotPilot) 控制面 —— 从 DSH 直接读写墨枢的运行参数。
 *
 * 墨枢是本地 Tauri 桌面应用（`plotpilot.exe`），它拉起的后端是打包好的
 * `plotpilot-backend.exe`，监听 `127.0.0.1:8005` 并暴露一套完整 REST API。
 * 这个 bundle 把那套 API 收敛成三个原生 DSH 工具：
 *
 *   mozhu_status   只看不改 —— 后端 / 模型档 / 嵌入 / 小说就绪度，可选真实探活
 *   mozhu_config   改参数 —— 切换与编辑模型档、嵌入设置、小说设置
 *   mozhu_fix      一键修 —— 拉起后端 + 修掉让「推演」必然失败的已知配置
 *
 * 本机实测事实（2026-10-03，103 工作站，全部来自真实调用）：
 *
 *   - 打包后端在 `protocol: openai` 下默认走 OpenAI **Responses API**，而这个
 *     构建（openai 1.109.1 + Python 3.14.5）上必崩：
 *     `'typing.Union' object has no attribute '__discriminator__'`。
 *     同一个档案把 `use_legacy_chat_completions` 打开、改走 Chat Completions，
 *     实测 `ok=true`、4.6 秒返回「连接成功」。
 *     —— 所以「推演点了没反应 / 报错」通常不是模型不行，是这一个开关。
 *   - 该错误信息不含 404/400 等降级关键词，所以 app 自己的自动降级不会触发，
 *     必须显式改配置。仓库源码版与打包版行为一致，换后端启动方式救不了。
 *   - `POST /api/v1/llm-control/test` 是唯一能真实验证一条模型链路的接口；
 *     它按传入的档案现测，不依赖当前激活档，也不写库。
 *   - `PUT /api/v1/llm-control` 接收完整 `LLMControlConfig`
 *     （version / active_profile_id / endpoint_mode / profiles），整份替换。
 *     所以写回必须走「读 → 改 → 写」，不能只发增量。
 *   - `GET /api/v1/llm-control` **带短 TTL 进程缓存**：写完立刻回读会拿到旧值。
 *     探活必须用「刚写进去的那份存档」，不能用回读结果，否则会拿旧的 false
 *     再撞一次 Responses API，误报成「改了也没用」。
 *   - `PUT /api/v1/settings/embedding/` 与 `PUT /api/v1/novels/{id}` 的**响应**
 *     在这个构建上会抛 500（`EmbeddingConfigModel` 没有 `to_api_dict` 等），
 *     但写入已经在抛错之前落库 —— 所以按「回执坏了」处理，再用 GET 复核真值。
 *   - 「点推演返回空、什么都不出」还有第二个独立原因：推演的提示词把
 *     `worldbuilding.content` 列为必填，而它是变量中心的变量，只有
 *     `PUT /api/v1/novels/{id}/worldbuilding` 会物化它。拆书车间的导入器
 *     把世界观写进了 `bible_world_settings`，但把每条的 `name` 写成
 *     `拆书世界观·NN`（匿名编号），而 PlotPilot 的
 *     `bible_dto_world_settings_to_slices` **只认 `<维度>.<字段>`**，
 *     于是五维全空 → 变量中心为空 → 网关把会话判成 `BLOCKED`、
 *     `invocation_next_action=blocked`、`plot_options: []`。
 *     本插件按契约顺序复原匿名编号并 PUT 回去，把它重新物化。
 *   - 破甲层（`/api/v1/jb/*`）只存在于仓库源码；桌面壳跑的是 6 月的打包 exe，
 *     没有这些路由。探测到 404 就说明当前进程里没有破甲层，与配置无关。
 *   - **永远不要为了「确保在跑」再起第二个后端**：额外一个实例会让两边的守护
 *     进程互相顶掉，正在服务的后端会被杀掉。本插件只在确认 8005 无人监听时，
 *     才通过桌面壳启动，并轮询到健康为止。
 *
 * 出树 bundle 解析不到 `@deepseek-ai/dsh-tools`（profile 的 node_modules 里没有
 * `@deepseek-ai` 作用域），所以这里注册的是 RAW JSON-Schema 工具定义，
 * 参数校验由下面的 `parse*Args` 自己负责。
 */

import { spawn } from 'node:child_process'

/** 墨枢后端地址；本地固定，可用 config 或 `MOZHU_BASE` 覆盖。 */
const DEFAULT_BASE = 'http://127.0.0.1:8005'
/** 桌面壳；只有它会把数据目录注入成 `%APPDATA%\com.plotpilot.desktop\data`。 */
const DEFAULT_EXE = 'D:\\SimonApp\\novel_projects\\PlotPilot\\plotpilot.exe'
/** 普通读接口的预算。 */
const FAST_MS = 15000
/** 真实调一次模型的预算（探活）。 */
const PROBE_MS = 150000
/** 拉起桌面壳后等待后端起来的预算。 */
const START_WAIT_MS = 90000
/** 工具级协作预算，覆盖「启动 + 探活」最长路径。 */
const TOOL_TIMEOUT_MS = 300000

/** 判定用的严重度。 */
const BLOCK = 'block'
const WARN = 'warn'

/**
 * 世界观五维契约，抄自 `shared/taxonomy/worldbuilding_contract_cn_v1.yaml`。
 * 顺序即契约顺序，复原匿名编号的世界观条目时要靠它。
 */
const WORLDBUILDING_DIMENSIONS = {
  core_rules: ['power_system', 'physics_rules', 'magic_tech'],
  geography: ['terrain', 'climate', 'resources', 'ecology'],
  society: ['politics', 'economy', 'class_system'],
  culture: ['history', 'religion', 'taboos'],
  daily_life: ['food_clothing', 'language_slang', 'entertainment'],
}

export const name = 'mozhu'
export const inject = ['tools']

/** 抛一个普通参数错误，模型可以直接改了重试。 */
function argError(message) {
  throw new Error(`mozhu: ${message}`)
}

function readString(raw, key) {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') argError(`${key} must be a string`)
  if (value.trim().length === 0) argError(`${key} must be a non-empty string when given`)
  return value.trim()
}

function readBoolean(raw, key) {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') argError(`${key} must be a boolean`)
  return value
}

function readNumber(raw, key) {
  const value = raw[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) argError(`${key} must be a number`)
  return value
}

function readInteger(raw, key) {
  const value = readNumber(raw, key)
  if (value === undefined) return undefined
  if (!Number.isInteger(value)) argError(`${key} must be an integer`)
  return value
}

/** API key 一律只报「有没有」，绝不回显。 */
function keyState(key) {
  return typeof key === 'string' && key.length > 0 ? '已设置' : '空'
}

/**
 * 一个带超时和外部取消的 JSON 请求。非 2xx 抛出带响应体的错误，
 * 因为墨枢的 4xx 正文里有真正的失败原因（例如上游 403/429 原文）。
 */
async function request(base, method, path, body, timeoutMs, signal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
  const forward = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', forward, { once: true })
  try {
    const response = await fetch(base + path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`${method} ${path} -> HTTP ${response.status}: ${text.slice(0, 500)}`)
    }
    return text.trim() === '' ? null : JSON.parse(text)
  } catch (error) {
    if (error?.name === 'AbortError' && signal?.aborted) throw new Error('已取消')
    if (error?.name === 'AbortError') throw new Error(`${method} ${path} 超过 ${timeoutMs}ms 未返回`)
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', forward)
  }
}

/** 后端探活；不通返回 null 而不是抛错，因为「没在跑」本身就是要报告的状态。 */
async function readHealth(base, signal) {
  try {
    return await request(base, 'GET', '/health', undefined, 8000, signal)
  } catch {
    return null
  }
}

/** LLM 控制面板：激活档 + 全部档案 + 原始 config（写回时要整份用）。 */
async function readPanel(base, signal) {
  const data = await request(base, 'GET', '/api/v1/llm-control', undefined, FAST_MS, signal)
  const config = data?.config ?? {}
  return {
    config,
    activeId: config.active_profile_id ?? null,
    endpointMode: config.endpoint_mode ?? null,
    profiles: Array.isArray(config.profiles) ? config.profiles : [],
  }
}

/** 面向模型/主人的档案摘要：key 只报有没有。 */
function summarizeProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    protocol: profile.protocol ?? 'openai',
    model: profile.model ?? '',
    base_url: profile.base_url ?? '',
    api_key: keyState(profile.api_key),
    use_legacy_chat_completions: profile.use_legacy_chat_completions === true,
    temperature: profile.temperature ?? null,
    max_tokens: profile.max_tokens ?? null,
  }
}

/** 真实调一次模型。传入档案现测，不写库、不动激活档。 */
async function probeProfile(base, profile, signal) {
  const result = await request(base, 'POST', '/api/v1/llm-control/test', profile, PROBE_MS, signal)
  return {
    ok: result?.ok === true,
    latency_ms: result?.latency_ms ?? null,
    error: typeof result?.error === 'string' ? result.error : '',
    preview: typeof result?.preview === 'string' ? result.preview.slice(0, 200) : '',
  }
}

/** 小说清单。列表接口会把正文一起带回来，这里只留摘要，绝不把正文塞进输出。 */
async function listNovels(base, signal) {
  const list = await request(base, 'GET', '/api/v1/novels/', undefined, 60000, signal)
  if (!Array.isArray(list)) return []
  return list.map(novel => ({
    id: novel.id,
    title: novel.title ?? '',
    stage: novel.stage ?? '',
    chapters: Array.isArray(novel.chapters) ? novel.chapters.length : 0,
    total_word_count: novel.total_word_count ?? null,
    target_chapters: novel.target_chapters ?? null,
    target_words_per_chapter: novel.target_words_per_chapter ?? null,
    has_bible: novel.has_bible === true,
    has_outline: novel.has_outline === true,
    auto_approve_mode: novel.auto_approve_mode === true,
    autopilot_status: novel.autopilot_status ?? null,
  }))
}

/** 设定集条目数 —— 「推演」的输入就是这些东西，空了推演就是空转。 */
async function bibleCounts(base, novelId, signal) {
  const bible = await request(base, 'GET', `/api/v1/bible/novels/${novelId}/bible`, undefined, 30000, signal)
  const size = value => (Array.isArray(value) ? value.length : 0)
  return {
    characters: size(bible?.characters),
    locations: size(bible?.locations),
    world_settings: size(bible?.world_settings),
    style_notes: size(bible?.style_notes),
    timeline_notes: size(bible?.timeline_notes),
  }
}

/** 世界观五维分组里非空字段的数量。 */
function worldbuildingFilled(worldbuilding) {
  let filled = 0
  for (const [dimension, fields] of Object.entries(WORLDBUILDING_DIMENSIONS)) {
    const block = worldbuilding?.[dimension]
    if (block === null || typeof block !== 'object') continue
    for (const field of fields) {
      if (String(block[field] ?? '').trim() !== '') filled++
    }
  }
  return filled
}

/**
 * 从 Bible 的 `world_settings` 复原五维分组。
 *
 * 规范形是 `name = "<维度>.<字段>"` —— PlotPilot 的
 * `bible_dto_world_settings_to_slices` 只认这个形状，认不出来就整组丢空，
 * 于是变量中心里的 `worldbuilding.content` 永远为空，推演一进去就被判
 * 「必填变量缺失」直接返回空结果。
 *
 * 但拆书车间 2026-10-03 之前的导入器写的是 `拆书世界观·NN`（匿名编号），
 * 一个字段都对不上。所以这里对认不出的条目按**契约顺序**依次补位，
 * 多出来的（例如 `·核心法则`，它另有用途）丢弃。
 */
function worldbuildingFromBible(settings) {
  const slices = {}
  const ordered = []
  for (const [dimension, fields] of Object.entries(WORLDBUILDING_DIMENSIONS)) {
    slices[dimension] = {}
    for (const field of fields) ordered.push([dimension, field])
  }
  const anonymous = []
  for (const row of Array.isArray(settings) ? settings : []) {
    const name = String(row?.name ?? '').trim()
    const text = String(row?.description ?? '').trim()
    if (text === '') continue
    const dot = name.indexOf('.')
    const dimension = dot > 0 ? name.slice(0, dot) : ''
    const field = dot > 0 ? name.slice(dot + 1).trim() : ''
    if (WORLDBUILDING_DIMENSIONS[dimension]?.includes(field)) {
      slices[dimension][field] = text
      continue
    }
    anonymous.push(text)
  }
  let cursor = 0
  for (const text of anonymous) {
    while (cursor < ordered.length && slices[ordered[cursor][0]][ordered[cursor][1]] !== undefined) cursor++
    if (cursor >= ordered.length) break
    const [dimension, field] = ordered[cursor]
    slices[dimension][field] = text
    cursor++
  }
  return slices
}

/** 读一本小说的世界观五维分组。 */
async function readWorldbuilding(base, novelId, signal) {
  try {
    return await request(base, 'GET', `/api/v1/novels/${novelId}/worldbuilding`, undefined, FAST_MS, signal)
  } catch {
    return null
  }
}

/**
 * 把 Bible 里的世界观重建进世界观表 + 变量中心。
 *
 * 只在五维全空时动手 —— 用户在世界观面板手改过的内容优先。写入走公开的
 * `PUT /api/v1/novels/{id}/worldbuilding`，它同时会物化变量中心的
 * `worldbuilding.content`（`_sync_worldbuilding_variable_hub`），
 * 这一步才是推演不再被拦的关键。写完回读确认真值。
 */
async function syncWorldbuilding(base, novel, signal) {
  const current = await readWorldbuilding(base, novel.id, signal)
  const already = worldbuildingFilled(current)
  if (already > 0) return { synced: false, filled: already, reason: 'already-filled' }
  const bible = await request(base, 'GET', `/api/v1/bible/novels/${novel.id}/bible`, undefined, 30000, signal)
  const slices = worldbuildingFromBible(bible?.world_settings)
  const planned = worldbuildingFilled(slices)
  if (planned === 0) return { synced: false, filled: 0, reason: 'no-source' }
  await request(base, 'PUT', `/api/v1/novels/${novel.id}/worldbuilding`, slices, 60000, signal)
  const confirmed = await readWorldbuilding(base, novel.id, signal)
  const landed = worldbuildingFilled(confirmed)
  if (landed === 0) {
    throw new Error(`《${novel.title}》的世界观写进去了却没生效（写入 ${planned} 个字段，读回 0）。`)
  }
  return { synced: true, filled: landed, reason: 'rebuilt-from-bible' }
}

/** 嵌入配置（向量检索用）。 */async function readEmbedding(base, signal) {
  try {
    return await request(base, 'GET', '/api/v1/settings/embedding/', undefined, FAST_MS, signal)
  } catch {
    return null
  }
}

/** 破甲层（无穷破甲）配置；打包后端没有这些路由，返回 null 即「本进程无破甲层」。 */
async function readRelay(base, signal) {
  try {
    return await request(base, 'GET', '/api/v1/jb/config', undefined, 8000, signal)
  } catch {
    return null
  }
}

/** 探一个 Ollama 服务的模型列表，用来判断嵌入地址是否真的可用。 */
async function probeOllama(baseUrl, signal) {
  if (typeof baseUrl !== 'string' || baseUrl.length === 0) return null
  const root = baseUrl.replace(/\/v1\/?$/, '').replace(/\/$/, '')
  try {
    const tags = await request(root, 'GET', '/api/tags', undefined, 8000, signal)
    const models = Array.isArray(tags?.models) ? tags.models.map(m => m?.name).filter(Boolean) : []
    return { reachable: true, models }
  } catch {
    return { reachable: false, models: [] }
  }
}

/**
 * 按 id / 完整标题 / 标题子串找一本小说。
 *
 * 子串匹配是刻意的：拆书车间的目录名（「财阀的母狗们」）与墨枢里的书名
 * （「母狗专业户：红星财阀的性资源垄断」）常常不一致，主人报书名时只会报
 * 自己记得的那个。找不到时返回 undefined，由 assess 报一条可读的问题，
 * 而不是伪造一本「没有设定集」的小说。
 */
function findNovel(novels, key) {
  return novels.find(novel => novel.id === key)
    ?? novels.find(novel => novel.title === key)
    ?? novels.find(novel => novel.title.includes(key))
    ?? novels.find(novel => novel.id.includes(key))
}

/** 把观察到的状态翻成一串「哪里不对、怎么修」。 */
function assess(state) {
  const issues = []
  const push = (level, code, message) => issues.push({ level, code, message })

  if (state.health === null) {
    push(BLOCK, 'backend-down', '墨枢后端（127.0.0.1:8005）没有响应。mozhu_fix 会用桌面壳把它拉起来。')
    return issues
  }

  const active = state.profiles.find(profile => profile.id === state.activeId)
  if (active === undefined) {
    push(BLOCK, 'no-active-profile', '没有激活的模型档，所有生成/推演都会失败。用 mozhu_config action=activate 选一个。')
  } else {
    if (keyState(active.api_key) === '空') {
      push(BLOCK, 'active-missing-key', `激活档「${active.name}」没有 API Key。`)
    }
    if ((active.model ?? '') === '') {
      push(BLOCK, 'active-missing-model', `激活档「${active.name}」没有填模型名。`)
    }
    if ((active.protocol ?? 'openai') === 'openai' && active.use_legacy_chat_completions !== true) {
      push(BLOCK, 'responses-api-broken', `激活档「${active.name}」走 OpenAI Responses API，这个构建上必崩（typing.Union __discriminator__）。mozhu_fix 可一键改走 Chat Completions。`)
    }
  }

  if (state.embedding === null) {
    push(WARN, 'embedding-unreadable', '读不到嵌入配置，向量检索可能不可用。')
  } else if (state.embeddingProbe !== null && state.embeddingProbe.reachable === false) {
    push(WARN, 'embedding-unreachable', `嵌入地址 ${state.embedding.base_url} 连不上（向量检索会退化成关键词）。`)
  } else if (state.embeddingProbe !== null && state.embeddingProbe.reachable
    && state.embedding.model && !state.embeddingProbe.models.includes(state.embedding.model)
    && !state.embeddingProbe.models.some(name => name.startsWith(`${state.embedding.model}:`))) {
    push(WARN, 'embedding-model-missing', `嵌入地址上没有 ${state.embedding.model} 这个模型。`)
  }

  if (state.relay === null) {
    push(WARN, 'no-relay', '当前后端进程没有破甲层（/api/v1/jb/*）。桌面壳跑的是打包 exe，破甲层只在仓库源码里 —— R18 内容要靠模型自己扛。')
  }

  const novel = state.novel
  if (state.novelMissing !== null) {
    push(WARN, 'novel-not-found', `没有匹配到小说 ${JSON.stringify(state.novelMissing)}；现有：${state.novels.map(n => `${n.id}（${n.title}）`).join('、') || '（一本都没有）'}`)
  }
  if (novel !== null) {
    if (novel.has_bible !== true) {
      push(BLOCK, 'novel-no-bible', `《${novel.title}》还没有设定集，推演的输入是空的。先跑 拆书车间\导入墨枢.py 导入。`)
    } else if (novel.bible !== null && novel.bible.characters === 0) {
      push(BLOCK, 'novel-no-characters', `《${novel.title}》设定集里一个角色都没有。`)
    }
    if (novel.has_outline !== true) {
      push(WARN, 'novel-no-outline', `《${novel.title}》还没有主线大纲（has_outline=false）—— 这正是「推演主线」要产出的东西。`)
    }
    if (novel.chapters === 0) {
      push(WARN, 'novel-no-chapters', `《${novel.title}》还没有章节。`)
    }
    if (novel.worldbuilding_filled === 0 && novel.has_bible === true) {
      push(BLOCK, 'worldbuilding-not-materialized', `《${novel.title}》的世界观没进变量中心（worldbuilding.content 为空），点「推演」只会返回空结果并报「必填变量缺失」。mozhu_fix 能从 Bible 里重建并物化。`)
    }
  }

  return issues
}

/** 组装一次完整体检。`probe` 打开时会真的调一次模型（花 token）。 */
async function collectStatus(base, options, signal) {
  const health = await readHealth(base, signal)
  const state = {
    base,
    health,
    profiles: [],
    activeId: null,
    endpointMode: null,
    config: null,
    embedding: null,
    embeddingProbe: null,
    relay: null,
    novels: [],
    novel: null,
    novelMissing: null,
    probe: null,
  }
  if (health === null) {
    state.issues = assess(state)
    return state
  }

  const panel = await readPanel(base, signal)
  state.config = panel.config
  state.activeId = panel.activeId
  state.endpointMode = panel.endpointMode
  state.profiles = panel.profiles

  const [embedding, relay, novels] = await Promise.all([
    readEmbedding(base, signal),
    readRelay(base, signal),
    listNovels(base, signal).catch(() => []),
  ])
  state.embedding = embedding
  state.relay = relay
  state.novels = novels
  if (embedding !== null) state.embeddingProbe = await probeOllama(embedding.base_url, signal)

  if (options.novel !== undefined) {
    const target = findNovel(novels, options.novel)
    if (target === undefined) {
      state.novelMissing = options.novel
    } else {
      const worldbuilding = await readWorldbuilding(base, target.id, signal)
      state.novel = {
        ...target,
        bible: target.has_bible === true ? await bibleCounts(base, target.id, signal) : null,
        worldbuilding_filled: worldbuildingFilled(worldbuilding),
      }
    }
  }

  const active = state.profiles.find(profile => profile.id === state.activeId)
  if (options.probe && active !== undefined && keyState(active.api_key) === '已设置' && (active.model ?? '') !== '') {
    try {
      state.probe = { profile_id: active.id, ...(await probeProfile(base, active, signal)) }
    } catch (error) {
      state.probe = { profile_id: active.id, ok: false, latency_ms: null, error: error.message, preview: '' }
    }
  }

  state.issues = assess(state)
  return state
}

/** 体检结果的文字投影。 */
function formatStatus(value) {
  const lines = []
  lines.push(value.backend.up
    ? `墨枢后端在跑：${value.backend.base_url} · v${value.backend.version ?? '?'} · 已运行 ${Math.round(value.backend.uptime_seconds ?? 0)} 秒`
    : `墨枢后端没在跑（${value.backend.base_url} 无响应）`)
  if (value.active_profile !== null) {
    const active = value.active_profile
    lines.push(`激活模型档：${active.name}（${active.id}）· ${active.protocol} · ${active.model || '(未填模型)'} · Chat Completions=${active.use_legacy_chat_completions ? '开' : '关'}`)
  }
  if (value.profiles.length > 0) {
    lines.push('模型档：')
    for (const profile of value.profiles) {
      const mark = profile.id === value.active_profile_id ? '*' : ' '
      lines.push(`  ${mark} ${profile.id} | ${profile.protocol} | ${profile.model || '(空)'} | key=${profile.api_key} | legacy=${profile.use_legacy_chat_completions}`)
    }
  }
  if (value.embedding !== null) {
    const reach = value.embedding.reachable === null ? '未探' : value.embedding.reachable ? '可达' : '不可达'
    lines.push(`嵌入：${value.embedding.model || '(空)'} @ ${value.embedding.base_url || '(空)'} · ${reach}`)
  }
  lines.push(`破甲层（/api/v1/jb）：${value.relay_available ? '在' : '不在（打包后端没有这些路由）'}`)
  if (value.novels.length > 0) {
    lines.push('小说：')
    for (const novel of value.novels) {
      lines.push(`  ${novel.id} | ${novel.title} | ${novel.chapters} 章 / ${novel.total_word_count ?? 0} 字 | 设定集=${novel.has_bible ? '有' : '无'} | 大纲=${novel.has_outline ? '有' : '无'}`)
    }
  }
  if (value.novel !== null && value.novel.bible !== null) {
    const bible = value.novel.bible
    lines.push(`《${value.novel.title}》设定集：角色 ${bible.characters} · 地点 ${bible.locations} · 世界观 ${bible.world_settings} · 文风 ${bible.style_notes} · 时间线 ${bible.timeline_notes}`)
  }
  if (value.probe !== null) {
    lines.push(value.probe.ok
      ? `探活：${value.probe.profile_id} 通了（${value.probe.latency_ms}ms）`
      : `探活：${value.probe.profile_id} 失败 —— ${value.probe.error}`)
  }
  lines.push(value.issues.length === 0 ? '就绪度：没有发现问题。' : '就绪度：')
  for (const issue of value.issues) {
    lines.push(`  [${issue.level === BLOCK ? '阻断' : '提醒'}] ${issue.code} — ${issue.message}`)
  }
  return lines.join('\n')
}

/** `mozhu_status` 参数。 */
function parseStatusArgs(raw) {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) argError('arguments must be an object')
  return { novel: readString(raw, 'novel'), probe: readBoolean(raw, 'probe') ?? false }
}

/** `mozhu_config` 参数。 */
const CONFIG_ACTIONS = ['activate', 'update-profile', 'add-profile', 'remove-profile', 'set-embedding', 'set-novel']

function parseConfigArgs(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) argError('arguments must be an object')
  const action = readString(raw, 'action')
  if (action === undefined) argError(`action is required; one of ${CONFIG_ACTIONS.join(', ')}`)
  if (!CONFIG_ACTIONS.includes(action)) argError(`action must be one of ${CONFIG_ACTIONS.join(', ')}`)

  const input = {
    action,
    profile: readString(raw, 'profile'),
    name: readString(raw, 'name'),
    protocol: readString(raw, 'protocol'),
    base_url: readString(raw, 'base_url'),
    api_key: readString(raw, 'api_key'),
    model: readString(raw, 'model'),
    preset_key: readString(raw, 'preset_key'),
    notes: readString(raw, 'notes'),
    temperature: readNumber(raw, 'temperature'),
    max_tokens: readInteger(raw, 'max_tokens'),
    timeout_seconds: readInteger(raw, 'timeout_seconds'),
    use_legacy_chat_completions: readBoolean(raw, 'use_legacy_chat_completions'),
    embedding_mode: readString(raw, 'embedding_mode'),
    embedding_api_key: readString(raw, 'embedding_api_key'),
    embedding_base_url: readString(raw, 'embedding_base_url'),
    embedding_model: readString(raw, 'embedding_model'),
    novel: readString(raw, 'novel'),
    target_words_per_chapter: readInteger(raw, 'target_words_per_chapter'),
    target_chapters: readInteger(raw, 'target_chapters'),
    auto_approve_mode: readBoolean(raw, 'auto_approve_mode'),
  }

  if (input.protocol !== undefined && !['openai', 'anthropic', 'gemini'].includes(input.protocol)) {
    argError('protocol must be one of openai, anthropic, gemini')
  }
  if (action === 'activate' && input.profile === undefined) argError('activate needs `profile` (档案 id 或 name)')
  if (action === 'update-profile' && input.profile === undefined) argError('update-profile needs `profile` (档案 id 或 name)')
  if (action === 'remove-profile' && input.profile === undefined) argError('remove-profile needs `profile` (档案 id 或 name)')
  if (action === 'add-profile') {
    if (input.name === undefined) argError('add-profile needs `name`')
    if (input.model === undefined) argError('add-profile needs `model`')
  }
  if (action === 'set-embedding'
    && input.embedding_mode === undefined && input.embedding_base_url === undefined
    && input.embedding_model === undefined && input.embedding_api_key === undefined) {
    argError('set-embedding needs at least one of embedding_mode / embedding_base_url / embedding_model / embedding_api_key')
  }
  if (action === 'set-novel') {
    if (input.novel === undefined) argError('set-novel needs `novel` (小说 id 或 title)')
    const fields = ['target_words_per_chapter', 'target_chapters', 'auto_approve_mode']
    if (fields.every(key => input[key] === undefined)) argError(`set-novel needs at least one of ${fields.join(' / ')}`)
  }
  return input
}

/** 按 id 或 name 找档案。 */
function findProfile(profiles, key) {
  const found = profiles.find(profile => profile.id === key) ?? profiles.find(profile => profile.name === key)
  if (found === undefined) {
    argError(`找不到模型档 ${JSON.stringify(key)}；现有：${profiles.map(p => p.id).join(', ')}`)
  }
  return found
}

/** 整份写回 LLM 控制面板。
 *
 * 墨枢的 PUT 是**整份替换**语义：只发变更部分等于把其余档案全删掉。加上
 * `GET /api/v1/llm-control` 带短 TTL 进程缓存，「读到旧值 → 写回」就会把
 * 别人（或另一个窗口）刚改的内容整片抹掉 —— 2026-10-03 实测踩过：一次
 * 基于陈旧读取的写回把 6 条模型档冲成了 3 条空壳，推演直接不能用。
 *
 * 所以这里写一次、读回校验一次，条数变少或目标档案缺失就重写一次，
 * 仍不对就报错退出，绝不静默留下残缺配置。
 */
async function writePanel(base, panel, profiles, activeId, signal) {
  const body = {
    version: typeof panel.config.version === 'number' ? panel.config.version : 1,
    active_profile_id: activeId,
    endpoint_mode: panel.endpointMode ?? 'unified',
    profiles,
  }
  let last = null
  for (let attempt = 1; attempt <= 2; attempt++) {
    const data = await request(base, 'PUT', '/api/v1/llm-control', body, FAST_MS, signal)
    const saved = data?.config ?? {}
    const savedProfiles = Array.isArray(saved.profiles) ? saved.profiles : []
    const missing = profiles.filter(profile => !savedProfiles.some(row => row.id === profile.id))
    last = { saved_profiles: savedProfiles, saved_active: saved.active_profile_id ?? null, attempts: attempt }
    if (missing.length === 0 && savedProfiles.length >= profiles.length) return last
  }
  throw new Error(`墨枢写回后模型档变少了（发出 ${profiles.length}、落库 ${last.saved_profiles.length}）—— 大概率有另一个窗口或会话在同时改配置。已停止写入，请关掉墨枢的模型设置页再重试。`)
}

/**
 * 用第二条读路径给 LLM 面板做新鲜度对照。
 *
 * `GET /api/v1/llm-control` 有短 TTL 缓存，而 `/settings/llm-configs/` 读的是
 * 同一张表的不同投影。两条路径的档案数对不上就说明第一条读到了旧值 ——
 * 此时整份写回会事故性地冲掉配置，必须先中止。
 */
async function readPanelIdCount(base, signal) {
  try {
    const rows = await request(base, 'GET', '/api/v1/settings/llm-configs/', undefined, FAST_MS, signal)
    return Array.isArray(rows) ? rows.length : null
  } catch {
    return null
  }
}

/** `mozhu_fix` 参数。 */
function parseFixArgs(raw) {
  if (raw === undefined || raw === null) return { dryRun: false, start: true, probe: true, novel: undefined }
  if (typeof raw !== 'object' || Array.isArray(raw)) argError('arguments must be an object')
  return {
    dryRun: readBoolean(raw, 'dry_run') ?? false,
    start: readBoolean(raw, 'start') ?? true,
    probe: readBoolean(raw, 'probe') ?? true,
    novel: readString(raw, 'novel'),
  }
}

/**
 * 拉起桌面壳并等后端健康。
 *
 * 用 `spawn(detached)` + `stdio: 'ignore'`：不建管道（受限沙箱下 `pipe` 会
 * EPERM），进程自成一組，Host 退出也不带走它。
 */
async function startShell(exe, base, signal) {
  const child = spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false })
  child.unref()
  const deadline = Date.now() + START_WAIT_MS
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 2000))
    if (signal?.aborted) throw new Error('已取消')
    const health = await readHealth(base, signal)
    if (health !== null) return { started: true, pid: child.pid ?? null, health }
  }
  throw new Error(`已启动 ${exe}（pid ${child.pid ?? '?'}），但 ${base}/health 在 ${Math.round(START_WAIT_MS / 1000)} 秒内仍无响应。请确认桌面窗口是否弹出、或手动双击 plotpilot.exe。`)
}

/** 注册三个工具。 */
export function apply(ctx, config = {}) {
  const base = typeof config.baseUrl === 'string' && config.baseUrl.length > 0
    ? config.baseUrl.replace(/\/$/, '')
    : (process.env.MOZHU_BASE ?? DEFAULT_BASE)
  const exe = typeof config.plotpilotExe === 'string' && config.plotpilotExe.length > 0
    ? config.plotpilotExe
    : DEFAULT_EXE

  ctx.tools.register({
    name: 'mozhu_status',
    description: '墨枢（PlotPilot，本地小说写作/世界推演系统，后端 127.0.0.1:8005）的一站式体检：后端是否在跑、当前激活的是哪条模型链路、每条模型档的协议/模型/密钥状态、嵌入（向量检索）配置、破甲层是否在、所有小说及其设定集与大纲就绪度，并给出「写推演就绪度」的问题清单。'
      + '`novel` 传入小说 id 或标题可看那一本的设定集条目数（角色/地点/世界观/文风/时间线）。'
      + '`probe: true` 会用当前激活档真的调一次模型（花 token、约 3–10 秒），这是唯一能确认链路真的通的办法。'
      + '只读，不改任何配置。要改参数用 mozhu_config，要一键修用 mozhu_fix。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        novel: { type: 'string', description: '小说 id（如 novel-cs-64c4f8d4）或标题；给定时返回这本的设定集条目数。' },
        probe: { type: 'boolean', description: '是否用激活档真实调一次模型验证链路。默认 false。' },
      },
    },
    timeoutMs: TOOL_TIMEOUT_MS,
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: formatStatus(value) }],
      presentationMeta: (_args, value) => ({
        backendUp: value.backend.up,
        activeProfile: value.active_profile_id,
        issues: value.issues.length,
      }),
    },
    async execute(args, exec) {
      const input = parseStatusArgs(args)
      const state = await collectStatus(base, { novel: input.novel, probe: input.probe === true }, exec.signal)
      exec.signal.throwIfAborted()
      const active = state.profiles.find(profile => profile.id === state.activeId)
      return {
        backend: {
          up: state.health !== null,
          base_url: base,
          version: state.health?.version ?? null,
          build_id: state.health?.build_id ?? null,
          uptime_seconds: state.health?.uptime_seconds ?? null,
        },
        active_profile_id: state.activeId,
        active_profile: active === undefined ? null : summarizeProfile(active),
        endpoint_mode: state.endpointMode,
        profiles: state.profiles.map(summarizeProfile),
        embedding: state.embedding === null ? null : {
          mode: state.embedding.mode ?? null,
          model: state.embedding.model ?? '',
          base_url: state.embedding.base_url ?? '',
          reachable: state.embeddingProbe === null ? null : state.embeddingProbe.reachable === true,
          available_models: state.embeddingProbe === null ? [] : state.embeddingProbe.models,
        },
        relay_available: state.relay !== null,
        novels: state.novels,
        novel: state.novel === null ? null : {
          id: state.novel.id,
          title: state.novel.title,
          has_bible: state.novel.has_bible === true,
          has_outline: state.novel.has_outline === true,
          chapters: state.novel.chapters,
          bible: state.novel.bible,
        },
        probe: state.probe,
        issues: state.issues,
      }
    },
  })

  ctx.tools.register({
    name: 'mozhu_config',
    description: '读改墨枢（PlotPilot，后端 127.0.0.1:8005）的运行参数，不需要打开软件的设置界面。'
      + 'action=activate 切换激活的模型档（`profile` 传 id 或名字）；'
      + 'action=update-profile 改一条已有档案（`profile` + 任意 name/base_url/api_key/model/protocol/temperature/max_tokens/timeout_seconds/use_legacy_chat_completions/preset_key/notes）；'
      + 'action=add-profile 新建档案（至少 name + model，可选 base_url/api_key/protocol）；'
      + 'action=remove-profile 删除一条档案（`profile` 传 id 或名字；只剩一条时拒绝执行）；'
      + 'action=set-embedding 改向量检索用的嵌入模型（embedding_mode/embedding_base_url/embedding_model/embedding_api_key）；'
      + 'action=set-novel 改小说设置（novel + target_words_per_chapter/target_chapters/auto_approve_mode）。'
      + 'API key 只写不读：返回里永远不出现密钥原文。'
      + '注意：protocol=openai 的档案必须把 use_legacy_chat_completions 打开，否则这个构建上必崩（点一次「推演」就报 typing.Union __discriminator__）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: CONFIG_ACTIONS, description: '要做的操作。' },
        profile: { type: 'string', description: 'activate/update-profile 用：模型档 id 或名字。' },
        name: { type: 'string', description: 'add-profile 用：档案显示名。update-profile 也可以改它。' },
        protocol: { type: 'string', enum: ['openai', 'anthropic', 'gemini'], description: '协议。默认 openai。' },
        base_url: { type: 'string', description: '接口地址，例如 https://api.commandcode.ai/provider/v1 或 http://192.168.0.101:15722。' },
        api_key: { type: 'string', description: '密钥。只在需要写入时提供；不会回显。' },
        model: { type: 'string', description: '模型 id，例如 deepseek/deepseek-v4.1-flash。' },
        preset_key: { type: 'string', description: '预设键，例如 custom-openai-compatible / claude-official。' },
        notes: { type: 'string', description: '备注。' },
        temperature: { type: 'number', description: '采样温度。' },
        max_tokens: { type: 'integer', description: '单次最大输出 token。' },
        timeout_seconds: { type: 'integer', description: '请求超时秒数。' },
        use_legacy_chat_completions: { type: 'boolean', description: 'true=走 Chat Completions（这个构建上唯一能用的路径）；false=走 Responses API（必崩）。' },
        embedding_mode: { type: 'string', description: 'embedding 模式，例如 openai / local。' },
        embedding_base_url: { type: 'string', description: 'embedding 地址，例如 http://192.168.0.101:11434/v1。' },
        embedding_model: { type: 'string', description: 'embedding 模型，例如 nomic-embed-text。' },
        embedding_api_key: { type: 'string', description: 'embedding 密钥。' },
        novel: { type: 'string', description: 'set-novel 用：小说 id 或标题。' },
        target_words_per_chapter: { type: 'integer', description: '每章目标字数（500–20000）。' },
        target_chapters: { type: 'integer', description: '目标章节数。' },
        auto_approve_mode: { type: 'boolean', description: '自动批准模式（开着就不用每章点确认）。' },
      },
    },
    timeoutMs: TOOL_TIMEOUT_MS,
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    async execute(args, exec) {
      const input = parseConfigArgs(args)
      const signal = exec.signal
      const health = await readHealth(base, signal)
      if (health === null) {
        throw new Error(`墨枢后端没在跑（${base} 无响应）。先调 mozhu_fix 把它拉起来。`)
      }

      if (input.action === 'set-embedding') {
        const current = (await readEmbedding(base, signal)) ?? {}
        const body = {
          mode: input.embedding_mode ?? current.mode ?? 'openai',
          api_key: input.embedding_api_key ?? current.api_key ?? '',
          base_url: input.embedding_base_url ?? current.base_url ?? '',
          model: input.embedding_model ?? current.model ?? '',
          use_gpu: current.use_gpu !== false,
          model_path: current.model_path ?? '',
        }
        const saved = await request(base, 'PUT', '/api/v1/settings/embedding/', body, FAST_MS, signal)
          .catch(async error => {
            // 这个构建的 PUT 响应序列化是坏的：写库成功之后才在
            // `EmbeddingConfigModel.to_api_dict` 上抛 500。所以「500 + 这条
            // 消息」按「写进去了、回执坏了」处理，再用 GET 复核真实落库值。
            if (!String(error.message).includes('to_api_dict')) throw error
            const confirmed = (await readEmbedding(base, signal)) ?? {}
            if (confirmed.model !== body.model || confirmed.base_url !== body.base_url || confirmed.mode !== body.mode) {
              throw new Error(`嵌入设置没落库：想要 ${body.model} @ ${body.base_url}，实际读到 ${confirmed.model} @ ${confirmed.base_url}。`)
            }
            return { ...confirmed, __receiptBroken: true }
          })
        return {
          action: input.action,
          changed: Object.keys(body),
          embedding: {
            mode: saved?.mode ?? body.mode,
            model: saved?.model ?? body.model,
            base_url: saved?.base_url ?? body.base_url,
            api_key: keyState(saved?.api_key ?? body.api_key),
          },
          message: `嵌入设置已写入：${saved?.model ?? body.model} @ ${saved?.base_url ?? body.base_url}（模式 ${saved?.mode ?? body.mode}）。`
            + (saved?.__receiptBroken === true
              ? ' 注：这个构建的 PUT 回执本身抛 500（EmbeddingConfigModel.to_api_dict 缺失），已改用 GET 复核确认真实落库。'
              : ''),
        }
      }

      if (input.action === 'set-novel') {
        const novels = await listNovels(base, signal)
        const target = findNovel(novels, input.novel)
        if (target === undefined) {
          throw new Error(`找不到小说 ${JSON.stringify(input.novel)}；现有：${novels.map(n => `${n.id}(${n.title})`).join(', ')}`)
        }
        const body = {}
        if (input.target_words_per_chapter !== undefined) body.target_words_per_chapter = input.target_words_per_chapter
        if (input.target_chapters !== undefined) body.target_chapters = input.target_chapters
        if (input.auto_approve_mode !== undefined) body.generation_prefs = { auto_approve_mode: input.auto_approve_mode }
        let receiptBroken = false
        try {
          await request(base, 'PUT', `/api/v1/novels/${target.id}`, body, FAST_MS, signal)
        } catch (error) {
          // 同 set-embedding：返回体序列化坏掉时写入其实已经落库，复核再说。
          receiptBroken = true
          if (!String(error.message).includes('HTTP 500')) throw error
        }
        const confirm = findNovel(await listNovels(base, signal), target.id) ?? target
        const landed = (body.target_words_per_chapter === undefined || confirm.target_words_per_chapter === body.target_words_per_chapter)
          && (body.target_chapters === undefined || confirm.target_chapters === body.target_chapters)
          && (input.auto_approve_mode === undefined || confirm.auto_approve_mode === input.auto_approve_mode)
        if (!landed) {
          throw new Error(`《${target.title}》的设置没落库：写入 ${JSON.stringify(body)}，读回 ${JSON.stringify({ target_words_per_chapter: confirm.target_words_per_chapter, target_chapters: confirm.target_chapters, auto_approve_mode: confirm.auto_approve_mode })}。`)
        }
        return {
          action: input.action,
          novel_id: target.id,
          written: body,
          message: `《${target.title}》已更新：${JSON.stringify(body)}。`
            + (input.auto_approve_mode === true ? ' 自动批准已开，写章节不再逐章确认。' : '')
            + (receiptBroken ? '（PUT 回执抛了 500，已用读回确认真实落库。）' : ''),
          novel: {
            target_words_per_chapter: confirm.target_words_per_chapter,
            target_chapters: confirm.target_chapters,
            auto_approve_mode: confirm.auto_approve_mode,
          },
        }
      }

      const panel = await readPanel(base, signal)
      let profiles = panel.profiles
      let activeId = panel.activeId
      let touched = null

      if (input.action === 'activate') {
        touched = findProfile(profiles, input.profile)
        activeId = touched.id
      } else if (input.action === 'remove-profile') {
        const found = findProfile(profiles, input.profile)
        if (profiles.length <= 1) argError('这是最后一个模型档，删掉墨枢就没有可用链路了')
        // 删掉激活档会留下「没有可用链路」的配置：`_sanitize_config` 在列表为空时
        // 会把内置空壳预设补回来，激活档被顶到空档上，推演直接报错。
        // 2026-10-03 实测踩过，所以这里强制先切档再删。
        if (found.id === activeId) argError(`「${found.name}」是当前激活档，不能删；先 activate 到别的档再删，或直接 update-profile 改它`)
        profiles = profiles.filter(profile => profile.id !== found.id)
        touched = found
      } else if (input.action === 'add-profile') {
        const taken = new Set(profiles.map(profile => profile.id))
        let id = `profile-${profiles.length + 1}`
        for (let n = profiles.length + 1; taken.has(id); n++) id = `profile-${n}`
        touched = {
          id,
          name: input.name,
          preset_key: input.preset_key ?? 'custom-openai-compatible',
          protocol: input.protocol ?? 'openai',
          base_url: input.base_url ?? '',
          api_key: input.api_key ?? '',
          model: input.model ?? '',
          temperature: input.temperature ?? 0.7,
          max_tokens: input.max_tokens ?? 120000,
          timeout_seconds: input.timeout_seconds ?? 300,
          extra_headers: {},
          extra_query: {},
          extra_body: {},
          notes: input.notes ?? '',
          use_legacy_chat_completions: input.use_legacy_chat_completions ?? true,
        }
        profiles = [...profiles, touched]
      } else {
        const found = findProfile(profiles, input.profile)
        const patched = { ...found }
        for (const key of ['name', 'protocol', 'base_url', 'api_key', 'model', 'preset_key', 'notes',
          'temperature', 'max_tokens', 'timeout_seconds', 'use_legacy_chat_completions']) {
          if (input[key] !== undefined) patched[key] = input[key]
        }
        profiles = profiles.map(profile => (profile.id === found.id ? patched : profile))
        touched = patched
      }

      const written = await writePanel(base, panel, profiles, activeId, signal)
      const savedTouched = written.saved_profiles.find(profile => profile.id === touched.id) ?? touched
      return {
        action: input.action,
        profile_id: touched.id,
        active_profile_id: written.saved_active,
        profile: summarizeProfile(savedTouched),
        message: input.action === 'activate'
          ? `激活档已切到「${savedTouched.name}」(${savedTouched.id}) · ${savedTouched.model}。`
          : input.action === 'remove-profile'
            ? `已删除模型档「${touched.name}」(${touched.id})，剩 ${written.saved_profiles.length} 条，激活档为 ${written.saved_active}。`
          : input.action === 'add-profile'
            ? `已新建模型档「${savedTouched.name}」(${savedTouched.id})。`
            : `已更新模型档「${savedTouched.name}」(${savedTouched.id})。`
              + (savedTouched.use_legacy_chat_completions === true ? ' Chat Completions 已开。' : ''),
      }
    },
  })

  ctx.tools.register({
    name: 'mozhu_fix',
    description: '一键把墨枢（PlotPilot）修到「打开软件点推演就能出结果」的状态。它按顺序做四件事：'
      + '① 后端没在跑就用桌面壳 plotpilot.exe 拉起来（并轮询到健康为止，绝不另起第二个后端）；'
      + '② 把所有 protocol=openai 的模型档的 use_legacy_chat_completions 打开 —— 这个构建上的 Responses API 必崩（typing.Union __discriminator__），这是「推演点了没反应」的头号原因；'
      + '③ 把小说的世界观从 Bible 重建进变量中心（拆书导入的书五维常常全空，推演会被判「必填变量缺失」直接返回空结果），`novel` 指定小说 id/标题，省略则取章节最多的那本；'
      + '④ 用激活档真实调一次模型验证链路，如果失败就逐条试其他档案，告诉你哪条能用。'
      + '`dry_run: true` 只报告将要改什么，不写库。`start: false` 不尝试启动软件。'
      + '改完依然不通时，它会如实报出每一条档案的真实错误原文（例如上游 403/429 授权失败）。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        dry_run: { type: 'boolean', description: '只检查并报告将要做的改动，不写入。默认 false。' },
        start: { type: 'boolean', description: '后端没在跑时是否用 plotpilot.exe 拉起。默认 true。' },
        probe: { type: 'boolean', description: '是否真实探活模型链路。默认 true。' },
        novel: { type: 'string', description: '要修世界观变量的那本小说（id 或标题子串）。省略则自动取章节最多的那本。' },
      },
    },
    timeoutMs: TOOL_TIMEOUT_MS,
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    async execute(args, exec) {
      const input = parseFixArgs(args)
      const signal = exec.signal
      const steps = []
      let health = await readHealth(base, signal)

      if (health === null) {
        if (!input.start) {
          throw new Error(`墨枢后端没在跑（${base} 无响应），且 start=false。手动启动：双击 ${exe}`)
        }
        steps.push(`后端没在跑 → 用 ${exe} 启动`)
        const started = await startShell(exe, base, signal)
        health = started.health
        steps.push(`后端已起来（v${health.version ?? '?'}）`)
      } else {
        steps.push(`后端在跑（v${health.version ?? '?'}，已运行 ${Math.round(health.uptime_seconds ?? 0)} 秒）`)
      }

      const panel = await readPanel(base, signal)
      const toPatch = panel.profiles.filter(profile => (profile.protocol ?? 'openai') === 'openai'
        && profile.use_legacy_chat_completions !== true)

      // 写回是整份替换：先确认手里这份面板不是陈旧缓存，否则宁可不动手。
      if (toPatch.length > 0 && !input.dryRun) {
        const oracle = await readPanelIdCount(base, signal)
        if (oracle !== null && oracle !== panel.profiles.length) {
          throw new Error(`读到的模型档数不一致（llm-control ${panel.profiles.length} 条 vs settings ${oracle} 条），说明面板缓存是旧的。这次写回会把配置冲坏，已中止；隔几秒重试一次即可。`)
        }
      }

      // 世界观变量：拆书导入的书往往五维全空，推演会被判「必填变量缺失」而返回空。
      const novels = await listNovels(base, signal).catch(() => [])
      const target = input.novel !== undefined
        ? findNovel(novels, input.novel)
        : [...novels].sort((a, b) => b.chapters - a.chapters)[0]
      if (input.novel !== undefined && target === undefined) {
        steps.push(`找不到小说 ${JSON.stringify(input.novel)}，跳过世界观修复`)
      } else if (target !== undefined) {
        if (input.dryRun) {
          const filled = worldbuildingFilled(await readWorldbuilding(base, target.id, signal))
          steps.push(filled > 0
            ? `《${target.title}》世界观已有 ${filled} 个字段，无需修复`
            : `[dry_run] 将用《${target.title}》Bible 里的世界观重建五维分组并物化变量`)
        } else {
          const result = await syncWorldbuilding(base, target, signal)
          steps.push(result.synced
            ? `已用 Bible 重建《${target.title}》世界观：${result.filled} 个字段进变量中心（推演不再被判「必填变量缺失」）`
            : result.reason === 'already-filled'
              ? `《${target.title}》世界观已有 ${result.filled} 个字段，跳过`
              : `《${target.title}》Bible 里没有可识别的世界观字段，跳过`)
        }
      }

      // `GET /api/v1/llm-control` 带短 TTL 进程缓存：写完立刻重读会拿到旧值，
      // 于是探活又会用旧的 false 去打 Responses API、又一次撞上那个必崩。
      // 所以探活一律用「我们刚写进去的那份」，不再回读。
      let effective = panel.profiles

      if (toPatch.length === 0) {
        steps.push('所有 OpenAI 协议档案的 Chat Completions 开关都已经是开的，无需改动')
      } else if (input.dryRun) {
        steps.push(`[dry_run] 将要打开 Chat Completions：${toPatch.map(p => `${p.name}(${p.id})`).join('、')}`)
      } else {
        effective = panel.profiles.map(profile => (toPatch.some(p => p.id === profile.id)
          ? { ...profile, use_legacy_chat_completions: true }
          : profile))
        await writePanel(base, panel, effective, panel.activeId, signal)
        steps.push(`已打开 Chat Completions：${toPatch.map(p => `${p.name}(${p.id})`).join('、')}`)
      }

      const results = []
      if (input.probe && !input.dryRun) {
        const candidates = [
          effective.find(profile => profile.id === panel.activeId),
          ...effective.filter(profile => profile.id !== panel.activeId),
        ].filter(profile => profile !== undefined
          && keyState(profile.api_key) === '已设置'
          && (profile.model ?? '') !== '')
        for (const profile of candidates) {
          try {
            const result = await probeProfile(base, profile, signal)
            results.push({ profile_id: profile.id, name: profile.name, ...result })
            if (result.ok) break
          } catch (error) {
            results.push({ profile_id: profile.id, name: profile.name, ok: false, latency_ms: null, error: error.message.slice(0, 400), preview: '' })
          }
        }
      }

      const working = results.find(result => result.ok)
      const lines = ['墨枢修复：', ...steps.map(step => `  · ${step}`)]
      if (results.length > 0) {
        lines.push('  探活：')
        for (const result of results) {
          lines.push(result.ok
            ? `    ✓ ${result.name}(${result.profile_id}) ${result.latency_ms}ms → ${result.preview || '有返回'}`
            : `    ✗ ${result.name}(${result.profile_id}) ${result.error}`)
        }
      }
      if (working !== undefined) {
        lines.push(`结论：链路已通，用「${working.name}」。打开墨枢点推演即可。`)
      } else if (input.dryRun) {
        lines.push('结论：[dry_run] 未写入、未探活。去掉 dry_run 再跑一次即可落地。')
      } else if (input.probe) {
        lines.push('结论：仍然不通 —— 错误原文见上。若都是上游 403/429，说明那台代理的授权/配额有问题，不是墨枢配置问题。')
      } else {
        lines.push('结论：配置已改，未探活。')
      }

      return {
        steps,
        patched_profiles: toPatch.map(profile => profile.id),
        probes: results,
        working_profile_id: working?.profile_id ?? null,
        message: lines.join('\n'),
      }
    },
  })
}
