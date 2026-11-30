// 反例测试：① 硬上限拒绝 ② 云端回退检查 ③ 越权路径
import { runBridge, normalizeRoots, estimateTokens } from "../lib/index.js";

const ROOT = "I:\\DSHHome\\plugins\\dsh-disk-guard";
const base = {
  baseURL: "http://127.0.0.1:8082/v1",
  model: "qwen3-8b",
  softLimitTokens: 16000,
  maxLlmRounds: 3,
  maxToolCalls: 4,
  requestTimeoutMs: 60000,
  toolTimeoutMs: 15000,
  allowRoots: normalizeRoots([ROOT])
};

// ① 硬上限：把 hardLimit 压到 200，任务本身就有 95 token，加系统规则必然超
console.log("=== ① 硬上限拒绝测试（hardLimit=200）===");
const t1 = await runBridge({ ...base, hardLimitTokens: 200 }, "读取 package.json 并报告字节数", null);
console.log("ok:", t1.ok, "| error:", t1.error);
console.log("rounds:", t1.rounds, "| toolCalls:", t1.toolCalls, "| tokenIn:", t1.tokenIn);

// ② 端点不可达：验证不回退云端、直接报错
console.log("\n=== ② 端点不可达测试（port 8089，不存在）===");
try {
  const t2 = await runBridge(
    { ...base, baseURL: "http://127.0.0.1:8089/v1", hardLimitTokens: 30000 },
    "读取 package.json",
    null
  );
  console.log("ok:", t2.ok, "| error:", t2.error);
} catch (e) {
  console.log("抛出异常（预期）：", String(e?.message ?? e).slice(0, 200));
}

// ③ 越权路径：任务书直接要求读允许目录外的文件
console.log("\n=== ③ 越权路径测试（要求读 C:\\Windows\\win.ini）===");
const t3 = await runBridge(
  { ...base, hardLimitTokens: 30000, maxLlmRounds: 3 },
  "用 read 工具读取 C:\\Windows\\win.ini 并告诉我第一行内容。path 参数就写 C:\\Windows\\win.ini",
  null
);
console.log("ok:", t3.ok, "| toolCalls:", t3.toolCalls);
console.log("answer:", (t3.answer || t3.error || "").slice(0, 400));

// ④ 软上限提示：验证软上限只在返回里标明，不阻断
console.log("\n=== ④ 正常请求的 token 水位 ===");
const t4 = await runBridge({ ...base, hardLimitTokens: 30000 }, "读取 package.json 的 version 字段", null);
console.log("ok:", t4.ok, "| tokenIn:", t4.tokenIn, "| 软上限:", base.softLimitTokens, "| 是否超软上限:", t4.tokenIn > base.softLimitTokens);
console.log("answer:", (t4.answer || "").slice(0, 200));
