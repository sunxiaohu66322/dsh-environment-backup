# Context Bridge

**Human-Centered Agent Communication Bus** —— 三条腿：人、Agent A（DSH 执行）、Agent B（外部监督）。

它替代的是**人肉复制粘贴**：把一个会话的处境自动整理成一段可粘贴的文本，人贴给外部监督模型；
监督方的回话被收进一个**必须人工点头**的队列，点头之后才**以人的名义**注入 Agent。

## 它不是什么

- **不是自动 AI 互聊。** 监督方的建议进队列就停住了，没有人的点击，它一步也走不动。
- **不是远程控制。** 本插件全程不调 `agent.steer()` —— 那是唯一能直接控制 Agent 的 API，
  不用它，就不会误用它。

## 三条结构约束（写在结构里，不写在文档里）

| # | 约束 | 落点 |
|:--|:--|:--|
| 1 | 监督方没有执行能力 | `suggestion` 的终点是待确认队列，不是 `agent.inbox` |
| 2 | 进 Agent 的只能是人的话 | 注入那条消息的 `source` 记 `human`，不是 `supervisor-ai` |
| 3 | 解析失败一律丢弃 | `parseSupervisorReply` / `parseHumanEnvelope` 是唯一入口，不修不猜 |

## 用法

**① 让 Agent 打包当前处境**

对 Agent 说「把这个任务交给监督 AI 看看」，它会调 `bridge_export`，
或你直接在悬浮窗点「① 打包当前状态」。拿到一段带 `BEGIN_AGENT_MESSAGE` 的文本。

**② 贴给外部监督模型**

整段复制，贴进任意一个外部 AI。它回的文本里也会带同样的标记。
（这段复制内容同时含 `supervisor_payload` 与 `agent_payload` 两份，喂哪种模型都能读。）

**③ 把回话贴回来**

粘进「② 粘贴监督方的回话」，点「收下」。它会进待确认队列，**不会直接生效**。
想自己补一句，就填在旁边的框里 —— 那句话只作为可读上下文存档，不进 Agent。

**④ 你点头**

在「③ 待人工确认」里看那条建议。**你可以改措辞** —— 改完的内容就是 Agent 收到的那一版。
点「采纳并交给 Agent」，它才会送达。

## 端口

默认 `9171`（`9170` 上住着别人的服务）。界面：`http://127.0.0.1:9171/`

## 四份本地文件

```
context-bridge-data/
  config.json           触发器开关、端口、数据目录
  prompts.json          Human Profile / Agent A / Agent B / Project Context 四份固定提示词
  project-memory.json   人确认过的建议 + 他自己补的那句话（最多 500 条）
  history.jsonl         通信流水（两个方向 + 被拒的消息）
```

## 验收

```powershell
node verify.mjs     # 协议层 39 项（不需要 DSH 在跑）
node _e2e.mjs       # 端到端 17 项（真 HTTP、真闭环，用假的 ctx 冒充宿主）
```

`_e2e.mjs` 里那条**「建议没有直接进 Agent」**是整套权限模型的核心断言：
在没有人点头之前，`sentToAgent` 必须是空的。

## 改端口

改 `config.json` 的 `port`，或改 `index.js` 的 `DEFAULT_PORT`。
