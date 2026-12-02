// dsh-qwen-bridge —— 本地 Qwen3-8B 独立轻量执行桥接
// 设计目标：不继承主会话历史 / 不注入 AGENTS.md / 不加载 preset·Skills·记忆·图谱。
// 只把「最小安全规则 + 当前任务 + 受限文件材料 + 3 个只读工具 Schema」发给 8082。
// 无云端回退：任何失败直接返回错误。

import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync, appendFileSync, mkdirSync } from "node:fs";
import { resolve, isAbsolute, basename, join, dirname } from "node:path";

var name = "dsh-qwen-bridge";
var inject = ["tools"];

// ---------------------------------------------------------------------------
// 配置默认值
// ---------------------------------------------------------------------------
var DEFAULTS = {
  enabled: true,
  baseURL: "http://127.0.0.1:8082/v1",
  model: "qwen3-8b",
  providerLabel: "qwen3-8b",
  softLimitTokens: 16000,
  hardLimitTokens: 30000,
  maxLlmRounds: 4,
  maxToolCalls: 6,
  requestTimeoutMs: 120000,
  toolTimeoutMs: 20000,
  allowRoots: [],
  allowWrite: false,
  logFile: "",
  // 本地记账：qwen 绕过 DSH llm 运行时，cognition-meter 的 session/event 收不到，
  // 因此由桥自身把用量 append 到独立账本，报表脚本再与 cognition-meter 的 turns.jsonl 合并。
  ledgerPath: "J:\\SimonApp\\AI-Workspace\\active\\20261002_cognitive-router\\logs\\qwen-turns.jsonl"
};

// 最小安全规则（约 320 token，固定不可省）
var SAFETY_RULES = [
  "你是本地执行代理，只完成下面这一条任务。",
  "硬性约束：",
  "1) 只能使用已提供的工具；没有工具能完成的事，直接说明做不到。",
  "2) 只能访问允许目录内的路径；越界一律拒绝并说明。",
  "3) 不做任何写入、删除、shell 执行、网络访问。",
  "4) 不臆造内容。工具没有返回的信息，就说没有拿到。",
  "5) 每一步最多调用一个工具；拿到结果后给出简短答案。",
  "6) 用中文回答，结论在前，附上关键路径与数字。",
  "7) 工具参数里的路径必须原样复制任务中给出的绝对路径（Windows 形如 I:\\DSHHome\\...），不得改写、不得省略盘符、不得使用 / 开头的相对写法。"
].join("\n");

// ---------------------------------------------------------------------------
// token 估算：优先问 llama.cpp /tokenize，失败退回 chars/2.4
// ---------------------------------------------------------------------------
async function estimateTokens(text, cfg) {
  try {
    const r = await fetch(`${cfg.baseURL}/tokenize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: text }),
      signal: AbortSignal.timeout(8000)
    });
    if (r.ok) {
      const j = await r.json();
      if (Array.isArray(j?.tokens)) return j.tokens.length;
    }
  } catch {
    /* 退回估算 */
  }
  return Math.ceil(text.length / 2.4);
}

// ---------------------------------------------------------------------------
// 路径校验：白名单根 + 拒绝穿越/盘符逃逸
// ---------------------------------------------------------------------------
function normalizeRoots(roots) {
  const out = [];
  for (const r of roots ?? []) {
    if (!r) continue;
    try {
      out.push(resolve(String(r)));
    } catch {
      /* 忽略非法根 */
    }
  }
  return out;
}

function checkPath(rawPath, roots) {
  if (!rawPath || typeof rawPath !== "string") {
    return { ok: false, reason: "路径为空" };
  }
  const p = rawPath.trim();
  if (p.includes("\0")) return { ok: false, reason: "路径含非法字符" };
  if (!isAbsolute(p)) return { ok: false, reason: `必须是绝对路径：${p}` };
  let abs;
  try {
    abs = resolve(p);
  } catch {
    return { ok: false, reason: `无法解析路径：${p}` };
  }
  if (roots.length === 0) {
    return { ok: false, reason: "未配置允许目录（allowRoots 为空），拒绝一切访问" };
  }
  const hit = roots.some((root) => {
    const rr = root.toLowerCase().replace(/[\\/]+$/, "");
    const aa = abs.toLowerCase();
    return aa === rr || aa.startsWith(rr + "\\") || aa.startsWith(rr + "/");
  });
  if (!hit) {
    return { ok: false, reason: `路径不在允许目录内：${abs}` };
  }
  return { ok: true, path: abs };
}

// ---------------------------------------------------------------------------
// 三个只读工具（发给本地模型的 Schema，同时也是执行器）
// ---------------------------------------------------------------------------
function buildTools(cfg) {
  return [
    {
      spec: {
        type: "function",
        function: {
          name: "read",
          description: "读取一个文本文件的前若干行，返回带行号内容。",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["path"],
            properties: {
              path: { type: "string", description: "绝对路径" },
              limit: { type: "integer", description: "最多返回行数，默认 120，上限 400" }
            }
          }
        }
      },
      async run(args) {
        const c = checkPath(args?.path, cfg.allowRoots);
        if (!c.ok) return { error: c.reason };
        const limit = Math.min(Math.max(Number(args?.limit) || 120, 1), 400);
        const buf = await readFile(c.path, "utf8");
        const lines = buf.split(/\r?\n/);
        const sliced = lines.slice(0, limit);
        const body = sliced.map((l, i) => `${i + 1}\t${l}`).join("\n");
        return {
          path: c.path,
          total_lines: lines.length,
          shown_lines: sliced.length,
          truncated: lines.length > sliced.length,
          bytes: Buffer.byteLength(buf, "utf8"),
          content: body
        };
      }
    },
    {
      spec: {
        type: "function",
        function: {
          name: "glob",
          description: "按文件名模式在允许目录内查找文件，返回绝对路径列表。",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["pattern"],
            properties: {
              pattern: { type: "string", description: "文件名通配，如 *.json 或 package*" },
              path: { type: "string", description: "起始目录（绝对路径），默认取第一个允许目录" }
            }
          }
        }
      },
      async run(args) {
        const pattern = String(args?.pattern ?? "").trim();
        if (!pattern) return { error: "pattern 为空" };
        const startRaw = args?.path && String(args.path).trim()
          ? String(args.path)
          : cfg.allowRoots[0];
        const c = checkPath(startRaw, cfg.allowRoots);
        if (!c.ok) return { error: c.reason };
        const re = globToRegExp(pattern);
        const hits = [];
        const maxDepth = 6;
        const maxHits = 50;
        async function walk(dir, depth) {
          if (hits.length >= maxHits || depth > maxDepth) return;
          let entries;
          try {
            entries = await readdir(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of entries) {
            if (hits.length >= maxHits) return;
            if (e.name === "node_modules" || e.name === ".git") continue;
            const full = join(dir, e.name);
            if (e.isDirectory()) {
              await walk(full, depth + 1);
            } else if (re.test(e.name)) {
              hits.push(full);
            }
          }
        }
        await walk(c.path, 0);
        return { pattern, root: c.path, count: hits.length, truncated: hits.length >= maxHits, hits };
      }
    },
    {
      spec: {
        type: "function",
        function: {
          name: "grep",
          description: "在允许目录内的文本文件中按正则搜索，返回命中行。",
          parameters: {
            type: "object",
            additionalProperties: false,
            required: ["pattern", "path"],
            properties: {
              pattern: { type: "string", description: "正则表达式" },
              path: { type: "string", description: "要搜索的文件或目录绝对路径" },
              max_hits: { type: "integer", description: "最多命中数，默认 20，上限 60" }
            }
          }
        }
      },
      async run(args) {
        const c = checkPath(args?.path, cfg.allowRoots);
        if (!c.ok) return { error: c.reason };
        let re;
        try {
          re = new RegExp(String(args?.pattern ?? ""), "i");
        } catch (e) {
          return { error: `正则非法：${e?.message ?? e}` };
        }
        const maxHits = Math.min(Math.max(Number(args?.max_hits) || 20, 1), 60);
        const hits = [];
        const files = [];
        async function collect(p, depth) {
          if (files.length > 60 || depth > 4) return;
          let st;
          try {
            st = await stat(p);
          } catch {
            return;
          }
          if (st.isFile()) {
            if (st.size < 2_000_000) files.push(p);
            return;
          }
          if (!st.isDirectory()) return;
          let entries;
          try {
            entries = await readdir(p, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of entries) {
            if (e.name === "node_modules" || e.name === ".git") continue;
            await collect(join(p, e.name), depth + 1);
          }
        }
        await collect(c.path, 0);
        for (const f of files) {
          if (hits.length >= maxHits) break;
          let text;
          try {
            text = await readFile(f, "utf8");
          } catch {
            continue;
          }
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length && hits.length < maxHits; i++) {
            if (re.test(lines[i])) {
              hits.push({ file: f, line: i + 1, text: lines[i].slice(0, 300) });
            }
          }
        }
        return { pattern: String(args?.pattern ?? ""), root: c.path, files_scanned: files.length, count: hits.length, hits };
      }
    }
  ];
}

function globToRegExp(pattern) {
  let s = "";
  for (const ch of pattern) {
    if (ch === "*") s += ".*";
    else if (ch === "?") s += ".";
    else if ("\\^$.|+()[]{}".includes(ch)) s += "\\" + ch;
    else s += ch;
  }
  return new RegExp(`^${s}$`, "i");
}

export { DEFAULTS, SAFETY_RULES, estimateTokens, checkPath, buildTools, name, inject };
// ---------------------------------------------------------------------------
// 主循环：OpenAI Chat Completions + tool_calls
// ---------------------------------------------------------------------------
async function chatCompletion(cfg, messages, tools) {
  const body = {
    model: cfg.model,
    messages,
    tools: tools.map((t) => t.spec),
    tool_choice: "auto",
    temperature: 0,
    max_tokens: 800,
    stream: false
  };
  const payload = JSON.stringify(body);
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(`${cfg.baseURL}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
        signal: AbortSignal.timeout(cfg.requestTimeoutMs)
      });
      const text = await r.text();
      if (!r.ok) {
        // 超限或 4xx：不盲目重试，直接把服务端原文抛回去
        throw new Error(`HTTP ${r.status} ${r.statusText}: ${text.slice(0, 800)}`);
      }
      return JSON.parse(text);
    } catch (e) {
      lastErr = e;
      if (String(e?.message ?? "").startsWith("HTTP ")) break;
      await new Promise((res) => setTimeout(res, 400));
    }
  }
  throw lastErr ?? new Error("unknown error");
}

async function runBridge(cfg, task, logger) {
  const started = Date.now();
  const tools = buildTools(cfg);
  const toolMap = new Map(tools.map((t) => [t.spec.function.name, t]));

  const messages = [
    { role: "system", content: SAFETY_RULES },
    { role: "user", content: task }
  ];

  const trace = [];
  let toolCalls = 0;
  let tokenIn = 0;
  let tokenOut = 0;
  let overflowError = null;
  let rounds = 0;

  for (rounds = 1; rounds <= cfg.maxLlmRounds; rounds++) {
    // 发送前估算：硬上限直接拒绝，不发送
    const probe = JSON.stringify({ messages, tools: tools.map((t) => t.spec) });
    const estimated = await estimateTokens(probe, cfg) + 600;
    if (estimated + 400 > cfg.hardLimitTokens) {
      overflowError = `请求预估 ${estimated} token，超过硬上限 ${cfg.hardLimitTokens}，已拒绝发送（未盲目重试）。`;
      break;
    }

    const resp = await chatCompletion(cfg, messages, tools);
    const choice = resp?.choices?.[0];
    const usage = resp?.usage ?? {};
    tokenIn += Number(usage.prompt_tokens ?? 0);
    tokenOut += Number(usage.completion_tokens ?? 0);

    const msg = choice?.message ?? {};
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    trace.push({
      round: rounds,
      finish_reason: choice?.finish_reason ?? null,
      prompt_tokens: Number(usage.prompt_tokens ?? 0),
      completion_tokens: Number(usage.completion_tokens ?? 0),
      tool_calls: calls.map((c) => ({ name: c?.function?.name, arguments: c?.function?.arguments }))
    });

    if (calls.length === 0) {
      return {
        ok: true,
        answer: String(msg.content ?? "").trim(),
        rounds,
        toolCalls,
        tokenIn,
        tokenOut,
        elapsedMs: Date.now() - started,
        trace: trace.slice(0, 20)
      };
    }

    // 回填 assistant 消息（保留 tool_calls 原样）
    messages.push({
      role: "assistant",
      content: typeof msg.content === "string" ? msg.content : "",
      tool_calls: calls.map((c) => ({
        id: c.id,
        type: "function",
        function: { name: c?.function?.name, arguments: c?.function?.arguments }
      }))
    });

    for (const c of calls) {
      toolCalls++;
      const tname = c?.function?.name;
      const t = toolMap.get(tname);
      let out;
      if (toolCalls > cfg.maxToolCalls) {
        out = { error: `工具调用次数超过上限 ${cfg.maxToolCalls}` };
      } else if (!t) {
        out = { error: `未注册的工具：${tname}` };
      } else {
        let args = {};
        try {
          args = JSON.parse(c?.function?.arguments ?? "{}");
        } catch {
          out = { error: "工具参数不是合法 JSON" };
          args = null;
        }
        if (args) {
          try {
            out = await Promise.race([
              t.run(args),
              new Promise((_, rej) => setTimeout(() => rej(new Error("工具执行超时")), cfg.toolTimeoutMs))
            ]);
          } catch (e) {
            out = { error: `工具执行失败：${e?.message ?? e}` };
          }
        }
      }
      const content = JSON.stringify(out).slice(0, 8000);
      messages.push({ role: "tool", tool_call_id: c.id, name: tname, content });
    }
  }

  return {
    ok: false,
    answer: "",
    error: overflowError ?? `超过最大循环轮数 ${cfg.maxLlmRounds} 仍未得到最终答案`,
    rounds,
    toolCalls,
    tokenIn,
    tokenOut,
    elapsedMs: Date.now() - started,
    trace: trace.slice(0, 20)
  };
}

// ---------------------------------------------------------------------------
// 本地记账：每次桥接调用落一条 JSONL（只读副作用，绝不抛错、绝不阻断执行）。
// 只记数字、时间戳与 task 指纹；不记 task 原文 / answer / 任何正文
// （遵守「不记提示词与回复正文」约束；task 仅用于生成短哈希做去重键）。
// ---------------------------------------------------------------------------
let _qwenSeq = 0;
function recordUsage(cfg, res, taskHint) {
  try {
    const path = cfg?.ledgerPath;
    if (!path) return;
    let hash = 0;
    const t = String(taskHint ?? "");
    for (let i = 0; i < t.length; i++) hash = ((hash << 5) - hash + t.charCodeAt(i)) | 0;
    mkdirSync(dirname(path), { recursive: true });
    const rec = {
      ts: Date.now(),
      iso: new Date().toISOString(),
      seq: ++_qwenSeq,
      provider: cfg.providerLabel || cfg.model || "qwen3-8b",
      model: cfg.model || "qwen3-8b",
      role: "local",
      ok: !!res?.ok,
      rounds: res?.rounds ?? 0,
      toolCalls: res?.toolCalls ?? 0,
      inputTokens: res?.tokenIn ?? 0,
      outputTokens: res?.tokenOut ?? 0,
      elapsedMs: res?.elapsedMs ?? 0,
      error: res?.error ?? null,
      taskHash: (hash >>> 0).toString(36)
    };
    appendFileSync(path, JSON.stringify(rec) + "\n", "utf8");
  } catch {
    /* 记账失败绝不影响执行 */
  }
}

// ---------------------------------------------------------------------------
// DSH 工具定义
// ---------------------------------------------------------------------------
function qwenBridgeTool(getCfg) {
  return {
    name: "qwen_bridge",
    description:
      "本地 Qwen3-8B 轻量只读执行桥（不经主会话上下文）。给定一条明确任务，桥接自行构建最小请求（仅安全规则+任务+受限材料+read/glob/grep 三个只读工具），发往 127.0.0.1:8082。不继承主会话历史、不注入 AGENTS.md/preset/Skills/记忆。禁止写文件、shell、网络。失败直接报错，不回退云端。",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["task"],
      properties: {
        task: {
          type: "string",
          description: "要本地模型完成的单条任务，需自带全部必要背景（桥接不会读取主会话历史）。建议写清：要找什么、在哪找、要输出什么。"
        },
        allow_roots: {
          type: "array",
          items: { type: "string" },
          description: "本次任务允许访问的绝对目录列表；省略则用插件配置的 allowRoots"
        },
        max_tool_calls: { type: "integer", description: "本次允许的工具调用上限，默认 6，最大 12" }
      }
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["ok", "message"],
        properties: {
          ok: { type: "boolean" },
          message: { type: "string" },
          data: { type: "object" }
        }
      },
      render: (_args, value) => [{ type: "text", text: String(value?.message ?? "") }]
    },
    presentCall(args) {
      return {
        card: "generic",
        title: `qwen_bridge: ${String(args?.task ?? "").slice(0, 60)}`,
        kind: "read"
      };
    },
    async execute(args) {
      const base = getCfg();
      if (!base.enabled) {
        return { ok: false, message: "qwen_bridge 已按配置禁用（enabled=false）。" };
      }
      const task = String(args?.task ?? "").trim();
      if (!task) return { ok: false, message: "task 为空，无事可做。" };
      if (!/[A-Za-z]:[\\/]/.test(task)) {
        return {
          ok: false,
          message: "任务书里没有任何绝对路径。本地模型容易把路径改写错，请在 task 中直接写出目标文件的完整绝对路径（如 I:\\DSHHome\\...）。"
        };
      }
      if (task.length > 4000) {
        return { ok: false, message: `task 过长（${task.length} 字符），请压缩到 4000 字符以内。` };
      }

      const rootsArg = Array.isArray(args?.allow_roots) ? args.allow_roots : null;
      const cfg = {
        ...base,
        allowRoots: normalizeRoots(rootsArg && rootsArg.length > 0 ? rootsArg : base.allowRoots),
        maxToolCalls: Math.min(Math.max(Number(args?.max_tool_calls) || base.maxToolCalls, 1), 12)
      };

      if (cfg.allowRoots.length === 0) {
        return {
          ok: false,
          message: "没有允许目录：allowRoots 为空且本次未传 allow_roots，拒绝执行（安全默认）。"
        };
      }

      try {
        const res = await runBridge(cfg, task, getCfg().logger ?? null);
        recordUsage(cfg, res, task);
        const summary = [
          res.ok ? "本地 Qwen3-8B 完成" : "本地 Qwen3-8B 未完成",
          `轮数=${res.rounds} 工具调用=${res.toolCalls} 输入=${res.tokenIn} 输出=${res.tokenOut} 耗时=${res.elapsedMs}ms`
        ].join(" · ");
        return {
          ok: res.ok,
          message: `${summary}\n\n${res.ok ? res.answer : `错误：${res.error}`}`,
          data: {
            answer: res.answer,
            error: res.error ?? null,
            rounds: res.rounds,
            toolCalls: res.toolCalls,
            tokenIn: res.tokenIn,
            tokenOut: res.tokenOut,
            elapsedMs: res.elapsedMs,
            softLimit: cfg.softLimitTokens,
            hardLimit: cfg.hardLimitTokens,
            allowRoots: cfg.allowRoots,
            trace: res.trace
          }
        };
      } catch (e) {
        recordUsage(cfg, { ok: false, error: String(e?.message ?? e) }, task);
        return {
          ok: false,
          message: `桥接调用失败（未回退云端）：${e?.message ?? e}`,
          data: { error: String(e?.message ?? e) }
        };
      }
    }
  };
}

// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------
async function apply(ctx, config) {
  let cfg = { ...DEFAULTS, ...(config ?? {}) };
  cfg.allowRoots = normalizeRoots(cfg.allowRoots);
  if (!cfg.enabled) {
    ctx.logger.info("[dsh-qwen-bridge] 已按配置禁用");
    return;
  }
  const getCfg = () => cfg;
  cfg.logger = ctx.logger;
  try {
    ctx.effect(() => ctx.tools.register(qwenBridgeTool(getCfg)));
    ctx.logger.info(
      `[dsh-qwen-bridge] 工具 qwen_bridge 已注册 ── 端点=${cfg.baseURL} 模型=${cfg.model} 允许目录=${cfg.allowRoots.length} 个 软上限=${cfg.softLimitTokens} 硬上限=${cfg.hardLimitTokens}`
    );
    if (cfg.allowRoots.length === 0) {
      ctx.logger.warn("[dsh-qwen-bridge] allowRoots 为空：所有调用都会被拒（安全默认）。请在 config 里配置允许目录。");
    }
  } catch (e) {
    ctx.logger.warn(`[dsh-qwen-bridge] 注册工具失败：${e?.message ?? e}`);
  }
}

export { apply, runBridge, chatCompletion, normalizeRoots, qwenBridgeTool };
export default { name, inject, apply };
