# DSH 环境备份（Desktop + CLI）

主人的 DeepSeek Harness（DSH）定制环境的长期版本库与恢复来源。
**GitHub 是备份副本，不是迁移理由**——原始环境始终保留在本地。

- 备份对象：`DSH_HOME = I:\DSHHome-rc3`（profile `desktop`）+ 分布在 `G:` / `F:` 的插件与技能源
- 仓库性质：**私有**、只读快照、不含任何密钥
- 当前基线：`desktop-baseline`（2026-11-30）

---

## 1. 仓库结构

```
desktop/                  Desktop 端（已验收，稳定）
  profiles/desktop/       profile 主配置：cordis.patch.yml / package.json / pnpm-lock.yaml
  plugins/                插件源码（15 个目录 + `_upstream-reference/` 上游参考件，见 STATUS.md §3）
  skills/                 全部 Skills（30 个，含 SKILL.md / 脚本 / 资源）
  presets/                Agent Presets（jarvis-lab / liangshen / redteam / unrestricted / value-mode）
                          + router-laya（layered 意图路由，含 Python 服务源码）
  mcp/                    MCP Server 配置说明与清单
  models/                 模型 Provider / 路由配置（已脱敏，只留结构）
cli/                      CLI 端（尚未验收，只有 ACP profile 配置）
  configs/acp/            ACP profile：cordis.patch.yml / package.json
  source/                 适配层源码（当前为空，见 cli/source/README.md）
shared/                   两端共用
  instructions/           MASTER.md（第 0 层级）/ AGENTS.md（第 1 层级）/ prompt-inject.md
  agent-rules/            rules/ 全部规则正文与脚本
  common-assets/          scripts/ + disk-guard.yaml + 家级 cordis.patch.yml + 其它小配置
projects/                 已完成的定制项目源码
  jarvis/                 真贾维斯任务总清单与队列
  jarvis-autonomy/        真贾维斯系统：G-autonomy 能力矩阵 / T16 目标校准 / OMB 中继 / 交付文档
  task-graph/             任务图谱（graph 服务、观察者、xmind 导出、web 面板）
recovery/                 恢复脚本（Desktop / CLI / 完整环境）与恢复说明
manifests/                清单与指纹
  desktop-inventory.json  逐文件：来源路径、大小、sha256、来源类别
  file-hashes.json        逐文件 sha256（验收用）
  cli-inventory.json      CLI 端盘点（当前为空壳状态）
```

> **`PROJECTS_INDEX.md`** 是全部 DSH 软件资产的总索引（三个仓库 + 未建仓项目），先看那张表。
> 独立软件另有两个私有仓库：
> [`dsh-local-service-center`](https://github.com/sunxiaohu66322/dsh-local-service-center)、
> [`dsh-project-navigation`](https://github.com/sunxiaohu66322/dsh-project-navigation)。
> 本仓库**只放索引**，不复制它们的源码。

## 2. 如何恢复（新电脑 / 重装）

**永远先恢复到隔离目录，确认无误再动生产环境。**

```powershell
git clone https://github.com/<OWNER>/dsh-environment-backup.git
cd dsh-environment-backup

# A. 只恢复到沙箱目录（默认行为，安全）
pwsh -File recovery/restore-desktop.ps1 -TargetRoot D:\DSH_Cache\restore-test

# B. 恢复到一个全新的 DSH_HOME（先建好空目录，脚本不覆盖已有文件）
pwsh -File recovery/restore-desktop.ps1 -TargetRoot I:\DSHHome-restore -TargetIsDshHome

# C. 验收：比对指纹
pwsh -File recovery/verify-restore.ps1 -Root D:\DSH_Cache\restore-test
```

恢复后仍需手工完成的三件事（脚本故意不做）：

1. **凭据**：`%DSH_HOME%\.env` 与 `.credentials.yaml` 不在仓库里（见第 3 节），按 `desktop/models/README.md` 重建。
2. **插件链接**：`profiles/desktop/node_modules/@local/*` 是 junction，恢复后需按 `desktop/plugins/README.md` 重新 `pnpm link`。
3. **依赖安装**：`pnpm install`（node_modules 不进 Git）。

## 3. 不进 Git 的东西（以及为什么）

| 排除项 | 原因 |
|---|---|
| `.credentials.yaml` / `.env` / 任何 token、Cookie、私钥 | 即使私有仓库也不允许入库 |
| `node_modules` / `pnpm store` | 可由 `pnpm-lock.yaml` 重建 |
| `sessions/`（9.7 GB）、`attachments/`、`dsh-checkpoint-rewind/` | 历史会话与运行时数据，与"恢复环境"无关 |
| `graph-memory/`、`*.db`、`*.safetensors`、`*.part` | 大型运行时数据库与二进制权重 |
| `*.bak*` / `*.frozen*` | 自动生成的改前副本，噪音 |
| `logs/` / `cache/` / `tmp` | 临时产物 |

`.gitignore` 见根目录；`manifests/desktop-inventory.json` 记录了**实际备份了哪些文件**。

## 4. 版本与标签

| 标签 | 含义 |
|---|---|
| `desktop-baseline` | Desktop 首次完整基线（2026-11-30） |
| `desktop-plugins-restored` | 插件补齐后 |
| `desktop-skills-restored` | 技能补齐后 |
| `cli-baseline` / `cli-verified` | CLI 验收节点 |
| `full-environment-verified` | 两端同时通过恢复测试 |

每次提交必须写清：改了什么 / 为什么 / 影响范围 / 验证结果 / 回滚方式（见 `CHANGELOG.md` 模板）。

## 5. 当前状态与已知缺口

**必读：`STATUS.md`**。2026-11-30 发生过一次清理事故（`dsh-cache-clean.py` 顺着 junction 进入代码仓库删除文件），
导致部分插件与 `I:\DSHHome-rc3\skills` 被清空。本仓库已把**能找回的全部找回**，
找不回的在 `STATUS.md` 里逐条标记为"缺失"，**没有用空壳冒充**。

---

## 6. 四块个性化备份（2026-12-02 增量）

在原有 `desktop/` `cli/` `shared/` `projects/` 之上，补齐四块「本机被升级弄坏后能照仓库恢复」的内容：

| 分区 | 来源 | 文件数 | 体积 | 内容 |
|---|---|---|---|---|
| `dsh-home-f/` | `F:\Users\Administrator\.dsh` | 733 | 18.3 MB | 旧家：AGENTS.md / MASTER.md / prompt-inject.md / cordis.patch.yml / settings-legacy.yaml / disk-guard.yaml / rules / skills / plugins / .agent-presets / memory / skins / task-board |
| `dsh-home-i/` | `I:\DSHHome-rc3` | 421 | 10.2 MB | Desktop 家：同上（与 `desktop/` 分区互补，`desktop/` 是验收过的精选层） |
| `projects/jarvis-view/` | `G:\...\default-workspace\真贾维斯\jarvis-view` | 14 | 1.2 MB | 运行视图（19200/19201）：server.mjs / live-api.mjs / projects-api.mjs / html / vendor |
| `omb/` | `D:\DSH_Cache\cache\tmp\omb-a-isolated` | 101 | 8.8 MB | OMB 总参部：`bots.json`（6 个机器人的名字/角色/soul/模型）、`bots/<id>/`、`workspaces/<id>/`（记忆/技能）、`routines.json`、`config.json` |

### 6.1 一键恢复（3 步）

1. `git clone https://github.com/sunxiaohu66322/dsh-environment-backup.git`
2. 把四个分区原样拷回去：`dsh-home-f\` → `F:\Users\Administrator\.dsh`；`dsh-home-i\` → `I:\DSHHome-rc3`；`projects\jarvis-view\` → `G:\...\真贾维斯\jarvis-view`；`omb\` → OMB 数据目录 `D:\DSH_Cache\cache\tmp\omb-a-isolated`
3. 补三样东西：密钥（`.env`、`.credentials.yaml`、`omb/config.json` 里的 `apiKey` 都是 `REDACTED_SECRET`）、`pnpm install`、插件 junction（`pnpm link`）

### 6.2 本次排除的东西

| 排除项 | 原因 |
|---|---|
| `profiles/`（2.0 GB / 1.7 GB）、`plugins-imported/`（852 MB / 410 MB） | 运行时依赖与缓存，可由 lock 文件重建 |
| `graph-memory/`（101 MB）、`sessions/`、`attachments/`、`dsh-checkpoint-rewind/`、`dsh-usage/`、`dsh-runtimes/` | 运行时数据库与会话数据 |
| `.env*`、`.credentials*`、`*.bak*`、`*.log`、`*.lock`、`*.db*` | 密钥、改前副本、日志 |
| `projects/jarvis-view/access-token.txt`、`ai-feed-key.txt`、`state.json` | 运行凭据与状态 |

### 6.3 本次脱敏（值已替换为 `REDACTED_SECRET`，键名保留）

| 文件 | 处数 | 说明 |
|---|---|---|
| `omb/config.json` | 2 | `openaiCompat.apiKey`、`instances.opencode0.config.key` |
| `projects/jarvis-autonomy/.../work/endpoints-bm.json` | 1 | `opencode-go.apiKey` |
| `dsh-home-f/memories/modsearch-installation-20260906.md` | 1 | 示例配置里的 `apiKey` |
| `dsh-home-i/memories/modsearch-installation-20260906.md` | 1 | 同上 |

扫描方式：正则匹配 `ghp_` / `github_pat_` / `gh[ousr]_` / `sk-` / `AKIA` / `AIza` / `xox?-` / `-----BEGIN ... PRIVATE KEY-----` / `"apiKey": "…"` / 40 位以上十六进制串。
全库最终只剩 sha256 指纹（`manifests/*.json` 与插件签名）命中「长十六进制」，那是校验值，不是密钥。
