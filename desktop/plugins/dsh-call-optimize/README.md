# @local/dsh-call-optimize · 火山 Agent Plan「AFP 计费经济器」

把「一次说全、一步多调、不空转、缺东西一次问完」钉在系统提示词最前面，并把**本轮真实的
AFP 消耗**摆在每一步的提示词里。

这是 2026-09-05/06 那个 `@deepseek-ai/dsh-llm-xunfei-optimize`（按次计费时代）的续作 ——
原插件已从磁盘上消失，本文与模块头注释保留了它的考古结论。

---

## 一、原插件为什么被放弃（两个独立原因）

1. **签名错**：它用 `({ assembly, context }, next)` / `({ exec }, next)`，而当前 API 传的是
   `(assembly, context, next)` / `(exec, next)` —— 两个监听从未按预期工作。
2. **机理错**：它的核心手法是「攒 2 秒再合并工具调用」。**这在 DSH 里省不下任何东西** ——
   一次 agent step 里的多个工具调用本来就在同一次模型请求里，延迟它们不会把两步并成一步。
   真正决定计费的是 `步骤数 × 每步上下文体积`。

结论：**不能照原样装回来**。本插件保留其意图（少跑来回、信息塞满），换了能真正生效的机理。

## 二、现在对接的是火山 Agent Plan（规则与按次计费完全不同）

出处：[套餐内 AFP 抵扣规则](https://docs.volcengine.com/docs/ark/agent-plan-personal-afp-credits-billing-rules?lang=zh) ·
[套餐概览](https://docs.volcengine.com/docs/ark/agent-plan-personal-plan-overview?lang=zh) ·
[超额后付费规则](https://docs.volcengine.com/docs/ark/agent-plan-personal-over-quota-postpaid-rules?lang=zh)

```
单次请求 AFP = (输入 token × 输入系数 + 输出 token × 输出系数) / 10,000
deepseek-v4.1-flash：2.5 / 2.5，2026-09-15 ~ 10-30 18:00 限时 5 折 → 1.25 / 1.25
Medium 档：200 元/月 → 月 100,000 / 周 35,000 / 5 小时 10,000 / 日 50,000 AFP
```

**三条决定设计的规则事实**

| 事实 | 后果 |
| :-- | :-- |
| 抵扣系数**不区分缓存命中**（表里只有输入、输出两个系数） | 套餐内**前缀缓存不省 AFP**，只省延迟。每一步重发整段上下文 = 每一步全价 |
| 输入与输出**同系数** | 输出在套餐里相对便宜（折合 0.25 元/百万，官方直连是 4 元/百万） |
| 额度分 5 小时 / 周 / 月三级，**超额后自动转后付费** | 最紧的是 5 小时额度；撞了才是真花钱，或直接停 |

> ⚠️ 第一条是 [事实·按文档]，也是本插件**唯一一处需要实测确认**的口径。
> 若控制台账单证明缓存命中按 4 折抵扣，把 `cacheReadDiscount` 从 `1` 改成 `0.4` 即可。

## 三、插件做什么

| 段 | 位置 | 内容 |
| :-- | :-- | :-- |
| `cost:call-economy` | 紧跟部署人格之后（order = 1） | 恒定规则文本：6 条做法 + 收尾干脆。**字节恒定**，不会打掉前缀缓存 |
| `cost:call-economy-live` | 提示词队尾（`HARNESS_SOURCE - 1`） | 每步现算：本轮调用数 / 输入 / 缓存命中 / 输出 / **AFP** / 元 / 5 小时额度占比；超线追加「尽快收尾」 |

数据来源：`llm/stream` 的 `usage` 块（`TokenUsage = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`）。
同一次调用回报多次 `usage` 时按最后一次算（先冲销上一次的记账）。`agent/pre-step` 在 `step === 1` 时清零「本轮」。

两处监听都是 waterfall，**必须把 `next()` 的结果原样交下去**；返回 `undefined` 会把模型调用整条短掉 ——
原插件正是死在同类错误上，所以自检里专门有「chunk 原样透传 / 下游抛错会冒泡」两条。

## 四、测算（用 2026-10-08 那个真实回合标定）

那一轮共 79 步：输入 11,592,083 tok（其中缓存命中 9,244,928）· 输出 65,839 tok。

| 计费方式 | 金额 |
| :-- | --: |
| 火山 Medium 套餐 | (11,592,083 × 1.25 + 65,839 × 1.25)/10,000 = **1,457.2 AFP** ≈ **2.91 元**（月额度 1.46%、5 小时额度 14.6%） |
| DeepSeek 官方直连（空闲时段） | **2.79 元** |
| DeepSeek 官方直连（高峰时段） | **5.58 元** |

**读法：火山 Medium 套餐 ≈ 官方直连在「80% 缓存命中 + 空闲时段」下的价格。** 它不是更便宜，
而是把高峰价压平、把支出封顶。缓存命中率越低、输出越多，火山越占优；纯输入且命中极高时官方便宜 12.5 倍。

## 五、配置（`cordis.patch.yml` 的 `config`）

```yaml
plan: medium              # small 40 / medium 200 / large 500 / max 1000 元每月
model: deepseek-v4.1-flash # 认不出请求模型 id 时的兜底系数
cacheReadDiscount: 1      # 缓存命中折扣，1 = 不打折（套餐口径）；实测为 4 折就改 0.4
warnAfterAfp: 400         # 本轮 AFP 超过就提醒收尾
showMeter: true
liveSectionAtTail: true   # 实时段贴队尾；关掉则紧跟恒定段（会打掉前缀缓存）
enabled: true
```

## 六、自检与验证

```powershell
cd G:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-call-optimize
node verify.mjs        # 42 项；退出码 0 = 全过
```

- 装法：`@local/*` 走符号链接 —— `I:\DSHHome\profiles\desktop\node_modules\@local\dsh-call-optimize`
  → 本目录；profile 的 `package.json` 里已有 `dependencies` 一条 + `dsh.profile.bundles` 一行。
- **改完源码必须重启 DSH**（在跑的是启动时加载的旧模块）。
- 重启后怎么看生效：随便问一句，提示词末尾应出现「## 本轮计费（火山 Agent Plan · medium 档 · …）」。
- 卸载：从 `dsh.profile.bundles` 移除该行（或把 `enabled` 改 `false`），重启。
