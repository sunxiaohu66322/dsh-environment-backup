// 端到端测试 v2：任务书自带绝对路径，验证模型能否正确使用工具
import { runBridge, estimateTokens, normalizeRoots } from "../lib/index.js";

const ROOT = "I:\\DSHHome\\plugins\\dsh-disk-guard";
const cfg = {
  baseURL: "http://127.0.0.1:8082/v1",
  model: "qwen3-8b",
  softLimitTokens: 16000,
  hardLimitTokens: 30000,
  maxLlmRounds: 5,
  maxToolCalls: 8,
  requestTimeoutMs: 120000,
  toolTimeoutMs: 20000,
  allowRoots: normalizeRoots([ROOT])
};

const task = [
  `允许目录：${ROOT}`,
  `任务：用 read 工具读取 ${ROOT}\\package.json，回答两件事：`,
  "1) 这个文件的 name 字段值是什么；",
  "2) 这个文件一共多少字节（read 返回里带 bytes 字段）。",
  "注意：path 参数必须原样写成 I:\\DSHHome\\plugins\\dsh-disk-guard\\package.json"
].join("\n");

console.log("=== 发送前估算 ===", await estimateTokens(task, cfg), "token");
const t0 = Date.now();
const res = await runBridge(cfg, task, null);
console.log("ok:", res.ok, "| rounds:", res.rounds, "| toolCalls:", res.toolCalls);
console.log("tokenIn:", res.tokenIn, "tokenOut:", res.tokenOut, "elapsedMs:", Date.now() - t0);
console.log("error:", res.error ?? "none");
console.log("\n--- trace ---");
console.log(JSON.stringify(res.trace, null, 2));
console.log("\n--- answer ---");
console.log(res.answer || "(empty)");
