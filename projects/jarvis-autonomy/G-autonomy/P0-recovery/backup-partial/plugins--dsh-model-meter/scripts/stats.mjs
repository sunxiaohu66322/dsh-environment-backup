#!/usr/bin/env node
/**
 * dsh-model-meter 统计器 —— 只读，不改任何业务数据。
 *
 * 数据源（两份，口径分开标注，绝不混算）：
 *   ① 新账本  $DSH_HOME/model-meter/usage-YYYY-MM-DD.jsonl   —— 覆盖全部 provider（含 opencode-go2 / qwen3-8b）
 *   ② 旧账本  $DSH_HOME/channel-pack/token-ledger.json       —— 仅 channel-pack 免费渠道（主思考主力）
 *   ③ 显卡    $DSH_HOME/model-meter/gpu-YYYY-MM-DD.jsonl
 *
 * 用法：
 *   node stats.mjs                 # 今日
 *   node stats.mjs --days 7        # 最近 7 天
 *   node stats.mjs --days 30
 *   node stats.mjs --from 2026-10-25 --to 2026-11-03
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const HOME = process.env.DSH_HOME || 'I:\\DSHHome'
const METER_DIR = join(HOME, 'model-meter')
const LEDGER = join(HOME, 'channel-pack', 'token-ledger.json')

// ── 参数 ──
const argv = process.argv.slice(2)
function arg(name, def) {
  const i = argv.indexOf('--' + name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def
}
const daysArg = arg('days', null)
const fromArg = arg('from', null)
const toArg = arg('to', null)

function utc8DayKey(ts) {
  const d = new Date(ts + 8 * 60 * 60 * 1000)
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${d.getUTCFullYear()}-${m}-${day}`
}
const today = utc8DayKey(Date.now())
function shiftDay(n) { return utc8DayKey(Date.now() - n * 86400000) }
let from = fromArg
let to = toArg || today
if (!from) from = daysArg ? shiftDay(Number(daysArg) - 1) : today
const rangeLabel = (from === to) ? today : `${from} ~ ${to}`
const inRange = (d) => d >= from && d <= to

function f(n) { return Number(n || 0).toLocaleString('en-US') }
function pct(a, b) { return b > 0 ? ((a / b) * 100).toFixed(1) + '%' : '—' }

// ── ① 读新账本 ──
const rows = []
if (existsSync(METER_DIR)) {
  for (const file of readdirSync(METER_DIR)) {
    const m = /^usage-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(file)
    if (!m || !inRange(m[1])) continue
    const txt = readFileSync(join(METER_DIR, file), 'utf-8')
    for (const line of txt.split(/\r?\n/)) {
      if (!line.trim()) continue
      try { rows.push(JSON.parse(line)) } catch { /* 坏行跳过 */ }
    }
  }
}

// ── 按 provider/model 聚合 ──
const byModel = new Map()
const byRole = { main: blank(), local: blank(), cloud: blank(), unclassified: blank() }
function blank() {
  return { req: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, ms: 0, err: 0 }
}
function acc(t, r) {
  t.req += 1
  t.input += r.input || 0
  t.cacheRead += r.cacheRead || 0
  t.cacheWrite += r.cacheWrite || 0
  t.output += r.output || 0
  t.reasoning += r.reasoning || 0
  t.ms += r.ms || 0
  if (r.finish === 'error' || r.finish === 'aborted' || r.error) t.err += 1
}
for (const r of rows) {
  const key = `${r.provider || '?'} / ${r.model || '?'}`
  if (!byModel.has(key)) byModel.set(key, { ...blank(), role: r.role || 'unclassified' })
  acc(byModel.get(key), r)
  const role = byRole[r.role] ? r.role : 'unclassified'
  acc(byRole[role], r)
}

// ── ② 读旧账本（channel-pack，主思考主力）──
let legacy = { days: 0, req: 0, input: 0, output: 0, reasoning: 0, errors: 0, models: new Map() }
if (existsSync(LEDGER)) {
  try {
    const j = JSON.parse(readFileSync(LEDGER, 'utf-8'))
    for (const [day, buckets] of Object.entries(j.days || {})) {
      if (!inRange(day)) continue
      legacy.days += 1
      for (const [key, b] of Object.entries(buckets)) {
        legacy.req += b.requests || 0
        legacy.input += b.inputTokens || 0
        legacy.output += b.outputTokens || 0
        legacy.reasoning += b.reasoningTokens || 0
        legacy.errors += b.errors || 0
        const parts = String(key).split('|')
        const mk = `${parts[1] || '?'} / ${parts[3] || '?'}`
        const cur = legacy.models.get(mk) || { req: 0, input: 0, output: 0 }
        cur.req += b.requests || 0
        cur.input += b.inputTokens || 0
        cur.output += b.outputTokens || 0
        legacy.models.set(mk, cur)
      }
    }
  } catch { /* 坏档按空处理 */ }
}

// ── ③ 显卡 ──
const gpu = { samples: 0, memUsedAvg: 0, memUsedPeak: 0, utilAvg: 0, powerAvg: 0, name: '', totalMb: 0, hours: 0 }
if (existsSync(METER_DIR)) {
  const g = []
  for (const file of readdirSync(METER_DIR)) {
    const m = /^gpu-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(file)
    if (!m || !inRange(m[1])) continue
    for (const line of readFileSync(join(METER_DIR, file), 'utf-8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try { g.push(JSON.parse(line)) } catch {}
    }
  }
  if (g.length) {
    gpu.samples = g.length
    gpu.name = g[0].name
    gpu.totalMb = g[0].memTotalMb
    gpu.memUsedPeak = Math.max(...g.map((x) => x.memUsedMb))
    gpu.memUsedAvg = Math.round(g.reduce((s, x) => s + x.memUsedMb, 0) / g.length)
    gpu.utilAvg = Math.round(g.reduce((s, x) => s + x.utilPct, 0) / g.length)
    gpu.powerAvg = Math.round((g.reduce((s, x) => s + x.powerW, 0) / g.length) * 100) / 100
    gpu.hours = Math.round((g.length * 60) / 60) / 60 // 采样间隔 60s → 每次样本≈1/60 小时
  }
}

// ── 成本（三档分离；未知一律显示「未知」，绝不虚构）──
const PRICE_NOTE = 'OpenCode Go 为订阅/额度套餐，无按量账单 ⇒ 实际云端费用标「未知（订阅制）」；节省额按等效云端参考价估算，参考价未配置时标「未知」。'
const cloudActual = '未知（订阅制，无按量账单）'
const localElectricity = (cfgPrice) =>
  cfgPrice === null || cfgPrice === undefined || !gpu.samples
    ? '未知（需电价与功耗实测）'
    : `≈ ${(((gpu.powerAvg * gpu.hours) / 1000) * cfgPrice).toFixed(3)} ${'元'}`
const cfgPrice = null // 电价未配置 → 未知

// ── 输出 ──
const L = []
L.push(`# DSH 模型用量报表（${rangeLabel}）`)
L.push('')
L.push('> 数据源：① 新账本 model-meter（覆盖全部 provider）② 旧账本 channel-pack token-ledger（仅免费渠道）③ nvidia-smi 采样')
L.push('')
L.push('## 1. 各模型 Token 汇总（新账本 · 全 provider）')
L.push('')
L.push('| 角色 | provider / model | 请求数 | 输入 | 缓存读 | 输出 | 思考 | 平均耗时ms | 错误 |')
L.push('|---|---|---:|---:|---:|---:|---:|---:|---:|')
if (byModel.size === 0) {
  L.push('| — | **暂无数据**（新账本为空，需插件加载后开始记录） | 0 | 0 | 0 | 0 | 0 | 0 | 0 |')
} else {
  for (const [k, v] of [...byModel.entries()].sort((a, b) => (b[1].input + b[1].output) - (a[1].input + a[1].output))) {
    L.push(`| ${v.role} | ${k} | ${f(v.req)} | ${f(v.input)} | ${f(v.cacheRead)} | ${f(v.output)} | ${f(v.reasoning)} | ${v.req ? Math.round(v.ms / v.req) : 0} | ${f(v.err)} |`)
  }
}
L.push('')
L.push('## 2. 角色占比（新账本）')
L.push('')
const totTok = Object.values(byRole).reduce((s, t) => s + t.input + t.output, 0)
L.push('| 角色 | 请求数 | 占比 | Token 合计 | 占比 |')
L.push('|---|---:|---:|---:|---:|')
for (const [role, t] of Object.entries(byRole)) {
  const tk = t.input + t.output
  L.push(`| ${role} | ${f(t.req)} | ${pct(t.req, rows.length)} | ${f(tk)} | ${pct(tk, totTok)} |`)
}
L.push('')
L.push('## 3. 本地 Qwen vs 云端 OpenCode Go')
L.push('')
L.push('| 通道 | 请求数 | 输入 | 输出 | 平均耗时ms | 错误 |')
L.push('|---|---:|---:|---:|---:|---:|')
for (const role of ['local', 'cloud']) {
  const t = byRole[role]
  L.push(`| ${role === 'local' ? '本地 Qwen3-8B' : '云端 OpenCode Go'} | ${f(t.req)} | ${f(t.input)} | ${f(t.output)} | ${t.req ? Math.round(t.ms / t.req) : 0} | ${f(t.err)} |`)
}
L.push('')
L.push('## 4. 旧账本（channel-pack 免费渠道 · 主思考主力）')
L.push('')
L.push(`- 覆盖天数：${legacy.days}｜请求 ${f(legacy.req)}｜输入 ${f(legacy.input)}｜输出 ${f(legacy.output)}｜思考 ${f(legacy.reasoning)}｜错误 ${f(legacy.errors)}`)
const topLegacy = [...legacy.models.entries()].sort((a, b) => b[1].input - a[1].input).slice(0, 8)
if (topLegacy.length) {
  L.push('')
  L.push('| provider / model | 请求数 | 输入 | 输出 |')
  L.push('|---|---:|---:|---:|')
  for (const [k, v] of topLegacy) L.push(`| ${k} | ${f(v.req)} | ${f(v.input)} | ${f(v.output)} |`)
}
L.push('')
L.push('## 5. 显卡占用')
L.push('')
if (!gpu.samples) {
  L.push('- **暂无采样数据**（显卡采样需插件加载后按 60s 累积）')
} else {
  L.push(`- 显卡：${gpu.name}｜显存总量 ${gpu.totalMb} MB`)
  L.push(`- 样本数：${gpu.samples}｜平均显存 ${gpu.memUsedAvg} MB｜峰值 ${gpu.memUsedPeak} MB`)
  L.push(`- 平均利用率 ${gpu.utilAvg}%｜平均功耗 ${gpu.powerAvg} W｜采样覆盖 ≈ ${gpu.hours} 小时`)
}
L.push('')
L.push('## 6. 成本与节省')
L.push('')
L.push(`- 实际云端费用：**${cloudActual}**`)
L.push(`- 本地运行电费估算：${localElectricity(cfgPrice)}`)
L.push(`- 本地模型节省金额估算：**未知**（等效云端参考价未配置）`)
L.push(`- 净节省估算：**未知**`)
L.push('')
L.push(`> ${PRICE_NOTE}`)
L.push('')
L.push('## 7. 数据完整性与无法核实项')
L.push('')
L.push(`- 新账本记录条数：${f(rows.length)}${rows.length === 0 ? '（**为空 —— 插件尚未加载或尚无调用**）' : ''}`)
L.push(`- 旧账本覆盖天数：${legacy.days}`)
L.push(`- 未分类(unclassified)请求：${f(byRole.unclassified.req)} —— 无可靠角色标记，按真实 provider/model 原样展示，不做猜测`)
L.push('- pi-ai provider 的 reasoningTokens 恒为 0（上游 mapUsage 不产出），非本插件缺陷')

const out = L.join('\n')
const outFile = arg('out', null)
if (outFile) {
  const { writeFileSync, mkdirSync } = await import('node:fs')
  mkdirSync(outFile.replace(/[\\/][^\\/]+$/, ''), { recursive: true })
  writeFileSync(outFile, out, 'utf-8')
  console.log(`written: ${outFile}`)
} else {
  console.log(out)
}
