/**
 * Markdown structure parsing and index generation — deterministic, no model.
 *
 * This file is deliberately named `context-indexer`, not `summarizer`. It does
 * NOT call a model. Its job is the opposite of what "summarize" implies: given
 * a rule file, it reports where the structural boundaries are and emits a
 * stable index of them, so nothing has to be invented and nothing has to be
 * re-derived between turns.
 *
 * WHY NO MODEL
 * ------------
 * A model-written summary is better prose and worse infrastructure. The whole
 * point of the prefix lock is that the injected bytes are byte-identical turn
 * after turn; a model that re-runs produces a different string every time, so
 * the first handful of tokens differ and the provider's prefix cache is
 * invalidated on every single turn. Trading the cache hit for nicer wording is
 * the exact trade this plugin exists to refuse.
 *
 * What the indexer actually does, in three stages:
 *
 *   parse   → detect ATX headings (`#`…`######`), tracking fenced code blocks
 *   split   → group the source into sections at heading boundaries
 *   index   → emit one deterministic line per section: id, byte size, hint
 *
 * SECTION INTEGRITY IS A HARD REQUIREMENT
 * ---------------------------------------
 * Design risk row 5: a rule split across two layers is worse than a rule that
 * stayed in the truncated file, because neither half is actionable. So section
 * boundaries are only ever placed at a heading, and {@link verifySectionIntegrity}
 * reports any input whose rules straddle a boundary the caller chose.
 *
 * @module dsh-context-stabilizer/context-indexer
 */

import { utf8Bytes } from './storage.ts'

/** One heading-delimited section of a Markdown document. */
export interface MdSection {
  /** Provenance-preserving identifier: heading level plus a slug of its text. */
  id: string
  /** Heading depth, 1–6. */
  level: number
  /** Heading text with the leading `#`s and trailing whitespace removed. */
  title: string
  /** 1-based line number of the heading itself. */
  line: number
  /** 1-based line number of the last line belonging to this section. */
  endLine: number
  /** UTF-8 byte size of the section body, heading included. */
  bytes: number
  /** The section text, verbatim from source. */
  text: string
  /** Ancestor heading titles, outermost first. */
  path: string[]
}

/** Result of splitting a document into sections. */
export interface ParsedDocument {
  /** Preamble before the first heading; empty string when the file starts with one. */
  preamble: string
  /** Sections in document order. */
  sections: MdSection[]
  /** Total UTF-8 bytes of the source. */
  totalBytes: number
}

/** One line of the generated index. */
export interface IndexEntry {
  id: string
  level: number
  title: string
  bytes: number
  line: number
  /** Ancestors joined with ` › `, or `''` at the top level. */
  path: string
}

/** Generated index over a document's sections. */
export interface DocumentIndex {
  entries: IndexEntry[]
  /** Rendered, deterministic index text. */
  text: string
}

const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const FENCE_RE = /^\s*(?:```|~~~)/

/**
 * Parse a Markdown document into heading-delimited sections.
 *
 * Headings inside fenced code blocks are not headings. Getting that wrong is
 * the archetypal bug in this class of parser: a document that quotes a Markdown
 * template (rule files about writing rule files do exactly this) would otherwise
 * be chopped at lines the author never intended as structure.
 *
 * @param source - full document text.
 * @returns preamble, sections in document order, and total byte size.
 */
export function parseDocument(source: string): ParsedDocument {
  const lines = source.split('\n')
  const totalBytes = utf8Bytes(source)

  interface Heading {
    level: number
    title: string
    line: number
  }
  const headings: Heading[] = []
  let inFence = false
  let fenceMarker = ''

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!

    const fenceMatch = line.match(FENCE_RE)
    if (fenceMatch !== null) {
      const marker = line.trimStart().slice(0, 3)
      if (!inFence) {
        inFence = true
        fenceMarker = marker
      } else if (marker === fenceMarker) {
        inFence = false
        fenceMarker = ''
      }
      continue
    }
    if (inFence) continue

    const match = line.match(HEADING_RE)
    if (match === null) continue

    const level = match[1]!.length
    const title = match[2]!.trim()
    if (title === '') continue
    headings.push({ level, title, line: index + 1 })
  }

  if (headings.length === 0) {
    return { preamble: source, sections: [], totalBytes }
  }

  const preamble = lines.slice(0, headings[0]!.line - 1).join('\n')
  const sections: MdSection[] = []
  const stack: Heading[] = []

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index]!
    const endLine = index + 1 < headings.length ? headings[index + 1]!.line - 1 : lines.length

    while (stack.length > 0 && stack[stack.length - 1]!.level >= heading.level) stack.pop()
    const path = stack.map(entry => entry.title)

    const text = lines.slice(heading.line - 1, endLine).join('\n')
    sections.push({
      id: slugId(heading.level, heading.title),
      level: heading.level,
      title: heading.title,
      line: heading.line,
      endLine,
      bytes: utf8Bytes(text),
      text,
      path,
    })

    stack.push(heading)
  }

  return { preamble, sections, totalBytes }
}

/**
 * Build a deterministic identifier from a heading.
 *
 * The level is part of the id because rule files reuse titles across nesting
 * levels (`## 0.10` under `# 第 0 层级`), and a bare slug would collide. The
 * slug keeps CJK characters — dropping non-ASCII here would turn every Chinese
 * heading into the same id.
 */
export function slugId(level: number, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[\s.·、，。：；（）()[\]{}【】"'"'`/\\|!?]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `h${level}:${slug === '' ? 'untitled' : slug}`
}

/** One list item, one paragraph, or one heading — the atom the layer selector works on. */
export interface MdBlock {
  /**
   * Provenance id: `h<level>:<section-slug>#b<1-based index within section>`.
   *
   * Spot check — see a resident entry's id in `context-layers.json` and you can
   * name the heading it came from without opening the file. The index is
   * per-section so inserting a paragraph shifts the ids of *that* section only,
   * and the whole thing is derived from text, never from a running counter that
   * could drift between parses.
   */
  id: string
  /** What this block is. `list-item` is the natural unit for rules. */
  kind: 'list-item' | 'paragraph'
  /** Verbatim text from source, including its list marker when it has one. */
  text: string
  /** UTF-8 bytes of {@link text}. */
  bytes: number
  /** 1-based source line. */
  line: number
  /** Owning section id, for grouping and for the heading name in a report. */
  sectionId: string
  /** Heading title of the owning section, so a report can say where it is. */
  sectionTitle: string
  /** Heading path of the owning section, outermost first. */
  sectionPath: string[]
  /** Depth in the source headings, so a parent's rule outranks a child's. */
  headingLevel: number
  /** 1-based position within the section — the original document order. */
  indexInSection: number
}

/**
 * Enforcement tiers, highest first.
 *
 * WHY THREE TIERS AND NOT A BOOLEAN
 * ---------------------------------
 * "Must be resident" is not a yes/no question, it is a question of blast
 * radius. A rule that forbids something outright, or that overrides every other
 * instruction, breaks the session when it is missing. A rule that merely tells
 * the agent to file a report by a fixed shape produces an ugly report when it
 * is missing. Ranking that as one tier would push the report shapes in ahead of
 * the prohibitions, because the report shapes are what the current turn happens
 * to be doing.
 *
 * ALWAYS(0) > DIRECTIVE(1) > REFERENCE(2). Equal tiers keep document order.
 */
export const ENFORCEMENT_ALWAYS = 0
export const ENFORCEMENT_DIRECTIVE = 1
export const ENFORCEMENT_REFERENCE = 2

/**
 * Substrings that mark a block as a prohibition or an override.
 *
 * The list stays a flat `includes` scan on purpose: a regex with alternation
 * over CJK would look clever and be impossible to extend safely, since each
 * addition would silently shift how every other pattern groups.
 */
const FORBID_WORDS = [
  '禁止',
  '不许',
  '不准',
  '不得',
  '不可',
  '严禁',
  '绝不',
  '一律以',
  '违反即',
  '违反 =',
  '必做',
  '必须',
  '硬底线',
  '硬判据',
  '强制',
  '铁律',
  '优先级最高',
  '覆盖',
  '打断',
  '当然可以',
] as const

/** Substrings that mark a block as an instruction about how to behave. */
const DIRECTIVE_WORDS = [
  '一律',
  '每次',
  '先',
  '不要',
  '别',
  '应',
  '要',
  '前都要',
] as const

/**
 * Substrings that mark a block as situational reference rather than a rule.
 *
 * These are demotion hints, never promotion hints: a block that mentions a
 * configuration value is reference material, but a block that also says
 * `禁止` stays ALWAYS because the prohibition outranks the topic.
 */
const REFERENCE_WORDS = [
  '端口',
  '路径',
  '命令',
  '实测',
  '日志',
  'PID',
  'SHA',
  '示例',
  '输出',
  '安装',
  '位置',
  '表格',
  '清单',
  '字段',
  '接口',
  'http://',
  'https://',
] as const

/**
 * Rank a block's enforcement strength.
 *
 * Accepts the block or its raw text, because callers that only want a hint
 * (the report) have no reason to build a full {@link MdBlock}.
 */
export function enforcementTier(blockOrText: MdBlock | string): number {
  const text = typeof blockOrText === 'string' ? blockOrText : blockOrText.text
  if (FORBID_WORDS.some(word => text.includes(word))) return ENFORCEMENT_ALWAYS
  if (DIRECTIVE_WORDS.some(word => text.includes(word))) return ENFORCEMENT_DIRECTIVE
  if (REFERENCE_WORDS.some(word => text.includes(word))) return ENFORCEMENT_REFERENCE
  return ENFORCEMENT_DIRECTIVE
}

/**
 * Split one section's body into paragraph and list-item blocks.
 *
 * WHAT COUNTS AS ONE RULE
 * -----------------------
 * A list item is the unit, because that is how the master writes them: one
 * `- …` line is one rule. An indented continuation line belongs to the item
 * above it, and a fenced code block is swallowed whole into whichever item
 * contains it — splitting a code fence would hand the agent half a command.
 *
 * A blank line closes a block. That single rule is what keeps this parser
 * honest: it can never cut a rule in half, because a rule that spans a blank
 * line is not something the source actually contains.
 *
 * @param lines - the section's own lines, heading line excluded.
 * @param section - the section they came from, for ids and provenance.
 */
export function splitBlocks(
  lines: readonly string[],
  section: { id: string; title: string; path: string[]; level: number; line: number },
): MdBlock[] {
  const blocks: MdBlock[] = []
  const listItemRe = /^\s*(?:[-*+]|\d+[.)])\s+/
  let current: { kind: 'list-item' | 'paragraph'; lines: string[]; line: number } | undefined
  let inFence = false
  let fenceMarker = ''
  let counter = 0

  const flush = (): void => {
    if (current === undefined) return
    const text = current.lines.join('\n').trimEnd()
    if (text.trim() !== '') {
      counter += 1
      blocks.push({
        id: `${section.id}#b${counter}`,
        kind: current.kind,
        text,
        bytes: utf8Bytes(text),
        line: current.line,
        sectionId: section.id,
        sectionTitle: section.title,
        sectionPath: section.path,
        headingLevel: section.level,
        indexInSection: counter,
      })
    }
    current = undefined
  }

  for (let offset = 0; offset < lines.length; offset += 1) {
    const line = lines[offset]!
    const sourceLine = section.line + 1 + offset

    const fenceMatch = line.match(FENCE_RE)
    if (fenceMatch !== null) {
      const marker = line.trimStart().slice(0, 3)
      if (!inFence) {
        inFence = true
        fenceMarker = marker
      } else if (marker === fenceMarker) {
        inFence = false
        fenceMarker = ''
      }
      if (current === undefined) current = { kind: 'list-item', lines: [], line: sourceLine }
      current.lines.push(line)
      continue
    }

    if (inFence) {
      if (current === undefined) current = { kind: 'list-item', lines: [], line: sourceLine }
      current.lines.push(line)
      continue
    }

    // A heading inside the body starts its own block, so a sub-heading never
    // arrives glued onto the paragraph above it.
    if (HEADING_RE.test(line)) {
      flush()
      current = { kind: 'paragraph', lines: [line], line: sourceLine }
      continue
    }

    if (line.trim() === '') {
      flush()
      continue
    }

    const isItem = listItemRe.test(line)
    const indented = /^\s+\S/.test(line)

    if (current === undefined) {
      current = { kind: isItem ? 'list-item' : 'paragraph', lines: [line], line: sourceLine }
      continue
    }
    if (isItem) {
      flush()
      current = { kind: 'list-item', lines: [line], line: sourceLine }
      continue
    }
    if (indented && current.kind === 'list-item') {
      current.lines.push(line)
      continue
    }
    if (current.kind === 'paragraph') {
      current.lines.push(line)
      continue
    }
    flush()
    current = { kind: 'paragraph', lines: [line], line: sourceLine }
  }

  flush()
  return blocks
}

/**
 * Every block of a parsed document, in document order.
 *
 * The order is the source's own, never a sort: the selector walks this list and
 * keeps the first block that fits, so document order *is* the tie-break.
 */
export function documentBlocks(doc: ParsedDocument): MdBlock[] {
  const out: MdBlock[] = []
  for (const section of doc.sections) {
    const body = section.text.split('\n').slice(1)
    out.push(
      ...splitBlocks(body, {
        id: section.id,
        title: section.title,
        path: section.path,
        level: section.level,
        line: section.line,
      }),
    )
  }
  return out
}

/** Byte size and provenance of one ranked candidate, for the report. */
export interface RankedBlock {
  block: MdBlock
  tier: number
  /** Bytes this block costs — its own text, not the section's. */
  bytes: number
}

/**
 * Rank every block of a document for resident admission.
 *
 * Ordering rule, stated once: **enforcement tier first, document order
 * second**. Within a tier the earlier block wins, which is why a file that puts
 * its prohibitions first keeps getting them kept while its long explanatory
 * tables keep getting deferred. Deliberately no size-based weighting: a short
 * block would otherwise jump ahead of an earlier prohibition, and "the rule
 * that matters comes first" would stop being true.
 *
 * @param doc - a parsed document.
 * @param options - `minTier`/`maxTier` window; default is the whole range.
 */
export function rankBlocks(
  doc: ParsedDocument,
  options: { minTier?: number; maxTier?: number } = {},
): RankedBlock[] {
  const min = options.minTier ?? ENFORCEMENT_ALWAYS
  const max = options.maxTier ?? ENFORCEMENT_REFERENCE
  return documentBlocks(doc)
    .map(block => ({ block, tier: enforcementTier(block), bytes: block.bytes }))
    .filter(entry => entry.tier >= min && entry.tier <= max)
    .sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : a.block.line - b.block.line))
}

/**
 * Source which the caller wanted to place into a layer.
 *
 * `headingIds` are matched against {@link MdSection.title} or its bare slug, so
 * a layer config can name sections the way a human reads the file rather than
 * by generated id.
 */
export function resolveSections(
  doc: ParsedDocument,
  headingIds: readonly string[],
): { matched: MdSection[]; missing: string[] } {
  const wanted = new Set(headingIds)
  const matched: MdSection[] = []
  const missing: string[] = []

  for (const headingId of headingIds) {
    const section = doc.sections.find(
      candidate =>
        candidate.id === headingId ||
        candidate.title === headingId ||
        candidate.title.startsWith(headingId),
    )
    if (section === undefined) missing.push(headingId)
    else matched.push(section)
  }

  return { matched, missing: missing.filter(id => !wanted.has(id) || true) }
}

/**
 * Verify that a chosen set of section ids never cuts through a rule.
 *
 * A section boundary chosen here is always a heading line, so a section is by
 * construction whole. What this checks is the *caller's* selection: if a
 * parent heading is selected but a child is not (or vice versa), the resulting
 * layer is self-inconsistent and the child's rules would be present without
 * their framing. Reported, never auto-corrected — the caller decides.
 *
 * @param doc - parsed document.
 * @param selectedIds - section ids the caller intends to place in one layer.
 * @returns one message per detected straddle; empty when the selection is clean.
 */
export function verifySectionIntegrity(
  doc: ParsedDocument,
  selectedIds: readonly string[],
): string[] {
  const selected = new Set(selectedIds)
  const problems: string[] = []

  for (const section of doc.sections) {
    if (!selected.has(section.id)) continue
    for (const child of doc.sections) {
      if (child.path.length !== section.path.length + 1) continue
      if (child.path[child.path.length - 1] !== section.title) continue
      if (selected.has(child.id)) continue
      problems.push(
        `断面不一致："${section.title}" 已选，但其子节 "${child.title}" 未选 —— ` +
        '子节规则会失去框架。要么一起选，要么都不选。',
      )
    }
  }

  return problems
}

/**
 * Render a deterministic index of every section.
 *
 * Determinism matters more than prettiness: the same document must always
 * produce the same string, byte for byte, or the index itself becomes a source
 * of prefix churn. Section order comes from the document, never from a sort.
 *
 * @param doc - parsed document.
 * @param options - `maxLevel` caps nesting depth; `limit` caps entry count.
 */
export function buildIndex(
  doc: ParsedDocument,
  options: { maxLevel?: number; limit?: number } = {},
): DocumentIndex {
  const maxLevel = options.maxLevel ?? 6
  const limit = options.limit ?? Number.MAX_SAFE_INTEGER

  const entries: IndexEntry[] = doc.sections
    .filter(section => section.level <= maxLevel)
    .slice(0, limit)
    .map(section => ({
      id: section.id,
      level: section.level,
      title: section.title,
      bytes: section.bytes,
      line: section.line,
      path: section.path.join(' › '),
    }))

  const lines = entries.map(entry => {
    const indent = '  '.repeat(Math.max(0, entry.level - 1))
    const where = entry.path === '' ? '' : `（${entry.path}）`
    return `${indent}- \`${entry.id}\` ${entry.title}${where} · ${entry.bytes} B`
  })

  return {
    entries,
    text: lines.length === 0 ? '' : `${lines.join('\n')}\n`,
  }
}

/**
 * Build the on-demand index block injected into the prompt.
 *
 * This is the part the model actually reads: it must say what exists and what
 * to call to get it. Design risk row 4 — a layer written to disk that nobody
 * reads is worse than the truncation it replaced, because the rule silently
 * stops applying. So the tool name is named explicitly and the trigger
 * condition is spelled out per entry.
 */
export function renderOnDemandIndex(
  entries: readonly { id: string; title: string; hint: string; bytes: number }[],
  toolName = 'read_context_layer',
): string {
  if (entries.length === 0) return ''
  const lines = [
    '## 按需上下文层（不在本提示词内，需要时主动拉取）',
    '',
    `下列规则**没有**注入上下文。命中触发条件时，调用 \`${toolName}(id)\` 取回：`,
    '',
  ]
  for (const entry of entries) {
    lines.push(`- \`${entry.id}\` — ${entry.title} · ${entry.bytes} B —— ${entry.hint}`)
  }
  lines.push('')
  return lines.join('\n')
}
