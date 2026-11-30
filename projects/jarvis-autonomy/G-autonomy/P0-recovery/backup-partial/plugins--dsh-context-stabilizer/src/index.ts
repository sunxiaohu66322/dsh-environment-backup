/**
 * `dsh-context-stabilizer` — keep the prompt prefix stable, and say when it is not.
 *
 * WHAT IT DOES
 * ------------
 * Registers one prompt section holding a small, frozen resident layer, writes
 * everything else to an on-demand directory the agent can fetch by id, and
 * records four hashes per turn so a prefix change is named rather than guessed.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * --------------------------------
 * It does not touch `packages/`. Everything below is public plugin API, taken
 * from the two shipped plugins that already register sections
 * (`@local/dsh-master-rules` and `@deepseek-ai/dsh-file-reference-local`), and
 * the section is inserted with an explicit numeric order rather than a
 * `getSectionOrder()` lookup — `SECTION_ORDERS` is a closed enumeration of 30
 * fixed names and contains no slot for a third-party layer, so asking for one
 * would return `undefined` and throw.
 *
 * It also does not claim to make the cache hit. It cannot see the provider.
 * What it can do is make the local half deterministic and observable.
 *
 * FAILURE POSTURE
 * ---------------
 * A stabiliser that takes the session down is worse than no stabiliser, so every
 * filesystem read is total and every failure degrades: a missing rule file
 * produces an empty layer, a budget overflow reports instead of throwing out of
 * `apply()`, and a hash failure leaves the previous lock intact. The one thing
 * it refuses to do quietly is truncate.
 *
 * @module dsh-context-stabilizer
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'

import {
  DEFAULT_PLAN,
  type DocumentPool,
  type LayerPlan,
  loadLayerPlan,
  materialiseLayers,
  persistOnDemand,
  selectResidentBlocks,
} from './context-layer.ts'
import { parseDocument } from './context-indexer.ts'
import {
  type PrefixHashes,
  applyLock,
  hashRuleFiles,
  hashSectionOrder,
  hashToolSchema,
  hashWorkspace,
  readLock,
  renderStability,
} from './prefix-lock.ts'
import { RESIDENT_MAX_BYTES, RESIDENT_SOFT_BYTES, type BudgetVerdict, checkResidentBudget } from './prefix-budget-guard.ts'
import { resolveDshHome, stateDir, utf8Bytes } from './storage.ts'

/** Cordis plugin name. */
export const name = 'context-stabilizer'

/**
 * Services this plugin needs.
 *
 * `systemPrompt` to register the section, `tools` to publish the on-demand
 * reader. Nothing else — a broad `inject` list would couple this plugin to
 * services it never calls and make it the first thing to break on upgrade.
 */
export const inject = ['systemPrompt', 'tools']

/**
 * Section name. Prefixed `ctx:` so it cannot collide with the host's
 * `deployment:persona-prefix`, `pojia:operation-mode`, `master:level0-rules` or
 * `context:file-reference`.
 */
export const SECTION_NAME = 'ctx:stabilizer-resident'

/**
 * Explicit numeric order.
 *
 * Placed after the level-0 rules (`@local/dsh-master-rules` registers at
 * `DEPLOYMENT_PERSONA_PREFIX - 1`, i.e. `-1`) and after the deployment persona
 * (`0`), but well before the first tool policy (`TOOL_BASH` = 1000). The master's
 * own rules and the harness persona therefore lead the prompt, the resident
 * layer follows immediately, and no tool documentation is displaced.
 *
 * Not a `getSectionOrder()` name: see the module docstring.
 */
export const SECTION_ORDER = 100

/** Tool name the on-demand index points at. */
export const READ_TOOL_NAME = 'read_context_layer'

/** Environment used for path resolution; overridable for tests. */
type Env = Record<string, string | undefined>

/** Rule files whose content participates in the `systemRules` hash. */
const RULE_FILES = ['MASTER.md', 'AGENTS.md'] as const

/** File name of the on-demand index, written next to the layer files. */
const ONDEMAND_INDEX = 'INDEX.md'

/** Read a UTF-8 file, returning `undefined` instead of throwing. */
function tryRead(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/** Parse every rule file once per assembly, for both layers and the hash. */
function buildPool(home: string): { pool: DocumentPool; files: { path: string; content: string }[] } {
  const pool: DocumentPool = new Map()
  const files: { path: string; content: string }[] = []
  for (const name of RULE_FILES) {
    const path = join(home, name)
    const content = tryRead(path)
    if (content === undefined) continue
    pool.set(path, parseDocument(content))
    files.push({ path, content })
  }
  return { pool, files }
}

/**
 * Compute the four prefix hashes for one turn.
 *
 * `toolNames` and `sectionNames` are passed in rather than read from a service,
 * so this stays a pure function and the plugin cannot accidentally report a
 * change that came from its own bookkeeping.
 */
export function computeHashes(options: {
  home: string
  toolNames: readonly string[]
  sectionNames: readonly string[]
  workspaceDigest: string
}): { hashes: PrefixHashes; pool: DocumentPool; budget: BudgetVerdict } {
  const { pool, files } = buildPool(options.home)

  const plan = loadLayerPlan()
  const layers = materialiseLayers(plan, pool)
  const budget = checkResidentBudget(layers.resident, plan.residentMaxBytes)

  return {
    budget,
    pool,
    hashes: {
      systemRules: hashRuleFiles(files),
      workspace: hashWorkspace(options.workspaceDigest),
      toolSchema: hashToolSchema(options.toolNames.map(toolName => ({ name: toolName }))),
      sectionOrder: hashSectionOrder(options.sectionNames),
    },
  }
}

/**
 * Render the resident section body.
 *
 * Rebuilt from the rule files on every assembly, exactly like
 * `@local/dsh-master-rules`, so editing `MASTER.md` is visible on the very next
 * turn with no restart. Determinism comes from the *content*, not from caching:
 * the same files produce the same bytes, which is what the prefix needs.
 */
export function renderResidentSection(env: Env = process.env): string {
  const home = resolveDshHome(env)
  const { pool } = buildPool(home)
  const plan: LayerPlan = loadLayerPlan(env)
  const layers = materialiseLayers(plan, pool)

  const verdict = checkResidentBudget(layers.resident, plan.residentMaxBytes)
  const header = [
    '<!-- dsh-context-stabilizer: 常驻层（内容稳定，每轮逐字一致） -->',
    '',
  ]

  if (!verdict.ok) {
    return [
      ...header,
      `⚠️ 常驻层超预算：${verdict.totalBytes} B > ${verdict.limitBytes} B。`,
      '已按优先级截取，被降级的条目见按需索引。',
      '**这条警告表示配置需要调整** —— 请让 AI 运行 `context-stabilizer.verify` 查看明细。',
      '',
    ].join('\n')
  }

  const body = layers.resident.map(entry => entry.text.trimEnd()).join('\n\n---\n\n')
  return [...header, body, ''].join('\n')
}

/**
 * Register the section, the on-demand reader tool and the per-turn lock update.
 *
 * The disposal is registered through `ctx.effect()` and paired with the section
 * registration, matching `file-reference-local` — an unpaired section leaves a
 * dead layer in the registry after the plugin unloads.
 */
export function apply(ctx: Context, config: { env?: Env } = {}): void {
  const env = config.env ?? process.env
  const home = resolveDshHome(env)

  ctx.effect(
    () =>
      ctx.systemPrompt.section({
        name: SECTION_NAME,
        order: SECTION_ORDER,
        // The rule text is literal Markdown; never interpolate `{{...}}` in it.
        interpolate: false,
        text: () => renderResidentSection(env),
      }),
    'context-stabilizer.section()',
  )
  ctx.logger?.info?.(`[context-stabilizer] 常驻层已挂载：order=${SECTION_ORDER}, home=${home}`)

  ctx.effect(
    () =>
      ctx.tools.register({
        name: READ_TOOL_NAME,
        description:
          '读取被 dsh-context-stabilizer 移出上下文的按需规则层。' +
          '当任务命中索引里写明的触发条件（例如改动部署流程、创作类任务、项目运维）时调用。',
        parameters: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: '按需层条目标识，见提示词中的按需上下文层索引',
            },
          },
          required: ['id'],
          additionalProperties: false,
        },
        execute: async (args: { id?: string }) => {
          const id = String(args?.id ?? '').trim()
          if (id === '') {
            return { ok: false, error: 'id 不能为空；索引见提示词中的按需上下文层一节' }
          }
          if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) {
            return { ok: false, error: `非法的层标识：${id}` }
          }
          const path = join(stateDir(env), 'ondemand', `${id}.md`)
          const content = tryRead(path)
          if (content === undefined) {
            return { ok: false, error: `按需层不存在：${id}` }
          }
          return { ok: true, id, bytes: utf8Bytes(content), content }
        },
      }),
    'context-stabilizer.tool()',
  )

  ctx.on('session/event', (_session, event) => {
    if (event?.type !== 'turn/start') return
    try {
      const toolNames = ctx.tools.list().map(tool => tool.name)
      const { hashes } = computeHashes({
        home,
        toolNames,
        sectionNames: [SECTION_NAME],
        workspaceDigest: process.cwd(),
      })
      const result = applyLock(hashes, env)
      if (!result.stable) {
        ctx.logger?.warn?.(
          `[context-stabilizer] 前缀已变化：${result.changedLayers.join(', ')}（${renderStability(result.next)}）`,
        )
      }
    } catch (error) {
      // Never let bookkeeping break a turn. A stabiliser that throws during
      // turn/start would take the session down for a diagnostic it cannot see.
      ctx.logger?.warn?.(
        `[context-stabilizer] 前缀锁更新失败，本轮跳过：${error instanceof Error ? error.message : String(error)}`,
      )
    }
  })

  ctx.logger?.info?.(
    `[context-stabilizer] 前缀锁：${renderStability(readLock(env))}；常驻层上限 ${DEFAULT_PLAN.residentMaxBytes} B`,
  )
}

/**
 * Selection report for the current state.
 *
 * Exists because the interesting question about a resident layer is never
 * "did it fit" but "which rule lost, and to what". A bare byte count cannot
 * answer that, and the master has had to read the source by hand to find out
 * more than once.
 */
export function describeSelection(env: Env = process.env): {
  residentCount: number
  residentBytes: number
  residentMaxBytes: number
  residentSoftBytes: number
  onDemandCount: number
  candidates: number
  belowFloor: number
  admitted: { id: string; tier: number; bytes: number; line: number }[]
  deferred: { id: string; tier: number; bytes: number; line: number }[]
  perFile: { file: string; candidates: number; admitted: number; bytes: number; floorBytes: number }[]
  missing: string[]
} {
  const home = resolveDshHome(env)
  const { pool } = buildPool(home)
  const plan = loadLayerPlan(env)
  const softBudget = Math.min(plan.residentMaxBytes, RESIDENT_SOFT_BYTES)
  const selection = selectResidentBlocks(plan, pool, softBudget)
  const layers = materialiseLayers(plan, pool)

  return {
    residentCount: selection.admitted.length,
    residentBytes: selection.admitted.reduce((sum, block) => sum + block.bytes, 0),
    residentMaxBytes: plan.residentMaxBytes,
    residentSoftBytes: RESIDENT_SOFT_BYTES,
    onDemandCount: layers.onDemand.length,
    candidates: selection.ranking.totalCandidates,
    belowFloor: selection.ranking.belowFloor,
    admitted: selection.admitted.map(block => ({
      id: block.id,
      tier: block.tier,
      bytes: block.bytes,
      line: block.line,
    })),
    deferred: selection.deferred.map(block => ({
      id: block.id,
      tier: block.tier,
      bytes: block.bytes,
      line: block.line,
    })),
    perFile: selection.ranking.perFile,
    missing: selection.missing,
  }
}

export { RESIDENT_MAX_BYTES, checkResidentBudget, persistOnDemand, ONDEMAND_INDEX }
export default apply
