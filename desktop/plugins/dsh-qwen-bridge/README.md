# dsh-qwen-bridge · 本地 Qwen3-8B 只读执行桥

## 它解决什么

DSH 原生 `subagent` 派活时会把宿主上下文（AGENTS.md 20,689 + preset 7,013 + 工具 Schema 8,053 + 技能目录 + 记忆段 + 会话历史）整体塞进子请求，实测 **101,302 token**，远超本地 Qwen3-8B 的 40,960 上限，`n_tokens=0` 直接被拒。

本插件不修补那条链路，而是**自建一条旁路**：DSH 侧只注册一个工具 `qwen_bridge`，被调用时由插件自己拼一个极小的 OpenAI Chat Completions 请求发给 8082，**完全不经过宿主上下文管道**。

## 请求里到底有什么

```
① 固定安全规则        约 320 token（7 条，写死在 SAFETY_RULES）
② 当前任务书          调用方传入，要求自带绝对路径
③ 三个只读工具 Schema  read / glob / grep，约 550 token
④ 任务书本身          数十到数百 token
```

**没有**：主会话历史、AGENTS.md、preset、Skills 目录、记忆、图谱、其他工具 Schema。

实测：文件定位任务输入 **1,825–2,184 token**，软上限 16,000、硬上限 30,000。

## 安全边界

| 项 | 做法 |
|:--|:--|
| 路径 | 绝对路径 + 白名单根目录前缀匹配；`..` 穿越、盘符逃逸、同级同名前缀（`xxxX`）全部拦下，实测 5/5 |
| 工具 | 只有 read / glob / grep，**无写、无删、无 shell、无网络** |
| 调用次数 | 单任务最多 6 次工具调用（可由调用方指定，上限 12） |
| 循环轮数 | 最多 4 轮 LLM |
| 超时 | 单请求 120s，单工具 20s |
| 超限 | 发送前 tokenize 估算，超过硬上限**直接拒绝且不发请求**，不盲目重试 |
| 回退 | **无云端回退**。端点不可达即报错，绝不悄悄换模型 |

## 用法

DSH 中直接调工具：

```
qwen_bridge(
  task: "用 read 工具读取 I:\\path\\to\\file.json，报告 version 字段和字节数。",
  allow_roots: ["I:\\path\\to"]      # 可省略，用插件配置的 allowRoots
)
```

**任务书必须自带绝对路径** —— 本地 8B 模型会自作主张把 `/dsh-disk-guard` 这类相对写法解析成当前盘符路径，实测必错。工具层会提前拒绝不含绝对路径的任务书。

返回结构：

```json
{ "ok": true, "message": "...", "data": {
    "answer": "...", "rounds": 2, "toolCalls": 1,
    "tokenIn": 1825, "tokenOut": 93, "elapsedMs": 4217,
    "softLimit": 16000, "hardLimit": 30000, "trace": [...] } }
```

## 测试脚本

```powershell
node I:\DSHHome\plugins\dsh-qwen-bridge\scripts\test-local2.mjs      # 正常文件定位
node I:\DSHHome\plugins\dsh-qwen-bridge\scripts\test-tool-layer.mjs  # 工具层三个用例
node I:\DSHHome\plugins\dsh-qwen-bridge\scripts\test-negative.mjs    # 安全反例
```

## 已知边界

- 只读。写入/删除/shell 要另起工具实例，本版刻意不做。
- 单文件上限 2 MB，glob 最多 50 条、深度 6，grep 最多 60 条、扫 60 个文件。
- 不处理图片、二进制、Office 文档。
- 模型自带的工具选择倾向一般（第一轮可能选错工具），`maxLlmRounds` 给了容错余量。
