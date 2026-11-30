/**
 * The current Task Graph focus as a prompt-section contributor.
 *
 * Why: the graph at `127.0.0.1:9134` is the single source of truth for what the
 * master is working on (AGENTS.md rule 15). Without this section the agent has
 * to ask or guess; with it, every session opens already knowing the focus, the
 * pending-proposal count and what is blocked.
 *
 * Two hard rules, both load-bearing:
 *
 *   1. **Read-only.** This plugin only GETs `/api/context`. It never writes the
 *      graph, never touches `graph.db`, and never confirms a proposal — the
 *      human-confirmation gate (rule 15) must stay unreachable from here.
 *   2. **Never block a turn.** The section text is produced synchronously and
 *      the fetch is kicked off in the background with a short timeout. If the
 *      service is down, the previous snapshot (or a plain fallback) is rendered
 *      — a dead service must degrade the section, not fail the session.
 *
 * @module @local/dsh-taskgraph-focus
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Cordis plugin name. */
export const name = 'taskgraph-focus'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/** Section name owned by this plugin; unique across the registry by design. */
const SECTION_NAME = 'taskgraph:focus'

/** Where the graph service listens. */
const DEFAULT_BASE = 'http://127.0.0.1:9134'

/** Background refresh interval; the section is re-rendered each assembly. */
const REFRESH_MS = 60_000

/** Hard timeout for the context fetch — a hung service must not pile up. */
const TIMEOUT_MS = 2_000

/**
 * Last good snapshot, so a transient outage keeps the previous focus visible.
 * @type {{focus: object|null, pending: number, open: number, blocked: number, at: number}|null}
 */
let snapshot = null

/** Path of the on-disk cache keeping the focus across DSH restarts. */
function cachePath(env = process.env) {
  const home = (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '')
    ? env.DSH_HOME.trim()
    : 'I:\\DSHHome'
  return join(home, 'taskgraph-focus-cache.json')
}

/**
 * Load the on-disk snapshot once at startup.
 * @param path - cache file path.
 * @returns the parsed snapshot, or null.
 */
export function loadCache(path = cachePath()) {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'))
    if (raw && typeof raw.at === 'number') return raw
  } catch { /* first run or unreadable — fall through */ }
  return null
}

/**
 * Persist the snapshot so a DSH restart still shows the last known focus.
 * @param snap - snapshot to save.
 * @param path - cache file path.
 */
function saveCache(snap, path = cachePath()) {
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(snap), 'utf8')
  } catch { /* cache is best-effort; never fatal */ }
}

/**
 * Fetch `/api/context` with a hard timeout.
 * @param base - graph service base URL.
 * @returns the parsed context payload.
 */
async function fetchContext(base) {
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
  try {
    const r = await fetch(`${base}/api/context`, { signal: ac.signal })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return await r.json()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Translate a context payload into the snapshot kept in memory.
 * @param ctx - payload from `/api/context`.
 * @returns normalized snapshot.
 */
export function toSnapshot(ctx) {
  const rec = Array.isArray(ctx?.recent) ? ctx.recent : []
  const blocked = rec.filter((n) =>
    String(n?.status ?? '').toUpperCase() === 'BLOCKED').length
  return {
    focus: ctx?.focus ?? null,
    pending: Number(ctx?.pending_count ?? 0),
    open: Number(ctx?.open_count ?? 0),
    blocked,
    recent: rec.slice(0, 3).map((n) => ({
      title: String(n?.title ?? '').slice(0, 60),
      category: String(n?.category ?? ''),
    })),
    at: Date.now(),
  }
}

/** Fallback text when nothing has ever been fetched. */
const DEGRADED = '⚠️ 任务图谱服务（127.0.0.1:9134）当前读不到，**焦点不明** —— '
  + '需要时先探 `/api/health`，或提醒主人拉起服务。不要凭记忆编任务状态。\n'

/**
 * Render the injected section body.
 * @param snap - latest snapshot, or null.
 * @param base - graph service base URL.
 * @returns section text.
 */
export function renderFocus(snap = snapshot, base = DEFAULT_BASE) {
  const head = [
    '# 任务图谱焦点（只读注入）',
    '',
    `任务与任务关系的唯一真源是 \`graph.db\`，画布在 ${base}/ 。`,
    '本节的数字由服务实时给出，**AI 不得凭记忆改写任务状态**。',
    '',
  ]
  if (!snap) return head.concat(DEGRADED).join('\n')

  const ageMin = Math.max(0, Math.round((Date.now() - snap.at) / 60000))
  const stale = ageMin > 5 ? `（约 ${ageMin} 分钟前取的，服务可能不通）` : ''
  head.push(`- 进行中 ${snap.open} · 待确认 **${snap.pending}** · 卡住 ${snap.blocked}${stale}`)

  const f = snap.focus
  const fTitle = f?.title ?? f?.label ?? null
  head.push(fTitle
    ? `- 当前焦点：**${fTitle}**${f?.id ? `（\`${f.id}\`）` : ''}`
    : '- 当前焦点：未设置（画布上点一张卡设焦点）')

  if (snap.pending > 0) {
    head.push('')
    head.push(`有 **${snap.pending}** 条 AI 提议等你确认 —— 它们 \`pending=1\`，`
      + '**只有人在画布上点「接受」才转正**。AI 不转正、不代为确认。')
  }
  if (snap.recent?.length) {
    head.push('')
    head.push('最近变动：')
    for (const r of snap.recent) {
      const cat = r.category ? `  〔${r.category}〕` : ''
      head.push(`- ${r.title}${cat}`)
    }
  }
  head.push('')
  head.push('改任务请用一行命令上报（永远 pending=1）：'
    + '`python 报.py "标题" --status ACTIVE --note "在干什么"`')
  return head.join('\n') + '\n'
}

/**
 * Register the focus section and start the background refresher.
 * @param ctx - the host context carrying the `systemPrompt` service.
 */
export function apply(ctx) {
  const base = (typeof process.env.TASKGRAPH_URL === 'string'
    && process.env.TASKGRAPH_URL.trim() !== '')
    ? process.env.TASKGRAPH_URL.trim()
    : DEFAULT_BASE

  const path = cachePath()
  snapshot = loadCache(path)

  const refresh = async () => {
    try {
      snapshot = toSnapshot(await fetchContext(base))
      saveCache(snapshot, path)
    } catch { /* keep the previous snapshot; degraded rendering handles null */ }
  }
  void refresh()
  const timer = setInterval(() => { void refresh() }, REFRESH_MS)
  if (typeof timer.unref === 'function') timer.unref()

  ctx.effect(() => ctx.systemPrompt.section({
    name: SECTION_NAME,
    // Just after the level-0 rules and the persona: this is context about the
    // master's work, so it belongs near the top but below higher-priority rules.
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') + 1,
    // Rendered from data, not authored Markdown — no user `{{...}}` to preserve.
    interpolate: false,
    text: () => renderFocus(snapshot, base),
  }), 'taskgraph-focus.section()')

  ctx.effect(() => () => clearInterval(timer), 'taskgraph-focus.timer()')
  ctx.logger?.info?.(`[taskgraph-focus] 焦点注入已挂载：${base}`)
}
