#!/usr/bin/env node
// 隔离测试：导入新 qwen_bridge 模块 → 走完整工具路径 → 验证 qwen-turns.jsonl 记账。
// 不重启 DSH、不碰生产配置；只读任务 + 一个 append 副作用（这正是要验证的记账）。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const WS = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace'
const LEDGER = 'J:\\SimonApp\\AI-Workspace\\active\\20261002_cognitive-router\\logs\\qwen-turns.jsonl'

const mod = await import('file:///I:/DSHHome/plugins/dsh-qwen-bridge/lib/index.js')
const getCfg = () => ({
  enabled: true,
  baseURL: 'http://127.0.0.1:8082/v1',
  model: 'qwen3-8b',
  providerLabel: 'qwen3-8b',
  softLimitTokens: 16000,
  hardLimitTokens: 30000,
  maxLlmRounds: 4,
  maxToolCalls: 6,
  requestTimeoutMs: 120000,
  toolTimeoutMs: 20000,
  allowRoots: [WS],
  allowWrite: false,
  ledgerPath: LEDGER,
  logger: { info: () => {}, warn: (m) => console.log('[warn]', m) }
})

// 记账前的条数
const before = existsSync(LEDGER) ? readFileSync(LEDGER, 'utf-8').split(/\r?\n/).filter(Boolean).length : 0
console.log(`before: ledger lines = ${before}`)

const tool = mod.qwenBridgeTool(getCfg)
const task = '统计目录 G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\plugins 下有多少个 .mjs 文件（用 read/glob 只读工具，禁止写与执行）。只报告数字。'
const res = await tool.execute({ task, allow_roots: [WS], max_tool_calls: 4 })

console.log('tool ok =', res.ok)
console.log('message =', (res.message || '').slice(0, 160))
console.log('data.tokenIn =', res.data?.tokenIn, ' data.tokenOut =', res.data?.tokenOut)

const after = existsSync(LEDGER) ? readFileSync(LEDGER, 'utf-8').split(/\r?\n/).filter(Boolean).length : 0
console.log(`after: ledger lines = ${after}  (delta = ${after - before})`)
if (after > before) {
  const lines = readFileSync(LEDGER, 'utf-8').split(/\r?\n/).filter(Boolean)
  const last = JSON.parse(lines[lines.length - 1])
  console.log('last record =', JSON.stringify({ provider: last.provider, model: last.model, role: last.role, ok: last.ok, inputTokens: last.inputTokens, outputTokens: last.outputTokens, taskHash: last.taskHash, iso: last.iso }))
  console.log('RECORDING TEST: PASS')
} else {
  console.log('RECORDING TEST: FAIL (no new line)')
}
