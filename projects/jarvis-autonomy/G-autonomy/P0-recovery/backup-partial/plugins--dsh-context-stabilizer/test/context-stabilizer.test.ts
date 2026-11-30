/**
 * Unit tests for the pure modules of `dsh-context-stabilizer`.
 *
 * These run with no DSH host, no network and no real `$DSH_HOME`: every test
 * that touches the filesystem is redirected into a per-test temporary directory
 * through the `env` parameter the modules already accept.
 *
 * `src/index.ts` is deliberately NOT imported here. It imports
 * `@deepseek-ai/cordis`, which resolves only inside a running DSH runtime, so a
 * test that pulled it in would fail to load outside the host and would have to
 * mock the very service contract it is supposed to verify. What can be tested
 * without a host is tested here; what cannot is covered by the integration
 * steps in the design doc §8.2.
 *
 * The three properties that matter, in order:
 *   1. Determinism — the same input always produces byte-identical output,
 *      because that is the whole premise of a stable prefix.
 *   2. Integrity — no rule is ever split or silently trimmed.
 *   3. Total reads — a missing or corrupt state file degrades, never throws.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'

import {
  RESIDENT_MAX_BYTES,
  RESIDENT_MIN_BLOCK_BYTES,
  RESIDENT_SOFT_BYTES,
  ResidentBudgetExceeded,
  allocateQuotas,
  checkResidentBudget,
  enforceResidentBudget,
  selectWithinBudget,
} from '../src/prefix-budget-guard.ts'
import {
  buildIndex,
  documentBlocks,
  enforcementTier,
  parseDocument,
  rankBlocks,
  renderOnDemandIndex,
  splitBlocks,
  slugId,
  verifySectionIntegrity,
  ENFORCEMENT_ALWAYS,
  ENFORCEMENT_DIRECTIVE,
  ENFORCEMENT_REFERENCE,
} from '../src/context-indexer.ts'
import {
  applyLock,
  compareLock,
  emptyLock,
  hashRuleFiles,
  hashSectionOrder,
  hashToolSchema,
  stableStringify,
} from '../src/prefix-lock.ts'
import {
  DEFAULT_PLAN,
  extractText,
  materialiseLayers,
  selectResidentBlocks,
  type DocumentPool,
} from '../src/context-layer.ts'
import {
  hashText,
  readBounded,
  readJson,
  resolveDshHome,
  trimUtf8Tail,
  utf8Bytes,
  writeAtomic,
} from '../src/storage.ts'

/** Temporary homes created by this run, removed when it ends. */
const tempRoots: string[] = []

/** Create an isolated `$DSH_HOME`-shaped directory for one test. */
function makeHome(): Record<string, string | undefined> {
  const root = mkdtempSync(join(tmpdir(), 'ctx-stab-'))
  tempRoots.push(root)
  mkdirSync(join(root, 'state', 'stabilizer'), { recursive: true })
  return { DSH_HOME: root }
}

after(() => {
  for (const root of tempRoots) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // Windows may hold a handle briefly; a leftover temp dir is harmless.
    }
  }
})

describe('storage', () => {
  it('counts bytes, not characters, for Chinese text', () => {
    assert.equal(utf8Bytes('abc'), 3)
    assert.equal(utf8Bytes('中文'), 6)
    assert.equal(utf8Bytes('中文abc'), 9)
  })

  it('drops a split multi-byte character instead of producing U+FFFD', () => {
    const full = Buffer.from('中', 'utf8') // 3 bytes: e4 b8 ad
    const cut = full.subarray(0, 2) // a lone lead byte plus one continuation
    const trimmed = trimUtf8Tail(cut)
    assert.equal(trimmed.length, 0, 'incomplete sequence must be removed outright')
    assert.equal(trimmed.toString('utf8').includes('\uFFFD'), false)
  })

  it('keeps complete multi-byte characters intact', () => {
    const bytes = Buffer.from('中文', 'utf8')
    assert.equal(trimUtf8Tail(bytes).toString('utf8'), '中文')
  })

  it('bounds a read by bytes and reports truncation', () => {
    const home = makeHome()
    const path = join(home.DSH_HOME, 'big.md')
    writeFileSync(path, '中'.repeat(100), 'utf8')

    const bounded = readBounded(path, 10)
    assert.ok(bounded)
    assert.equal(bounded.bytes, 300)
    assert.equal(bounded.truncated, true)
    assert.equal(utf8Bytes(bounded.text), 9, 'must land on a character boundary, not 10 raw bytes')
  })

  it('returns undefined for a missing file and never throws', () => {
    assert.equal(readBounded(join(tmpdir(), 'definitely-absent-9f3a.md'), 10), undefined)
  })

  it('falls back on malformed JSON instead of throwing', () => {
    const home = makeHome()
    const path = join(home.DSH_HOME, 'broken.json')
    writeFileSync(path, '{ not json', 'utf8')
    assert.deepEqual(readJson(path, { ok: true }), { ok: true })
  })

  it('writes atomically and reads back exact content', () => {
    const home = makeHome()
    const path = join(home.DSH_HOME, 'state', 'stabilizer', 'x.json')
    writeAtomic(path, '{"a":1}\n')
    assert.equal(readJson(path, null)?.a, 1)
  })

  it('resolves DSH_HOME with a documented fallback', () => {
    assert.equal(resolveDshHome({ DSH_HOME: 'D:\\h' }), 'D:\\h')
    assert.equal(resolveDshHome({ DSH_HOME: '   ' }), 'I:\\DSHHome')
    assert.equal(resolveDshHome({}), 'I:\\DSHHome')
  })
})

describe('prefix-budget-guard', () => {
  it('accepts a layer inside budget and reports headroom', () => {
    const verdict = checkResidentBudget([{ id: 'a', text: '中文' }], 100)
    assert.equal(verdict.ok, true)
    assert.equal(verdict.totalBytes, 6)
    assert.equal(verdict.headroom, 94)
  })

  it('rejects rather than trims when over budget', () => {
    const verdict = checkResidentBudget([{ id: 'a', text: '中'.repeat(10) }], 10)
    assert.equal(verdict.ok, false)
    assert.equal(verdict.totalBytes, 30)
    assert.match(verdict.reason ?? '', /超预算/)
    assert.match(verdict.reason ?? '', /不允许静默截断/)
  })

  it('throws ResidentBudgetExceeded from the enforcing wrapper', () => {
    assert.throws(
      () => enforceResidentBudget([{ id: 'a', text: '中'.repeat(10) }], 10),
      (error: unknown) => error instanceof ResidentBudgetExceeded,
    )
  })

  it('rejects a non-positive budget instead of silently treating it as unlimited', () => {
    assert.throws(() => checkResidentBudget([], 0), TypeError)
    assert.throws(() => checkResidentBudget([], -1), TypeError)
  })

  it('demotes overflow to dropped while keeping priority order', () => {
    const { kept, dropped } = selectWithinBudget(
      [
        { id: 'first', text: 'a'.repeat(5) },
        { id: 'second', text: 'b'.repeat(5) },
        { id: 'third', text: 'c'.repeat(5) },
      ],
      12,
    )
    assert.deepEqual(kept.map(entry => entry.id), ['first', 'second'])
    assert.deepEqual(dropped.map(entry => entry.id), ['third'])
  })

  it('demotes the oversized entry instead of trimming it, keeping the ones that fit', () => {
    const { kept, dropped } = selectWithinBudget([{ id: 'huge', text: 'x'.repeat(100) }], 10)
    assert.deepEqual(kept.map(entry => entry.id), [])
    assert.deepEqual(dropped.map(entry => entry.id), ['huge'])
  })

  it('never lets a large first entry starve smaller entries behind it', () => {
    const { kept, dropped } = selectWithinBudget(
      [
        { id: 'A', text: 'a'.repeat(8000) },
        { id: 'B', text: 'b'.repeat(1000) },
        { id: 'C', text: 'c'.repeat(1000) },
      ],
      6000,
    )
    assert.deepEqual(kept.map(entry => entry.id), ['B', 'C'])
    assert.deepEqual(dropped.map(entry => entry.id), ['A'])
  })

  it('ships a default ceiling of 6000 bytes', () => {
    assert.equal(RESIDENT_MAX_BYTES, 6000)
  })

  it('aims below the ceiling so routine edits cannot overflow it', () => {
    assert.ok(
      RESIDENT_SOFT_BYTES < RESIDENT_MAX_BYTES,
      'the soft ceiling must leave real headroom, or the next small edit overflows',
    )
    assert.ok(RESIDENT_MAX_BYTES - RESIDENT_SOFT_BYTES >= 400, 'at least a few hundred bytes of reserve')
  })
})

describe('quota allocation', () => {
  it('hands each source its floor and returns the leftover once', () => {
    const { quotas, remainder } = allocateQuotas(['MASTER.md', 'AGENTS.md'], { 'MASTER.md': 3000, 'AGENTS.md': 2000 }, 6000)
    assert.equal(quotas['MASTER.md'], 3000)
    assert.equal(quotas['AGENTS.md'], 2000)
    assert.equal(remainder, 1000)
  })

  it('scales floors proportionally when they do not fit, instead of starving the last source', () => {
    const { quotas, remainder } = allocateQuotas(['MASTER.md', 'AGENTS.md'], { 'MASTER.md': 3000, 'AGENTS.md': 2000 }, 2500)
    assert.equal(quotas['MASTER.md'], 1500)
    assert.equal(quotas['AGENTS.md'], 1000)
    assert.equal(remainder, 0, 'the scaled allocation must account for the whole budget')
    assert.ok(quotas['AGENTS.md']! > 0, 'the second source must not be starved to zero')
  })

  it('treats a source with no floor as zero guaranteed and gives everything to the remainder', () => {
    const { quotas, remainder } = allocateQuotas(['a', 'b'], { a: 1000 }, 6000)
    assert.equal(quotas['a'], 1000)
    assert.equal(quotas['b'], 0)
    assert.equal(remainder, 5000)
  })
})

describe('context-indexer', () => {
  const doc = [
    '# 顶层',
    '',
    '前言段落。',
    '',
    '## 第一节',
    '',
    '内容一。',
    '',
    '```md',
    '## 这是代码块里的假标题',
    '```',
    '',
    '### 子节 1.1',
    '',
    '内容二。',
    '',
    '## 第二节',
    '',
    '内容三。',
    '',
  ].join('\n')

  it('parses headings into sections with stable ids', () => {
    const parsed = parseDocument(doc)
    assert.deepEqual(
      parsed.sections.map(section => section.level),
      [1, 2, 3, 2],
    )
    assert.deepEqual(
      parsed.sections.map(section => section.title),
      ['顶层', '第一节', '子节 1.1', '第二节'],
    )
    assert.equal(parsed.preamble, '')
  })

  it('ignores headings inside fenced code blocks', () => {
    const parsed = parseDocument(doc)
    assert.equal(
      parsed.sections.some(section => section.title.includes('代码块')),
      false,
      'a quoted Markdown template must not be treated as structure',
    )
  })

  it('records the ancestor path for nested sections', () => {
    const parsed = parseDocument(doc)
    const nested = parsed.sections.find(section => section.title === '子节 1.1')
    assert.ok(nested)
    assert.deepEqual(nested.path, ['顶层', '第一节'])
  })

  it('reports byte sizes and keeps section text verbatim', () => {
    const parsed = parseDocument(doc)
    const first = parsed.sections.find(section => section.title === '第一节')
    assert.ok(first)
    assert.equal(first.bytes, utf8Bytes(first.text))
    assert.match(first.text, /内容一/)
  })

  it('produces byte-identical ids across repeated parses', () => {
    const a = parseDocument(doc).sections.map(section => section.id)
    const b = parseDocument(doc).sections.map(section => section.id)
    assert.deepEqual(a, b)
  })

  it('keeps CJK characters in ids so Chinese headings do not collide', () => {
    assert.notEqual(slugId(2, '第一条规则'), slugId(2, '第二条规则'))
    assert.match(slugId(2, '第一条规则'), /第一条规则/)
  })

  it('builds a deterministic index', () => {
    const parsed = parseDocument(doc)
    const first = buildIndex(parsed).text
    const second = buildIndex(parsed).text
    assert.equal(first, second)
    assert.match(first, /第一节/)
  })

  it('limits index depth when asked', () => {
    const parsed = parseDocument(doc)
    const shallow = buildIndex(parsed, { maxLevel: 2 })
    assert.equal(shallow.entries.some(entry => entry.level === 3), false)
  })

  it('flags a selection that takes a parent but not its child', () => {
    const parsed = parseDocument(doc)
    const parent = parsed.sections.find(section => section.title === '第一节')
    assert.ok(parent)
    const problems = verifySectionIntegrity(parsed, [parent.id])
    assert.equal(problems.length, 1)
    assert.match(problems[0]!, /断面不一致/)
  })

  it('reports a clean selection as clean', () => {
    const parsed = parseDocument(doc)
    const parent = parsed.sections.find(section => section.title === '第一节')
    const child = parsed.sections.find(section => section.title === '子节 1.1')
    assert.ok(parent && child)
    assert.deepEqual(verifySectionIntegrity(parsed, [parent.id, child.id]), [])
  })

  it('names the tool to call in the on-demand index', () => {
    const text = renderOnDemandIndex(
      [{ id: 'writing', title: '写作规则', hint: '创作类任务时读', bytes: 300 }],
      'read_context_layer',
    )
    assert.match(text, /read_context_layer\(id\)/)
    assert.match(text, /writing/)
    assert.match(text, /创作类任务时读/)
  })

  it('renders an empty string when there is nothing on demand', () => {
    assert.equal(renderOnDemandIndex([]), '')
  })
})

describe('block splitting', () => {
  const body = [
    '总述段落，没有标记。',
    '',
    '## 0.8 定好目标就一路做完',
    '',
    '- 不许来回确认。',
    '- 不许问「要不要」。',
    '  续行属于上一条。',
    '',
    '- 不许把该自己判断的事推回给主人。',
    '',
    '```bash',
    'echo "不许被切成两半"',
    '```',
    '',
  ]

  const section = { id: 'h2:test', title: '测试节', path: ['顶'], level: 2, line: 10 }

  it('splits on blank lines and keeps list items apart', () => {
    const blocks = splitBlocks(body, section)
    const items = blocks.filter(block => block.kind === 'list-item')
    assert.deepEqual(items[0]!.text.split('\n')[0], '- 不许来回确认。')
    assert.deepEqual(items[1]!.text.split('\n')[0], '- 不许问「要不要」。')
    assert.ok(
      items.some(block => block.text.startsWith('- 不许把该自己判断的事推回给主人。')),
      'every rule in the list must become its own block',
    )
  })

  it('folds an indented continuation line into the item above it', () => {
    const blocks = splitBlocks(body, section)
    const second = blocks.find(block => block.text.startsWith('- 不许问'))
    assert.ok(second)
    assert.match(second.text, /续行属于上一条/)
  })

  it('never breaks a list item: its fenced code block travels with it', () => {
    const withFence = [
      '- 第一条。',
      '- 第二条，带一段代码：',
      '',
      '  ```bash',
      '  echo "不许被切成两半"',
      '  ```',
      '',
      '- 第三条。',
      '',
    ]
    const blocks = splitBlocks(withFence, section)
    assert.deepEqual(
      blocks.map(block => block.text.split('\n')[0]),
      ['- 第一条。', '- 第二条，带一段代码：', '  ```bash', '- 第三条。'],
      'a blank line before an indented fence must not orphan the fence',
    )
    const fenced = blocks.find(block => block.text.includes('不许被切成两半'))
    assert.ok(fenced)
    assert.equal(fenced.kind, 'list-item', 'the fence stays with its owning item')
  })

  it('keeps a top-level fenced block whole', () => {
    const blocks = splitBlocks(body, section)
    const fenced = blocks.find(block => block.text.includes('不许被切成两半'))
    assert.ok(fenced, 'the fence must not vanish')
    assert.match(fenced.text, /^```bash/)
    assert.match(fenced.text, /```$/)
  })

  it('starts a new block at a heading inside the body', () => {
    const blocks = splitBlocks(body, section)
    assert.ok(blocks.some(block => block.text.startsWith('## 0.8')))
  })

  it('gives every block a per-section id and a byte count', () => {
    const blocks = splitBlocks(body, section)
    assert.deepEqual(
      blocks.map(block => block.id),
      blocks.map((_, index) => `h2:test#b${index + 1}`),
    )
    for (const block of blocks) assert.equal(block.bytes, utf8Bytes(block.text))
  })

  it('is deterministic across repeated splits', () => {
    assert.deepEqual(
      splitBlocks(body, section).map(block => block.text),
      splitBlocks(body, section).map(block => block.text),
    )
  })
})

describe('enforcement ranking', () => {
  it('ranks prohibitions above directives and reference material', () => {
    assert.equal(enforcementTier('- 不许删数据。'), ENFORCEMENT_ALWAYS)
    assert.equal(enforcementTier('- 禁止未经确认就动手。'), ENFORCEMENT_ALWAYS)
    assert.equal(
      enforcementTier('- 每次都要输出四段式。'),
      ENFORCEMENT_DIRECTIVE,
      '必须 stays a directive — it is weaker than 不许, which forbids an action outright',
    )
    assert.equal(enforcementTier('- 纠错表：哈根 face 应纠正为 Hugging Face。'), ENFORCEMENT_DIRECTIVE)
    // One candidate line per assertion from here on, so a failure names the line.
    assert.equal(enforcementTier('配置项。'), ENFORCEMENT_DIRECTIVE)
    assert.equal(enforcementTier('API 端口。'), ENFORCEMENT_REFERENCE)
    assert.equal(
      enforcementTier('127.0.0.1:19387 是采集端口。'),
      ENFORCEMENT_REFERENCE,
      'a bare fact about a port is reference, not an instruction',
    )
  })

  it('treats an unmarked statement as a plain directive, not as reference', () => {
    assert.equal(enforcementTier('主人画像。'), ENFORCEMENT_DIRECTIVE)
  })

  it('lets a prohibition outrank a topic that would otherwise read as reference', () => {
    assert.equal(
      enforcementTier('- 禁止把端口写死在配置文件里。'),
      ENFORCEMENT_ALWAYS,
      'a prohibition wins even when the same line mentions a config value',
    )
  })

  const doc = [
    '# 顶层',
    '',
    '### 一节',
    '',
    '- 服务监听 127.0.0.1:19387，实测 200。',
    '',
    '- 每次都要输出四段式。',
    '',
    '- 不许删数据。',
    '',
  ].join('\n')

  it('sorts strictly by tier first, document order second', () => {
    const ranked = rankBlocks(parseDocument(doc))
    assert.deepEqual(
      ranked.map(entry => entry.tier),
      [ENFORCEMENT_ALWAYS, ENFORCEMENT_DIRECTIVE, ENFORCEMENT_REFERENCE],
    )
  })

  it('keeps document order inside one tier', () => {
    const two = ['# 顶', '', '### 一', '', '- 不许 A。', '', '- 不许 B。', ''].join('\n')
    const ranked = rankBlocks(parseDocument(two))
    assert.deepEqual(ranked.map(entry => entry.block.text), ['- 不许 A。', '- 不许 B。'])
  })

  it('reports one ranked entry per block, not per section', () => {
    const ranked = rankBlocks(parseDocument(doc))
    assert.equal(ranked.length, 3)
    assert.equal(documentBlocks(parseDocument(doc)).length, 3)
  })
})

describe('resident block selection', () => {
  /**
   * A plan that names only block sources, so the section path is not exercised.
   *
   * The fixtures here are deliberately identical to the real minimum block size:
   * a block under `RESIDENT_MIN_BLOCK_BYTES` is not a candidate at all, so a test
   * that used a three-word rule would silently measure the floor rather than the
   * selection logic.
   */
  const LONG_RULE = '- 不许删数据。这条规则写得足够长，超过常驻层最小块下限，用来测试选择逻辑本身。'
  const LONG_REFERENCE = '- 服务监听 127.0.0.1:19387，实测 200，这条也足够长，属于资料类。'

  function blockPlan(maxBytes: number) {
    return {
      resident: [],
      onDemand: [],
      residentBlocks: [{ id: 'main', file: 'MASTER.md', hint: '按块留取' }],
      residentMaxBytes: maxBytes,
    }
  }

  const source = [
    '# 顶',
    '',
    '### 0.1 硬底线',
    '',
    LONG_RULE,
    '',
    LONG_REFERENCE,
    '',
  ].join('\n')

  it('admits a strict block even when it sits after a laxer one in the file', () => {
    const pool: DocumentPool = new Map([['MASTER.md', parseDocument(source)]])
    const selection = selectResidentBlocks(blockPlan(120), pool)
    assert.equal(selection.admitted.length, 1, 'only the strict block fits, and it must be the one admitted')
    assert.match(selection.admitted[0]!.text, /不许删数据/)
  })

  it('never emits a resident entry over budget', () => {
    const pool: DocumentPool = new Map([['MASTER.md', parseDocument(source)]])
    const selection = selectResidentBlocks(blockPlan(40), pool)
    for (const block of selection.admitted) assert.ok(block.bytes <= 40)
  })

  it('resolves a bare file name against an absolute pool key', () => {
    const pool: DocumentPool = new Map([['I:\\DSHHome\\MASTER.md', parseDocument(source)]])
    const selection = selectResidentBlocks(blockPlan(120), pool)
    assert.equal(selection.missing.length, 0)
    assert.equal(selection.admitted.length, 1)
  })

  it('keeps blocks whole — a block that does not fit is deferred, never cut', () => {
    const pool: DocumentPool = new Map([['MASTER.md', parseDocument(source)]])
    const plan = {
      resident: [],
      onDemand: [],
      residentBlocks: [{ id: 'main', file: 'MASTER.md', hint: '按块留取', maxBlocks: 1 }],
      residentMaxBytes: 20,
    }
    const selection = selectResidentBlocks(plan, pool)
    for (const block of selection.admitted) {
      assert.equal(block.text, LONG_RULE, 'an admitted block keeps its exact source text')
    }
    for (const block of selection.deferred) assert.ok(block.bytes > 20)
  })

  it('defers rather than cuts when the strictest block cannot fit at all', () => {
    const pool: DocumentPool = new Map([['MASTER.md', parseDocument(source)]])
    const selection = selectResidentBlocks(
      {
        resident: [],
        onDemand: [],
        residentBlocks: [{ id: 'main', file: 'MASTER.md', hint: 'x' }],
        residentMaxBytes: 80,
      },
      pool,
    )
    assert.deepEqual(selection.admitted, [])
    assert.ok(selection.deferred.length >= 1, 'the block must be reported, not dropped')
  })

  it('caps per-file contribution when maxBlocks is set', () => {
    const pool: DocumentPool = new Map([['MASTER.md', parseDocument(source)]])
    const capped = selectResidentBlocks(
      {
        resident: [],
        onDemand: [],
        residentBlocks: [{ id: 'main', file: 'MASTER.md', hint: 'x', maxBlocks: 1 }],
        residentMaxBytes: 6000,
      },
      pool,
    )
    assert.equal(capped.admitted.length, 1)
  })

  it('routes the default plan through the block path', () => {
    const pool: DocumentPool = new Map([['MASTER.md', parseDocument(source)]])
    const layers = materialiseLayers({ ...DEFAULT_PLAN, resident: [], onDemand: [], residentBlocks: [
      { id: 'main', file: 'MASTER.md', hint: '按块留取' },
    ] }, pool)
    assert.ok(layers.ranking, 'the block path must publish its ranking')
    assert.equal(layers.verdict.ok, true)
    assert.ok(layers.resident.length >= 1)
  })
})

describe('resident admission policy', () => {
  /** A long prohibition, above the minimum block size, with a numbered tail. */
  function masterRule(index: number): string {
    return `- 不许做 MASTER 动作 ${index}。这条规则足够长，可以稳定地超过常驻层最小块下限。`
  }

  /** A pool whose two files have very different tier-0 populations. */
  function twoFilePool() {
    const master = ['# MASTER', '', '## A', '', ...Array.from({ length: 12 }, (_, index) => `${masterRule(index)}\n`)]
      .join('\n')
    const agents = [
      '# AGENTS',
      '',
      '## B',
      '',
      '- 不许做 AGENTS 动作。这条同样足够长，超过常驻层最小块下限，用来验证文件级公平。',
      '',
      '- 不许做 AGENTS 动作二。这一条也足够长，超过常驻层最小块下限。',
      '',
    ].join('\n')
    const pool: DocumentPool = new Map([
      ['MASTER.md', parseDocument(master)],
      ['AGENTS.md', parseDocument(agents)],
    ])
    return pool
  }

  it('does not let one file consume the whole budget', () => {
    const pool = twoFilePool()
    const plan = {
      resident: [],
      onDemand: [],
      residentBlocks: [
        { id: 'm', file: 'MASTER.md', floorBytes: 700, hint: 'x' },
        { id: 'a', file: 'AGENTS.md', floorBytes: 400, hint: 'x' },
      ],
      residentMaxBytes: 1400,
    }
    const selection = selectResidentBlocks(plan, pool, 1400)
    const perFile = Object.fromEntries(selection.ranking.perFile.map(item => [item.file, item.admitted]))
    assert.ok(perFile['MASTER.md']! > 0)
    assert.ok(perFile['AGENTS.md']! > 0, 'the second file must be admitted, not crowded out')
  })

  it('still guarantees the floor when the other file could fill everything', () => {
    const pool = twoFilePool()
    const plan = {
      resident: [],
      onDemand: [],
      residentBlocks: [
        { id: 'm', file: 'MASTER.md', floorBytes: 700, hint: 'x' },
        { id: 'a', file: 'AGENTS.md', floorBytes: 400, hint: 'x' },
      ],
      residentMaxBytes: 1400,
    }
    const selection = selectResidentBlocks(plan, pool, 1400)
    const agents = selection.ranking.perFile.find(item => item.file === 'AGENTS.md')
    assert.ok(agents)
    assert.ok(agents.admitted >= 1, 'the floor is a guarantee even when the other file has more to offer')
  })

  it('excludes blocks below the floor from candidacy and counts them', () => {
    const source = ['# 顶', '', '## 一', '', '---', '', '- 不许删数据。这是一条足够长的真实规则，远超过最小块的下限。', ''].join('\n')
    const pool: DocumentPool = new Map([['MASTER.md', parseDocument(source)]])
    const plan = {
      resident: [],
      onDemand: [],
      residentBlocks: [{ id: 'm', file: 'MASTER.md', hint: 'x' }],
      residentMaxBytes: 6000,
    }
    const selection = selectResidentBlocks(plan, pool, 6000)
    assert.ok(selection.ranking.belowFloor >= 1, 'the separator must be counted as below the floor')
    assert.equal(
      selection.admitted.some(block => block.bytes < RESIDENT_MIN_BLOCK_BYTES),
      false,
      'a separator must never occupy a resident slot',
    )
    assert.match(selection.admitted[0]!.text, /不许删数据/)
  })

  it('never admits the same block twice, even when both phases could see it', () => {
    const pool = twoFilePool()
    const plan = {
      resident: [],
      onDemand: [],
      residentBlocks: [{ id: 'm', file: 'MASTER.md', floorBytes: 5000, hint: 'x' }],
      residentMaxBytes: 6000,
    }
    const selection = selectResidentBlocks(plan, pool, 6000)
    const ids = selection.admitted.map(block => block.id)
    assert.equal(new Set(ids).size, ids.length)
  })

  it('keeps every deferred block reported, in the order the report reads it', () => {
    const pool = twoFilePool()
    const plan = {
      resident: [],
      onDemand: [],
      residentBlocks: [{ id: 'm', file: 'MASTER.md', floorBytes: 50, hint: 'x' }],
      residentMaxBytes: 200,
    }
    const selection = selectResidentBlocks(plan, pool, 200)
    assert.ok(selection.deferred.length > 0, 'blocks that lost must be named, not silently dropped')
    const rankedIds = selection.ranking.totalCandidates
    assert.equal(selection.admitted.length + selection.deferred.length, rankedIds)
  })

  it('stops at the soft ceiling, not at the hard one', () => {
    const pool = twoFilePool()
    const plan = {
      resident: [],
      onDemand: [],
      residentBlocks: [{ id: 'm', file: 'MASTER.md', hint: 'x' }],
      residentMaxBytes: RESIDENT_MAX_BYTES,
    }
    const layers = materialiseLayers(plan, pool)
    const bytes = layers.resident.reduce((sum, entry) => sum + utf8Bytes(entry.text), 0)
    assert.ok(
      bytes <= RESIDENT_SOFT_BYTES,
      `routine selection must stop at the soft ceiling, got ${bytes} B`,
    )
  })
})

describe('prefix-lock', () => {
  it('hashes identical input identically and different input differently', () => {
    const a = hashRuleFiles([{ path: 'A.md', content: 'same' }])
    const b = hashRuleFiles([{ path: 'A.md', content: 'same' }])
    const c = hashRuleFiles([{ path: 'A.md', content: 'changed' }])
    assert.equal(a, b)
    assert.notEqual(a, c)
  })

  it('is insensitive to rule-file order but sensitive to content', () => {
    const x = { path: 'A.md', content: 'a' }
    const y = { path: 'B.md', content: 'b' }
    assert.equal(hashRuleFiles([x, y]), hashRuleFiles([y, x]))
  })

  it('is insensitive to tool-schema order, because registry order is not contract', () => {
    const one = hashToolSchema([{ name: 'b' }, { name: 'a' }])
    const two = hashToolSchema([{ name: 'a' }, { name: 'b' }])
    assert.equal(one, two)
  })

  it('is insensitive to JSON key order inside a schema', () => {
    const one = hashToolSchema([{ name: 'a', parameters: { b: 1, a: 2 } }])
    const two = hashToolSchema([{ name: 'a', parameters: { a: 2, b: 1 } }])
    assert.equal(one, two)
  })

  it('is sensitive to section order, which is the thing being locked', () => {
    assert.notEqual(hashSectionOrder(['x', 'y']), hashSectionOrder(['y', 'x']))
  })

  it('stays stable across one hundred recomputations', () => {
    const inputs = [{ path: 'A.md', content: '中'.repeat(500) }, { path: 'B.md', content: 'x' }]
    const first = hashRuleFiles(inputs)
    for (let index = 0; index < 100; index += 1) {
      assert.equal(hashRuleFiles(inputs), first)
    }
  })

  it('sorts object keys in stableStringify', () => {
    assert.equal(stableStringify({ b: 1, a: 2 }), stableStringify({ a: 2, b: 1 }))
  })

  it('increments hits on an unchanged prefix', () => {
    const hashes = {
      systemRules: hashText('r'),
      workspace: hashText('w'),
      toolSchema: hashText('t'),
      sectionOrder: hashText('s'),
    }
    const first = compareLock(emptyLock('2026-01-01T00:00:00Z'), hashes, '2026-01-01T00:00:00Z')
    const second = compareLock(first.next, hashes, '2026-01-01T00:00:01Z')
    assert.equal(first.stable, false, 'a fresh lock always reports one change so it gets seeded')
    assert.equal(second.stable, true)
    assert.equal(second.next.stability.hits, 1)
    assert.equal(second.next.stability.totalTurns, 2)
  })

  it('names the layer that changed', () => {
    const base = {
      systemRules: hashText('r'),
      workspace: hashText('w'),
      toolSchema: hashText('t'),
      sectionOrder: hashText('s'),
    }
    const seeded = compareLock(emptyLock(), base).next
    const changed = compareLock(seeded, { ...base, workspace: hashText('different') })
    assert.equal(changed.stable, false)
    assert.equal(changed.reason, 'workspace')
    assert.deepEqual(changed.changedLayers, ['workspace'])
    assert.equal(changed.next.stability.hits, 0, 'a change resets the streak')
  })

  it('reports every changed layer when several move at once', () => {
    const base = {
      systemRules: hashText('r'),
      workspace: hashText('w'),
      toolSchema: hashText('t'),
      sectionOrder: hashText('s'),
    }
    const seeded = compareLock(emptyLock(), base).next
    const changed = compareLock(seeded, {
      ...base,
      systemRules: hashText('r2'),
      sectionOrder: hashText('s2'),
    })
    assert.deepEqual(changed.changedLayers, ['systemRules', 'sectionOrder'])
  })

  it('persists and reloads the lock through applyLock', () => {
    const env = makeHome()
    const hashes = {
      systemRules: hashText('r'),
      workspace: hashText('w'),
      toolSchema: hashText('t'),
      sectionOrder: hashText('s'),
    }
    const first = applyLock(hashes, env, '2026-01-01T00:00:00Z')
    const second = applyLock(hashes, env, '2026-01-01T00:00:01Z')
    assert.equal(first.stable, false)
    assert.equal(second.stable, true)
    assert.equal(second.next.stability.hits, 1)
  })

  it('treats a corrupt lock file as a first run rather than crashing', () => {
    const env = makeHome()
    writeFileSync(join(env.DSH_HOME!, 'state', 'stabilizer', 'context-prefix.lock'), 'not json', 'utf8')
    const lock = emptyLock()
    assert.equal(lock.stability.totalTurns, 0)
    const result = applyLock(
      {
        systemRules: hashText('r'),
        workspace: hashText('w'),
        toolSchema: hashText('t'),
        sectionOrder: hashText('s'),
      },
      env,
    )
    assert.equal(result.stable, false)
  })
})

describe('context-layer', () => {
  /** Build a pool from in-memory documents so no disk is touched. */
  function poolOf(files: Record<string, string>): DocumentPool {
    const pool: DocumentPool = new Map()
    for (const [path, content] of Object.entries(files)) pool.set(path, parseDocument(content))
    return pool
  }

  const masterDoc = [
    '# 第 0 层级 · 主人铁律',
    '',
    '## 0.1 两条硬底线',
    '',
    '不许删数据。这条规则写得足够长，超过常驻层最小块下限，用来测试默认计划。',
    '',
    '## 0.8 定好目标就一路做完',
    '',
    '不许来回确认。这条同样写得足够长，超过常驻层最小块下限。',
    '',
    '## 0.14 任务闭环优先',
    '',
    '先交付，再优化。这一条也足够长，超过常驻层最小块下限。',
    '',
  ].join('\n')

  it('extracts named sections by title prefix', () => {
    const pool = poolOf({ 'MASTER.md': masterDoc })
    const doc = pool.get('MASTER.md')!
    const { text, missing } = extractText(doc, { file: 'MASTER.md', sections: ['0.1'] })
    assert.match(text, /不许删数据/)
    assert.equal(text.includes('不许来回确认'), false)
    assert.deepEqual(missing, [])
  })

  it('reports sections it could not find instead of silently skipping them', () => {
    const pool = poolOf({ 'MASTER.md': masterDoc })
    const doc = pool.get('MASTER.md')!
    const { missing } = extractText(doc, { file: 'MASTER.md', sections: ['9.9'] })
    assert.deepEqual(missing, ['9.9'])
  })

  it('extracts the whole document when no sections are named', () => {
    const pool = poolOf({ 'MASTER.md': masterDoc })
    const doc = pool.get('MASTER.md')!
    const { text } = extractText(doc, { file: 'MASTER.md' })
    assert.match(text, /不许删数据/)
    assert.match(text, /先交付/)
  })

  it('materialises the default plan against a matching document', () => {
    const pool = poolOf({ 'MASTER.md': masterDoc })
    const layers = materialiseLayers(DEFAULT_PLAN, pool)
    assert.equal(layers.verdict.ok, true)
    // The default plan names block sources, so the resident layer comes from the
    // block selector; the three named section specs are measured but not injected
    // twice. The masterDoc's rules are short, so the block path admits what it can
    // and the rest stays on demand — the invariant under test is "never empty and
    // never over budget", not a specific count.
    assert.ok(layers.ranking, 'the default plan must use the block path')
    assert.ok(layers.resident.length >= 1, 'a document with rules must yield a resident layer')
  })

  it('reports a missing source file in `missing` rather than throwing', () => {
    const layers = materialiseLayers(DEFAULT_PLAN, new Map())
    assert.equal(layers.resident.length, 0)
    assert.ok(layers.missing.length >= 3)
  })

  it('demotes a resident entry that does not fit instead of trimming it', () => {
    const big =
      '# 顶层\n\n## 0.1 两条硬底线\n\n' + '中'.repeat(4000) + '\n\n## 0.14 任务闭环优先\n\n短。\n'
    const pool = poolOf({ 'MASTER.md': big })
    const plan = {
      resident: DEFAULT_PLAN.resident.filter(spec => spec.id !== 'boundary-questions'),
      onDemand: [],
      residentBlocks: [],
      residentMaxBytes: 100,
    }
    const layers = materialiseLayers(plan, pool)
    const demoted = layers.onDemand.map(entry => entry.id)
    assert.ok(demoted.includes('hard-limits'), 'oversized entry must move to on-demand')
    for (const entry of layers.resident) {
      assert.ok(utf8Bytes(entry.text) <= 100, 'nothing kept may exceed the budget')
    }
  })

  it('gives every resident entry a rationale that answers the resident test', () => {
    for (const spec of DEFAULT_PLAN.resident) {
      assert.ok(spec.why.trim().length > 0, `${spec.id} needs a why`)
    }
    for (const spec of DEFAULT_PLAN.onDemand) {
      assert.ok(spec.hint.trim().length > 0, `${spec.id} needs a hint naming its trigger`)
    }
  })
})
