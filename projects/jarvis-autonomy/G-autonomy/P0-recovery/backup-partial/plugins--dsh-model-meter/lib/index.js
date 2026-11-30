/**
 * dsh-model-meter —— 模型用量 / 成本 / 显卡占用统计。
 *
 * ## 为什么它必须存在（缺口，非重复建设）
 *
 * 现成的 `channel-pack/token-ledger` 只覆盖 channel-pack 自家的 13 个免费适配器
 * （raccoon / trae / qodercn / workbuddy …）。而 `opencode-go2`（云端执行）与
 * `qwen3-8b`（本地执行）是 `llm-pi-ai` 常规注册的 provider，根本不经过那套包装层
 * —— 账本里这两个通道**零记录**。本模块补的正是这两个洞，不是重建账本。
 *
 * ## 记账点：llm/stream（单点覆盖全部 provider）
 *
 * `LlmRuntime.stream()` 是所有模型调用必经入口（`packages/llm/llm/src/index.ts:1135`），
 * 常规 provider 也走它。挂一个 listener 即覆盖 opencode-go2 / qwen3-8b / 主思考模型。
 * usage 载体 = `{ type:'usage', usage: TokenUsage }` chunk。
 *
 * ## ⚠️ 全程 try/catch：记账在推理关键路径上，绝不抛错
 *
 * 与 token-ledger / save-token 同款约束 —— 记账失败绝不能反噬成推理失败。
 *
 * ## 角色分类（按真实 provider/model，不按名字猜）
 *
 * - `local`  本地执行：provider 在 localExecProviders（默认 qwen3-8b）
 * - `cloud`  云端执行：provider 在 cloudExecProviders（默认 opencode-go2）
 * - `main`   主思考：GUI 当前选中的主模型 —— 由调用方在 options 上带 `meterRole:'main'`
 *            标记；**没有标记一律 `unclassified`，绝不猜**。
 * - 其余真实 provider 原样记录，归入 `unclassified`（报表按真实 provider/model 展示）。
 */

import { existsSync, mkdirSync, appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'

const PLUGIN = 'dsh-model-meter'

/** 一条请求记录（落盘 jsonl 的一行）。 */
function emptyRecord() {
  return {
    ts: 0,
    date: '',
    role: 'unclassified', // main | local | cloud | unclassified
    provider: '',
    model: '',
    aux: false,
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    reasoning: 0,
    ms: 0,
    finish: '', // stop | error | aborted …
    error: '',
  }
}

/** 数值钳制：非有限值/负数 → 0。 */
function num(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
}

/** UTC+8 日键（与 token-ledger 同口径，算术换算不用本机时区）。 */
function utc8DayKey(ts) {
  const d = new Date(ts + 8 * 60 * 60 * 1000)
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${d.getUTCFullYear()}-${m}-${day}`
}

export function apply(ctx, config = {}) {
  const cfg = {
    enabled: config.enabled !== false,
    dataDir: typeof config.dataDir === 'string' && config.dataDir ? config.dataDir : '',
    flushMs: Number(config.flushMs) || 3000,
    memoryLimit: Number(config.memoryLimit) || 500,
    gpuEnabled: config.gpuEnabled !== false,
    gpuSampleMs: Number(config.gpuSampleMs) || 60000,
    localExec: new Set(Array.isArray(config.localExecProviders) ? config.localExecProviders : ['qwen3-8b']),
    cloudExec: new Set(Array.isArray(config.cloudExecProviders) ? config.cloudExecProviders : ['opencode-go2']),
    pricePerKwh: Number.isFinite(Number(config.pricePerKwh)) && config.pricePerKwh !== null ? Number(config.pricePerKwh) : null,
    currency: typeof config.currency === 'string' ? config.currency : 'CNY',
  }

  if (!cfg.enabled) {
    ctx.logger?.info?.(`[${PLUGIN}] 已禁用`)
    return
  }

  // ── 落盘目录 ──
  let dir = cfg.dataDir
  if (!dir) {
    try {
      const home = ctx.env?.DSH_HOME || process.env.DSH_HOME || ''
      dir = home ? join(home, 'model-meter') : ''
    } catch { dir = '' }
  }
  let sink = null
  if (dir) {
    try {
      mkdirSync(dir, { recursive: true })
      sink = dir
    } catch (e) {
      ctx.logger?.warn?.(`[${PLUGIN}] 无法创建数据目录 ${dir}：${String(e)}，用量仅存内存`)
    }
  } else {
    ctx.logger?.warn?.(`[${PLUGIN}] 未定位到 DSH home，用量仅存内存`)
  }

  /** 内存明细（最新在前）。 */
  const records = []
  /** 待落盘缓冲。 */
  let buf = []
  let timer = undefined

  function flush() {
    timer = undefined
    if (!sink || buf.length === 0) return
    const lines = buf
    buf = []
    try {
      const day = utc8DayKey(Date.now())
      appendFileSync(join(sink, `usage-${day}.jsonl`), lines.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8')
    } catch (e) {
      ctx.logger?.warn?.(`[${PLUGIN}] 落盘失败（本次统计不入盘）：${String(e)}`)
    }
  }

  function scheduleFlush() {
    if (timer !== undefined) return
    timer = setTimeout(flush, cfg.flushMs)
    timer.unref?.()
  }

  function push(rec) {
    try {
      records.unshift(rec)
      if (records.length > cfg.memoryLimit) records.length = cfg.memoryLimit
      buf.push(rec)
      scheduleFlush()
    } catch { /* 绝不反噬 */ }
  }

  /** 角色分类：只认真实 provider + 显式标记，不猜。 */
  function roleOf(options) {
    try {
      const p = String(options?.provider || '')
      if (cfg.localExec.has(p)) return 'local'
      if (cfg.cloudExec.has(p)) return 'cloud'
      // 主思考：调用方显式标记才认（子代理/执行通道不会带它）
      if (options?.meterRole === 'main') return 'main'
      return 'unclassified'
    } catch {
      return 'unclassified'
    }
  }

  ctx.on('llm/stream', (options, next) => {
    let rec
    try {
      rec = emptyRecord()
      rec.ts = Date.now()
      rec.date = utc8DayKey(rec.ts)
      rec.role = roleOf(options)
      rec.provider = String(options?.provider || '')
      rec.model = String(options?.model || '')
      rec.aux = Boolean(options?.purpose)
    } catch {
      rec = emptyRecord()
      rec.ts = Date.now()
    }

    function observe(chunk) {
      try {
        if (chunk && chunk.type === 'usage' && chunk.usage) {
          rec.input += num(chunk.usage.inputTokens)
          rec.cacheRead += num(chunk.usage.cacheReadTokens)
          rec.cacheWrite += num(chunk.usage.cacheWriteTokens)
          rec.output += num(chunk.usage.outputTokens)
          rec.reasoning += num(chunk.usage.reasoningTokens)
        } else if (chunk && chunk.type === 'finish' && chunk.reason) {
          rec.finish = String(chunk.reason.kind || '')
          const f = chunk.reason.failure
          if (f) rec.error = String(f.code || f.message || '').slice(0, 200)
        }
      } catch { /* 绝不反噬 */ }
    }

    function close() {
      try {
        rec.ms = Date.now() - rec.ts
        push(rec)
      } catch { /* 绝不反噬 */ }
    }

    let inner
    try {
      inner = next()
    } catch (e) {
      close()
      throw e
    }

    async function* tracked() {
      try {
        for await (const chunk of inner) {
          observe(chunk)
          yield chunk
        }
      } finally {
        close()
      }
    }
    return tracked()
  })

  ctx.logger?.info?.(`[${PLUGIN}] 记账已挂载（llm/stream）· 数据目录=${sink || '仅内存'}`)

  // ─────────────────── GPU 低频采样（只读，不启动任何 GPU 任务）───────────────────
  //
  // 只读 nvidia-smi 查询，绝不在采样里跑模型/推理。
  // 采样结果落盘到 gpu-<day>.jsonl，供报表算显存占用与电费估算。
  if (!cfg.gpuEnabled) {
    ctx.logger?.info?.(`[${PLUGIN}] 显卡采样已关闭`)
  } else {
    let gpuTimer = undefined
    const GPU_FIELDS = 'name,memory.total,memory.used,utilization.gpu,power.draw'

    function sampleGpu() {
      try {
        execFile('nvidia-smi',
          ['--query-gpu=' + GPU_FIELDS, '--format=csv,noheader,nounits'],
          { windowsHide: true, timeout: 8000 },
          (err, stdout) => {
            try {
              if (err || !stdout) return
              const line = String(stdout).trim().split(/\r?\n/)[0]
              if (!line) return
              const p = line.split(',').map((s) => s.trim())
              const row = {
                ts: Date.now(),
                date: utc8DayKey(Date.now()),
                name: p[0] || '',
                memTotalMb: Number(p[1]) || 0,
                memUsedMb: Number(p[2]) || 0,
                utilPct: Number(p[3]) || 0,
                powerW: Number(p[4]) || 0,
              }
              if (!sink) return
              appendFileSync(join(sink, `gpu-${row.date}.jsonl`), JSON.stringify(row) + '\n', 'utf-8')
            } catch { /* 采样失败不影响任何业务 */ }
          })
      } catch { /* 同上 */ }
    }

    try {
      sampleGpu() // 启动即采一次，避免报表长时间空白
      gpuTimer = setInterval(sampleGpu, cfg.gpuSampleMs)
      gpuTimer.unref?.()
      ctx.logger?.info?.(`[${PLUGIN}] 显卡采样已启动（每 ${cfg.gpuSampleMs}ms，只读）`)
      ctx.effect(() => () => {
        try { if (gpuTimer !== undefined) clearInterval(gpuTimer) } catch {}
        try { flush() } catch {}
      })
    } catch (e) {
      ctx.logger?.warn?.(`[${PLUGIN}] 显卡采样启动失败：${String(e)}`)
    }
  }

  // ─────────────────── 提供读取接口（供统计脚本 / 后续 UI）───────────────────
  ctx.modelMeter = {
    /** 内存明细（最新在前）。 */
    recent(limit = 100) {
      return records.slice(0, Math.max(0, Math.min(limit, cfg.memoryLimit)))
    },
    config() {
      return {
        dataDir: sink,
        gpuEnabled: cfg.gpuEnabled,
        gpuSampleMs: cfg.gpuSampleMs,
        pricePerKwh: cfg.pricePerKwh,
        currency: cfg.currency,
        localExec: [...cfg.localExec],
        cloudExec: [...cfg.cloudExec],
      }
    },
    flush,
  }
}
