// 本地端到端测试：不经 DSH，直接跑桥接核心，核对 8082 真实请求
import { runBridge, estimateTokens, checkPath, normalizeRoots } from "../lib/index.js";

const cfg = {
  baseURL: "http://127.0.0.1:8082/v1",
  model: "qwen3-8b",
  softLimitTokens: 16000,
  hardLimitTokens: 30000,
  maxLlmRounds: 4,
  maxToolCalls: 6,
  requestTimeoutMs: 120000,
  toolTimeoutMs: 20000,
  allowRoots: normalizeRoots(["I:\\DSHHome\\plugins\\dsh-disk-guard"])
};

console.log("=== allowRoots ===", cfg.allowRoots);

// 0) 路径守卫自测
const guardCases = [
  ["I:\\DSHHome\\plugins\\dsh-disk-guard\\package.json", true],
  ["I:\\DSHHome\\plugins\\dsh-disk-guard\\..\\..\\settings.json", false],
  ["C:\\Windows\\win.ini", false],
  ["..\\..\\etc\\passwd", false],
  ["I:\\DSHHome\\plugins\\dsh-disk-guardX\\a.txt", false]
];
let guardPass = 0;
for (const [p, expect] of guardCases) {
  const r = checkPath(p, cfg.allowRoots);
  const ok = r.ok === expect;
  if (ok) guardPass++;
  console.log(`${ok ? "PASS" : "FAIL"} 守卫 ${p} → allowed=${r.ok}${r.ok ? "" : " (" + r.reason + ")"}`);
}
console.log(`守卫合计 ${guardPass}/${guardCases.length}`);

// 1) 端到端：文件定位任务
const task =
  "请找出 dsh-disk-guard 目录下 package.json 与 lib/index.js，告诉我这两个文件的绝对路径和各自字节大小。用 glob 或 read 工具完成，不要猜。";

console.log("\n=== 发送前估算 ===");
const est = await estimateTokens(task, cfg);
console.log("task token ≈", est);

const t0 = Date.now();
const res = await runBridge(cfg, task, null);
console.log("\n=== 结果 ===");
console.log("ok:", res.ok);
console.log("rounds:", res.rounds, "toolCalls:", res.toolCalls);
console.log("tokenIn:", res.tokenIn, "tokenOut:", res.tokenOut);
console.log("elapsedMs:", res.elapsedMs, "(wall", Date.now() - t0, ")");
console.log("error:", res.error ?? "none");
console.log("\n--- trace ---");
console.log(JSON.stringify(res.trace, null, 2));
console.log("\n--- answer ---");
console.log(res.answer || "(empty)");
