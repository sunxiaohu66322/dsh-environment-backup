// 通过 DSH 工具层调用（模拟真实 execute 路径），不含 DSH 上下文，只验证参数校验与返回结构
import { qwenBridgeTool, normalizeRoots } from "../lib/index.js";

const cfg = {
  enabled: true,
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

const tool = qwenBridgeTool(() => cfg);
console.log("工具名:", tool.name);
console.log("参数 schema required:", tool.parameters.required);

console.log("\n=== 用例 1：task 无绝对路径（应被拒，不发送）===");
console.log(JSON.stringify(await tool.execute({ task: "找一下 package.json 的大小" }), null, 2));

console.log("\n=== 用例 2：空 allowRoots（应被拒）===");
const cfgNoRoot = { ...cfg, allowRoots: [] };
const tool2 = qwenBridgeTool(() => cfgNoRoot);
console.log(JSON.stringify(await tool2.execute({ task: "读取 I:\\DSHHome\\plugins\\dsh-disk-guard\\package.json" }), null, 2));

console.log("\n=== 用例 3：正常任务（走真实 8082）===");
const r3 = await tool.execute({
  task: "用 read 工具读取 I:\\DSHHome\\plugins\\dsh-disk-guard\\package.json 的前 30 行，然后告诉我这个文件多少字节、version 字段是什么。"
});
console.log("ok:", r3.ok);
console.log("message:", r3.message.slice(0, 300));
console.log("data 关键字段:", JSON.stringify({
  rounds: r3.data?.rounds, toolCalls: r3.data?.toolCalls,
  tokenIn: r3.data?.tokenIn, tokenOut: r3.data?.tokenOut,
  elapsedMs: r3.data?.elapsedMs, softLimit: r3.data?.softLimit, hardLimit: r3.data?.hardLimit
}));
console.log("trace:", JSON.stringify(r3.data?.trace?.map(t => ({ r: t.round, f: t.finish_reason, tc: t.tool_calls?.map(x => x.name), pt: t.prompt_tokens }))));
