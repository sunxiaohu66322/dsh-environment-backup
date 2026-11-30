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
  "6) 用中文回答，结论在前，附上关键路径与数字。"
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
