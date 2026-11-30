/**
 * `cognition-meter`: real-time per-turn cognition accounting for the agent loop.
 *
 * Step 1 of the DSH Agent Execution Optimizer. It subscribes to `session/event`
 * (an emit — an observer that cannot influence the loop) and appends one JSON
 * line per finished turn. These numbers are the judgement basis for every later
 * optimization: without them, tool-result compression and step-level model
 * downgrade are guesses.
 *
 * The dominant cost is NOT fresh input; it is context re-sent on every later
 * request of the same turn. A tool result produced at step k is carried by each
 * of the remaining requests, so the metric that matters is
 * `resendTokens = tokens * (llmCalls - step)`. Measured across 60 historical
 * sessions, cache reads ran 28.3x fresh input, which is why this is recorded
 * per tool rather than in aggregate.
 *
 * Payloads verified against the source checkout, not guessed:
 *   packages/core/session/src/index.ts:77   'session/event'(session, event): void
 *   packages/core/session/src/types.ts:493  SessionEvent = { type, seq, time, data }
 *   packages/core/session/src/types.ts:341  'assistant/message' { turn, step, message, usage? }
 *   packages/core/session/src/types.ts:361  'tool/call'  { turn, step, callId, name, arguments }
 *   packages/core/session/src/types.ts:375  'tool/result'{ turn, step, message, error? }
 *   packages/llm/llm/src/types.ts:175       TokenUsage counts are DISJOINT
 *   packages/llm/llm/src/message.ts:143     message.content: readonly ContentBlock[]
 *
 * The bundle is dependency-free (node builtins only), like the other @local
 * bundles: an out-of-tree package cannot resolve the @deepseek-ai scope.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const name = 'cognition-meter'

/** Rough token estimate, matching tools/session_metrics.mjs so both agree. */
const BYTES_PER_TOKEN = 3

/**
 * A "cold call" pays full price for a large prompt because the provider prefix
 * cache missed. Measured over 61 sessions: 35 such calls held 68% of all fresh
 * input, and 8 of them directly followed a model switch. Switching the model
 * invalidates the cache *even inside one provider* -- observed
 * `xcompute/gpt-6.1-sol` -> `xcompute/gpt-6-luna` billed 365,848 fresh tokens
 * with only 1,152 cached. That is why a per-step model downgrade is not
 * obviously a saving, and why this is recorded per turn.
 */
const COLD_MIN_INPUT = 50000
const COLD_CACHE_RATIO = 0.2

/** Default log location, overridable by bundle config. */
function defaultLogPath() {
  const home = process.env.DSH_HOME || process.env.DSH_PROFILE_DIR || '.'
  return join(home, 'state', 'cognition-meter', 'turns.jsonl')
}

/**
 * Model-facing byte size of a message's content.
 *
 * Deliberately the same formula as `tools/session_metrics.mjs` (the JSON
 * serialization of the content blocks) so a replayed session produces numbers
 * identical to the offline baseline — that equality is what makes the offline
 * analyzer a cross-check on this plugin rather than a second opinion.
 */
function contentBytes(message) {
  const content = message?.content
  if (content === undefined || content === null) return 0
  return Buffer.byteLength(JSON.stringify(content), 'utf8')
}

/** `TurnEndReason` is a tagged object; tolerate a bare string too. */
function reasonOf(reason) {
  if (typeof reason === 'string') return reason
  return reason?.kind ?? null
}

export function apply(ctx, config) {
  const logPath = config?.logPath ?? defaultLogPath()
  if (config?.enabled === false) return

  try {
    mkdirSync(dirname(logPath), { recursive: true })
  } catch (error) {
    // Metering is best-effort: a failure here must never disturb the loop.
    ctx.logger?.warn?.(`cognition-meter: cannot create ${dirname(logPath)}: ${error}`)
    return
  }

  /** Open turns, keyed `sessionId:turn`. */
  const open = new Map()
  /** callId -> tool name, for attributing a result to its call. */
  const callNames = new Map()
  /** sessionId -> current `provider/model` from `model/selection`. */
  const sessionModel = new Map()
  /** sessionId -> model of the previous call, kept across turns on purpose. */
  const lastCallModel = new Map()

  function bucketOf(session, turn) {
    const sessionId = String(session?.id ?? 'unknown')
    const key = `${sessionId}:${turn}`
    let bucket = open.get(key)
    if (!bucket) {
      bucket = {
        session: sessionId,
        turn,
        llmCalls: 0,
        toolCalls: 0,
        toolErrors: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        toolResultBytes: 0,
        resendTokens: 0,
        /** Distinct models used inside this one turn. */
        models: new Set(),
        /** Model changes between consecutive calls of this turn. */
        modelSwitches: 0,
        /** Calls paying full price on a large prompt (cache miss). */
        coldCalls: 0,
        coldTokens: 0,
        tools: {},
        samples: [],
        startedAt: Date.now(),
        reason: null,
      }
      open.set(key, bucket)
    }
    return bucket
  }

  function emit(bucket, finalReason) {
    bucket.reason = finalReason ?? bucket.reason
    const endedAt = Date.now()
    bucket.endedAt = endedAt
    bucket.durationMs = endedAt - bucket.startedAt

    // Attribute each result's re-send cost to its tool. `llmCalls` is the
    // number of requests in the turn, so a result from step k rides along on
    // (llmCalls - k) later requests.
    for (const sample of bucket.samples) {
      const tokens = Math.round(sample.bytes / BYTES_PER_TOKEN)
      const resend = tokens * Math.max(0, bucket.llmCalls - sample.step)
      bucket.resendTokens += resend
      const entry = bucket.tools[sample.name] ?? (bucket.tools[sample.name] = { calls: 0, bytes: 0, resendTokens: 0 })
      entry.bytes += sample.bytes
      entry.resendTokens += resend
    }
    delete bucket.samples
    const record = { ...bucket, models: [...bucket.models] }

    try {
      appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8')
    } catch (error) {
      ctx.logger?.warn?.(`cognition-meter: append failed: ${error}`)
    }
  }

  ctx.on('session/event', (session, event) => {
    try {
      const data = event?.data
      if (!data) return
      // `model/selection` carries no turn; track the routed model per session.
      if (event.type === 'model/selection') {
        sessionModel.set(String(session?.id ?? 'unknown'), `${data.provider}/${data.model}`)
        return
      }
      if (typeof data.turn !== 'number') return
      const bucket = bucketOf(session, data.turn)
      const turnKey = `${String(session?.id ?? 'unknown')}:${data.turn}`

      switch (event.type) {
        case 'assistant/message': {
          bucket.llmCalls += 1
          const routed = sessionModel.get(bucket.session)
          if (routed !== undefined) {
            const previous = lastCallModel.get(bucket.session)
            // Compared across the whole session, not just this turn: the
            // measured misses happen when turn N ends on one model and turn
            // N+1 opens on another, so a within-turn-only test sees nothing.
            if (previous !== undefined && previous !== routed) bucket.modelSwitches += 1
            lastCallModel.set(bucket.session, routed)
            bucket.models.add(routed)
          }
          const usage = data.usage
          if (usage) {
            const fresh = usage.inputTokens ?? 0
            bucket.inputTokens += fresh
            bucket.outputTokens += usage.outputTokens ?? 0
            bucket.cacheReadTokens += usage.cacheReadTokens ?? 0
            if (fresh >= COLD_MIN_INPUT && (usage.cacheReadTokens ?? 0) < fresh * COLD_CACHE_RATIO) {
              bucket.coldCalls += 1
              bucket.coldTokens += fresh
            }
          }
          break
        }
        case 'tool/call': {
          bucket.toolCalls += 1
          const toolName = data.name ?? '?'
          if (data.callId) callNames.set(data.callId, toolName)
          const entry = bucket.tools[toolName] ?? (bucket.tools[toolName] = { calls: 0, bytes: 0, resendTokens: 0 })
          entry.calls += 1
          break
        }
        case 'tool/result': {
          const bytes = contentBytes(data.message)
          const callId = data.message?.toolCallId
          const toolName = (callId && callNames.get(callId)) || '?'
          if (data.message?.isError) bucket.toolErrors += 1
          bucket.toolResultBytes += bytes
          bucket.samples.push({ step: data.step ?? 0, bytes, name: toolName })
          break
        }
        case 'turn/end': {
          emit(bucket, reasonOf(data.reason))
          open.delete(turnKey)
          break
        }
        default:
          break
      }
    } catch (error) {
      // Never let an observation fault escape into the loop.
      ctx.logger?.warn?.(`cognition-meter: ${error}`)
    }
  })

  // A session can end mid-turn; flush whatever is still open so the numbers
  // are not silently lost.
  ctx.on('session/disposed', (session) => {
    const sessionId = String(session?.id ?? 'unknown')
    for (const [key, bucket] of open) {
      if (!key.startsWith(`${sessionId}:`)) continue
      try {
        emit(bucket, 'disposed')
      } catch { /* best-effort */ }
      open.delete(key)
    }
    lastCallModel.delete(sessionId)
    sessionModel.delete(sessionId)
  })
}
