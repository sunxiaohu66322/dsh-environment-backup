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

## 3. Plugins：桌面端 19 个自定义/本地插件，完整 11、残片 3、完全缺失 5 ⚠️

判定标准：有 `package.json` 且 `main` 指向的入口文件真实存在 = 完整。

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
| `router-laya`（放 `desktop/presets/`） | 26 | `I:\DSHHome-rc3\profiles\desktop\router-laya` |

### 3.2 残片（只有 1 个文件，源码已丢）

| 插件 | 剩下什么 | 状态 |
|---|---|---|
| `dsh-qwen-bridge` | `test-record.mjs`（测试脚本） | **不可用**，入口 `lib/index.js` 已丢 |
| `dsh-recall` | `lib/log.js` | **不可用**，入口已丢 |
| `dsh-session-shift` | `lib/index.js`（91 KB，主体在） | **可能可用**，缺 `package.json` / `cordis.patch.yml` |

### 3.3 完全缺失（本地已无源码，本仓库不含空壳）

`dsh-call-optimize`、`dsh-cognition-meter`、`dsh-everything-search`、`dsh-memhub-search`、
`dsh-mozhu`、`dsh-notify`、`dsh-nowindow`、`dsh-taskcenter-ui`、`dsh-taskgraph-focus`、
`dsh-wechat`、`dsh-disk-guard`、`dsh-notify-center`、`dsh-api-optim`、`pojia`、
`dsh-scene9136`、`dsh-market`（只剩 `.git`，工作区文件 0 个）

> 说明：`dsh-market` 的 `.git` 里有 pack 文件，理论上能从 git 历史里检出，
> 但那属于"从别人的仓库恢复"，不属于本地源码备份，**未纳入**。

**找回它们的唯一途径**（按优先级）：

1. 这些插件多数是主人自己写的 → 查 `G:\...\default-workspace\_backup-*` 之外的历史备份盘；
2. `dshmarket` 市场安装的（`dsh-disk-guard`、`dsh-notify-center`、`dsh-taskcenter-ui` 等）
   → `pnpm install` 时若 lock 里还有版本号，可重新拉取（见 `profiles/desktop/pnpm-lock.yaml`）；
3. 从正在运行的 DSH 进程内存里 dump —— **不可靠，不建议**。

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
