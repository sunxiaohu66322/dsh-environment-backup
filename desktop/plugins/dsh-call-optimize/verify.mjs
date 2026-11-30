/**
 * `@local/dsh-call-optimize` 自检。
 *
 * 重点验两类错误：① 当年把原插件弄死的那一类 —— waterfall 监听必须把 `next()` 的
 * 结果原样交下去，否则模型调用整条断掉；② AFP 算式与套餐额度的口径。
 *
 * 跑法：node verify.mjs      退出码 0 = 全过
 */
import assert from 'node:assert/strict'

const mod = await import('./lib/index.js')

const failures = []
let passed = 0

/** @param {string} label @param {() => void} fn */
function check(label, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ✓ ${label}`)
  } catch (error) {
    failures.push({ label, error })
    console.log(`  ✗ ${label}\n      ${error.message}`)
  }
}

async function checkAsync(label, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ✓ ${label}`)
  } catch (error) {
    failures.push({ label, error })
    console.log(`  ✗ ${label}\n      ${error.message}`)
  }
}

/** 造一个够用的假 ctx：记录段注册与监听。 */
function fakeCtx(orders = { DEPLOYMENT_PERSONA_PREFIX: 0, HARNESS_SOURCE: 10000 }) {
  const listeners = new Map()
  const sections = []
  const ctx = {
    logger: { info: () => {}, warn: () => {} },
    systemPrompt: {
      getSectionOrder: n => orders[n],
      section: s => {
        sections.push(s)
        return () => {}
      },
    },
    effect: fn => {
      fn()
      return () => {}
    },
    on: (n, h) => {
      listeners.set(n, h)
      return () => {}
    },
  }
  return { ctx, listeners, sections }
}

const SESSION = { agent: { session: { id: 'sess-1' } } }

/** 把某个 async iterable 收成数组。 */
async function collect(iterable) {
  const out = []
  for await (const chunk of iterable) out.push(chunk)
  return out
}

console.log('1) 模块契约')
check('导出名与 inject', () => {
  assert.equal(mod.name, 'call-optimize')
  assert.deepEqual(mod.inject, ['systemPrompt', 'llm'])
})
check('导出的格式化与算式函数齐备', () => {
  for (const fn of ['measure', 'renderRules', 'renderMeter', 'formatTokens', 'formatAfp', 'yuanPerAfp', 'coefficientsOf'])
    assert.equal(typeof mod[fn], 'function', `缺 ${fn}`)
})

console.log('2) AFP 算式（火山口径）')
const flash = mod.MODEL_COEFFICIENTS['deepseek-v4.1-flash']
check('flash 系数是限时 5 折后的 1.25', () => {
  assert.deepEqual(flash, { input: 1.25, output: 1.25 })
})
check('inputTokens 与 cacheReadTokens 分开按各自系数累加', () => {
  const m = mod.measure(
    { inputTokens: 1_000, cacheReadTokens: 9_000, outputTokens: 100 },
    flash,
    1,
  )
  assert.equal(m.input, 1_000)
  assert.equal(m.cache, 9_000)
  assert.equal(m.output, 100)
  // (1000*1.25 + 9000*1.25 + 100*1.25)/10000
  assert.equal(m.afp, 1.2625)
})
check('cacheWriteTokens 计入缓存那一档', () => {
  const m = mod.measure({ inputTokens: 0, cacheWriteTokens: 8_000, outputTokens: 0 }, flash, 1)
  assert.equal(m.cache, 8_000)
  assert.equal(m.afp, 1)
})
check('cacheReadDiscount=1 时缓存不打折（套餐规则）', () => {
  const hit = mod.measure({ inputTokens: 10_000, outputTokens: 0 }, flash, 1).afp
  const miss = mod.measure({ inputTokens: 0, cacheReadTokens: 10_000, outputTokens: 0 }, flash, 1).afp
  assert.equal(hit, miss)
})
check('把 cacheReadDiscount 调成 0.4 就按 4 折算（可切换验伪）', () => {
  const m = mod.measure({ cacheReadTokens: 10_000, outputTokens: 0 }, flash, 0.4)
  assert.equal(Number(m.afp.toFixed(4)), 0.5)
})
check('缺字段不炸、按 0 算', () => {
  assert.equal(mod.measure(undefined, flash, 1).afp, 0)
  assert.equal(mod.measure({}, flash, 1).afp, 0)
})
check('usage 缺失时 inputTokens 不含缓存部分（口径与 DSH TokenUsage 一致）', () => {
  // DSH: total = input + cacheRead + cacheWrite + output
  const usage = { inputTokens: 12, outputTokens: 5, cacheReadTokens: 30, cacheWriteTokens: 7, totalTokens: 54 }
  const m = mod.measure(usage, flash, 1)
  assert.equal(m.input + m.cache + m.output, usage.totalTokens)
})

console.log('3) 套餐额度与换算')
check('Medium = 200 元 / 100,000 AFP → 0.002 元每 AFP', () => {
  assert.equal(mod.yuanPerAfp({ plan: 'medium' }), 0.002)
})
check('各档额度与官方一致', () => {
  assert.deepEqual(mod.PLANS.small, { yuan: 40, month: 20_000, week: 7_000, fiveHour: 2_000, day: 10_000 })
  assert.deepEqual(mod.PLANS.medium, { yuan: 200, month: 100_000, week: 35_000, fiveHour: 10_000, day: 50_000 })
  assert.deepEqual(mod.PLANS.large, { yuan: 500, month: 250_000, week: 87_500, fiveHour: 25_000, day: 125_000 })
  assert.deepEqual(mod.PLANS.max, { yuan: 1_000, month: 500_000, week: 175_000, fiveHour: 50_000, day: 250_000 })
})
check('认不出档位时退回 medium 而不是崩', () => {
  assert.equal(mod.yuanPerAfp({ plan: 'nope' }), 0.002)
})
check('模型系数按请求里的模型 id 选', () => {
  const cfg = { model: 'deepseek-v4.1-flash' }
  assert.deepEqual(mod.coefficientsOf({ model: 'deepseek-v4-pro' }, cfg), { input: 5.5, output: 5.5 })
  assert.deepEqual(mod.coefficientsOf({ model: 'unknown-thing' }, cfg), { input: 1.25, output: 1.25 })
  assert.deepEqual(mod.coefficientsOf({}, cfg), { input: 1.25, output: 1.25 })
})

console.log('4) 两段提示词')
const { ctx, listeners, sections } = fakeCtx()
mod.apply(ctx, {})
const rules = sections.find(s => s.name === 'cost:call-economy')
const live = sections.find(s => s.name === 'cost:call-economy-live')

check('恒定段已注册', () => assert.ok(rules, '缺 cost:call-economy'))
check('实时段已注册', () => assert.ok(live, '缺 cost:call-economy-live'))
check('恒定段紧跟部署人格之后（行为规则要在最前面）', () => assert.equal(rules.order, 1))
check('实时段贴到队尾（不打掉前缀缓存）', () => assert.equal(live.order, 9_999))
check('两段都不做 {{...}} 插值', () => {
  assert.equal(rules.interpolate, false)
  assert.equal(live.interpolate, false)
})
check('恒定段正文含六条规则要点', () => {
  const body = mod.renderRules()
  for (const needle of ['一次装满', '一步多调', '不空转', '该问的一次问完', '豆包搜索', 'deepseek-v4-pro', '收尾干脆', '缓存命中不打折'])
    assert.ok(body.includes(needle), `正文里没有「${needle}」`)
})
check('恒定段不含任何每步都会变的内容', () => {
  const body = mod.renderRules()
  for (const needle of ['本轮', 'AFP ≈', '次调用'])
    assert.ok(!body.includes(needle), `恒定段里混进了易变内容「${needle}」`)
})
check('恒定段 text 每次都返回同一份字节', () => {
  assert.equal(rules.text(SESSION), rules.text({ agent: { session: { id: 'other' } } }))
})

console.log('5) waterfall 必须放行下游')
check('装了 llm/stream 与 agent/pre-step', () => {
  assert.ok(listeners.has('llm/stream'), '缺 llm/stream')
  assert.ok(listeners.has('agent/pre-step'), '缺 agent/pre-step')
})

/** 造一条下游流。 */
function downstream(chunks) {
  return (async function* () {
    for (const c of chunks) yield c
  })()
}

const streamHandler = listeners.get('llm/stream')
const preStep = listeners.get('agent/pre-step')

await checkAsync('chunk 原样透传、顺序与数量不变', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'hi' },
    { type: 'usage', usage: { inputTokens: 100, outputTokens: 10 } },
    { type: 'finish', reason: 'stop' },
  ]
  const out = await collect(streamHandler({ sessionId: 'sess-A', model: 'deepseek-v4.1-flash' }, () => downstream(chunks)))
  assert.deepEqual(out, chunks)
})

let nextCalls = 0
check('llm/stream 只调用 next() 一次', () => {
  const before = nextCalls
  streamHandler({ sessionId: 'sess-A', model: 'deepseek-v4.1-flash' }, () => {
    nextCalls += 1
    return downstream([])
  })
  assert.equal(nextCalls, before + 1)
})

check('没有 sessionId 时原样返回下游流（不包壳）', () => {
  const marker = downstream([])
  assert.equal(streamHandler({}, () => marker), marker)
})

await checkAsync('下游抛错会冒泡，不被吞掉', async () => {
  const boom = (async function* () {
    yield { type: 'text-delta', index: 0, text: 'x' }
    throw new Error('downstream exploded')
  })()
  await assert.rejects(() => collect(streamHandler({ sessionId: 'sess-ERR' }, () => boom)), /downstream exploded/)
})

let preNextCalls = 0
check('agent/pre-step 放行 next() 并返回其结果', () => {
  const returned = preStep({ agent: { session: { id: 'sess-A' } }, turn: 1, step: 1 }, () => {
    preNextCalls += 1
    return { kind: 'ok' }
  })
  assert.equal(preNextCalls, 1)
  assert.deepEqual(returned, { kind: 'ok' })
})

console.log('6) 记账与轮次边界')
// 这一段单独一套实例，免得和上一段的监听/会话混在一起。
const s6 = fakeCtx()
mod.apply(s6.ctx, { warnAfterAfp: 400 })
const live6 = s6.sections.find(s => s.name === 'cost:call-economy-live')
const stream6 = s6.listeners.get('llm/stream')
const pre6 = s6.listeners.get('agent/pre-step')
const SID = 'acct-1'
const meterOf = () => live6.text({ agent: { session: { id: SID } } })
const countOf = () => Number(/本轮：(\d+) 次模型调用/.exec(meterOf())?.[1] ?? -1)
const afpOf = s => Number(/本轮 AFP ≈ ([\d.]+)/.exec(s)?.[1] ?? -1)

/** 走一次完整的「调用 → usage 回报」。 */
async function callWith(usage) {
  return collect(stream6({ sessionId: SID, model: 'deepseek-v4.1-flash' }, () => downstream(
    usage === undefined ? [{ type: 'text-delta', index: 0, text: 'x' }] : [{ type: 'usage', usage }],
  )))
}
/** 走一次带多个 usage 回报的调用。 */
async function callWithMany(usages) {
  return collect(stream6({ sessionId: SID, model: 'deepseek-v4.1-flash' }, () => downstream(
    usages.map(usage => ({ type: 'usage', usage })),
  )))
}

await checkAsync('新一轮开始时本轮从 0 起算', async () => {
  pre6({ agent: { session: { id: SID } }, turn: 1, step: 1 }, () => ({}))
  assert.equal(countOf(), 0)
  assert.equal(afpOf(meterOf()), 0)
})

let afp1
await checkAsync('一次调用记一笔，AFP 与算式一致', async () => {
  await callWith({ inputTokens: 1_000, cacheReadTokens: 9_000, outputTokens: 100 })
  const body = meterOf()
  assert.equal(countOf(), 1)
  // (1000 + 9000 + 100) × 1.25 / 10000 = 1.2625
  afp1 = afpOf(body)
  assert.equal(afp1, 1.3)
  assert.ok(body.includes('缓存命中 9000'), body)
  assert.ok(body.includes('输出 100 tok'), body)
})

await checkAsync('同一次调用回报多次 usage 时按最后一次算（不重复计费）', async () => {
  await callWithMany([{ inputTokens: 1_000, outputTokens: 0 }, { inputTokens: 2_000, outputTokens: 0 }])
  assert.equal(countOf(), 2)
  // 1.2625 + 2000×1.25/10000 = 1.5125
  assert.equal(afpOf(meterOf()), 1.5)
})

await checkAsync('未回报 usage 的调用仍计次、AFP 不变', async () => {
  const before = afpOf(meterOf())
  await callWith(undefined)
  assert.equal(countOf(), 3)
  assert.equal(afpOf(meterOf()), before)
})

await checkAsync('实时段显示 5 小时额度占比与元换算', async () => {
  const body = meterOf()
  assert.ok(/5 小时额度（1\.0万）的 [\d.]+%/.test(body), body)
  assert.ok(/≈ 0\.00\d 元/.test(body), body)
})

await checkAsync('下一轮（step=1）清零本轮、保留本会话累计', async () => {
  const before = meterOf()
  const totalBefore = /本会话累计：(\d+) 次调用/.exec(before)?.[1]
  assert.equal(totalBefore, '3')
  pre6({ agent: { session: { id: SID } }, turn: 2, step: 1 }, () => ({}))
  const body = meterOf()
  assert.equal(countOf(), 0)
  assert.equal(afpOf(body), 0)
  assert.ok(body.includes(`本会话累计：${totalBefore} 次调用`), body)
})

await checkAsync('同一轮里 step>1 不清零', async () => {
  await callWith({ inputTokens: 8_000, outputTokens: 0 })
  assert.equal(countOf(), 1)
  pre6({ agent: { session: { id: SID } }, turn: 2, step: 2 }, () => ({}))
  assert.equal(countOf(), 1)
})

await checkAsync('会话之间互不串号', async () => {
  const other = live6.text({ agent: { session: { id: 'acct-2' } } })
  assert.equal(countOf(), 1)
  // acct-2 还没调用过：显示「尚未产生调用」，不冒充 0 次
  assert.ok(other.includes('本轮尚未产生调用'), other)
  await collect(stream6({ sessionId: 'acct-2', model: 'deepseek-v4.1-flash' }, () => downstream([
    { type: 'usage', usage: { inputTokens: 80_000, outputTokens: 0 } },
  ])))
  assert.equal(Number(/本轮：(\d+) 次/.exec(live6.text({ agent: { session: { id: 'acct-2' } } }))?.[1]), 1)
  assert.equal(countOf(), 1, '另一个会话的调用不该计到本会话本轮上')
})

await checkAsync('超过提醒线时追加收尾提醒', async () => {
  const s7 = fakeCtx()
  mod.apply(s7.ctx, { warnAfterAfp: 5 })
  const live7 = s7.sections.find(s => s.name === 'cost:call-economy-live')
  s7.listeners.get('agent/pre-step')({ agent: { session: { id: 'w1' } }, turn: 1, step: 1 }, () => ({}))
  await collect(s7.listeners.get('llm/stream')({ sessionId: 'w1', model: 'deepseek-v4.1-flash' }, () => downstream([
    { type: 'usage', usage: { inputTokens: 80_000, outputTokens: 0 } },
  ])))
  const body = live7.text({ agent: { session: { id: 'w1' } } })
  assert.ok(body.includes('⚠️'), body)
  assert.ok(body.includes('尽快收尾'), body)
})

check('未达提醒线时不出现告警', () => {
  assert.ok(!meterOf().includes('⚠️'), meterOf())
})

console.log('7) 宿主形态意外时不许把启动拖垮')
check('没有 systemPrompt 服务 → 不抛异常，监听照装', () => {
  const listeners = new Map()
  const bare = {
    logger: { info: () => {}, warn: () => {} },
    effect: fn => { fn(); return () => {} },
    on: (n, h) => { listeners.set(n, h); return () => {} },
  }
  mod.apply(bare, {})
  assert.equal(listeners.size, 2)
})
check('getSectionOrder 不认枚举名 → 用兜底顺序注册', () => {
  const { ctx: c3, sections: s3 } = fakeCtx({})
  mod.apply(c3, { liveSectionAtTail: false })
  assert.deepEqual(s3.map(s => s.order), [1, 2])
})
check('systemPrompt.section() 抛错 → 不冒泡，只记警告', () => {
  const listeners = new Map()
  const hostile = {
    logger: { info: () => {}, warn: () => {} },
    systemPrompt: {
      getSectionOrder: () => 0,
      section: () => { throw new Error('registry full') },
    },
    effect: fn => { fn(); return () => {} },
    on: (n, h) => { listeners.set(n, h); return () => {} },
  }
  mod.apply(hostile, {})
  assert.equal(listeners.size, 2, '计费监听应照旧装上')
})
check('enabled:false → 不注册段、不装监听', () => {
  const { ctx: c4, listeners: l4, sections: s4 } = fakeCtx()
  mod.apply(c4, { enabled: false })
  assert.equal(s4.length, 0)
  assert.equal(l4.size, 0)
})
check('showMeter:false → 实时段留空但不报错', () => {
  assert.equal(mod.renderMeter({ calls: 1, afp: 1, input: 1, cache: 0, output: 1, totalCalls: 1, totalAfp: 1, turn: 1 },
    { showMeter: false }), '')
})

console.log(`\n通过 ${passed} 项，失败 ${failures.length} 项`)
if (failures.length > 0) {
  for (const f of failures) console.error(`\n--- ${f.label} ---\n${f.error.stack ?? f.error.message}`)
  process.exit(1)
}
console.log('全部通过。')
