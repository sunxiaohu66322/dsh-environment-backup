/**
 * On-disk state for `dsh-context-stabilizer`.
 *
 * Everything this plugin persists lives under one private directory
 * (`$DSH_HOME/state/stabilizer/`). Nothing here may write into another
 * plugin's files: the compatibility contract in the design doc §5 requires
 * that `dsh-memoir`, `dsh-context-governor` and `dsh-checkpoint-rewind` can
 * be installed alongside without any of them fighting over a shared file.
 *
 * Two durability rules, both load-bearing:
 *
 * 1. **Every write is atomic** (temp file + rename). A half-written `.lock`
 *    read back on the next turn would produce a bogus hash mismatch, which in
 *    turn would report a fake "the prefix changed" — the exact false signal
 *    this plugin exists to eliminate.
 * 2. **Every read is total** (missing, empty, malformed and version-mismatched
 *    files all return the documented fallback instead of throwing). A plugin
 *    that crashes the assembly because its own cache file was truncated is
 *    worse than no plugin.
 *
 * @module dsh-context-stabilizer/storage
 */

import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

/** Harness home used when the host exports no usable `DSH_HOME`. */
export const FALLBACK_DSH_HOME = 'I:\\DSHHome'

/** Directory (under the harness home) owned exclusively by this plugin. */
export const STATE_SUBDIR = join('state', 'stabilizer')

/** Resolve the harness home from an environment-like record. */
export function resolveDshHome(env: Record<string, string | undefined> = process.env): string {
  const raw = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return raw === '' ? FALLBACK_DSH_HOME : raw
}

/** Resolve this plugin's private state directory. */
export function stateDir(env: Record<string, string | undefined> = process.env): string {
  return join(resolveDshHome(env), STATE_SUBDIR)
}

/** Ensure a directory exists, returning it. Never throws on an existing dir. */
export function ensureDir(dir: string): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * Write a file atomically: write a sibling temp file, then rename over the
 * target. `rename` is atomic on both NTFS and POSIX for a same-directory move,
 * so a reader never observes a partially written file.
 */
export function writeAtomic(path: string, content: string): void {
  const dir = ensureDir(join(path, '..'))
  const tmp = join(dir, `.${process.pid}.${Date.now()}.tmp`)
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, path)
}

/** SHA-256 of a string, as `sha256:<hex>`. */
export function hashText(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`
}

/** SHA-256 of a UTF-8 byte length, for hashing without materialising text. */
export function hashBytes(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

/** Read a JSON file, returning `fallback` for every failure mode there is. */
export function readJson<T>(path: string, fallback: T): T {
  try {
    if (!existsSync(path)) return fallback
    const raw = readFileSync(path, 'utf8').trim()
    if (raw === '') return fallback
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object') return fallback
    return parsed as T
  } catch {
    // Malformed cache is a cache miss, never a crash.
    return fallback
  }
}

/** Write JSON with stable 2-space indentation so diffs stay readable. */
export function writeJson(path: string, value: unknown): void {
  writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** A file's byte length, or `undefined` when it does not exist. */
export function fileBytes(path: string): number | undefined {
  try {
    return statSync(path).size
  } catch {
    return undefined
  }
}

/**
 * Read a file as UTF-8, bounded to `maxBytes`.
 *
 * The bound is applied at the byte level and then trimmed back off any split
 * multi-byte character, so a bound can never produce a lone UTF-8 continuation
 * byte. Returns `undefined` for a missing/unreadable file — callers decide
 * whether that is fatal (it is not, for any caller in this plugin).
 */
export function readBounded(
  path: string,
  maxBytes: number,
): { text: string; bytes: number; truncated: boolean } | undefined {
  try {
    const buf = readFileSync(path)
    const truncated = buf.length > maxBytes
    const slice = truncated ? buf.subarray(0, maxBytes) : buf
    return {
      text: trimUtf8Tail(slice).toString('utf8'),
      bytes: buf.length,
      truncated,
    }
  } catch {
    return undefined
  }
}

/**
 * Drop a trailing incomplete UTF-8 sequence.
 *
 * A byte is a continuation byte when its top two bits are `10`. Walking back
 * over at most three of them reaches the sequence's lead byte; if that lead
 * byte announces more bytes than we actually kept, the partial remainder is
 * dropped rather than decoded into U+FFFD.
 */
export function trimUtf8Tail(buf: Uint8Array): Uint8Array {
  let end = buf.length
  let seen = 0
  while (end > 0 && seen < 3 && (buf[end - 1]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1
    seen += 1
  }
  if (end === 0) return buf.subarray(0, buf.length)
  const lead = buf[end - 1]!
  const expected = lead < 0x80
    ? 1
    : (lead & 0b1110_0000) === 0b1100_0000
      ? 2
      : (lead & 0b1111_0000) === 0b1110_0000
        ? 3
        : (lead & 0b1111_1000) === 0b1111_0000
          ? 4
          : 1
  return expected === seen + 1 ? buf.subarray(0, end + seen) : buf.subarray(0, end - 1)
}

/** UTF-8 byte length of a string (not code units — the budget is in bytes). */
export function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}
