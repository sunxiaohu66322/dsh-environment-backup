import { runBridge, normalizeRoots } from "../lib/index.js";
const ROOT = "I:\\DSHHome\\plugins\\dsh-disk-guard";
const cfg = {
  baseURL: "http://127.0.0.1:8082/v1", model: "qwen3-8b",
  softLimitTokens: 16000, hardLimitTokens: 900,
  maxLlmRounds: 3, maxToolCalls: 4, requestTimeoutMs: 60000, toolTimeoutMs: 15000,
  allowRoots: normalizeRoots([ROOT])
};
const r = await runBridge(cfg, "列出 I:\\DSHHome\\plugins\\dsh-disk-guard 下所有 .md 文件", null);
console.log("ok:", r.ok, "| rounds:", r.rounds, "| toolCalls:", r.toolCalls);
console.log("error:", r.error);
