/**
 * Re-runnable verification for this bundle. Every host-specific assumption the
 * tool depends on is asserted here, so a machine change (an es.exe upgrade, a
 * different Windows code page, a rebuilt index) can be re-checked in one run:
 *
 *     node verify.mjs          # from this directory
 *
 * The assumptions under test are documented in README.md and in the header of
 * index.js; this file is the evidence for them.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  apply, inject, parseArgs, composeQuery, buildArgv, buildCountArgv, decodeOutput, parseRows, formatSize, formatResult,
  resultText, searchedAndMissed, MISSED_SEARCH_HINT,
} from './index.js'

const ES = 'E:\\Program Files\\Everything\\es.exe'
const gbk = new TextDecoder('gbk')
let checks = 0
const ok = (label) => { checks += 1; console.log(`  ok  ${label}`) }
const run = (argv) => decodeOutput(execFileSync(ES, argv, { encoding: 'buffer' }), gbk)

// --- defaults and rejection of every model-violable constraint ---
const defaults = parseArgs({ query: 'SKILL.md' })
assert.equal(defaults.limit, 50)
assert.equal(defaults.sort, 'date-modified')
assert.equal(defaults.descending, true)
assert.equal(defaults.kind, 'any')
assert.equal(defaults.details, false)
assert.equal(defaults.countOnly, false)
assert.equal('path' in defaults, false)
for (const bad of [{}, { query: '' }, { query: '  ' }, { query: 5 }, { query: 'x', max: 0 },
  { query: 'x', max: 201 }, { query: 'x', max: 1.5 }, { query: 'x', sort: 'nope' },
  { query: 'x', kind: 'nope' }, { query: 'x', path: '' }, { query: 'x', case_sensitive: 'yes' },
  { query: 'x', details: 1 }, { query: 'x', count_only: 'yes' }, null, [1]]) {
  assert.throws(() => parseArgs(bad), /everything_search/, `should reject ${JSON.stringify(bad)}`)
}
// Every sort Everything supports is accepted, including the property sorts that
// only answer promptly once their Everything index is enabled.
for (const sort of ['name', 'path', 'size', 'extension', 'date-modified', 'date-created', 'date-accessed', 'run-count']) {
  assert.equal(parseArgs({ query: 'x', sort }).sort, sort)
}
ok('parseArgs: defaults applied, 15 malformed inputs rejected, all 8 sorts accepted')

// --- `file:`/`folder:` bind only in the glued form ---
assert.equal(composeQuery(parseArgs({ query: '.md', kind: 'files' })), 'file:.md')
assert.equal(composeQuery(parseArgs({ query: 'memories', kind: 'folders' })), 'folder:memories')
assert.equal(composeQuery(parseArgs({ query: '.md' })), '.md')
ok('composeQuery: kind prefixes the term instead of spacing it')

// --- argv vectors, including the limit+1 truncation probe and detail columns ---
assert.deepEqual(
  buildArgv(parseArgs({ query: '.md', max: 3, sort: 'name', descending: false, path: 'I:\\.hermes' }), 5000),
  ['-n', '4', '-timeout', '5000', '-sort', 'name-ascending', '-path', 'I:\\.hermes', '.md'],
)
assert.deepEqual(
  buildArgv(parseArgs({ query: 'a b', max: 1 }), 100),
  ['-n', '2', '-timeout', '100', '-sort', 'date-modified-descending', 'a b'],
)
assert.deepEqual(
  buildArgv(parseArgs({ query: 'x', details: true }), 100),
  ['-n', '51', '-timeout', '100', '-no-header', '-size', '-date-modified',
    '-no-digit-grouping', '-size-format', '1', '-sort', 'date-modified-descending', 'x'],
)
assert.deepEqual(
  buildCountArgv(parseArgs({ query: 'ext:md', path: 'I:\\' }), 100),
  ['-get-result-count', '-timeout', '100', '-path', 'I:\\', 'ext:md'],
)
ok('buildArgv/buildCountArgv: query stays one argv element, cap probed with +1')

// --- decoding: ASCII through strict UTF-8, Chinese through the ANSI fallback ---
assert.equal(decodeOutput(Buffer.from('AB'), gbk), 'AB')
assert.equal(decodeOutput(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]), gbk), '\u4f60\u597d')
assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from([0xc4, 0xe3])), TypeError)
ok('decodeOutput: strict UTF-8 first, ANSI (CP936) fallback for Chinese')

// --- row parsing: plain, detailed, and a degraded line ---
assert.deepEqual(parseRows('C:\\a\\b.txt\n\nC:\\c\\d.txt\r\n', false).map(r => r.path), ['C:\\a\\b.txt', 'C:\\c\\d.txt'])
const detailed = parseRows('          11660 2026/06/28 15:34 G:\\obsidian\\\u7aef\u53e3\u7ba1\u7406\u5668.md', true)
assert.deepEqual(detailed, [{
  path: 'G:\\obsidian\\\u7aef\u53e3\u7ba1\u7406\u5668.md', sizeBytes: 11660, modified: '2026-06-28 15:34',
}])
assert.deepEqual(parseRows('              0 2026/07/03 16:22 I:\\backup\\memories', true)[0].sizeBytes, 0)
// A line that is not a column row must degrade to a path, never be dropped.
assert.deepEqual(parseRows('no columns here', true), [{ path: 'no columns here', sizeBytes: 0, modified: '' }])
ok('parseRows: plain paths, detail columns, and non-matching lines kept as paths')

// --- sizes are rendered for humans ---
assert.equal(formatSize(0), '0 B')
assert.equal(formatSize(11660), '11.4 KB')
assert.equal(formatSize(1048576), '1.0 MB')
ok('formatSize: exact bytes are rendered in binary units')

// --- every offered sort must actually return ---
for (const sort of ['name', 'path', 'size', 'extension', 'date-modified', 'date-created', 'date-accessed', 'run-count']) {
  const out = run(buildArgv(parseArgs({ query: 'SKILL.md', max: 1, sort }), 6000))
  assert.ok(out.trim().length > 0, `sort=${sort} returned nothing`)
  ok(`es.exe -sort ${sort} returns`)
}

// --- a real search end to end, through the built argv ---
const lines = run(buildArgv(parseArgs({ query: 'luban-repair', max: 3 }), 8000))
  .split(/\r?\n/).map(line => line.trim()).filter(Boolean)
assert.ok(lines.length > 0 && lines.length <= 4, `expected 1..4 lines, got ${lines.length}`)
assert.ok(lines.every(path => /^[A-Za-z]:\\/.test(path)), 'every result must be an absolute path')
assert.ok(!lines.some(path => path.includes('\uFFFD')), 'no replacement characters allowed')

// A Chinese query proves the round trip: the model sends UTF-8, es.exe answers CP936.
const cn = run(buildArgv(parseArgs({ query: '\u7aef\u53e3\u7ba1\u7406\u5668', max: 3 }), 8000))
  .split(/\r?\n/).map(line => line.trim()).filter(Boolean)
assert.ok(cn.some(path => path.includes('\u7aef\u53e3\u7ba1\u7406\u5668')), 'Chinese path did not survive decoding')
ok(`real searches: ${lines.length} ASCII-path hits, ${cn.length} Chinese-path hits, no U+FFFD`)

// --- detail columns survive a real run, including a folder row ---
const rows = parseRows(run(buildArgv(parseArgs({ query: 'luban-repair', max: 3, details: true }), 8000)), true)
assert.ok(rows.length > 0, 'detail search returned nothing')
assert.ok(rows.every(row => row.modified.length >= 16 && /^[A-Za-z]:\\/.test(row.path)),
  `detail rows must carry a date and an absolute path: ${JSON.stringify(rows[0])}`)
ok(`detail columns: ${rows.length} rows with size ${rows[0].sizeBytes} and date ${rows[0].modified}`)

// --- the largest-file hunt: size sort plus detail columns, in one call ---
// This is the capability the size index unlocks; with the index disabled the
// same call does not return at all.
const largest = parseRows(run(buildArgv(parseArgs({ query: 'ext:md', max: 3, sort: 'size', details: true }), 8000)), true)
assert.ok(largest.length > 0, 'size-sorted search returned nothing')
assert.ok(largest[0].sizeBytes > 1024 * 1024, `largest .md should be megabytes, got ${largest[0].sizeBytes}`)
assert.ok(largest.every((row, index) => index === 0 || largest[index - 1].sizeBytes >= row.sizeBytes),
  'size sort must come back descending')
ok(`largest by size: ${formatSize(largest[0].sizeBytes)} at ${largest[0].path}`)

// --- a bare count needs no result transfer ---
const counted = Number.parseInt(run(buildCountArgv(parseArgs({ query: 'ext:md' }), 8000)).trim(), 10)
assert.ok(Number.isFinite(counted) && counted > 0, `count must be a positive integer, got ${counted}`)
ok(`count: ext:md matches ${counted} entries`)

// A property filter answers only because the size index is enabled; with it
// disabled this same call does not return at all.
const big = Number.parseInt(run(buildCountArgv(parseArgs({ query: 'size:>100mb' }), 8000)).trim(), 10)
assert.ok(Number.isFinite(big) && big > 0, `size: count must be a positive integer, got ${big}`)
ok(`count: size:>100mb matches ${big} entries (requires the size index)`)

// --- the model-facing text: totals, truncation, count-only, and detail rows ---
const text = (value) => formatResult({ query: 'x' }, value)
const empty = { paths: [], rows: [], truncated: false, exact: 0 }
assert.equal(text({ paths: ['a', 'b'], rows: [], truncated: false, exact: 2 }), 'a\nb')
assert.match(text({ paths: ['a', 'b'], rows: [], truncated: true, exact: 441195 }), /Showing the first 2 of 441195 matches/)
assert.match(text({ paths: ['a', 'b'], rows: [], truncated: true, exact: -1 }), /first 2 of more than 2 matches/)
assert.match(text(empty), /^No indexed file or folder matches "x"\./)
assert.match(text({ ...empty, exact: 441195 }), /^441195 matches for "x" \(no paths requested\)\./)
assert.match(
  text({ paths: ['p'], rows: [{ path: 'p', sizeBytes: 11660, modified: '2026-06-28 15:34' }], truncated: false, exact: 1 }),
  /^\s+11\.4 KB {2}2026-06-28 15:34 {2}p$/,
)
ok('formatResult: exact totals, truncation, count-only, and aligned detail rows')

// --- apply() wiring: the tool, the prompt routing, and the reactive nudge ---
const wire = (toolVisible) => {
  const registered = []
  const sections = []
  const listeners = []
  apply({
    tools: {
      register: (definition) => { registered.push(definition); return () => {} },
      get: () => toolVisible ? { name: 'everything_search' } : undefined,
    },
    systemPrompt: { section: (section) => { sections.push(section); return () => {} } },
    on: (name, listener) => { listeners.push({ name, listener }); return () => {} },
  }, {})
  return { registered, sections, listeners }
}
assert.deepEqual([...inject].sort(), ['systemPrompt', 'tools'], 'apply() must declare both injected services')
const visible = wire(true)
assert.equal(visible.registered.length, 1, 'exactly one tool is registered')
assert.equal(visible.registered[0].name, 'everything_search')
assert.equal(visible.sections.length, 1, 'exactly one prompt section is registered')
assert.equal(visible.sections[0].name, 'tool:everything-search')
assert.ok(Number.isFinite(visible.sections[0].order), 'the section order must be finite')
assert.ok(visible.sections[0].order < 1400, 'the routing section must precede the glob guidance at 1400')
assert.match(visible.sections[0].text({ scope: {} }), /everything_search/)
assert.equal(wire(false).sections[0].text({ scope: {} }), '', 'no routing text once the tool is hidden')
assert.equal(visible.listeners.length, 1, 'exactly one event listener is registered')
assert.equal(visible.listeners[0].name, 'tools/post-execute')
ok('apply(): registers the tool, a routing section ahead of glob, and one listener')

// The listener must APPEND its redirect to an empty search and leave a hit
// alone; substituting content would discard what the other tool actually said.
const nudge = visible.listeners[0].listener
const accept = (body) => async () => ({ kind: 'accept', content: [{ type: 'text', text: body }] })
const missed = await nudge(
  { name: 'glob', arguments: { pattern: '**/*.xyz' } },
  { content: [{ type: 'text', text: 'No files found' }] },
  accept('No files found'),
)
assert.equal(missed.content.length, 2, 'the miss hint is appended, not substituted')
assert.match(missed.content[1].text, /everything_search/)
const found = await nudge(
  { name: 'glob', arguments: { pattern: '**/*.ts' } },
  { content: [{ type: 'text', text: 'src/a.ts' }] },
  accept('src/a.ts'),
)
assert.equal(found.content.length, 1, 'a search that found something is left untouched')
ok('post-execute listener: appends the redirect on a miss, silent on a hit')

// --- the miss hint: fires on an empty search, silent on everything else ---
const blocks = (body) => ({ content: [{ type: 'text', text: body }] })
const globMiss = { name: 'glob', arguments: { pattern: '**/*.xyz' } }
const shellSearch = { name: 'pwsh', arguments: { command: 'Get-ChildItem -Recurse -Filter x' } }
assert.equal(resultText(blocks('abc')), 'abc')
assert.equal(resultText({ content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'x' }] }), 'a')
assert.equal(resultText({}), '')
assert.ok(searchedAndMissed(globMiss, blocks('No files found')))
assert.ok(searchedAndMissed(shellSearch, blocks('')))
assert.ok(searchedAndMissed(shellSearch, blocks('   ')))
// A search that found something, a quiet unrelated command, a non-search tool,
// and a failed call must all stay silent — a wrong nudge misleads.
assert.ok(!searchedAndMissed(globMiss, blocks('src/a.ts\nsrc/b.ts')))
assert.ok(!searchedAndMissed({ name: 'pwsh', arguments: { command: 'git status --porcelain' } }, blocks('')))
assert.ok(!searchedAndMissed({ name: 'read', arguments: {} }, blocks('')))
assert.ok(!searchedAndMissed(globMiss, { ...blocks('No files found'), isError: true }))
assert.ok(MISSED_SEARCH_HINT.includes('everything_search'))
ok('searchedAndMissed: fires on empty glob/shell searches, silent on 5 other shapes')

console.log(`\nALL ${checks} CHECKS PASSED`)
