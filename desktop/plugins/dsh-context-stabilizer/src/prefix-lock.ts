/**
 * Stable prefix lock: four hashes, one change detector, one honest answer.
 *
 * THE PROBLEM THIS SOLVES IS DIAGNOSTIC, NOT MAGICAL
 * --------------------------------------------------
 * A provider's prefix cache only reuses work when the leading tokens of a
 * request are byte-identical to a previous one. When that condition breaks, the
 * symptom the operator sees is "this turn was slow and expensive" — with no way
 * to find out which of the four things that feed the prefix actually changed.
 *
 * So this module computes four independent hashes and records them:
 *
 *   systemRules   the rule files (`AGENTS.md` + `MASTER.md`)
 *   workspace     the project-context digest
 *   toolSchema    sorted tool names plus their parameter schemas
 *   sectionOrder  the ordered list of registered prompt-section names
 *
 * and on every turn compares the new four against the stored four. Same four →
 * the run counter increments and nothing else happens. Any difference → the
 * changed layer is named in `lastChangeReason`.
 *
 * WHAT IT DOES NOT CLAIM
 * ----------------------
 * It cannot see whether the provider actually served a cache hit; that happens
 * remotely and no local measurement can observe it. What it can do — and does —
 * is remove the local uncertainty: after this runs, "the prefix changed" is
 * never a mystery. Design doc §5 states the same boundary; it is repeated here
 * because a plugin named "cache" invites exactly the wrong expectation.
 *
 * HASHING RULES, IN ORDER OF IMPORTANCE
 * -------------------------------------
 * 1. Hash bytes as they will be sent, not as they appear in config. Content
 *    normalisation that the prompt layer performs must be applied before
 *    hashing, or two different sendings can hash equal.
 * 2. Sort anything unordered. A tool list returned in a different order is the
 *    same prefix; hashing it unsorted produces false change reports, and a
 *    detector that cries wolf gets ignored — which is worse than not having one.
 * 3. Never include timestamps, PIDs or paths in the hashed material itself.
 *    They belong in the lock file's metadata, which is not hashed.
 *
 * @module dsh-context-stabilizer/prefix-lock
 */

import { join } from 'node:path'
import { hashText, readJson, stateDir, writeJson, ensureDir } from './storage.ts'

/** Which layer changed since the previous turn. */
export type ChangeReason = 'systemRules' | 'workspace' | 'toolSchema' | 'sectionOrder' | 'none'

/** The four hashes that define a prefix. */
export interface PrefixHashes {
  systemRules: string
  workspace: string
  toolSchema: string
  sectionOrder: string
}

/** Persisted lock state. `hashes` is the only part that participates in comparison. */
export interface PrefixLockFile {
  version: 1
  generatedAt: string
  hashes: PrefixHashes
  stability: {
    /** Consecutive turns with an unchanged prefix. */
    hits: number
    /** ISO timestamp of the most recent change; `null` before the first turn. */
    lastChange: string | null
    lastChangeReason: ChangeReason
    /** Total turns observed, changed or not. */
    totalTurns: number
  }
}

/** Comparison outcome for one turn. */
export interface LockComparison {
  /** True when all four hashes equal the stored ones. */
  stable: boolean
  /** Which layer changed; `'none'` when stable. */
  reason: ChangeReason
  /** The hashes that differ, by layer name. */
  changedLayers: (keyof PrefixHashes)[]
  /** The lock state after this turn, ready to persist. */
  next: PrefixLockFile
}

const EMPTY_HASHES: PrefixHashes = {
  systemRules: 'sha256:none',
  workspace: 'sha256:none',
  toolSchema: 'sha256:none',
  sectionOrder: 'sha256:none',
}

/** Path of the lock file. */
export function lockPath(env: Record<string, string | undefined> = process.env): string {
  return join(stateDir(env), 'context-prefix.lock')
}

/** Build the initial lock state. */
export function emptyLock(now: string = new Date().toISOString()): PrefixLockFile {
  return {
    version: 1,
    generatedAt: now,
    hashes: { ...EMPTY_HASHES },
    stability: { hits: 0, lastChange: null, lastChangeReason: 'none', totalTurns: 0 },
  }
}

/**
 * Read the lock file, tolerating every failure mode.
 *
 * A missing or malformed lock is treated as "first run", which produces one
 * change report on the next turn and then settles. That is the correct
 * behaviour: an unknown previous state is genuinely different from a known one.
 */
export function readLock(env: Record<string, string | undefined> = process.env): PrefixLockFile {
  const stored = readJson<Partial<PrefixLockFile>>(lockPath(env), {})
  if (stored.version !== 1 || typeof stored.hashes !== 'object' || stored.hashes === null) {
    return emptyLock()
  }
  const hashes = stored.hashes as Partial<PrefixHashes>
  return {
    version: 1,
    generatedAt: typeof stored.generatedAt === 'string' ? stored.generatedAt : new Date().toISOString(),
    hashes: {
      systemRules: typeof hashes.systemRules === 'string' ? hashes.systemRules : EMPTY_HASHES.systemRules,
      workspace: typeof hashes.workspace === 'string' ? hashes.workspace : EMPTY_HASHES.workspace,
      toolSchema: typeof hashes.toolSchema === 'string' ? hashes.toolSchema : EMPTY_HASHES.toolSchema,
      sectionOrder: typeof hashes.sectionOrder === 'string' ? hashes.sectionOrder : EMPTY_HASHES.sectionOrder,
    },
    stability: {
      hits: typeof stored.stability?.hits === 'number' ? stored.stability.hits : 0,
      lastChange: typeof stored.stability?.lastChange === 'string' ? stored.stability.lastChange : null,
      lastChangeReason: stored.stability?.lastChangeReason ?? 'none',
      totalTurns: typeof stored.stability?.totalTurns === 'number' ? stored.stability.totalTurns : 0,
    },
  }
}

/** Persist the lock state atomically. */
export function writeLock(
  lock: PrefixLockFile,
  env: Record<string, string | undefined> = process.env,
): string {
  const path = lockPath(env)
  ensureDir(stateDir(env))
  writeJson(path, lock)
  return path
}

/**
 * Compare fresh hashes against the stored lock and produce the next state.
 *
 * Pure: no disk access, no clock read unless `now` is omitted, so the unit
 * tests can drive a hundred turns deterministically.
 *
 * @param current - the lock as read at the start of the turn.
 * @param fresh - hashes computed for this turn.
 * @param now - ISO timestamp for this turn.
 */
export function compareLock(
  current: PrefixLockFile,
  fresh: PrefixHashes,
  now: string = new Date().toISOString(),
): LockComparison {
  const layers: (keyof PrefixHashes)[] = ['systemRules', 'workspace', 'toolSchema', 'sectionOrder']
  const changedLayers = layers.filter(layer => current.hashes[layer] !== fresh[layer])
  const stable = changedLayers.length === 0
  // A first run carries placeholder hashes; treat it as a change so the lock
  // gets seeded, but name the reason from the first layer that differs.
  const reason: ChangeReason = stable ? 'none' : (changedLayers[0] ?? 'none')

  return {
    stable,
    reason,
    changedLayers,
    next: {
      version: 1,
      generatedAt: now,
      hashes: { ...fresh },
      stability: {
        hits: stable ? current.stability.hits + 1 : 0,
        lastChange: stable ? current.stability.lastChange : now,
        lastChangeReason: reason,
        totalTurns: current.stability.totalTurns + 1,
      },
    },
  }
}

/**
 * Hash a set of rule files.
 *
 * Files are hashed in a sorted, deterministic order and each contributes its
 * path and byte length alongside its content, so a file that moves keeps the
 * same content hash but a different contribution — which is the correct
 * outcome: the prefix may still be identical, but the inputs are not, and a
 * silently relocated rule file is something the operator wants to know about.
 */
export function hashRuleFiles(files: readonly { path: string; content: string }[]): string {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path))
  return hashText(sorted.map(file => `${file.path}\u0000${file.content}`).join('\u0001'))
}

/**
 * Hash a tool schema set.
 *
 * Sorted by name: the registry's iteration order is not part of the request
 * contract, so hashing it raw would report changes that do not exist.
 */
export function hashToolSchema(
  tools: readonly { name: string; description?: string; parameters?: unknown }[],
): string {
  const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name))
  return hashText(
    sorted
      .map(tool => `${tool.name}\u0000${tool.description ?? ''}\u0000${stableStringify(tool.parameters)}`)
      .join('\u0001'),
  )
}

/** Hash an ordered section-name list. Order is significant here, deliberately. */
export function hashSectionOrder(names: readonly string[]): string {
  return hashText(names.join('\u0000'))
}

/** Hash a workspace digest string. */
export function hashWorkspace(digest: string): string {
  return hashText(digest)
}

/**
 * JSON stringify with sorted object keys.
 *
 * `JSON.stringify` preserves insertion order, so two structurally identical
 * schemas built in a different sequence would hash differently and produce a
 * false change report — the failure mode rule 2 above warns about.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`
}

/**
 * Apply the lock once per turn: read, compare, write, return the outcome.
 *
 * The single entry point the plugin calls. Keeping read/compare/write in one
 * function guarantees they cannot drift apart — a comparison that is not
 * persisted reports the same change forever, and a persist without a comparison
 * loses the detection entirely.
 */
export function applyLock(
  fresh: PrefixHashes,
  env: Record<string, string | undefined> = process.env,
  now: string = new Date().toISOString(),
): LockComparison & { lockFile: string } {
  const current = readLock(env)
  const comparison = compareLock(current, fresh, now)
  return { ...comparison, lockFile: writeLock(comparison.next, env) }
}

/** Render a one-line stability report for logging. */
export function renderStability(lock: PrefixLockFile): string {
  if (lock.stability.totalTurns === 0) return '前缀锁：尚未观测到任何一轮'
  if (lock.stability.lastChangeReason === 'none') {
    return `前缀锁：${lock.stability.hits} 轮连续不变（共 ${lock.stability.totalTurns} 轮）`
  }
  return (
    `前缀锁：前 ${lock.stability.hits} 轮连续不变；` +
    `最近一次变化层 = ${lock.stability.lastChangeReason}` +
    (lock.stability.lastChange === null ? '' : ` @ ${lock.stability.lastChange}`)
  )
}
