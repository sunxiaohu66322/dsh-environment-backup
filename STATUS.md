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

## 3. Plugins：29 个目录 —— 完整 26、残片 2、原始空壳 1

判定标准：有 `package.json`、入口文件真实存在、`node --check`/语法通过 = 完整。

> **2026-11-30 第二阶段抢救结果**：原本判"完全缺失"的 12 个，**11 个已逐字还原**。
> 两条通道见 `desktop/plugins/RECOVERY-20261130.md`：
> ① 旧家 `F:\Users\Administrator\.dsh` 里还留着完整副本；
> ② 从 DSH **会话存档**（`session.v4.jsonl.zstd`）里把 `write`/`edit` 调用按时间重放。

### 3.1 完整（26 个）

| 插件 | 版本 | 文件 | 来源 |
|---|---|---|---|
| `dsh-context-bridge` | 1.0.0 | 10 | 一阶段（本地 G 盘源） |
| `dsh-context-stabilizer` | 0.1.0 | 9 | 一阶段 |
| `dsh-desktop` | 1.0.0 | 4 | 一阶段 |
| `dsh-injection-probe` | 0.1.0 | 4 | 一阶段 |
| `dsh-master-rules` | 1.0.0 | 3 | 一阶段 |
| `dsh-model-meter` | 0.1.0 | 8 | 一阶段 |
| `dsh-opencode-session-header` | 0.1.0 | 10 | 一阶段 |
| `dsh-nanomuse-bridge` | 0.1.0 | 3 | 一阶段（副本救回） |
| `dsh-purge` | 1.1.71 | 108 | 一阶段 |
| `dsh-purge-community` | 1.7.25 | 383 | 一阶段 |
| `dsh-our-free-model` | 2.9.1 | 218 | 一阶段 |
| `router-laya`（在 `desktop/presets/`） | — | 26 | 一阶段 |
| `dshmarket` | 1.66.8 | 178 | **二阶段**：npm 锁定版本 |
| `dsh-notify-center` | 0.2.2 | 87 | **二阶段**：旧家完整副本 |
| `dsh-disk-guard` | 0.1.0 | 15 | **二阶段**：旧家（已排 node_modules） |
| `pojia`（`@local/dsh-plugin-pojia`） | 2.1.0 | 8 | **二阶段**：旧家 |
| `dsh-setting-restart` | 1.0.0 | 10 | **二阶段**：旧家 |
| `dsh-qwen-bridge` | 0.1.0 | 13 | **二阶段**：旧家 + 会话补脚本 |
| `dsh-call-optimize` | 1.0.0 | 6 | **二阶段**：会话存档重放 |
| `dsh-cognition-meter` | 0.1.0 | 3 | **二阶段**：会话存档重放 |
| `dsh-everything-search` | **1.4.0** | 5 | **二阶段**：会话存档重放（本机原版，比 npm 的 1.0.3 新） |
| `dsh-memhub-search` | 1.0.0 | 5 | **二阶段**：会话存档重放 |
| `dsh-mozhu` | 1.0.0 | 5 | **二阶段**：会话存档重放 |
| `dsh-notify` | 1.0.0 | 3 | **二阶段**：会话存档重放（本机 webhook 版） |
| `dsh-nowindow` | 0.1.0 | 8 | **二阶段**：会话存档重放 |
| `dsh-taskcenter-ui` | 0.1.0 | 16 | **二阶段**：会话存档重放（含 92 KB client） |
| `dsh-taskgraph-focus` | 1.0.0 | 5 | **二阶段**：会话存档重放 |
| `dsh-wechat` | 1.0.0 | 5 | **二阶段**：会话存档重放（真机驱动版） |

> 语法验证：本轮回捞的 11 个会话重放插件，入口文件 `node --check` **全部通过**。

### 3.2 残片（2 个）

| 插件 | 有什么 | 缺什么 |
|---|---|---|
| `dsh-session-shift` | `lib/index.js`（91 KB 主体）+ 6 个验证脚本 | 缺 `package.json` / `cordis.patch.yml`，**装不回去** |
| `dsh-recall` | 只剩 `lib/log.js`（3,845 B） | 入口、package.json、其余全部；npm 同名包是**另一个项目**（无此文件） |

### 3.3 原始空壳（1 个，本来就没实现）

| 插件 | 事实 |
|---|---|
| `dsh-api-optim` | `package.json` 实际写的是 YAML、`src/index.ts` 只有一个 `console.log` 的 setup/teardown —— **从来没实现过任何功能**。保留作证据，不要当可用插件。 |

### 3.4 仍然缺失（1 个）

`dsh-scene9136` —— 2026-11-09 在 `profiles\hermes` 下现场新建，代码没进任何会话的 `write` 载荷
（可能用 `pwsh` here-doc 写的，不在回收范围内）。**数据根仍在**：
`G:\…\_WriterX升级-阶段0.5-20261109\_iso\scene9136`（81 文件 / 537 KB），profile 的 `inkosRoot` 仍指向它。

### 3.5 已排除的找回途径（都试过，别再重复）

1. **卷影副本**：`vssadmin list shadows` → 无快照。
2. **回收站**：删除用 `os.remove`，不进回收站。
3. **`dsh-checkpoint-rewind`**：是会话工作目录快照，没有插件源码。
4. **`dsh-market\.git`**：能 `fsck` 出 20 个游离提交，但最新只到 1.30.0 时代 → 改用 npm 锁定版本。
5. **H:\ 救援目录**（`_DSH清理隔离_20261113-1656`、`AgentBackup_20261031`、`WriterXHermes` 安装包）：都是别的项目。
6. **`@local\*` 的 19 条 junction**：全部指向已清空的本体。
7. **npm 同名包**：`dsh-wechat` / `dsh-notify` / `dsh-recall` 经比对**是别的项目**（实现路线或文件布局不符），已拒收；
   `dsh-everything-search` 的 npm 版是 1.0.3，而本机原版是 1.4.0（会话还原），不用 npm 版。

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
