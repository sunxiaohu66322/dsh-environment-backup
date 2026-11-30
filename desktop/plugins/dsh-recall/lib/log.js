/**
 * 脱敏调用日志（C3）—— 只记「发生了什么」，不记「说了什么」。
 *
 * ## 为什么单独抽出来
 *
 * 主流程里的 `search()` 是异步的、有超时、有失败分支。把写日志直接塞在里面，
 * 一旦日志路径不可写就会把检索也带崩——**日志不能成为故障源**。
 * 所以这里只做两件纯事：造一条记录、把它追加进文件。**调用方必须 try/catch。**
 *
 * ## 记录什么 / 不记什么
 *
 * 允许：时间、来源类型、耗时、候选数、过闸门数、成功/失败、错误摘要、脱敏标识。
 * 禁止：查询原文、对话正文、密钥、提示词。
 *
 * 「必要的脱敏标识」= 会话与查询的 **SHA-256 前 8 位**。
 * 这样同一会话的多次调用能串起来排查，却无法从日志反推出问的是什么。
 *
 * @module @local/dsh-recall/log
 */

import { appendFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'

/** 日志默认落点。I 盘是常驻盘，不是 C 盘（红线见 AGENTS.md 路径纪律）。 */
// 2026-11-27：跟随 DSH_HOME（rc.2 与 rc.3 共存期，硬编码旧家会把日志写进退役目录）
const __recallHome = (process.env.DSH_HOME ?? 'I:/DSHHome').replace(/\\/g, '/').replace(/\/+$/, '')
export const DEFAULT_LOG_PATH = `${__recallHome}/state/recall-calls.jsonl`

/** 单条错误摘要上限。 */
const MAX_ERROR = 200

/**
 * 把可能夹带凭据的片段打码。
 *
 * 顺序敏感：先打 URL 里的 key，再打 Bearer，再打通用 key=value。
 * @param text - 原始文本（通常是 error.message）。
 * @returns 打码后的短摘要。
 */
export function redact(text) {
  let s = typeof text === 'string' ? text : String(text ?? '')
  // ⚠️ 不能要求 `?` / `&` 前缀 —— 错误信息里的 key=xxx 常常是裸的
  //    （`HTTP 500 key=SECRET99`）。自检抓到过：第一版只认 URL 形态，漏掉了这种。
  s = s.replace(/\b(key|token|api[_-]?key|password|passwd|secret)\s*[:=]\s*[^\s,&;]+/gi,
    (_m, name) => `${name}=***`)
  s = s.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer ***')
  s = s.replace(/\b([A-Za-z0-9_-]{24,})\b/g, '***')
  return s.length > MAX_ERROR ? `${s.slice(0, MAX_ERROR)}…` : s
}

/** 取不可逆短标识：同一输入永远同一串，但反推不出原文。 */
export function tag(value) {
  const s = typeof value === 'string' ? value : String(value ?? '')
  if (s.length === 0) return ''
  return createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 8)
}

/**
 * 造一条调用记录。
 *
 * **`query` 只用来算 tag，绝不写进返回对象** —— 这样即使以后有人把记录对象直接
 * stringify 出去，也带不走原文。
 *
 * @param input - 见下。
 * @returns 可直接 JSON.stringify 的纯对象。
 */
export function callRecord(input) {
  const {
    sessionId,
    query,
    source = 'memhub',
    ok = true,
    candidates = 0,
    kept = 0,
    ms = 0,
    error = '',
    skipped = '',
  } = input ?? {}
  const record = {
    ts: new Date().toISOString(),
    source,
    session: tag(sessionId),
    query_tag: tag(query),
    ok: ok === true,
    candidates,
    kept,
    ms: Math.max(0, Math.round(Number(ms) || 0)),
  }
  if (skipped.length > 0) record.skipped = skipped
  if (!record.ok) record.error = redact(error)
  return record
}

/**
 * 追加一行 JSONL。**必须由调用方捕获异常**——日志失败不许影响检索。
 *
 * @param record - {@link callRecord} 的产物。
 * @param logPath - 目标文件。
 */
export async function appendRecord(record, logPath = DEFAULT_LOG_PATH) {
  const target = String(logPath)
  await mkdir(dirname(target), { recursive: true })
  await appendFile(target, `${JSON.stringify(record)}\n`, 'utf8')
}
