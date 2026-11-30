/**
 * Wiring test for the `memhub_search` bundle.
 *
 * Run: node verify.mjs
 *
 * Asserts three layers, cheapest first: the pure helpers (argument validation,
 * URL building, row normalization, rendering), the plugin wiring (the tool and
 * the system-prompt section actually register, and the section goes quiet when
 * the tool is hidden), and one REAL round-trip against the live memory hub —
 * because a mocked fetch would have passed even while the endpoint, the URL
 * shape, or the response field names were wrong.
 */
import { apply, name, inject, parseArgs, buildUrl, normalizeRow, formatResult, unixToIso } from './index.js'

const BASE_URL = 'http://192.168.0.101:8791'
let passed = 0
let failed = 0

function check(label, condition, detail = '') {
  if (condition) {
    passed += 1
    console.log(`  ok   ${label}`)
  } else {
    failed += 1
    console.log(`  FAIL ${label}${detail === '' ? '' : ` -> ${detail}`}`)
  }
}

function throws(fn) {
  try {
    fn()
    return null
  } catch (error) {
    return error.message
  }
}

/** Capture what the plugin registers, standing in for the real services. */
function fakeCtx({ toolVisible = true } = {}) {
  const captured = { tool: null, section: null }
  return {
    captured,
    tools: {
      register: (definition) => { captured.tool = definition },
      get: (toolName, scope) => (toolVisible && scope !== undefined && toolName === 'memhub_search' ? captured.tool : undefined),
    },
    systemPrompt: {
      section: (definition) => { captured.section = definition },
    },
  }
}

console.log(`\nmodule: ${name}  inject=[${inject.join(', ')}]`)
check('exports name', name === 'memhub-search')
check('exports inject', Array.isArray(inject) && inject.includes('tools') && inject.includes('systemPrompt'))

console.log('\nparseArgs — accepted shapes')
const ok = parseArgs({ query: '墨枢' })
check('defaults scope=all limit=8', ok.scope === 'all' && ok.limit === 8)
check('defaults omit agent', !('agent' in ok))
check('accepts scope=turns', parseArgs({ query: 'q', scope: 'turns' }).scope === 'turns')
check('accepts agent and limit', parseArgs({ query: 'q', agent: 'codex', limit: 50 }).limit === 50)
check('trims agent', parseArgs({ query: 'q', agent: ' dsh ' }).agent === 'dsh')

console.log('\nparseArgs — rejected shapes')
check('rejects non-object', throws(() => parseArgs(null)) !== null)
check('rejects array', throws(() => parseArgs([])) !== null)
check('rejects missing query', throws(() => parseArgs({})) !== null)
check('rejects empty query', throws(() => parseArgs({ query: '   ' })) !== null)
check('rejects unknown scope', throws(() => parseArgs({ query: 'q', scope: 'files' })) !== null)
check('rejects limit 0', throws(() => parseArgs({ query: 'q', limit: 0 })) !== null)
check('rejects limit 51', throws(() => parseArgs({ query: 'q', limit: 51 })) !== null)
check('rejects float limit', throws(() => parseArgs({ query: 'q', limit: 2.5 })) !== null)
check('rejects empty agent', throws(() => parseArgs({ query: 'q', agent: '' })) !== null)

console.log('\nbuildUrl')
const url = buildUrl(BASE_URL, parseArgs({ query: '墨枢 拆书', scope: 'turns', limit: 3, agent: 'dsh' }))
const parsed = new URL(url)
check('path is /api/hybrid_search', parsed.pathname === '/api/hybrid_search')
check('query is url-encoded', parsed.searchParams.get('q') === '墨枢 拆书' && !url.includes(' '))
check('scope/limit/agent carried', parsed.searchParams.get('scope') === 'turns'
  && parsed.searchParams.get('limit') === '3' && parsed.searchParams.get('agent') === 'dsh')
check('omits agent when absent', !new URL(buildUrl(BASE_URL, parseArgs({ query: 'q' }))).searchParams.has('agent'))

console.log('\nnormalizeRow — one shape per scope')
const turn = normalizeRow({ type: 'turn', id: 61784389, agent: 'dsh', role: 'assistant', preview: '侦察 有收获', ts_iso: '2026-10-02T15:08:36Z' }, 0)
check('turn: kind/id/agent/role', turn.kind === 'turn' && turn.id === 61784389 && turn.agent === 'dsh' && turn.role === 'assistant')
check('turn: text from preview, whitespace collapsed', turn.text === '侦察 有收获')
check('turn: when from ts_iso', turn.when === '2026-10-02T15:08:36.000Z')
const fact = normalizeRow({ type: 'fact', id: 7191, fact: '用户使用墨枢', category: 'project', created_at: 1785996004.7086232 }, 1)
check('fact: text from fact, category kept', fact.text === '用户使用墨枢' && fact.category === 'project')
check('fact: when from unix created_at', fact.when.startsWith('2026-0'))
check('unknown shape degrades, keeps index id', normalizeRow({}, 7).id === 7 && normalizeRow({}, 7).kind === 'item')
check('null row does not throw', normalizeRow(null, 2).text === '(row had no text field)')
check('missing text is labelled', normalizeRow({ type: 'turn', id: 1 }, 0).text === '(row had no text field)')

console.log('\nunixToIso')
check('epoch 0', unixToIso(0) === '1970-01-01T00:00:00.000Z')
check('non-number is empty', unixToIso('x') === '' && unixToIso(undefined) === '')

console.log('\nformatResult')
const empty = formatResult(parseArgs({ query: 'zzz', scope: 'all' }), [])
check('empty says it is not an error', empty.includes('没有匹配') && empty.includes('不是错误'))
const rendered = formatResult(parseArgs({ query: '墨枢', scope: 'all' }), [turn, fact])
check('header carries query/scope/count', rendered.includes('墨枢') && rendered.includes('scope=all') && rendered.includes('2 条'))
check('rows carry kind/id/time', rendered.includes('turn · 61784389') && rendered.includes('2026-10-02 15:08:36'))
check('fact row carries category', rendered.includes('fact · 7191 · project'))

console.log('\nplugin wiring')
const visible = fakeCtx()
apply(visible, {})
check('registers memhub_search', visible.captured.tool !== null && visible.captured.tool.name === 'memhub_search')
check('description names the hub and both sibling stores',
  visible.captured.tool.description.includes('记忆管家')
  && visible.captured.tool.description.includes('brain-bridge')
  && visible.captured.tool.description.includes('graph-memory'))
check('scope enum matches the module SCOPES',
  JSON.stringify(visible.captured.tool.parameters.properties.scope.enum) === JSON.stringify(['all', 'turns', 'facts', 'memories']))
check('registers a prompt section', visible.captured.section !== null)
check('section name/order', visible.captured.section.name === 'tool:memhub-search' && visible.captured.section.order === 1380)
check('section text non-empty when tool visible',
  visible.captured.section.text({ scope: 'x' }).includes('memhub_search'))
const hidden = fakeCtx({ toolVisible: false })
apply(hidden, {})
check('section renders empty when tool hidden', hidden.captured.section.text({ scope: 'x' }) === '')

console.log('\nlive round-trip against the hub')
const live = fakeCtx()
apply(live, {})
try {
  const result = await live.captured.tool.execute({ query: '墨枢', scope: 'turns', limit: 3 }, { signal: new AbortController().signal })
  check('returns items', Array.isArray(result.items) && result.items.length > 0, `count=${result.count}`)
  check('count matches items length', result.count === result.items.length)
  check('every item has the full normalized shape', result.items.every(item =>
    typeof item.kind === 'string' && Number.isInteger(item.id) && typeof item.text === 'string' && item.text.length > 0))
  check('turns scope really returns turns', result.items.every(item => item.kind === 'turn'))
  const text = live.captured.tool.output.render({ query: '墨枢', scope: 'turns', limit: 3 }, result)[0].text
  check('render produces readable text', text.includes('记忆管家') && text.includes('墨枢'))
  console.log(`\n  --- sample ---\n${text.split('\n').slice(0, 4).map(line => `  ${line}`).join('\n')}\n`)

  const facts = await live.captured.tool.execute({ query: '拆书', scope: 'facts', limit: 2 }, { signal: new AbortController().signal })
  check('facts scope returns facts', facts.items.length > 0 && facts.items.every(item => item.kind === 'fact'))

  const restricted = await live.captured.tool.execute({ query: '拆书', agent: 'dsh', limit: 5 }, { signal: new AbortController().signal })
  check('agent filter is honoured', restricted.items.every(item => item.kind !== 'turn' || item.agent === 'dsh'))
} catch (error) {
  failed += 1
  console.log(`  FAIL live round-trip -> ${error.message}`)
}

console.log(`\n${passed} passed, ${failed} failed\n`)
process.exit(failed === 0 ? 0 : 1)
