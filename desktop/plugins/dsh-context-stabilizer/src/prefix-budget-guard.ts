/**
 * Pre-assembly byte budget enforcement for the resident context layer.
 *
 * WHY THIS RUNS BEFORE THE ASSEMBLY, NOT DURING IT
 * -------------------------------------------------
 * The host's own truncation (`agent-instructions` `truncateToFit()`, a binary
 * search for the largest byte prefix that fits) fires *inside* assembly, after
 * the content is already committed to a prompt. By then the only options left
 * are to cut or to overrun — and cutting is precisely the silent failure being
 * fixed: 88733 bytes of `AGENTS.md` become 65536 with no signal that 47% of the
 * characters vanished, because the arithmetic is in bytes while the content is
 * mostly three-byte Chinese.
 *
 * So the budget is checked here, on the fully built resident layer, before any
 * section text is handed to the registry:
 *
 *   build resident layer → measure UTF-8 bytes → over budget? → reject
 *
 * Rejection is loud and total (an error the caller surfaces), never a quiet
 * trim. A resident layer that cannot fit is a configuration mistake the master
 * must see, and the design doc's risk table (row 1) treats a silently trimmed
 * resident layer as strictly worse than a refused one: a trimmed layer changes
 * every turn, which destroys the prefix stability the whole plugin exists for.
 *
 * The 6000-byte default is not arbitrary. The resident layer is injected
 * through `systemPrompt.section`, which does NOT bypass token billing — it only
 * bypasses `agent-instructions`' trimming. So every resident byte is paid for
 * on every single turn. 6000 bytes is roughly 2000 Chinese characters: enough
 * for the compliance-critical rules, far too little to re-create the 88 KB file
 * this plugin is trying to keep out of context.
 *
 * @module dsh-context-stabilizer/prefix-budget-guard
 */

import { utf8Bytes } from './storage.ts'

/**
 * Hard ceiling for the resident layer, in UTF-8 bytes.
 *
 * Deliberately a hard ceiling rather than a target: content that does not fit
 * moves to the on-demand layer, it does not get squeezed.
 */
export const RESIDENT_MAX_BYTES = 6000

/**
 * Soft ceiling: where selection aims to stop, in UTF-8 bytes.
 *
 * WHY A SECOND NUMBER
 * -------------------
 * Selection against the hard ceiling alone stops at 5999/6000 — measured, not
 * hypothetical. One byte of headroom means the layer is one character away from
 * overflowing, and every later change that lengthens a heading, adds a section
 * wrapper, or reflows a line turns a passing build into a warning. The failure
 * would then surface as "the master's rules went missing", which is the exact
 * diagnosis this plugin exists to make unnecessary.
 *
 * So selection fills to the soft ceiling and leaves the rest unspent. The hard
 * ceiling stays where it is and keeps its meaning: it is what the guard checks
 * and what a plan may raise, not what routine selection is allowed to consume.
 *
 * The 500-byte reserve is a margin against structural drift, not a budget the
 * selection may spend when the next candidate happens to be small.
 */
export const RESIDENT_SOFT_BYTES = 5500

/**
 * Smallest block that may occupy a resident slot, in UTF-8 bytes.
 *
 * WHY A FLOOR AND NOT JUST A BUDGET
 * ---------------------------------
 * Splitting a document at block granularity surfaces its skeleton as candidates:
 * standalone `---` rules, one-word headings, blank-bodied stubs. Those cost a
 * full slot for a few bytes and carry no rule. Measured on the real rule files,
 * a three-byte block was ranked into the resident layer purely because it is a
 * separator line that happens to sit inside an ALWAYS-tier section.
 *
 * A floor is a better fix than "skip blocks with no prose", because the latter
 * needs a definition of prose and would have to be re-argued for every language
 * and every file. Bytes are unambiguous, and the floor is low enough that no
 * real rule can hit it: the shortest genuine rule in the master's own files is
 * well over one hundred bytes.
 *
 * Blocks below the floor are not deleted anywhere — they stay in the source file
 * and, when a plan names a block source, they are simply not candidates for a
 * resident slot. Nothing in the on-demand layer loses them either: the layer is
 * selected from the same blocks, and a three-byte separator is not worth a
 * fetch either.
 */
export const RESIDENT_MIN_BLOCK_BYTES = 50

/** One resident layer entry as handed to the guard. */
export interface BudgetEntry {
  /** Stable identifier, used in the error message. */
  id: string
  /** The layer's text — the thing that will actually be injected. */
  text: string
}

/** Per-entry measurement, reported whether or not the total fits. */
export interface EntryMeasurement {
  id: string
  bytes: number
  /** Share of the total budget, in [0,1]. May exceed 1 for a single entry. */
  share: number
}

/** Result of a budget check. */
export interface BudgetVerdict {
  /** True when the total is within {@link BudgetVerdict.limitBytes}. */
  ok: boolean
  /** Total UTF-8 bytes across all entries. */
  totalBytes: number
  /** The limit the total was measured against. */
  limitBytes: number
  /** Remaining headroom; negative when over budget. */
  headroom: number
  /** Per-entry breakdown, largest first. */
  entries: EntryMeasurement[]
  /** Human-readable rejection reason; `undefined` when `ok`. */
  reason?: string
}

/** Thrown when the resident layer exceeds its budget. Never caught internally. */
export class ResidentBudgetExceeded extends Error {
  readonly verdict: BudgetVerdict

  constructor(verdict: BudgetVerdict) {
    super(verdict.reason ?? 'resident layer exceeds its byte budget')
    this.name = 'ResidentBudgetExceeded'
    this.verdict = verdict
  }
}

/**
 * Measure the resident layer against a byte budget.
 *
 * Pure: it reads no files and mutates nothing, so it is safe to call on every
 * assembly attempt and cheap to unit-test against synthetic text.
 *
 * @param entries - resident layer entries, in injection order.
 * @param limitBytes - budget; defaults to {@link RESIDENT_MAX_BYTES}.
 * @returns the verdict, including a per-entry breakdown either way.
 */
export function checkResidentBudget(
  entries: readonly BudgetEntry[],
  limitBytes: number = RESIDENT_MAX_BYTES,
): BudgetVerdict {
  if (!Number.isSafeInteger(limitBytes) || limitBytes <= 0) {
    throw new TypeError('dsh-context-stabilizer: resident budget must be a positive safe integer')
  }

  const measured: EntryMeasurement[] = entries.map(entry => {
    const bytes = utf8Bytes(entry.text)
    return { id: entry.id, bytes, share: bytes / limitBytes }
  })

  const totalBytes = measured.reduce((sum, entry) => sum + entry.bytes, 0)
  const headroom = limitBytes - totalBytes
  const sorted = [...measured].sort((a, b) => b.bytes - a.bytes)

  if (totalBytes <= limitBytes) {
    return { ok: true, totalBytes, limitBytes, headroom, entries: sorted }
  }

  const worst = sorted[0]
  return {
    ok: false,
    totalBytes,
    limitBytes,
    headroom,
    entries: sorted,
    reason:
      `常驻层超预算：${totalBytes} 字节 > ${limitBytes} 字节（超出 ${totalBytes - limitBytes} 字节）。` +
      (worst === undefined ? '' : `最大条目 "${worst.id}" 占 ${worst.bytes} 字节。`) +
      '超出的内容必须移入按需层（onDemand），不允许静默截断。',
  }
}

/**
 * Enforce the budget, throwing on overflow.
 *
 * Callers that can render a diagnostic (the plugin entry point) catch
 * {@link ResidentBudgetExceeded} and surface it; callers that cannot must let
 * it propagate. Either way nothing is trimmed.
 *
 * @param entries - resident layer entries, in injection order.
 * @param limitBytes - budget; defaults to {@link RESIDENT_MAX_BYTES}.
 * @returns the passing verdict, so callers can log the headroom.
 */
export function enforceResidentBudget(
  entries: readonly BudgetEntry[],
  limitBytes: number = RESIDENT_MAX_BYTES,
): BudgetVerdict {
  const verdict = checkResidentBudget(entries, limitBytes)
  if (!verdict.ok) throw new ResidentBudgetExceeded(verdict)
  return verdict
}

/**
 * Greedy selection of the most critical entries that fit.
 *
 * TWO PATHS, TWO DIFFERENT MEANINGS — DO NOT MERGE THEM
 * -----------------------------------------------------
 * A caller arrives here for one of two reasons, and the correct behaviour is
 * opposite in each case:
 *
 *   enforcing a hard contract → an entry that does not fit is a configuration
 *     error and must surface, so the caller uses `enforceResidentBudget` and
 *     gets {@link ResidentBudgetExceeded};
 *   degrading gracefully → an entry that does not fit is simply deferred, so
 *     the caller uses this function and gets it back in `dropped`.
 *
 * This function implements the second. It used to admit the first entry
 * unconditionally "so an oversized rule surfaces rather than vanishing", which
 * silently converted the graceful path into the failing one: the first entry
 * won on arrival order alone, overshot the budget, and pushed every *smaller*
 * entry behind it into `dropped`. Measured on a real rule file, that lost four
 * fitting rules and kept one that did not fit at all.
 *
 * So: no special case for position, no special case for size. Walk the caller's
 * priority order, keep what fits, defer the rest.
 */
export function selectWithinBudget(
  entries: readonly BudgetEntry[],
  limitBytes: number = RESIDENT_MAX_BYTES,
): { kept: BudgetEntry[]; dropped: BudgetEntry[]; verdict: BudgetVerdict } {
  const kept: BudgetEntry[] = []
  const dropped: BudgetEntry[] = []
  let used = 0

  for (const entry of entries) {
    const bytes = utf8Bytes(entry.text)
    if (used + bytes <= limitBytes) {
      kept.push(entry)
      used += bytes
      continue
    }
    dropped.push(entry)
  }

  return { kept, dropped, verdict: checkResidentBudget(kept, limitBytes) }
}

/**
 * Split a total budget into per-source quotas plus a shared remainder.
 *
 * WHY QUOTAS INSTEAD OF ONE GLOBAL RACE
 * -------------------------------------
 * Selecting across all block sources by tier alone is defensible in the
 * abstract and wrong in practice: measured against the two real rule files, the
 * tier-0 population of the larger one consumed the entire budget, and the
 * second file contributed zero blocks. The report then reads as "the second
 * file was ignored", which is not what happened and not what the master should
 * have to debug.
 *
 * The two files are not competitors — they answer different questions (standing
 * principles vs. current environmental rules) — so the budget is divided before
 * the race starts, and only the remainder is contested on merit:
 *
 *   1. every source is filled toward its own floor, oldest source first;
 *   2. whatever is left over is awarded by tier across all sources.
 *
 * The floors are a *guarantee*, not a cap: nothing stops a source from taking
 * more out of the shared remainder, and a source that cannot fill its floor
 * donates the rest to the pool (step 1 simply moves on).
 *
 * When the floors cannot all be met — a budget smaller than their sum — they are
 * scaled proportionally rather than allocated in list order, so a shrink never
 * silently starves whichever source happens to be listed last.
 *
 * @param keys - source identifiers, in priority order for the floor pass.
 * @param floors - desired floor per source; missing keys mean no floor.
 * @param totalBytes - the whole budget to divide.
 */
export function allocateQuotas(
  keys: readonly string[],
  floors: Readonly<Record<string, number>>,
  totalBytes: number,
): { quotas: Record<string, number>; remainder: number } {
  const wanted = keys.map(key => Math.max(0, floors[key] ?? 0))
  const wantedTotal = wanted.reduce((sum, value) => sum + value, 0)

  if (wantedTotal <= totalBytes) {
    const quotas: Record<string, number> = {}
    keys.forEach((key, index) => {
      quotas[key] = wanted[index]!
    })
    return { quotas, remainder: totalBytes - wantedTotal }
  }

  // Proportional shrink, floored at zero. Rounding drift is not corrected here:
  // the remainder is computed from the actual quotas, so the total is exact.
  const scale = wantedTotal === 0 ? 0 : totalBytes / wantedTotal
  const quotas: Record<string, number> = {}
  let used = 0
  for (let index = 0; index < keys.length; index += 1) {
    const share = Math.floor(wanted[index]! * scale)
    quotas[keys[index]!] = share
    used += share
  }
  return { quotas, remainder: totalBytes - used }
}
