# Desktop–CLI 能力矩阵（12 项实测验收 · B 组）

> 取证环境：DSH 检出 `J:\dsh-022rc3`（0.2.0-rc.3）· DSH Home `I:\DSHHome-rc3` · Desktop profile `I:\DSHHome-rc3\profiles\desktop`（43 bundle）· CLI profile `I:\DSHHome-rc3\profiles\acp`（3 bundle：`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-acp-app`、`@local/dsh-master-rules`）
> CLI 适配层：`D:\DSH_Cache\cache\tmp\team-workspace-v2\B-cli`（`bin\dsh-task.mjs`，ACP stdio 薄壳）
> 接口真源：`D:\DSH_Cache\cache\tmp\plane-arch\w1\api-endpoints.json`（本机代理 `http://127.0.0.1:18099/v1`）
> 取证时间：2026-11-30 13:30:51 → 13:53 (+08:00) · 本轮共 **9 个 Run**（1 个超时、1 个重试成功）
> 口径：**「CLI 有」= 本轮真跑并有业务返回**；只有配置文件/源码依据的标 `[配置]`；失败项贴报错原文，不美化。
> 约束遵守：未改生产 profile、未装包、未重启任何服务；写盘只落 `G-autonomy\B-matrix\`（+ B-cli 适配层自带的 `runs/` 账本）。

---

## 0. 一句话与计数

**一句话**：CLI（acp）在**工具面**（文件/Shell/技能/MCP/会话/cwd/异步账本/网页读取）与 Desktop 同源、本轮全部真跑通过；断口集中在**插件 bundle 层**——声明的第 3 个 bundle `@local/dsh-master-rules` 每次启动都被跳过（T0 铁律进不来），`dsh-agent-presets` 运行期 import 失败（自定义 preset 加载不了），`web_search` 双端同因不可用。

| 计法 | 通过 | 部分通过 | 未通过 |
|:--|--:|--:|--:|
| **按 12 项**（第 11 项按整体算） | **7** | **3** | **2** |
| 按 14 个测试点（第 11 项拆 3 小项） | 8 | 3 | 3 |

- 通过：3 MCP、5 模型配置、6 工作目录、7 文件操作、8 Shell、9 会话历史、10 异步任务
- 部分：1 Plugins、2 Skills、11 Web（其中 11b web_fetch 通过、11a 浏览器部分、11c web_search 未通过）
- 未通过：4 Agent Presets、12 T0 铁律继承

> ⚠️ **本轮发现的环境级异常（影响 Desktop 与 CLI 双方，不是 CLI 独有缺陷）**
> 2026-11-30 **04:19–04:23** 之间，`I:\DSHHome-rc3\skills\*`、`G:\...\plugins\dsh-master-rules`、`I:\DSHHome-rc3\profiles\node_modules\@deepseek-ai\*` 内的**文件被清空**（目录还在，`package.json` / `SKILL.md` / `lib\index.js` 全没了）。
> 直接后果：① `$DSH_HOME\skills` 的 29 个条目（28 目录 + 1 junction）只剩 `ego-ai-ask` 一个有 `SKILL.md`；② `@local/dsh-master-rules` 只剩空 `lib` 目录、无 `package.json`，**无法解析**；③ `@deepseek-ai/dsh-agent-presets` 只剩 `lib`+`presets`、无 `package.json`，**import 失败**。
> 证据：`cmd /c dir /a "I:\DSHHome-rc3\skills\brain-bridge"` → `0 File(s)`（目录时间戳 `2026/11/30 04:19`）；`Get-ChildItem 'I:\DSHHome-rc3\profiles\node_modules\@deepseek-ai'` 223 个包目录，抽查 8 个 `package.json=False`。

---

## 1. 十二项逐项对照

### 1 · Plugins（Desktop 43 bundle / CLI 3 bundle，实际激活几个）

| 侧 | 证据（命令原文 + 返回） | 结论 |
|:--|:--|:--|
| Desktop | `(Get-Content 'I:\DSHHome-rc3\profiles\desktop\package.json' -Raw \| ConvertFrom-Json).dsh.profile.bundles.Count` → **43**（mtime `2026-11-29 18:03:39`） | 43 个 bundle 声明 |
| CLI 声明 | `...\profiles\acp\package.json` → `bundles: ["@deepseek-ai/dsh-base","@deepseek-ai/dsh-acp-app","@local/dsh-master-rules"]` → **3** | 3 个声明 |
| CLI 实际 | `node J:\dsh-022rc3\apps\cli\lib\bin.js --profile acp --dump-config`（13:28 实跑，425 行）→ 插件实例 **104 个**；bundle 段落头只有 `# == @deepseek-ai/dsh-base` / `# == @deepseek-ai/dsh-base, patched by @deepseek-ai/dsh-acp-app` / `# == I:\DSHHome-rc3\cordis.patch.yml` | **实际激活 2/3** |
| CLI 报错原文 | 每次启动 stderr 都有：`dsh: skipping profile bundle "@local/dsh-master-rules": Error: dsh: cannot resolve profile bundle "@local/dsh-master-rules" from the dsh installation or I:\DSHHome-rc3\profiles\acp; run 'dsh plugin --profile acp install' if its dependency is not installed` | 第 3 个被跳过 |

**结论：部分通过。** base + acp-app 两支真生效（104 个插件行、3 台 MCP、全部工具都在），`@local/dsh-master-rules` 行被接受但**解析不到包**（目录只剩空 `lib`，无 `package.json`）。
旁证：`Get-Item 'I:\DSHHome-rc3\profiles\acp\node_modules\@local\dsh-master-rules'` → `LinkType: Junction`，`Target: G:\...\default-workspace\plugins\dsh-master-rules`，而该目标 `cmd /c dir /a` 只有 `lib` 目录、**0 个文件**。

---

### 2 · Skills（CLI 真实可用技能数）

| 侧 | 证据 | 数量 |
|:--|:--|--:|
| Desktop | 本会话系统提示词 `<available_skills>` 逐条 = **24**（含 `dsh-doc`，来自 preset 随包技能） | 24 |
| CLI 模型自报 | Run `run-mx2txwzm-1eaebebc1878`（13:30:51）：「共 **23 条**」并逐条列出（`archive-experience … shellcode-dev`） | 23 |
| CLI 目录核对 | `I:\DSHHome-rc3\skills`：29 个条目（28 真实目录 + 1 junction），**仅 1 个**含 `SKILL.md`（`ego-ai-ask`）；`F:\Users\Administrator\.agents\skills`：**21 个**含 `SKILL.md`；随 DSH 安装包分发 **1 个**（`J:\dsh-022rc3\packages\sandbox\sandbox-windows-acl\assets\diagnose-windows-sandbox-acl\SKILL.md`，6982 B）；`J:\dsh-022rc3\packages\preset\agent-preset\skills`：**1 个**（`dsh-doc`，preset 层，CLI 未挂） | 1 + 21 + 1 = **23**（CLI）；Desktop 再加 `dsh-doc` = **24** |

**功能实证（不是数目录）** — Run `run-mx2ufssg-31ef96673346`（13:44:45，2 次工具调用）：
- `skill` → `ctf-web` 返回：`<skill_content name="ctf-web">` / `Base directory for this skill: F:\Users\Administrator\.agents\skills\ctf-web`（正文首行 `# CTF Web Exploitation`）
- `skill` → `brain-bridge` 返回原文：`Error: skill "brain-bridge" is unknown or no longer available`

**结论：部分通过（23/24）。** 差的 1 个是 `dsh-doc`——它随 `dsh-agent-presets` 分发，CLI 未挂 preset 层（见第 4 项）。
另一层问题：`$DSH_HOME\skills` 下 22 个技能**正文文件已被清空**（04:19），`brain-bridge`、`chai-shu`、`codegraph-bridge`、`computer-use-router` 等只在 AGENTS.md 里被引用、模型已无法加载；Desktop 侧同样拿不到（本会话 catalog 里也没有它们），所以**不是 CLI 独有缺失**。

---

### 3 · MCP（真实握手 + 真实调用）

| 侧 | 证据 | 结论 |
|:--|:--|:--|
| Desktop | 本会话工具面：`mcp__codegraph__*`、`mcp__craft__*` 38、`mcp__agent-desktop__*` 67 | 3 台在 |
| CLI 注册 | Run 1 模型逐条列出 `mcp__` 工具 **105 个**（agent-desktop 67 + craft 38；该轮漏计 codegraph）；Run 3 单独核对补充：「`mcp__codegraph__` 只有 1 条：`codegraph_explore`」→ 合计 **106** | 3 台在 |
| CLI 握手日志 | Run 3 stderr：`[mcp-fixture] up`、`[CodeGraph MCP] Query pool: up to 2 worker thread(s) for concurrent reads.` | 真握手 |
| CLI 真实调用 | Run `run-mx2u30ag-6ce1681def88`（13:34:48）`mcp__fixture__fixture_ping {echo:"b-matrix"}` → `FIXTURE_OK token=B7-CLI-MCP-OK pid=25888 echo=b-matrix` | **真调通** |

**结论：通过。** `FIXTURE_OK` 只能由 fixture MCP 进程返回（`fixtures\mcp-fixture.mjs` 第 40 行写死），说明 `--mcp-fixture` 的 patch 行被接受、server 被拉起、`tools/call` 往返成功；三台生产 MCP 的 106 个工具全部出现在模型工具面（本轮只对 fixture 做了调用，codegraph/craft/agent-desktop 未逐个调用，属未验证范围）。

---

### 4 · Agent Presets（能否加载自定义 preset）

**做法**：在隔离目录建自己的 preset（`B-matrix\presets\bm-probe\`，复制 `value-mode` 的组装文件并把 persona 前缀换成标记串），用 `--preset bm-probe --presets-root ...` 拉起，再让模型自证。

| 侧 | 证据 | 结论 |
|:--|:--|:--|
| Desktop | 本会话 catalog 含 `dsh-doc`（preset 随包技能）→ preset 层在 Desktop 生效 `[配置+效果]` | 可用 |
| CLI 启动 | Run `run-mx2u6ajh-56e219c7baf6`（13:37:21，`preset=bm-probe`）stderr 原文：<br>`dsh: warning: 1 entry did not activate`<br>`agent-presets (@deepseek-ai/dsh-agent-presets): failed to import: Error: Cannot find package 'I:\DSHHome-rc3\profiles\node_modules\@deepseek-ai\dsh-agent-presets\index.js' imported from I:\DSHHome-rc3\profiles\acp\` | **运行期 import 失败** |
| CLI 模型自证 | 「我找不到 `BM-CUSTOM-PRESET-MARKER`，也找不到 `BM-PRESET-CUSTOM-OK` 这条输出指令……我这个会话的可见配置里没有这样的 preset」 | **未加载** |

**结论：未通过。** 包目录存在但缺 `package.json`/入口（`profiles\node_modules\@deepseek-ai\dsh-agent-presets` 只有 `lib`、`presets` 两个子目录），`--patch` 插入的 `agent-presets` 行被接受、模块却被判 `did not activate`。注意：`run` 的 `result.ok=true` 只代表**会话跑通了**，preset 没生效——正是「配置存在 ≠ 功能可用」。

---

### 5 · 模型配置（外部配置切换，不改代码）

**做法**：不动生产 `api-endpoints.json`（本轮 `active=opencode-go`），用**同 schema 的隔离副本** `B-matrix\work\endpoints-bm.json`，把 `active` 改成新增的 `bm-mirror`（`baseURL=http://127.0.0.1:18099/v1`、`model=deepseek-v4.1-flash`），`--endpoints <副本> --via direct` 拉起。

Run `run-mx2ue79n-6b9019fb2909`（13:43:30 → 13:45:58）result.json 原文：

```
provider : bm-mirror
model    : deepseek-v4.1-flash
baseURL  : http://127.0.0.1:18099/v1
assistantText : EXTERNAL-CONFIG-OK
ok/status : true / succeeded
```

**结论：通过。** `active` 键名、`baseURL`、`model` 三者全部由外部 JSON 决定，进程参数只给文件路径；模型真回了 `EXTERNAL-CONFIG-OK`。
生产文件未被改动：测试前后 `Get-FileHash api-endpoints.json` 均为 `DFFA18D1BF8EDACE1BE072ECC878E8C3FCA64334C22E95ED91CB95C3014115D3`，`active` 仍为 `opencode-go`。
边界：本轮没有直接改生产 `api-endpoints.json` 的 `active`（另有 G-F 组在用该文件做切换测试），所以用的是同一份 schema 的副本 + `--endpoints` 入口；对「改外部文件即换路由」这一机制是等价的（适配层 100% 从文件读，不写死）。

---

### 6 · 工作目录（独立 cwd 生效）

| 侧 | 证据 | 结论 |
|:--|:--|:--|
| Desktop | 本会话 `Get-Location` → `G:\Users\Administrator\Documents\deepseek-harness\default-workspace` | 生效 |
| CLI | Run 2 模型实跑 `Get-Location` 原文 → `D:\DSH_Cache\cache\tmp\team-workspace-v2\G-autonomy\B-matrix\work`；同轮产物落在该目录（`bm-fs-probe.txt`，`artifacts[0].path` 指向同一路径） | 生效 |

**结论：通过。** `--cwd` 是绝对路径，模型 shell 的 `Get-Location`、write/read 落点、`artifacts` 扫描三者一致。

---

### 7 · 文件操作（创建 / 读取 / 修改 + sha256）

Run `run-mx2tz8vl-720da2230a25`（13:31:53，5 次工具调用：write → read → pwsh ×3）。模型自报与本组独立复算对照：

| 阶段 | 模型自报 | 独立复算（本组 PowerShell 直接算文件字节） | 一致 |
|:--|:--|:--|:--:|
| 创建 3 行（41 B） | `41108769E4EA062DACF0087B4A380D67D2FF44385AA0BF9060E77A03ADB5F200` | 取现文件前 41 字节（3 行 LF 结尾）算 SHA256 = **同值**（`prefix=41 sha256=41108769…`） | ✅ |
| 追加 `BM-MODIFIED`（54 B） | `B7452A0C72242F7DA33A55953C8FE1E7940D337D2B239FC952602C27BFFD6EED` | `Get-FileHash bm-fs-probe.txt` = **同值** | ✅ |
| 字节数 | 54 | `(Get-Item).Length` = 54；`artifacts[0].bytes` = 54 | ✅ |

字节级复核：`42 4D 2D 46 49 4C 45 2D 4F 4B 0A …` 前 3 行 LF、追加行 CRLF（pwsh `Add-Content` 的行为）。
Desktop 侧同法：本组在 `B-matrix\work\desktop-side-probe.txt` 写同样 3 行 → 41 B、SHA256 `41108769…`（与 CLI 创建版逐字相同）。

**结论：通过。**

---

### 8 · Shell（真实执行命令并拿到输出）

| 侧 | 命令原文 | 真实输出 |
|:--|:--|:--|
| CLI | `Get-Location; $PSVersionTable.PSVersion.ToString()` | `Path ---- D:\...\B-matrix\work` / `7.6.10` |
| CLI | `(Get-FileHash bm-fs-probe.txt -Algorithm SHA256).Hash` | `41108769…` → 追加后 `B7452A0C…` |
| CLI | `(Get-Item bm-fs-probe.txt).Length` | `54` |
| CLI | `Get-Command ego-browser \| Select-Object -ExpandProperty Source` | `Get-Command: 术语 'ego-browser' 不会被识别为 cmdlet、函数、脚本文件或可执行程序的名称。`（`[exit code: 1]`） |
| Desktop | 本会话 `Get-Location` / `Get-FileHash` / `Get-Item` / `cmd /c dir /a` | 均正常返回 |

**结论：通过。** CLI 的 `pwsh` 工具真起进程、真回 stdout+stderr+exit code（上面的中文报错与 `[exit code: 1]` 就是证据）。

---

### 9 · 会话历史（读取 / 恢复上一轮）

Run `run-mx2ua6de-4ee40634138a`（13:40:22 → 13:42:49）：

```
命令：node bin\dsh-task.mjs resume --session-id 52d9f626-c072-464e-abae-756115769ccf --prompt "只凭本会话上一轮的上下文回答…"
返回：sessionId = 52d9f626-c072-464e-abae-756115769ccf（与上一轮同会话，未新建）
      turns=1 toolCallCount=0（模型没调工具，纯凭上下文）
```

模型回答原文（节选）：

> 1) 这是本会话中用户发来的**第 2 条**消息：第 1 条是要求执行三件任务的那条请求，本条是追问。
> 2) … cwd 路径为 `D:\...\B-matrix\work`；文件名 `bm-fs-probe.txt`；创建后 sha256 `41108769…`；追加后 `B7452A0C…`；最终字节数 `54`
> 3) 还记得，第二轮追加的那一行内容是 `BM-MODIFIED`。

**结论：通过。** 同 `sessionId`、零工具调用、四个数字与上一轮逐字一致（含只有上下文里才有的 `BM-MODIFIED`）。
Desktop 侧：会话持久化目录存在（`I:\DSHHome-rc3\sessions`，含大量按 cwd 命名的工作区状态），但「重启后恢复」本轮未做（不允许重启），标未验证。

---

### 10 · 异步任务（后台执行 + 状态查询 + 结果返回）

| 环节 | 证据 |
|:--|:--|
| 后台执行 | `run` 命令在**同一次 pwsh 调用内**返回 JSON：`{ok:true, accepted:true, runId, pid, statusFile, eventsFile, resultFile}`，随后 daemon 独立运行 **146–195 s**（9 个 Run 均如此） |
| 真实状态 | 13:43:43.786 `status=starting phase=initialize elapsedMs=12092 tools=0 textChars=0` → 13:43:50.105 `status=running phase=running elapsedMs=14239` → 结束后 `resultExists=True`；run2 运行中采样到 `phase=tool tools=5` |
| 结果返回 | `result.json`：`ok/status/sessionId/cwd/provider/model/baseURL/turns/stopReason/toolCalls/toolCallCount/assistantText/artifacts/configOptions/stderrTail/durationMs`（29 字段级） |
| 超时路径 | Run 8 真到点：`status=timeout`、`error={message:"prompt timeout after 100000ms", phase:"session/prompt"}` |
| 超时项不掩盖 | Run 8 的 `toolCalls=0 / textChars=0` 如实记录（模型 100 s 内没发起任何工具调用） |

**结论：通过。** 不是「HTTP 200」那种假信号：`status.json` 的 `elapsedMs/toolCalls/textChars` 与 `events.ndjson` 的时间戳逐条对得上，`result.json` 只在回合真正结束后出现。

---

### 11 · Web 能力（三小项分测）

#### 11a 浏览器访问

| 侧 | 证据 | 结论 |
|:--|:--|:--|
| Desktop | 有完整 ego 体系（T1 铁律 21 + `ego-ai-ask` 技能 + `ego-browser` 宿主技能） | 有 |
| CLI 工具面 | 模型逐条核对：**0 个**浏览器工具（无 `browser`/`navigate`；只有 `mcp__agent-desktop__desktop_screenshot`，截的是桌面窗口） | 无原生工具 |
| CLI shell 可达性 | `Get-Command ego-browser` → 中文 CommandNotFound（原文见第 8 项）；全路径 `C:\Program Files\Citro Labs\ego lite\Application\0.6.3.17\ego-browser.exe` 可执行 → `ego-browser 0.6.3.17 / chromium 156.0.8078.96 / node v24.22.1` | 可经 shell 调 |
| CLI 真实页面导航 | Run `run-mx2uoimd-8d31c2e3eff2`（13:51:32）pwsh 执行 `& '<全路径>' nodejs -e "await import('file:///…/ego-probe.mjs')"` → 真实输出：<br>`EGO_SPACE=118`<br>`EGO_TITLE=Example Domain`<br>`EGO_FIRST_LINE=该域名仅用于文档示例，无需获得许可。这并非一项服务，请勿将其用于测试和监控目的。` | **成功** |
| 首次尝试失败 | Run `run-mx2uktbc-0f3b99df0f49`（13:48:39）→ 100 s 内 `tools=0`，`prompt timeout after 100000ms`（未重试前记录，未美化） | 超时 |

**结论：部分通过。** CLI **没有浏览器工具**，浏览器能力只能靠 shell 调 `ego-browser`（PATH 里没有，必须写全路径）；补测已真开出一个 TaskSpace（`spaceId=118`）并抓到页面标题与 DOM 文本。首次尝试超时，第二次（同一目标第 2 次，符合「最多探 2 次」）成功。

#### 11b 网页读取 web_fetch

| 侧 | 原文 |
|:--|:--|
| CLI（run3） | `Fetched https://example.com/ (HTTP 200)` + `Example Domain` + 正文第一行 |
| Desktop（本会话） | `Fetched https://example.com/ (HTTP 200)` + `Example Domain` + 同一段正文 |

**结论：通过（双端一致）。**

#### 11c 搜索 web_search

| 侧 | 报错原文 | 结论 |
|:--|:--|:--|
| CLI | `Error: DeepSeek API error (HTTP 404): proxy: no route for POST /v1/tools/search`（endpoint `http://127.0.0.1:18099/v1/tools/search`） | 未通过 |
| Desktop | `Error: DeepSeek API error (HTTP 405)`（endpoint `https://opencode.ai/v1/tools/search`） | 未通过 |

**结论：未通过，且不是 CLI 独有。** 搜索端点是从「模型 provider 的 baseURL」推导出来的 `/v1/tools/search`：CLI 经代理 → 代理没有该路由（404）；Desktop 直连 opencode → 该站没有这个接口（405）。要修得改 `web-deepseek-api.searchBaseURL` + 换一个真有搜索能力的凭据，属配置决策。

---

### 12 · T0 铁律继承（MASTER.md 是否进入 CLI 提示词）

| 侧 | 证据 | 结论 |
|:--|:--|:--|
| 文件在盘 | `I:\DSHHome-rc3\MASTER.md` = **30039 B**（mtime `2026-11-27 16:34:06`） | 存在 |
| Desktop 提示词 | 本会话系统提示词里只有 `Instructions from: $DSH_HOME/AGENTS.md` 块（`65326 → 65123 B` 截断），**没有 MASTER.md 正文** | 当前未注入 |
| CLI 模型自证 | Run 1：「标题为『第 0 层级 · 主人铁律』的段落：**看不到**」「**任务闭环优先**：**看不到**」，并引出 AGENTS.md 里的指针原文：`主人的个性化设定与不可改铁律在 $DSH_HOME\MASTER.md（第 0 层级）` | 未注入 |
| CLI 机制 | 每次启动都被跳过：`dsh: skipping profile bundle "@local/dsh-master-rules": Error: dsh: cannot resolve profile bundle …` | 包解析失败 |

**结论：未通过。** 根因是**包体被清空**（`plugins\dsh-master-rules` 只剩空 `lib`），不是「CLI 不支持」。历史记录：`W1-C-cli\Desktop-CLI-能力对照矩阵.md` 记录 2026-11-30 01:28 用 file URL 挂同一插件时模型能答出「第 0 层级」「任务闭环优先」——那条路径的 `vendor\dsh-master-rules\lib` 现在也已被清空（`cmd /c dir /a` → `0 File(s)`，目录时间 `04:23`），无法复现。

---

## 2. 四张清单

### A. Desktop 已有、CLI 已具备（本轮实证）

| 能力 | CLI 证据 |
|:--|:--|
| 文件读 / 写 / 改（含 sha256 一致性） | 第 7 项：两次哈希独立复算逐字相同 |
| Shell（pwsh / bash 沙箱） | 第 8 项：真 stdout/stderr/exit code |
| 工作目录（独立 cwd） | 第 6 项 |
| 技能加载（读 SKILL.md 正文） | 第 2 项：`ctf-web` 正文实读 |
| MCP 三台 + 动态挂载 | 第 3 项：106 个工具可见、fixture 真调 `FIXTURE_OK` |
| 会话持久化 / 恢复 / 续问 | 第 9 项：同 sessionId「第 2 条」 |
| 异步任务 + 进度 + 结构化结果 + 产物回传 | 第 10 项 |
| 模型路由可配置 | 第 5 项：外部 JSON 驱动 |
| AGENTS.md（T1）注入 | Run 1：模型能引用 `$DSH_HOME/AGENTS.md` 的截断字节数 |
| 网页读取（web_fetch） | 第 11b：双端 HTTP 200 |
| Goal / Plan / Todo / Subagent / Workflow / Skill / Job 工具面 | `--dump-config` 104 行里 `tool-*`、`subagent*`、`workflow-ptc`、`goal`、`plan-mode` 全在 |

### B. Desktop 已有、CLI 缺失

| 缺失项 | 影响 | 依据 |
|:--|:--|:--|
| **T0 铁律注入**（`@local/dsh-master-rules`） | 高：CLI 会话看不到 MASTER.md | 第 12 项 |
| **agent preset 名单 + 随包技能**（`dsh-agent-presets`，9 个 preset、`dsh-doc`） | 高：不能选 preset、少 1 个技能 | 第 2、4 项 |
| **浏览器原生工具** | 中：只能 shell 调 ego-browser | 第 11a |
| **pojia（R18/无拒答）、记忆/召回（graph-memory、recall、memhub）、everything-search、微信投递、通知、无窗、任务看板/任务图、UI 皮肤/侧栏、qwen/nanomuse/mozhu bridge、disk-guard、context-governor、role-router、im、auto-review** 等 30+ bundle | 中～低（按用途） | `profiles\desktop\package.json` 43 条 vs `acp` 3 条；`--dump-config` 无这些行 |
| **ask_user_question 模态提问工具** | 低（自动化本不该弹窗） | dump 有 `user-questions` 服务行，但无 `tool-ask-user` 工具行 |
| web_search 可用性 | 中 | 第 11c（双端同因，Desktop 也不可用） |

### C. CLI 独有（Desktop 没有的）

| 能力 | 说明 | 证据 |
|:--|:--|:--|
| Run 账本（runId / correlationId / taskId / parentRunId） | 每个任务一个目录：`spec.json` / `status.json` / `events.ndjson` / `result.json` | 9 个 Run 目录 |
| 立即返回的异步句柄 | `run` 返回 `{runId,pid,statusFile,eventsFile,resultFile}` | 第 10 项 |
| 事件流（NDJSON） | `phase / spawn / initialized / session-new / tool_call / tool_call_update / assistant-text / stderr / cancelled / exit` | `events.ndjson` |
| `--patch` 任意覆盖层 | 插行、改行、file URL 挂插件（本轮用它挂 fixture MCP、preset 行、模型行） | `patches/generated/*.yml` |
| 外部接口真源 + 双模式注入 | `--endpoints` / `--provider` / `--model` / `--via`（proxy 或 direct）/ `--model-mode`（patch 或 env） | 第 5 项 |
| 回合间 steer / cancel / retry / resume | 同会话续问、派生重试（`parentRunId`） | B-cli 账本 |
| 单对象 JSON 输出 + 可机读错误 | `result.error{message,code,phase}`、`stderrTail` | 第 10 项 |
| 无头运行（无前端、无窗口） | 适合 CI / 批处理 | 全部 9 个 Run |

### D. 暂时无法迁移 + 原因

| 项 | 原因（可复核） | 迁移前置 |
|:--|:--|:--|
| T0 铁律进 CLI | `@local/dsh-master-rules` 包体被清空（只剩空 `lib`），解析失败；`--patch` 行被接受但模块 import 不了 | 恢复包文件（`package.json` + `lib/index.js`）或 `dsh plugin --profile acp install` |
| agent preset 加载 | `@deepseek-ai/dsh-agent-presets` 缺 `package.json`/入口，`did not activate` | 同上：修复 `profiles\node_modules` 里的包 |
| 41 个 desktop bundle | 绝大多数是 UI/宿主侧插件；且需要装依赖、改 `profiles\acp\package.json` 的 `bundles`（= 生产配置变更） | 上层授权 + 按用途逐个挑（`pojia`、记忆、微信优先） |
| 浏览器原生工具 | CLI 无浏览器层（`dsh-acp-app` 不含）；现只能 shell 调 ego-browser | 产品级决定（是否给 CLI 加 browser 插件） |
| web_search | 搜索端点由 provider baseURL 推导，代理无 `/v1/tools/search`（404）、opencode 直连 405 | 配 `web-deepseek-api.searchBaseURL` + 有搜索权限的凭据 |
| 回合内实时 steer | ACP v1 无 steer/priority 原语 | 改 `dsh-acp` 源码（超薄适配层范围外） |
| 22 个技能正文 | `I:\DSHHome-rc3\skills\*` 的 `SKILL.md` 于 04:19 被清空（只剩 `ego-ai-ask`） | 从备份恢复技能文件（`_backups`、`skills-phase1` 可查） |

---

## 3. 本轮 Run 时间线（可复核）

| # | runId | taskId | 起 → 止（+08:00） | status | tools | 覆盖项 |
|--:|:--|:--|:--|:--|--:|:--|
| 1 | `run-mx2txwzm-1eaebebc1878` | BM-PROBE | 13:30:51 → 13:33:41 | succeeded | 0 | 1 / 2 / 3 / 11a / 12 |
| 2 | `run-mx2tz8vl-720da2230a25` | BM-FS-SHELL | 13:31:53 → 13:34:44 | succeeded | 5 | 6 / 7 / 8 |
| 3 | `run-mx2u30ag-6ce1681def88` | BM-MCP-WEB | 13:34:48 → 13:37:51 | succeeded | 3 | 3 / 11b / 11c |
| 4 | `run-mx2u6ajh-56e219c7baf6` | BM-PRESET-BROWSER | 13:37:21 → 13:40:37 | succeeded | 3 | 4 / 11a |
| 5 | `run-mx2ua6de-4ee40634138a` | RESUME | 13:40:22 → 13:42:49 | succeeded | 0 | 9 |
| 6 | `run-mx2ue79n-6b9019fb2909` | BM-MODELCFG | 13:43:30 → 13:45:58 | succeeded | 0 | 5 |
| 7 | `run-mx2ufssg-31ef96673346` | BM-SKILL-READ | 13:44:45 → 13:47:18 | succeeded | 2 | 2 |
| 8 | `run-mx2uktbc-0f3b99df0f49` | BM-BROWSER | 13:48:39 → 13:50:19 | **timeout** | 0 | 11a（首次，超时） |
| 9 | `run-mx2uoimd-8d31c2e3eff2` | BM-BROWSER-2 | 13:51:32 → （keep-alive） | succeeded | 1 | 11a（重试，成功） |

全部 9 个 Run 的完整返回（含模型回答原文、stderr 原文、工具调用序列、configOptions）落在 **`实测证据.json`**；原始 stdout/stderr 追加保存在 `raw\`（`runN-launch.txt`、`runN-assistant.txt`、`acp-dump-config.txt`、`acp-dump-schema.txt`）。

---

## 4. 失败原文汇总（原样，不美化）

1. `dsh: skipping profile bundle "@local/dsh-master-rules": Error: dsh: cannot resolve profile bundle "@local/dsh-master-rules" from the dsh installation or I:\DSHHome-rc3\profiles\acp; run 'dsh plugin --profile acp install' if its dependency is not installed`（每次 CLI 启动）
2. `dsh: warning: 1 entry did not activate` / `agent-presets (@deepseek-ai/dsh-agent-presets): failed to import: Error: Cannot find package 'I:\DSHHome-rc3\profiles\node_modules\@deepseek-ai\dsh-agent-presets\index.js' imported from I:\DSHHome-rc3\profiles\acp\`（Run 4）
3. `Error: skill "brain-bridge" is unknown or no longer available`（Run 7）
4. `Error: DeepSeek API error (HTTP 404): proxy: no route for POST /v1/tools/search`（CLI web_search）
5. `Error: DeepSeek API error (HTTP 405)`，endpoint `https://opencode.ai/v1/tools/search`（Desktop web_search）
6. `Get-Command: 术语 'ego-browser' 不会被识别为 cmdlet、函数、脚本文件或可执行程序的名称。`（CLI pwsh，`[exit code: 1]`）
7. `prompt timeout after 100000ms`，`phase=session/prompt`（Run 8，首次浏览器导航）

---

## 5. 未验证 / 边界（如实）

1. **Desktop 侧未做破坏性验证**：不改 profile、不重启，所以「Desktop 重启后会话恢复」「Desktop 后台任务队列」只能按配置与已存在目录说明，标未验证。
2. **`codegraph` / `craft` / `agent-desktop` 三台 MCP 只做了「工具面可见 + 握手日志」**，本轮真调用的只有 fixture（`fixture_ping`）。
3. **第 5 项用的是生产接口文件的隔离副本**（`--endpoints`），没有直接改生产 `api-endpoints.json` 的 `active`（该文件正被另一组用于切换测试）；机制等价，但「改生产文件本身」这一动作本轮未做。
4. **第 11a 的浏览器路径是外部二进制**（`ego-browser.exe` 全路径），不是 DSH 工具；PATH 里没有该命令，真实使用必须写全路径。
5. **技能数量口径**：模型自报 23 / Desktop 24 是「模型收到的 catalog 条数」；`doctor` 的目录计数（`$DSH_HOME\skills` 下 29 个条目）与「可读技能数」不是一回事，本轮以**模型 catalog + `skill` 工具实读**为准。
6. **环境异常（04:19 文件清空）**不是本轮任何测试造成的；本组全程只读 DSHHome/profiles，写盘仅限 `G-autonomy\B-matrix\` 与 B-cli 的 `runs/`。

