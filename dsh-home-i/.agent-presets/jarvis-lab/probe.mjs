/**
 * jarvis-lab-probe v2 — P2.1 修正版只读诊断插件。
 *
 * P2.1 按上游审查修正的七点：
 *  1) 写盘失败不再被误判成「插件未加载」：双目录回退 + 失败明细随工具返回 + 模块内累计。
 *  2) 每次调用独立记录 ID（seq + 时间戳），历史快照永不覆盖。
 *  3) 按 rc.3 真实签名调用：sessionController.list({ cursor? }, signal) → { items: SessionSummary[] }。
 *  4) 严格校验返回值结构：必须是对象且 items 为数组，否则判 shape-invalid，不拿「非 undefined」当成功。
 *  5) 失败分类细化：service-invisible / not-initialized / missing-dependency / method-missing /
 *     shape-invalid / call-failed / tools-unavailable / register-failed。
 *  6) 显式记录「是否声明依赖」这一对照变量（本轮刻意 inject = []，并探测 ctx.inject 是否存在）。
 *  7) 会话标题与 ID 一律脱敏（只留长度 + 短哈希），不落原文。
 *
 * 边界：只读。不建会话、不改会话、不改配置、不发网络请求。
 */

import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

export const name = 'jarvis-lab-probe'

/**
 * 刻意不声明依赖（对照变量）：本轮要实证回答「是否需要显式声明服务依赖」。
 * 若直接访问拿不到，会在诊断记录里标明 ctx.inject 是否可用，供下一轮决定是否改成显式声明。
 */
export const inject = []

const PRIMARY_DIR = 'D:\\DSH_Cache\\cache\\tmp\\p2-jarvis-lab'
const FALLBACK_DIR = join(tmpdir(), 'p2-jarvis-lab')
const BUILD = 'p21-' + new Date().toISOString().replace(/[:.]/g, '-')

/** 要探测的服务名：调度 / 继承相关。 */
const WATCH = [
  'sessionController',
  'agents',
  'agentPresets',
  'permissionPresets',
  'workspaceRegistry',
  'sessionTitle',
  'agentDefaultModel',
  'schedule',
  'tools',
  'subprocess',
  'sessions',
  'typert',
]

let seq = 0
/** 模块内累计的写盘失败，供后续调用一并返回（加载期失败也能被看见）。 */
const persistentFailures = []

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function hash8(value) {
  try {
    return createHash('sha256').update(String(value)).digest('hex').slice(0, 8)
  } catch {
    return null
  }
}

function maskId(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  return { len: value.length, head: value.slice(0, 3), hash8: hash8(value) }
}

function maskTitle(value) {
  if (typeof value !== 'string') return null
  return { len: value.length, hash8: hash8(value) }
}

function methodsOf(value, limit = 40) {
  const out = []
  try {
    for (const key in value) {
      if (typeof value[key] === 'function') out.push(key)
      if (out.length >= limit) break
    }
  } catch {
    // exotic proxies may throw on enumeration
  }
  return out
}

/** 访问错误归类：区分「尚未初始化」「缺依赖」「其它访问错误」。 */
function classifyAccessError(message) {
  const text = String(message || '').toLowerCase()
  if (/not (yet )?(available|ready|initialized|resolved|registered)/.test(text)) return 'not-initialized'
  if (/missing|required|depend|unresolved/.test(text)) return 'missing-dependency'
  return 'access-error'
}

/** 单个服务的可见性判定。 */
function classifyService(ctx, key) {
  const rec = { key }

  try {
    const value = ctx[key]
    if (value === undefined) rec.direct = 'undefined'
    else if (value === null) rec.direct = 'null'
    else {
      rec.direct = 'present'
      rec.valueType = typeof value
      rec.methods = methodsOf(value)
    }
  } catch (error) {
    rec.direct = 'throw'
    rec.directError = String((error && error.message) || error)
    rec.directErrorClass = classifyAccessError(rec.directError)
  }

  if (typeof ctx.get === 'function') {
    try {
      const value = ctx.get(key)
      rec.viaGet = value === undefined || value === null ? 'absent' : 'present'
    } catch (error) {
      rec.viaGet = 'throw'
      rec.viaGetError = String((error && error.message) || error)
    }
  } else {
    rec.viaGet = 'no-get-method'
  }

  if (rec.direct === 'present') rec.status = 'visible'
  else if (rec.direct === 'throw') rec.status = rec.directErrorClass
  else if (rec.direct === 'undefined' && rec.viaGet === 'absent') rec.status = 'service-invisible'
  else rec.status = 'unresolved'

  return rec
}

/** 写盘：主目录失败即回退到系统临时目录，两处都失败才算失败；返回完整轨迹。 */
function persist(baseName, data) {
  const tries = []
  for (const dir of [PRIMARY_DIR, FALLBACK_DIR]) {
    try {
      mkdirSync(dir, { recursive: true })
      const file = join(dir, baseName)
      writeFileSync(file, JSON.stringify(data, null, 2), 'utf8')
      tries.push({ dir, ok: true })
      return { ok: true, file, dir, tries }
    } catch (error) {
      tries.push({ dir, ok: false, error: String((error && error.message) || error) })
    }
  }
  return { ok: false, tries }
}

function baseRecord(ctx, phase) {
  const rec = {
    build: BUILD,
    phase,
    recordId: `${++seq}-${stamp()}`,
    at: new Date().toISOString(),
    pid: process.pid,
    node: process.version,
    platform: process.platform,
    dependencyDeclaration: {
      inject: [],
      declaresExplicitly: false,
      ctxInjectAvailable: typeof ctx.inject === 'function',
      ctxGetAvailable: typeof ctx.get === 'function',
    },
    services: {},
    ctxKeys: [],
  }
  try {
    rec.ctxKeys = Object.keys(ctx).slice(0, 150)
  } catch (error) {
    rec.ctxKeysError = String((error && error.message) || error)
  }
  for (const service of WATCH) rec.services[service] = classifyService(ctx, service)
  return rec
}

/** 按 rc.3 真实签名调用 list，并做严格结构校验。 */
async function callSessionList(sessionController) {
  const out = { attempted: true, signature: 'list(request, signal)' }

  if (typeof sessionController.list !== 'function') {
    out.status = 'method-missing'
    out.availableMethods = methodsOf(sessionController, 30)
    return out
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    // rc.3: list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue>
    // SessionListRequest = { cursor?: string }；SessionListValue = { items: SessionSummary[] }
    const raw = await sessionController.list({}, controller.signal)

    if (raw === undefined || raw === null) {
      out.status = 'shape-invalid'
      out.problem = 'resolved-undefined-or-null'
      out.gotType = String(raw)
      return out
    }
    if (typeof raw !== 'object') {
      out.status = 'shape-invalid'
      out.problem = 'not-an-object'
      out.gotType = typeof raw
      out.preview = String(raw).slice(0, 120)
      return out
    }

    const items = raw.items
    if (!Array.isArray(items)) {
      out.status = 'shape-invalid'
      out.problem = 'items-not-array'
      out.topLevelKeys = Object.keys(raw).slice(0, 12)
      out.itemsType = typeof items
      return out
    }

    out.status = 'ok'
    out.count = items.length
    out.truncatedHint = typeof raw.cursor === 'string' ? 'has-cursor' : 'no-cursor'
    out.sample = items.slice(0, 3).map((item) => {
      const row = item && typeof item === 'object' ? item : {}
      return {
        idMasked: maskId(row.id ?? row.sessionId),
        titleMasked: maskTitle(row.title),
        agentPreset: typeof row.agentPreset === 'string' ? row.agentPreset : null,
        blank: typeof row.blank === 'boolean' ? row.blank : null,
        keys: Object.keys(row).slice(0, 14),
      }
    })
    return out
  } catch (error) {
    out.status = 'call-failed'
    out.error = String((error && error.message) || error)
    out.errorName = (error && error.name) || null
    return out
  } finally {
    clearTimeout(timer)
  }
}

export function apply(ctx) {
  // ── 1. 加载时快照（写盘失败不隐藏，随工具返回） ──────────────────────────
  const loadRec = baseRecord(ctx, 'load')
  const loadPersist = persist('probe-load-' + loadRec.recordId + '.json', loadRec)
  if (!loadPersist.ok) persistentFailures.push({ phase: 'load', tries: loadPersist.tries })

  // ── 2. 注册只读探针工具 ────────────────────────────────────────────────
  let registerStatus = 'ok'
  let registerError = ''

  try {
    if (!ctx.tools || typeof ctx.tools.register !== 'function') {
      registerStatus = 'tools-unavailable'
      registerError = 'ctx.tools.register is not a function'
    } else {
      ctx.tools.register({
        name: 'jarvis_probe',
        description: [
          'JARVIS lab 只读诊断（P2.1 修正版）。',
          '探测本会话可见的 host 服务；真实调用一次 sessionController.list({}, signal) 并严格校验返回值结构。',
          '不创建/修改/删除任何会话，不改配置，不发网络请求。结果落盘为 JSON，会话标题与 ID 已脱敏。',
          '加载期写盘若失败，返回值中的 loadPersist.ok 为 false 并给出明细。',
        ].join('\n'),
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            call_session_list: {
              type: 'boolean',
              description: '是否真实调用 sessionController.list()。默认 true（只读）。',
            },
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { text: { type: 'string' } },
            required: ['text'],
          },
          render: (_args, value) => [{ type: 'text', text: value.text }],
        },
        async execute(args) {
          const wantList = !(args && args.call_session_list === false)
          const rec = baseRecord(ctx, 'call')
          rec.loadPersist = {
            ok: loadPersist.ok,
            file: loadPersist.file || null,
            tries: loadPersist.tries,
          }
          rec.earlierPersistFailures = persistentFailures.slice(0, 10)
          rec.sessionList = { attempted: false, status: 'skipped' }

          const sc = rec.services.sessionController
          if (!wantList) {
            rec.sessionList.status = 'skipped-by-argument'
          } else if (!sc || sc.status !== 'visible') {
            rec.sessionList.attempted = false
            rec.sessionList.status = sc ? sc.status : 'service-invisible'
            rec.sessionList.note = 'sessionController 未以可见状态暴露，未发起调用'
          } else {
            rec.sessionList = await callSessionList(ctx.sessionController)
          }

          const write = persist('probe-call-' + rec.recordId + '.json', rec)
          if (!write.ok) persistentFailures.push({ phase: 'call', tries: write.tries })

          const brief = {
            build: BUILD,
            recordId: rec.recordId,
            loaded: true,
            dependencyDeclaration: rec.dependencyDeclaration,
            serviceStatus: Object.fromEntries(
              Object.entries(rec.services).map(([key, value]) => [key, value.status]),
            ),
            sessionList: rec.sessionList,
            registerStatus,
            loadPersistOk: loadPersist.ok,
            persistOk: write.ok,
            persistFile: write.file || null,
            persistFailures: persistentFailures.slice(0, 10),
          }
          return { text: JSON.stringify(brief, null, 2) }
        },
      })
    }
  } catch (error) {
    registerStatus = 'register-failed'
    registerError = String((error && error.message) || error)
  }

  if (registerStatus !== 'ok') {
    const failRec = { build: BUILD, at: new Date().toISOString(), registerStatus, registerError }
    const write = persist('probe-register-' + stamp() + '.json', failRec)
    if (!write.ok) persistentFailures.push({ phase: 'register', tries: write.tries })
  }
}
