#!/usr/bin/env node
/**
 * dsh-model-meter 单测（隔离环境，模拟 provider，不碰真实模型、不发真实请求）。
 * 验证：
 *  ① llm/stream 记账拿到 provider/model/各 token 桶/ms/finish
 *  ② 角色分类：qwen3-8b→local，opencode-go2→cloud，meterRole:'main'→main，其余→unclassified
 *  ③ 主模型切换不改变执行通道路由（模拟 Raccoon→GLM 切换）
 *  ④ 记账抛错不反噬推理（next() 抛错仍能记账并透传）
 *  ⑤ 落盘 jsonl 可回读
 */
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

const dir = mkdtempSync(join(tmpdir(), 'meter-test-'))
let pass = 0, fail = 0
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  PASS  ${name}`) }
  else { fail++; console.log(`  FAIL  ${name} ${extra}`) }
}

/** 最小 cordis ctx 打桩。 */
function makeCtx(cfg) {
  const handlers = {}
  const ctx = {
    env: { DSH_HOME: dir },
    logger: { info() {}, warn() {} },
    on(evt, fn) { (handlers[evt] ||= []).push(fn); return () => {} },
    effect(fn) { const d = fn(); return d },
    emit(evt, ...a) { return (handlers[evt] || []).reduce((p, fn) => fn(...a), undefined) },
    handlers,
  }
  apply(ctx, cfg)
  return ctx
}

/** 模拟一次 llm/stream：yield usage + finish。 */
async function call(ctx, options, usage, finishKind = 'stop', failure) {
  const inner = (async function* () {
    yield { type: 'usage', usage }
    yield { type: 'finish', reason: failure ? { kind: finishKind, failure } : { kind: finishKind } }
  })()
  const [h] = ctx.handlers['llm/stream']
  const gen = h(options, () => inner)
  const got = []
  for await (const c of gen) got.push(c)
  return got
}

const U = (i, o, cr = 0, cw = 0, r = 0) => ({ inputTokens: i, outputTokens: o, cacheReadTokens: cr, cacheWriteTokens: cw, reasoningTokens: r })

console.log('\n=== T1 记账字段（provider/model/token 桶/ms/finish）===')
{
  const ctx = makeCtx({ gpuEnabled: false })
  const got = await call(ctx, { provider: 'opencode-go2', model: 'deepseek-v4.1-flash' }, U(1000, 200, 50, 10, 30))
  const rec = ctx.modelMeter.recent(1)[0]
  ok('provider 记录正确', rec.provider === 'opencode-go2', rec.provider)
  ok('model 记录正确', rec.model === 'deepseek-v4.1-flash', rec.model)
  ok('input=1000', rec.input === 1000, String(rec.input))
  ok('output=200', rec.output === 200, String(rec.output))
  ok('cacheRead=50', rec.cacheRead === 50, String(rec.cacheRead))
  ok('cacheWrite=10', rec.cacheWrite === 10, String(rec.cacheWrite))
  ok('reasoning=30', rec.reasoning === 30, String(rec.reasoning))
  ok('finish=stop', rec.finish === 'stop', rec.finish)
  ok('ms>0', rec.ms >= 0, String(rec.ms))
  ok('chunk 原样透传（不吞流）', got.length === 2, String(got.length))
}

console.log('\n=== T2 角色分类（真实 provider，不猜）===')
{
  const ctx = makeCtx({ gpuEnabled: false })
  await call(ctx, { provider: 'qwen3-8b', model: 'qwen3-8b' }, U(10, 5))
  await call(ctx, { provider: 'opencode-go2', model: 'deepseek-v4.1-flash' }, U(10, 5))
  await call(ctx, { provider: 'raccoon', model: 'sn-x', meterRole: 'main' }, U(10, 5))
  await call(ctx, { provider: 'someother', model: 'm1' }, U(10, 5))
  const rs = ctx.modelMeter.recent(4).map((r) => r.role)
  ok('qwen3-8b → local', rs[3] === 'local', rs[3])
  ok('opencode-go2 → cloud', rs[2] === 'cloud', rs[2])
  ok('meterRole:main → main', rs[1] === 'main', rs[1])
  ok('未知 provider → unclassified（不猜）', rs[0] === 'unclassified', rs[0])
}

console.log('\n=== T3 主模型切换不改变执行通道（Raccoon → GLM）===')
{
  const ctx = makeCtx({ gpuEnabled: false })
  // 主模型 Raccoon 时，执行通道仍是 qwen3-8b / opencode-go2
  await call(ctx, { provider: 'raccoon', model: 'sn-raccoon', meterRole: 'main' }, U(1, 1))
  await call(ctx, { provider: 'qwen3-8b', model: 'qwen3-8b' }, U(1, 1))
  // 切主模型为 GLM
  await call(ctx, { provider: 'zcode', model: 'GLM-5.3-Flash', meterRole: 'main' }, U(1, 1))
  await call(ctx, { provider: 'opencode-go2', model: 'deepseek-v4.1-flash' }, U(1, 1))
  const rs = ctx.modelMeter.recent(4)
  ok('主模型 Raccoon 记 main', rs[3].role === 'main' && rs[3].provider === 'raccoon')
  ok('执行 qwen3-8b 仍 local', rs[2].role === 'local' && rs[2].provider === 'qwen3-8b')
  ok('主模型切 GLM 后记 main 且 provider 变了', rs[1].role === 'main' && rs[1].provider === 'zcode')
  ok('执行 opencode-go2 仍 cloud（不受主模型影响）', rs[0].role === 'cloud')
}

console.log('\n=== T4 记账绝不反噬推理 ===')
{
  const ctx = makeCtx({ gpuEnabled: false })
  const [h] = ctx.handlers['llm/stream']
  let threw = false
  try {
    const gen = h({ provider: 'qwen3-8b', model: 'qwen3-8b' }, () => { throw new Error('upstream boom') })
    for await (const _ of gen) { /* noop */ }
  } catch { threw = true }
  ok('上游异常原样透传（不吞异常）', threw)
  ok('异常请求仍记账', ctx.modelMeter.recent(1).length === 1)
}
{
  // 错误 finish 也要记 error
  const ctx = makeCtx({ gpuEnabled: false })
  await call(ctx, { provider: 'opencode-go2', model: 'm' }, U(10, 0), 'error', { code: 'rate_limit', message: '429' })
  const rec = ctx.modelMeter.recent(1)[0]
  ok('错误请求记 finish=error', rec.finish === 'error', rec.finish)
  ok('错误码被记录', rec.error.includes('rate_limit'), rec.error)
}

console.log('\n=== T5 落盘 jsonl 可回读 ===')
{
  const ctx = makeCtx({ gpuEnabled: false })
  await call(ctx, { provider: 'qwen3-8b', model: 'qwen3-8b' }, U(7, 3))
  ctx.modelMeter.flush()
  const files = readdirSync(join(dir, 'model-meter'))
  const usageFiles = files.filter((f) => f.startsWith('usage-'))
  ok('生成 usage jsonl', usageFiles.length === 1, files.join(','))
  if (usageFiles.length) {
    const line = readFileSync(join(dir, 'model-meter', usageFiles[0]), 'utf-8').trim().split(/\r?\n/)[0]
    const obj = JSON.parse(line)
    ok('落盘含 provider', obj.provider === 'qwen3-8b')
    ok('落盘含 input/output', obj.input === 7 && obj.output === 3)
  }
}

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`)
process.exit(fail === 0 ? 0 : 1)
