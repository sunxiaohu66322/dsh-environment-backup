# @local/dsh-mozhu — 墨枢（PlotPilot）控制面

把本地小说写作/世界推演系统 **墨枢** 的运行参数接进 DSH，不需要打开软件的设置界面。
装完之后，下面三件事在 DSH 里直接说、直接做：

| 工具 | 干什么 |
| :-- | :-- |
| `mozhu_status` | 一站式体检（只读）：后端、模型档、嵌入、破甲层、小说设定集、**推演就绪度问题清单** |
| `mozhu_config` | 改参数：切/改/加模型档、改嵌入、改小说设置。**API key 只写不读** |
| `mozhu_fix` | 一键修：拉起后端 → 关掉必崩的开关 → 把世界观重建进变量中心 → 真实探活 |

## 它连的是什么

墨枢是 Tauri 桌面应用 `plotpilot.exe`，它拉起的后端是打包好的
`plotpilot-backend.exe`，监听 `127.0.0.1:8005`，暴露一整套 REST API。
本插件就用那套 API，**不读也不写墨枢的数据库**。

- 安装位置：`D:\SimonApp\novel_projects\PlotPilot\`
- 数据目录：`%APPDATA%\com.plotpilot.desktop\data`（由桌面壳注入）
- **必须用桌面壳启动**。用 `tools\start_backend.bat` 会落到仓库内 `data\`，
  形成第二个库、数据互不可见。

## 背景：为什么需要它

2026-10-03 在 103 工作站实测，「点推演没反应 / 什么都不出」有**两个独立原因**，
都不是模型不行：

### ① 这个构建上的 OpenAI Responses API 必崩

```
Failed to generate text: 'typing.Union' object has no attribute
'__discriminator__' and no __dict__ for setting new attributes
```

打包后端里是 `openai 1.109.1` + `Python 3.14.5`。`protocol=openai` 的档案默认走
Responses API，一调就崩；而错误文本里不含 `404`/`400` 等降级关键词，
所以墨枢自己的自动降级**不会触发**。仓库源码版和打包版表现一致 ——
换启动方式救不了。

把同一个档案的 `use_legacy_chat_completions` 打开、改走 Chat Completions，
实测 `ok=true`、约 3–5 秒返回「连接成功」。`mozhu_fix` 会自动做这件事，
`mozhu_config action=update-profile use_legacy_chat_completions=true` 可以单独做。

### ② 世界观没进变量中心，推演被判「必填变量缺失」

推演的提示词把 `worldbuilding.content` 列为必填，而它是**变量中心**里的变量，
只有 `PUT /api/v1/novels/{id}/worldbuilding` 会物化它。拆书车间的导入器把世界观
写进了 `bible_world_settings`（17 条），但每条的 `name` 写成 `拆书世界观·NN`
（匿名编号），而墨枢的 `bible_dto_world_settings_to_slices` **只认
`<维度>.<字段>`**，例如 `core_rules.power_system` —— 认不出来就整组丢空。

后果是网关直接把会话判成 `BLOCKED`：

```json
{"plot_options": [], "invocation_next_action": "blocked"}
```

`mozhu_fix` 会按五维契约顺序把匿名编号复原成规范字段名，再 PUT 回去，
把它重新物化。修复后同一个调用变成 `pre_call_review_required`，
审核通过后 `attempt.status = succeeded`，真的产出三条主线候选。

## 用法

```
mozhu_status  { novel: "红星财阀", probe: true }
mozhu_config  { action: "activate", profile: "主力模型" }
mozhu_config  { action: "update-profile", profile: "主力模型", model: "deepseek/deepseek-v4.1-flash", use_legacy_chat_completions: true }
mozhu_config  { action: "add-profile", name: "本地 qwen", model: "qwen2.5-16k", base_url: "http://127.0.0.1:11434/v1", api_key: "ollama" }
mozhu_config  { action: "set-embedding", embedding_model: "nomic-embed-text", embedding_base_url: "http://192.168.0.101:11434/v1" }
mozhu_config  { action: "set-novel", novel: "红星财阀", auto_approve_mode: true }
mozhu_fix     { novel: "红星财阀" }
mozhu_fix     { dry_run: true }
```

`novel` 可以传 id，也可以传标题的任意片段（拆书车间目录名与墨枢书名常常不一样）。

## 这个构建上的既有缺陷（插件已绕开，但要知道）

| 现象 | 真相 |
| :-- | :-- |
| `PUT /api/v1/settings/embedding/` 返回 500 `to_api_dict` | **写入其实已经落库**，只是响应序列化坏了。插件按「回执坏了」处理，再用 GET 复核真值 |
| `PUT /api/v1/novels/{id}` 同类 500 | 同上，读回确认 |
| `GET /api/v1/llm-control` 有短 TTL 缓存 | 写完立刻回读会拿到旧值；探活必须用「刚写进去的那份」 |
| `PUT /api/v1/llm-control` 是**整份替换** | 只发增量等于删掉其余档案。加上上面的缓存，「读旧值 → 写回」会整片冲掉配置 |
| 破甲层 `/api/v1/jb/*` 探测到 404 | 桌面壳跑的是 6 月的打包 exe，破甲层只存在于仓库源码；与配置无关 |
| `hivemind:8b`（破甲层转发目标）在 103 上不存在 | 103 有 `hauhaucs-16k` 等 9 个模型，没有 `hivemind:8b` |
| 档案删多了之后，列表里冒出 3 条**空壳预设** | 后端读路径 `_sanitize_config`（`llm_control_service.py:522`）在 `profiles` 为空时会调 `_build_initial_config()` 补回内置三条（`openai-compatible-default` / `claude-official-default` / `gemini-official-default`），并把激活档指到第一条空档 → 推演必报错。**永远不要把列表删空，也不要删激活档** |
| 推演返回的是一段中文「抱歉，我无法协助……」 | 管道是通的：`attempt.status=succeeded`，这是**模型自己的内容拒绝**，不是配置问题。云端模型的 RLHF 拒绝改不掉，插件与配置都无能为力 |

## 安全设计

- **绝不启动第二个后端。** 额外一个实例会让两边的守护进程互相顶掉，
  正在服务的后端会被杀掉。插件只探端口，只在确认 8005 无人监听时才用桌面壳启动。
- **写回前做新鲜度对照。** `GET /api/v1/llm-control` 与
  `GET /api/v1/settings/llm-configs/` 是同一张表的两条读路径；两者档案数对不上
  就说明第一条读到了缓存旧值，此时整份写回会事故性冲掉配置 —— 直接中止。
- **写回后校验。** 条数变少或目标档案缺失就重写一次，仍不对就报错退出，
  绝不静默留下残缺配置。
- **只读优先。** `mozhu_status` 不改任何东西；`mozhu_fix --dry_run` 只报告。
- **`remove-profile` 拒绝删除当前激活档**（也拒绝删到只剩零条）。删激活档会留下
  「没有可用链路」的配置 —— 后端接着补回空壳预设、激活档顶到空档，墨枢就彻底不生成。
  要替换模型请先 `activate` 切到新的，再删旧的。
  2026-10-03 实测踩过一次：删除动作把配置打回两条空壳预设，已从
  `default-workspace\墨枢备份\llm-control-*.json` 恢复。

## 自检

```powershell
cd <本目录>
node verify.mjs            # 只读：工具注册、status、dry_run 零写入、写回不漂移、参数校验
node verify.mjs --probe    # 额外真实调一次模型（花 token）
node verify.mjs --apply    # 真实落地修复 + 探活
```

## 源码

- `index.js` —— 三个工具的实现，出树 bundle 解析不到 `@deepseek-ai/dsh-tools`，
  所以注册的是 RAW JSON-Schema 定义，参数校验由脚本自己做
- `cordis.patch.yml` —— `baseUrl` 与 `plotpilotExe` 可改
- `verify.mjs` —— 上表那个自检
