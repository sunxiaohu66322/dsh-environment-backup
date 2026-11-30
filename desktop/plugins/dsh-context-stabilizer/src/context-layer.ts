/**
 * Context layering: decide what is always injected and what is fetched on demand.
 *
 * THE ONLY DECISION THAT MATTERS HERE
 * -----------------------------------
 * Every rule in a large instruction file competes for the same scarce thing:
 * bytes that are paid for on every single turn. Splitting them is therefore not
 * a matter of taste, and the split rule is stated once so it cannot drift:
 *
 *   Will this rule be violated by an agent that never read it?
 *     yes → resident  (it must be present without being asked for)
 *     no  → on demand (it only matters while doing that specific thing)
 *
 * `别删数据` fails that test toward resident: an agent that has not read it can
 * still delete data. `Laya 路由怎么配` fails it toward on-demand: an agent not
 * doing Laya work cannot misconfigure a Laya route.
 *
 * WHAT THIS FILE DOES NOT DO
 * --------------------------
 * It does not read files, does not summarise, and does not decide how much fits
 * — that is `prefix-budget-guard`'s job, and keeping them separate is what lets
 * the guard run before any text reaches the prompt registry.
 *
 * The layer configuration is data, not code: `context-layers.json` under the
 * plugin's state directory. A missing config produces the built-in default
 * below rather than an error, because a missing config must not take the
 * session down.
 *
 * @module dsh-context-stabilizer/context-layer
 */

import {
  type BudgetEntry,
  type BudgetVerdict,
  RESIDENT_MAX_BYTES,
  RESIDENT_MIN_BLOCK_BYTES,
  RESIDENT_SOFT_BYTES,
  allocateQuotas,
  checkResidentBudget,
  enforceResidentBudget,
  selectWithinBudget,
} from './prefix-budget-guard.ts'
import {
  ENFORCEMENT_ALWAYS,
  ENFORCEMENT_DIRECTIVE,
  ENFORCEMENT_REFERENCE,
  type MdSection,
  type ParsedDocument,
  type RankedBlock,
  rankBlocks,
} from './context-indexer.ts'
import { join } from 'node:path'
import {
  ensureDir,
  readJson,
  stateDir,
  utf8Bytes,
  writeAtomic,
  writeJson,
} from './storage.ts'

/** A rule source: a file plus the section titles to take from it. */
export interface LayerSource {
  /** Absolute path to the source file. */
  file: string
  /**
   * Section identifiers to take. Empty or omitted means "the whole file",
   * which is the correct choice for files small enough to inject unindexed.
   */
  sections?: string[]
}

/** One resident-layer entry: always injected. */
export interface ResidentSpec {
  id: string
  /** Where the text comes from. */
  source: LayerSource
  /** Why this is resident rather than on-demand — required, not decorative. */
  why: string
}

/**
 * A resident entry admitted at block granularity.
 *
 * `section` is kept alongside the block because a reader asking "where did this
 * rule come from" needs the heading, and reconstructing it from an id would
 * mean re-parsing the file at report time.
 */
export interface ResidentBlock {
  /** The block id, e.g. `h2:08-定好目标就一路做完#b3`. */
  id: string
  sectionId: string
  sectionTitle: string
  sectionPath: string[]
  tier: number
  bytes: number
  line: number
  text: string
}

/** A block deferred to the on-demand layer, with the reason it is there. */
export interface BlockSpec {
  id: string
  file: string
  /** Heading titles to draw blocks from. Empty means "every block in the file". */
  sections?: string[]
  /** Cap on how many blocks this spec contributes; omitted means unlimited. */
  maxBlocks?: number
  /**
   * Guaranteed resident bytes for this source, before the shared remainder is
   * contested. Omitted means "no floor": the source competes on tier alone.
   *
   * Floors exist because the two rule files answer different questions and are
   * not competitors — see `allocateQuotas` in `prefix-budget-guard`.
   */
  floorBytes?: number
  /** When the agent should fetch it. Shown verbatim in the prompt index. */
  hint: string
}

/** The full layer plan. */
export interface LayerPlan {
  resident: ResidentSpec[]
  onDemand: OnDemandSpec[]
  /**
   * Block-granular sources for the resident layer, ranked by enforcement tier.
   *
   * These are what actually fill the resident budget now: `resident` above
   * names whole sections, which in a file whose sections are 2–8 KB can admit
   * exactly one of them. Blocks are the unit the rules are written in.
   */
  residentBlocks: BlockSpec[]
  /** Advisory per-entry budget for the resident layer; the guard enforces total. */
  residentMaxBytes: number
}

/** Result of the block-level ranking pass, kept for the report. */
export interface BlockRanking {
  /** Admitted blocks, in the order they will be injected. */
  admitted: ResidentBlock[]
  /** Ranked blocks that did not fit, with the tier they were ranked at. */
  deferred: ResidentBlock[]
  /** Total candidates seen, so a report can state the selection ratio. */
  totalCandidates: number
  /** Blocks too small to occupy a resident slot, excluded before ranking. */
  belowFloor: number
  /** Per-file counts, for the report. */
  perFile: { file: string; candidates: number; admitted: number; bytes: number; floorBytes: number }[]
}

/** One on-demand entry: written to disk, fetched by tool call. */
export interface OnDemandSpec {
  id: string
  source: LayerSource
  /** When the agent should fetch it. Shown verbatim in the prompt index. */
  hint: string
}

/** The full layer plan. */
export interface LayerPlan {
  resident: ResidentSpec[]
  onDemand: OnDemandSpec[]
  /** Advisory per-entry budget for the resident layer; the guard enforces total. */
  residentMaxBytes: number
}

/** A fully materialised layer: text resolved, bytes measured, budget enforced. */
export interface MaterialisedLayers {
  /** Resident entries that fit, in injection order. */
  resident: BudgetEntry[]
  /** On-demand entries, written to disk by the caller. */
  onDemand: { id: string; title: string; hint: string; bytes: number; text: string }[]
  /** Result of the budget check on the resident layer. */
  verdict: BudgetVerdict
  /** Sections named in the plan but absent from their file. */
  missing: string[]
  /** Block-level selection detail; absent when the plan names no block sources. */
  ranking?: BlockRanking
}

/**
 * Default plan.
 *
 * Deliberately NOT a copy of `AGENTS.md`'s content: it names *which existing*
 * sections to pull forward, so the source of truth stays the master's own file
 * and this plugin only decides placement. The `why` field on each resident entry
 * is checked by the unit tests, which refuse a resident entry whose rationale
 * does not answer "would an agent that never read this still violate it?".
 */
export const DEFAULT_PLAN: LayerPlan = {
  resident: [
    {
      id: 'hard-limits',
      source: { file: 'MASTER.md', sections: ['两条硬底线', '0.1'] },
      why: '违反一次即造成不可逆后果，未读到也会被违反',
    },
    {
      id: 'task-closure',
      source: { file: 'MASTER.md', sections: ['任务闭环优先', '0.14'] },
      why: '不读到就会陷入无交付的空转，正是最常见的失败形态',
    },
    {
      id: 'boundary-questions',
      source: { file: 'MASTER.md', sections: ['定好目标就一路做完', '0.8'] },
      why: '不读到就会把该自己判断的事推回给主人',
    },
  ],
  onDemand: [
    {
      id: 'temp-rules',
      source: { file: 'AGENTS.md', sections: ['铁律'] },
      hint: '改动流程 / 部署服务 / 修配置时读',
    },
    {
      id: 'writing-rules',
      source: { file: 'AGENTS.md', sections: ['写作'] },
      hint: '创作类任务（写小说 / 改稿 / 文风）时读',
    },
    {
      id: 'project-ops',
      source: { file: 'AGENTS.md', sections: ['项目', '运维'] },
      hint: '拆书车间 / 写书车间 / 网店相关任务时读',
    },
  ],
  /**
   * Block sources.
   *
   * `MASTER.md` first, `AGENTS.md` second. The order is the floor pass order,
   * not a ranking: the floors are what keep the second file from being crowded
   * out, and each source's own blocks are ranked by enforcement tier.
   *
   * `floorBytes` states how much of each file must survive into every turn.
   * Without them, a single global race by tier admitted 25 blocks from
   * `MASTER.md` and zero from `AGENTS.md` — measured on the real files, not a
   * hypothetical. `maxBlocks` on the AGENTS.md spec is a second, cruder cap for
   * the same reason: it bounds how many slots one document can occupy even when
   * its blocks are individually small.
   */
  residentBlocks: [
    { id: 'master-blocks', file: 'MASTER.md', floorBytes: 3000, hint: '常驻层按块留取' },
    { id: 'agents-blocks', file: 'AGENTS.md', floorBytes: 2000, maxBlocks: 24, hint: '常驻层按块留取' },
  ],
  residentMaxBytes: RESIDENT_MAX_BYTES,
}

/**
 * Default per-source floors for the two rule files.
 *
 * Numbers, not principles, and they are meant to be edited: they encode how much
 * of each file must survive into every turn. The split is 3000/2000 with 1000
 * left to contest, because `MASTER.md` holds the standing prohibitions and
 * `AGENTS.md` holds the current environmental rules — both must be present,
 * neither may take the whole budget.
 */
export const DEFAULT_BLOCK_FLOORS: Readonly<Record<string, number>> = {
  'MASTER.md': 3000,
  'AGENTS.md': 2000,
}

/**
 * Read a file's text from the pool.
 *
 * The pool keys are absolute paths while a plan names bare file names, so the
 * match is by suffix — a plan that says `MASTER.md` must find
 * `I:\DSHHome\MASTER.md` without the caller having to know `$DSH_HOME`.
 */
function poolLookup(pool: DocumentPool, file: string): ParsedDocument | undefined {
  const direct = pool.get(file)
  if (direct !== undefined) return direct
  const normalized = file.replace(/\\/g, '/').toLowerCase()
  for (const [key, value] of pool) {
    const candidate = key.replace(/\\/g, '/').toLowerCase()
    if (candidate === normalized || candidate.endsWith(`/${normalized}`)) return value
  }
  return undefined
}

/**
 * Select resident blocks across every block source: floors first, then one race.
 *
 * WHO GETS IN, IN ONE PARAGRAPH
 * -----------------------------
 * Each source is first filled toward its own floor, in plan order, with its
 * own blocks in tier-then-document order. Whatever the floors leave unspent is
 * then awarded by tier across *all* sources at once, so a small prohibition
 * from any file outranks a large directive from any other.
 *
 * WHAT THIS FIXES
 * ---------------
 * A single global race by tier is defensible in the abstract and wrong on real
 * input: measured against `MASTER.md` and `AGENTS.md`, the first file's tier-0
 * population consumed the entire 6000-byte budget and the second file was
 * admitted zero blocks. The outcome was correct by the stated rule and useless
 * as a resident layer, because the current project's rules were never present.
 *
 * WHY THE ALLOCATION IS NOT A FIXED SPLIT
 * ---------------------------------------
 * Floors are guarantees, not caps. A file that cannot fill its floor (its blocks
 * are all large, or it is short) leaves the difference in the shared pool, so a
 * small rules file does not waste budget it cannot use and a large one is not
 * forbidden from taking more than its floor.
 *
 * @param plan - the layer plan; `residentBlocks` names the sources.
 * @param pool - already-parsed documents, keyed by absolute path.
 * @param budgetBytes - total budget for the resident layer.
 */
export function selectResidentBlocks(
  plan: LayerPlan,
  pool: DocumentPool,
  budgetBytes: number = plan.residentMaxBytes,
): {
  admitted: ResidentBlock[]
  deferred: ResidentBlock[]
  missing: string[]
  ranking: BlockRanking
} {
  const missing: string[] = []
  const candidates: { file: string; spec: BlockSpec; ranked: RankedBlock[] }[] = []
  let belowFloor = 0

  for (const spec of plan.residentBlocks) {
    const doc = poolLookup(pool, spec.file)
    if (doc === undefined) {
      missing.push(`${spec.file}#${spec.id}`)
      continue
    }
    let ranked = rankBlocks(doc)
    if (spec.sections !== undefined && spec.sections.length > 0) {
      const wanted = spec.sections.map(item => item.toLowerCase())
      ranked = ranked.filter(entry => {
        const hay = `${entry.block.sectionTitle} ${entry.block.sectionPath.join(' ')}`.toLowerCase()
        return wanted.some(item => hay.includes(item))
      })
    }
    // Floor filter before any ranking: a separator line or a one-word heading is
    // not a rule, and letting it hold a resident slot costs a real rule its place.
    belowFloor += ranked.filter(entry => entry.bytes < RESIDENT_MIN_BLOCK_BYTES).length
    ranked = ranked.filter(entry => entry.bytes >= RESIDENT_MIN_BLOCK_BYTES)
    if (spec.maxBlocks !== undefined) ranked = ranked.slice(0, spec.maxBlocks)
    candidates.push({ file: spec.file, spec, ranked })
  }

  const { quotas, remainder } = allocateQuotas(
    candidates.map(entry => entry.file),
    Object.fromEntries(
      candidates.map(entry => [entry.file, entry.spec.floorBytes ?? DEFAULT_BLOCK_FLOORS[entry.file] ?? 0]),
    ),
    budgetBytes,
  )

  const admitted: ResidentBlock[] = []
  const deferred: ResidentBlock[] = []
  const admittedIds = new Set<string>()
  const perFile: BlockRanking['perFile'] = []
  let used = 0

  const asResident = (entry: RankedBlock): ResidentBlock => ({
    id: entry.block.id,
    sectionId: entry.block.sectionId,
    sectionTitle: entry.block.sectionTitle,
    sectionPath: entry.block.sectionPath,
    tier: entry.tier,
    bytes: entry.bytes,
    line: entry.block.line,
    text: entry.block.text,
  })

  /** Admit one block if it fits under `limit`; never trims, never skips ahead. */
  const tryAdmit = (entry: RankedBlock, limit: number): boolean => {
    if (admittedIds.has(entry.block.id)) return false
    if (used + entry.bytes > limit) return false
    used += entry.bytes
    admitted.push(asResident(entry))
    admittedIds.add(entry.block.id)
    return true
  }

  // Phase 1 — floors, inside each source, strictest tier first.
  //
  // The per-source ceiling is an absolute byte count, computed once from the
  // quota plus whatever the sources ahead of it left unspent. Deriving it per
  // candidate as `used + quota` would re-grant the quota on every tier pass —
  // measured: with a single source and a 120-byte budget, two blocks totalling
  // 201 bytes were admitted, because the second tier's ceiling had grown to
  // `used + quota` after the first tier had already spent the quota.
  const floorCeiling = new Map<string, number>()
  {
    const base = used
    let granted = 0
    for (const { file } of candidates) {
      const quota = Math.max(0, quotas[file] ?? 0)
      floorCeiling.set(file, base + granted + quota)
      granted += quota
    }
  }

  for (const tier of [ENFORCEMENT_ALWAYS, ENFORCEMENT_DIRECTIVE, ENFORCEMENT_REFERENCE]) {
    for (const { file, ranked } of candidates) {
      const limit = floorCeiling.get(file) ?? used
      for (const entry of ranked) {
        if (entry.tier !== tier) continue
        if (used >= limit) break
        tryAdmit(entry, limit)
      }
    }
  }

  // Phase 2 — the remainder, one race across every source, still tier first, so
  // a prohibition from either file beats a directive from either file.
  //
  // The shared ceiling is frozen here, from the bytes actually spent in phase 1,
  // and never recomputed. Computing it as `used + remainder` per candidate would
  // let a source whose quota was scaled down (a budget smaller than the floors,
  // as in every unit test) keep spending: `used` grows during the race, so the
  // ceiling would grow with it and the budget would not bound anything.
  const sharedLimit = used + Math.max(0, remainder)
  for (const tier of [ENFORCEMENT_ALWAYS, ENFORCEMENT_DIRECTIVE, ENFORCEMENT_REFERENCE]) {
    for (const { ranked } of candidates) {
      for (const entry of ranked) {
        if (entry.tier !== tier) continue
        tryAdmit(entry, sharedLimit)
      }
    }
  }

  // Everything ranked but not admitted is deferred, in plan then tier order, so
  // the report can say which rule lost rather than only that something did.
  for (const { file, spec, ranked } of candidates) {
    let fileAdmitted = 0
    let fileBytes = 0
    for (const entry of ranked) {
      if (admittedIds.has(entry.block.id)) {
        fileAdmitted += 1
        fileBytes += entry.bytes
        continue
      }
      deferred.push(asResident(entry))
    }
    perFile.push({
      file,
      candidates: ranked.length,
      admitted: fileAdmitted,
      bytes: fileBytes,
      floorBytes: spec.floorBytes ?? DEFAULT_BLOCK_FLOORS[file] ?? 0,
    })
  }

  const totalCandidates = candidates.reduce((sum, item) => sum + item.ranked.length, 0)

  return {
    admitted,
    deferred,
    missing,
    ranking: { admitted, deferred, totalCandidates, belowFloor, perFile },
  }
}

/** Path of the layer plan on disk. */
export function layerPlanPath(env: Record<string, string | undefined> = process.env): string {
  return join(stateDir(env), 'context-layers.json')
}

/**
 * Load the layer plan, falling back to {@link DEFAULT_PLAN}.
 *
 * A malformed or partial file is merged over the default rather than replacing
 * it, so a config that names only `resident` keeps the default on-demand
 * entries instead of silently disabling them.
 */
export function loadLayerPlan(env: Record<string, string | undefined> = process.env): LayerPlan {
  const stored = readJson<Partial<LayerPlan>>(layerPlanPath(env), {})
  return {
    resident: Array.isArray(stored.resident) ? stored.resident : DEFAULT_PLAN.resident,
    onDemand: Array.isArray(stored.onDemand) ? stored.onDemand : DEFAULT_PLAN.onDemand,
    residentBlocks: Array.isArray(stored.residentBlocks)
      ? stored.residentBlocks
      : DEFAULT_PLAN.residentBlocks,
    residentMaxBytes:
      typeof stored.residentMaxBytes === 'number' && stored.residentMaxBytes > 0
        ? stored.residentMaxBytes
        : DEFAULT_PLAN.residentMaxBytes,
  }
}

/** Persist a layer plan, creating the state directory on first use. */
export function saveLayerPlan(
  plan: LayerPlan,
  env: Record<string, string | undefined> = process.env,
): string {
  const path = layerPlanPath(env)
  ensureDir(stateDir(env))
  writeJson(path, plan)
  return path
}

/**
 * Resolve a spec's text from an already-parsed document.
 *
 * Section titles are matched case-insensitively by prefix so a plan can say
 * `0.8` and still hit `## 0.8 定好目标就一路做完…`. An empty `sections` list
 * means the whole document.
 */
export function extractText(
  doc: ParsedDocument,
  spec: LayerSource,
): { text: string; missing: string[] } {
  if (spec.sections === undefined || spec.sections.length === 0) {
    return { text: doc.preamble + doc.sections.map(section => section.text).join('\n'), missing: [] }
  }

  const missing: string[] = []
  const chunks: string[] = []

  for (const wanted of spec.sections) {
    const needle = wanted.toLowerCase()
    const hits: MdSection[] = doc.sections.filter(
      section =>
        section.id.toLowerCase() === needle ||
        section.title.toLowerCase().startsWith(needle) ||
        section.title.toLowerCase().includes(needle),
    )
    if (hits.length === 0) {
      missing.push(wanted)
      continue
    }
    for (const hit of hits) chunks.push(hit.text)
  }

  return { text: chunks.join('\n'), missing }
}

/** Documents keyed by absolute path, so one file is parsed once per assembly. */
export type DocumentPool = Map<string, ParsedDocument>

/**
 * Materialise a plan against a pool of already-parsed documents.
 *
 * Pure with respect to the filesystem: every document must already be in the
 * pool. The plugin entry point populates the pool; this keeps the function
 * unit-testable with synthetic documents and no disk.
 *
 * Budget handling: entries are admitted in priority order; anything that does
 * not fit is reported in `onDemand` with a clear hint, never trimmed. That
 * preserves the invariant that a rule either arrives whole or is explicitly
 * deferred.
 */
export function materialiseLayers(
  plan: LayerPlan,
  pool: DocumentPool,
): MaterialisedLayers {
  const missing: string[] = []
  const residentCandidates: { id: string; text: string; why: string }[] = []
  const onDemandOut: MaterialisedLayers['onDemand'] = []

  for (const spec of plan.resident) {
    const doc = poolLookup(pool, spec.source.file)
    if (doc === undefined) {
      missing.push(`${spec.source.file}#${spec.id}`)
      continue
    }
    const { text, missing: absent } = extractText(doc, spec.source)
    missing.push(...absent.map(item => `${spec.source.file}#${item}`))
    if (text.trim() === '') continue
    residentCandidates.push({ id: spec.id, text, why: spec.why })
  }

  for (const spec of plan.onDemand) {
    const doc = poolLookup(pool, spec.source.file)
    if (doc === undefined) {
      missing.push(`${spec.source.file}#${spec.id}`)
      continue
    }
    const { text, missing: absent } = extractText(doc, spec.source)
    missing.push(...absent.map(item => `${spec.source.file}#${item}`))
    if (text.trim() === '') continue
    onDemandOut.push({
      id: spec.id,
      title: spec.source.sections?.join(', ') ?? spec.id,
      hint: spec.hint,
      bytes: utf8Bytes(text),
      text,
    })
  }

  /**
   * Block path first.
   *
   * When a plan names block sources, they are the resident layer and the
   * section specs above are only measured for the `missing` report. Running
   * both and concatenating would double-inject the same rules under two ids,
   * which is the exact "resident layer got longer, not smaller" failure the
   * whole plugin exists to prevent.
   */
  let ranking: BlockRanking | undefined
  let residentEntries: BudgetEntry[]

  if (plan.residentBlocks.length > 0) {
    // Selection aims at the soft ceiling while the guard still checks the hard
    // one: the difference is headroom, so routine changes to a heading or a
    // separator do not turn a passing layer into a warning.
    const softBudget = Math.min(plan.residentMaxBytes, RESIDENT_SOFT_BYTES)
    const selection = selectResidentBlocks(plan, pool, softBudget)
    missing.push(...selection.missing)
    ranking = selection.ranking
    residentEntries = selection.admitted.map(block => ({
      id: `${block.id} · ${block.sectionTitle}`,
      text: block.text,
    }))
    for (const block of selection.deferred) {
      onDemandOut.push({
        id: `block-${block.id.replace(/[^a-z0-9]+/gi, '-')}`,
        title: `${block.sectionTitle} · 第 ${block.line} 行`,
        hint: '超常驻层预算，已降级为按需层；命中相关场景时读',
        bytes: block.bytes,
        text: block.text,
      })
    }
  } else {
    const softBudget = Math.min(plan.residentMaxBytes, RESIDENT_SOFT_BYTES)
    const { kept, dropped } = selectWithinBudget(
      residentCandidates.map(candidate => ({ id: candidate.id, text: candidate.text })),
      softBudget,
    )
    for (const droppedEntry of dropped) {
      const source = plan.resident.find(spec => spec.id === droppedEntry.id)
      onDemandOut.push({
        id: droppedEntry.id,
        title: source?.source.sections?.join(', ') ?? droppedEntry.id,
        hint: '超常驻层预算，已自动降级为按需层；命中相关场景时读',
        bytes: utf8Bytes(droppedEntry.text),
        text: droppedEntry.text,
      })
    }
    residentEntries = kept
  }

  const verdict = checkResidentBudget(residentEntries, plan.residentMaxBytes)

  return {
    resident: residentEntries,
    onDemand: onDemandOut,
    verdict,
    missing,
    ranking,
  }
}

/**
 * Materialise and enforce in one step, throwing on overload.
 *
 * `materialiseLayers` already partitions to fit; this wrapper exists for the
 * case where the caller wants the hard failure instead of the graceful
 * demotion — that is what the plugin uses when the plan explicitly marks
 * entries as non-demotable.
 */
export function materialiseStrict(plan: LayerPlan, pool: DocumentPool): MaterialisedLayers {
  const result = materialiseLayers(plan, pool)
  enforceResidentBudget(result.resident, plan.residentMaxBytes)
  return result
}

/** Write the on-demand layer to disk, returning the files written. */
export function persistOnDemand(
  layers: MaterialisedLayers,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const dir = ensureDir(join(stateDir(env), 'ondemand'))
  const written: string[] = []
  for (const entry of layers.onDemand) {
    const path = join(dir, `${entry.id}.md`)
    writeAtomic(path, entry.text)
    written.push(path)
  }
  return written
}
