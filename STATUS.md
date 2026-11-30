# 状态 · 已备份 / 缺失 / 未纳入（2026-11-30）

本文件是**如实的账**：备份了什么、没备份什么、为什么、找不回来的东西有哪些。
不写"应该没问题"，不拿空壳冒充恢复。

---

## 1. 事故背景（为什么有缺口）

2026-11-30 04:19 前后，每日清理脚本 `scripts/dsh-cache-clean.py` 在
`D:\DSH_Cache\cache\tmp` 下遇到一个 junction（指向 `J:\dsh-022rc3\node_modules`），
`os.walk(followlinks=False)` 拦不住 Windows junction，脚本顺链接进入代码仓库，
按 `mtime>7天` 删除了文件。同一时期 `I:\DSHHome-rc3\skills` 与多个插件目录被清空。

- 事故已在脚本中修复（四层加固：重解析点剪枝 + realpath 兜底 + 授权白名单 + 全量日志），
  现版本 `dsh-cache-clean.py` 已备份进 `shared/common-assets/scripts/`。
- **被删文件是 `os.remove` 删除，没有回收站副本**；能找回的只有别处的另一份拷贝。

---

## 2. Skills：30 个，全部完整 ✅

`I:\DSHHome-rc3\skills` 已被清空（只剩 `ego-ai-ask` 4 个文件）。
完整副本存在于 **`F:\Users\Administrator\AppData\Roaming\WriterX Hermes\dsh-home\skills`**（348 个文件），
本仓库以它为源恢复，并用 `I:\DSHHome-rc3\skills\ego-ai-ask` 补齐它缺的那个。

| 项 | 数量 |
|---|---|
| 备份的 skill 目录 | 30 |
| 全部带 `SKILL.md` | 30 / 30 |
| 文件数 | 321（317 来自 F: 家 + 4 来自 I: 家的 ego-ai-ask） |
| 体积 | 约 9.6 MB |

明细见 `manifests/desktop-inventory.json` 里 `repo_path` 以 `desktop/skills/` 开头的记录。

## 3. Plugins：桌面端 30 个候选，完整 13、残片 3、上游参考 2、完全缺失 12

判定标准：有 `package.json` 且 `main` 指向的入口文件真实存在 = 完整。

> **2026-11-30 第二阶段更新**：对 17 个缺失项 + 3 个残片做了全盘只读搜索
> （G/F/I/J/D/E/H 盘、历史备份、旧 Git 仓库、npm 官方源、市场包），结论如下。
> 详细证据见 `desktop/plugins/_upstream-reference/README.md` 与 `dshmarket/PROVENANCE.md`。

### 3.1 完整（已备份）

| 插件 | 文件数 | 来源 |
|---|---|---|
| `dsh-context-bridge` | 10 | `G:\...\default-workspace\plugins` |
| `dsh-context-stabilizer` | 9 | 同上 |
| `dsh-desktop` | 4 | 同上 |
| `dsh-injection-probe` | 4 | 同上 |
| `dsh-master-rules` | 3 | 同上 |
| `dsh-model-meter` | 8 | 同上 |
| `dsh-opencode-session-header` | 10 | 同上 |
| `dsh-nanomuse-bridge` | 3 | `G:\...\nanoMuse项目总管\plugins`（**副本，救回的**） |
| `dsh-purge` | 108 | `I:\DSHHome-rc3\plugins` |
| `dsh-purge-community` | 383 | `I:\DSHHome-rc3\plugins-imported` |
| `dsh-our-free-model` | 218 | 同上 |
| **`dshmarket`** | 177 | **npm registry @1.66.8（第二阶段救回，版本与 profile 锁定值完全一致）** |
| `router-laya`（放 `desktop/presets/`） | 26 | `I:\DSHHome-rc3\profiles\desktop\router-laya` |

### 3.2 残片（源码已丢，只剩 1 个文件）

| 插件 | 剩下什么 | 状态 |
|---|---|---|
| `dsh-qwen-bridge` | `test-record.mjs`（测试脚本） | **不可用**，入口 `lib/index.js` 已丢；npm 上无同名包 |
| `dsh-recall` | `lib/log.js`（3,845 B，sha256 `F38D7F26…E981`） | **不可用**；npm 的 `dsh-recall` 各版本都**没有**这个文件 → 同名不同源，不替换 |
| `dsh-session-shift` | `lib/index.js`（91,068 B，sha256 `FB362FF7…C196`） | **可能可用**，缺 `package.json` / `cordis.patch.yml`；npm 最大版本仅 45,798 B → 本地是定制版，不替换 |

### 3.3 上游参考件（同名包，**未证明同源**，单独隔离、不进 bundles）

| 目录 | 版本 | 为什么只作参考 |
|---|---|---|
| `desktop/plugins/_upstream-reference/dsh-everything-search` | 1.0.3 | 同名同功能，id 也一致；但本地是 `link:` 副本，无残留文件可比对 |
| `desktop/plugins/_upstream-reference/dsh-setting-restart` | 1.0.0 | 本地那份是 git 克隆，只剩 `.git`，无工作区文件可比对 |

### 3.4 确认是**另一个项目**、因此拒收（有证据）

| 插件 | npm 同名包 | 拒收证据 |
|---|---|---|
| `dsh-wechat` | 0.17.1 | npm 那个是 iLink bot 桥；本机是「真机驱动微信 + wx_send.py 回读」，profile 注释明确否决 iLink 路线 |
| `dsh-notify` | 0.2.1 | npm 那个 id 是 `dsh-plugin-notify`（Toast）；本机是自建 webhook → 8899 中继 → wx_send.py |

### 3.5 完全缺失（本地与公网都找不到源码，本仓库不含空壳）

`dsh-call-optimize`、`dsh-cognition-meter`、`dsh-memhub-search`、`dsh-mozhu`、
`dsh-nowindow`、`dsh-taskcenter-ui`、`dsh-taskgraph-focus`、`dsh-disk-guard`、
`dsh-notify-center`、`dsh-api-optim`、`pojia`、`dsh-scene9136`

> `dsh-scene9136` 的**插件代码**已丢，但它引用的数据根
> （`G:\…\_WriterX升级-阶段0.5-20261109\_iso\scene9136`，81 个文件 / 537 KB）仍在，
> 配置文件里的 `inkosRoot` 还指向那里 —— 恢复插件后可直接复用。

**已排除的找回途径**（都试过，写下来免得下次重复劳动）：

1. **卷影副本**：`vssadmin list shadows` → 无任何快照，无法恢复。
2. **回收站**：删除用的是 `os.remove`，不进回收站。
3. **`dsh-checkpoint-rewind`（363 MB）**：里面是各会话的工作目录快照，没有插件源码。
4. **`dsh-market\.git`**：pack 里能 `fsck` 出 20 个游离提交，但最新只到 `dshmarket` 1.30.0 时代
   （2026-09-09），远旧于在装的 1.66.8 → 改从 npm 按锁定版本取回。
5. **H:\ 救援目录**（`_DSH清理隔离_20261113-1656`、`AgentBackup_20261031` 等）：是别的项目，无插件。
6. **`@local\*` 的 19 条 junction**：全部指向已被清空的本体，没有独立副本。
7. **`真贾维斯\G-autonomy\P0-recovery\backup-partial\`**：只有当时还能读到的部分插件/技能（已完整备份的 6 个），
   缺失的那 12 个在里面也没有。

## 4. Presets / MCP / 模型配置

| 项 | 状态 |
|---|---|
| Agent Presets | ✅ 5 个（jarvis-lab / liangshen / redteam / unrestricted / value-mode）+ router-laya |
| MCP Server 配置 | ✅ 家级 `cordis.patch.yml`（codegraph / craft / agent-desktop）+ profile 级 63 KB patch 全量 |
| 模型 Provider / 路由 | ✅ `desktop/models/settings-legacy.yaml`（33 KB，只含 `apiKeyEnv` 与 `credentialRef` 引用名，**无明文密钥**） |
| 系统指令 | ✅ `MASTER.md` / `AGENTS.md` / `prompt-inject.md` / `rules/` 全部 |
| 工作流 | ✅ 随 presets 与 `cordis.patch.yml` 一起（无独立工作流目录，未造空壳） |

## 5. 未纳入备份的内容及原因

| 内容 | 体积 | 原因 |
|---|---|---|
| `sessions/` | 9.7 GB | 历史会话，与"恢复环境"无关 |
| `profiles/` 全量 | 1.67 GB | 只取 `desktop` 与 `acp` 两个 profile 的配置层；其余是 node_modules |
| `dsh-checkpoint-rewind/` | 363 MB | 会话检查点 |
| `attachments/` | 162 MB | 附件 |
| `graph-memory/` | 107 MB | 运行时图数据库 |
| `dsh-runtimes/`、`our-free-model/` 引擎分片 | 274 + 269 MB | 二进制运行时 |
| `项目导航/`（387 MB）、`本地服务控制中心/`（459 MB） | — | 独立业务项目，不属 DSH 环境本体；另行备份 |
| `*.safetensors`（router-laya 权重 803 MB） | — | 模型权重，可由 `install.mjs` 重新下载 |
| `.credentials.yaml` / `.env` | — | 密钥，**任何情况下不入 Git** |

## 6. CLI 端

**尚未验收，本仓库只保存 ACP profile 配置层**（`cli/configs/acp/`，4 个文件）。
CLI 适配层源码（dsh-task / ACP 客户端 / Run 账本）在本机未找到独立源码树，
`cli/source/` 为空并在其 README 里写明。待 CLI 验收后增量补入同一仓库。
