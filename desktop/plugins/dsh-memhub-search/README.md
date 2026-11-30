# dsh-memhub-search

`memhub_search` —— 让 DSH 直接检索主机**记忆管家**（memory-hub，`192.168.0.101:8791`）。

## 解决什么问题

DSH 原本有三个"回忆过去"的入口，但**没有一个是记忆管家**：

| 入口 | 覆盖范围 | 查不到什么 |
| :-- | :-- | :-- |
| `brain-bridge` | `I:\.hermes\memories` + Obsidian 笔记库 | 原始对话、别的工具里说过的话 |
| `graph-memory` | **仅本会话**的召回 | 别的会话、别的 agent |
| **`memhub_search`** | **全 agent 对话归档**（codex / dsh / claude_code / zcode / hermes / trae，约 17.5 万条）+ 抽取出的 facts / memories | — |

此前问"以前我们聊过什么 / 别的工具里做过吗"，只能退化成翻笔记文件。

## 用法

```
memhub_search(query="墨枢 拆书", scope="turns", limit=10)
memhub_search(query="拆书流程", scope="facts")
memhub_search(query="记忆管家 token", agent="dsh")
```

| 参数 | 默认 | 说明 |
| :-- | :-- | :-- |
| `query` | 必填 | 短关键词效果最好（服务端分词，长句会被切碎） |
| `scope` | `all` | `all` / `turns` / `facts` / `memories`。**要对话原文必须用 `turns`** |
| `limit` | 8 | 1–50（服务端在 50 处截断，所以这里直接拒绝更大的值） |
| `agent` | 省略 | 限定 `codex` / `dsh` / `claude_code` / `zcode` / `hermes` / `trae` |

## 打到的端点

`GET /api/hybrid_search?q=&scope=&limit=&agent=` —— 服务端的融合检索：FTS5 top-30 + 向量 top-30 合并去重，RRF(k=60) 融合，再叠 importance/recency 重排。

**实测记录**（写进代码注释前都验过）：

- GET 端点**不需要** `X-Auth-Token`（无 header 实测 200）；只有写入路径要。所以 token 是可选配置。
- `limit` 超 50 是**静默截断**，不是报错；响应里的 `count` 是**返回条数**，不是命中总数。
- `scope=all` 下事实类会盖过原始对话（RRF 排序结果），所以查原文必须显式 `scope=turns`。
- 未知 `scope` 服务端**静默返回 0 条**，因此枚举在插件侧强制校验。
- 主机重启后冷页缓存的首次查询实测约 36 秒（热态 15–25ms），所以默认超时给到 25 秒。

## 可覆盖配置

在 bundle 的 loader 行里给 `config`：`baseUrl`、`token`、`timeoutMs`（2–120 秒）。

## 自检

```powershell
cd G:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-memhub-search
node verify.mjs      # 48 项：参数校验 / URL / 归一化 / 渲染 / 接线 / 一次真实往返
```

`verify.mjs` 最后一段是**对生产 hub 的真实调用** —— 纯 mock 会在端点、URL 形状或响应字段名出错时照样通过。

## 注册方式

1. 源码：`plugins\dsh-memhub-search\`（`index.js` + `package.json` 的 `dsh.bundle.patch` + `cordis.patch.yml`）
2. profile `I:\DSHHome\profiles\desktop\package.json`：`dependencies` 加 `link:`，`dsh.profile.bundles` 加包名
3. `pnpm install` 建立 `node_modules\@local\dsh-memhub-search` 符号链接
4. **重启 DSH**（替换/新增包必须重启才加载新模块代）

## 记忆管家运维（101）

```bash
sudo -n systemctl status  memory-steward-api
sudo -n systemctl restart memory-steward-api
```

嵌入走 101 本机的 Ollama（`127.0.0.1:11434`，`shaw/dmeta-embedding-zh`），不依赖 103。
