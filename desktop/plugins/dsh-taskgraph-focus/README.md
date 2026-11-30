# dsh-taskgraph-focus

把**当前任务焦点**注入每个会话的系统提示词，让 agent 一开口就知道主人在忙什么。

## 为什么需要它

任务与任务关系的唯一真源是 `任务图谱\graph.db`（铁律 15）。没有这个插件时，
agent 要看焦点得**主动去问** —— 而它往往不问，于是每轮都从零开始猜任务状态。
有了它，每个会话开头已经带着：**当前焦点 / 进行中数 / 待确认数 / 最近变动**。

## 两条不许破的设计约束

1. **只读。** 它只 GET `/api/context`，**从不写图、不碰 `graph.db`、不转正任何提议**。
   转正的唯一路径仍然只有人在画布上点「接受」（铁律 15 的闸门在这里够不着）。
2. **绝不阻塞会话。** 取数在后台按 60 秒周期跑，超时 **2 秒**硬切。
   服务不通时渲染降级文本（明说「焦点不明」「不要凭记忆编任务状态」），
   **而不是让会话起不来**。

## 实测数据

| 项 | 结果 |
| :-- | :-- |
| 取数耗时 | **34 ms**（本地） |
| 服务不通 | 渲染降级文本，会话正常 |
| 自检 | `node verify.mjs` → **15/15 通过** |

## 装在哪

- 源码：`default-workspace\plugins\dsh-taskgraph-focus\`
- 注册：`I:\DSHHome\profiles\desktop\package.json` 的 `@local` 依赖 + `dsh.profile.bundles`
- 缓存：`I:\DSHHome\taskgraph-focus-cache.json`（DSH 重启后仍显示上次焦点）

改完**要重启 DSH** 才生效（替换已安装包必须重启才能加载新的 JS 模块代）。

## 自检

```powershell
cd 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-taskgraph-focus'
node verify.mjs        # 退出码 0 = 全过
```

覆盖：正常 payload / 服务不通（null）/ 未设焦点 / 陈旧快照 / 缓存不可读 五种情形。
