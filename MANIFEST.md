# MANIFEST · 备份内容清单

机器可读版本：`manifests/desktop-inventory.json`（逐文件来源路径 + sha256）、
`manifests/file-hashes.json`（只含 repo_path + sha256，验收用）。

基线生成时间：2026-11-30 14:4x（Asia/Shanghai）
总文件数：**1764**（其中 1750 个纳入指纹校验）　总体积：**36.24 MB**（38,000,741 字节）

---

## 1. 分区统计

| 分区 | 内容 | 文件数 |
|---|---|---|
| `shared/instructions` | MASTER.md、AGENTS.md、prompt-inject.md | 3 |
| `shared/agent-rules` | rules/ 全部（10 份正文 + `重启许可.py`） | 10 |
| `shared/common-assets` | scripts/ 6 个 + 家级 cordis.patch.yml、disk-guard.yaml 等 5 个 | 11 |
| `desktop/profiles/desktop` | cordis.patch.yml（63 KB）、package.json、pnpm-lock.yaml 等 | 5 |
| `desktop/plugins` | 15 个插件目录 + `_upstream-reference`（16） | 956 |
| `desktop/skills` | 30 个 skill 目录 | 321 |
| `desktop/presets` | 5 个 preset + router-laya | 41 |
| `desktop/models` | settings-legacy.yaml（Provider/路由注册表） | 1 |
| `cli/configs/acp` | ACP profile 配置层 | 4 |
| `projects/jarvis` | 任务总清单 + 队列 | 2 |
| `projects/task-graph` | 任务图谱源码 + web 面板 + xmind | 72 |
| `projects/jarvis-autonomy` | 真贾维斯 / G-autonomy / T16 目标校准 / OMB 中继 | 147 |

## 2. 来源分布（origin 字段）

| 来源 | 文件数 |
|---|---|
| `F:\Users\...\WriterX Hermes\dsh-home\skills` | 317 |
| `I:\DSHHome-rc3\plugins-imported` | 601 |
| `I:\DSHHome-rc3\plugins` | 108 |
| `G:\...\default-workspace\plugins` | 51 |
| `G:\...\default-workspace`（JARVIS / 任务图谱） | 74 |
| `I:\DSHHome-rc3\profiles\desktop` | 26 |
| `I:\DSHHome-rc3\.agent-presets` | 15 |
| `I:\DSHHome-rc3\rules` | 10 |
| `I:\DSHHome-rc3`（家级配置） | 9 |
| `I:\DSHHome-rc3\scripts` | 6 |
| `I:\DSHHome-rc3\skills`（ego-ai-ask） | 4 |
| `I:\DSHHome-rc3\profiles\acp` | 4 |
| `G:\...\nanoMuse项目总管\plugins` | 3 |

## 3. 分类口径

每条记录带 `kind`：

- `custom` —— 主人自研或深度改造的内容（插件、技能、规则、preset、项目源码）
- `thirdparty` —— 第三方包（`dsh-purge`、`dsh-purge-community`、`dsh-our-free-model`）
- `partial` —— 只剩残片，源码已丢（见 STATUS.md §3.2）
- 官方原生文件（`@deepseek-ai/*`）**不进仓库**，由 `pnpm-lock.yaml` + 官方包管理器重建

## 4. 链接（Junction / Symlink）处理记录

备份全程**只读扫描、不跟随重解析点**。实际遇到并跳过的：

| 路径 | 目标 | 处理 |
|---|---|---|
| `G:\...\default-workspace\任务图谱\web\node_modules` | `I:\react-flow-demo\node_modules` | **跳过**（依赖目录，不备份） |
| `I:\DSHHome-rc3\skills\novel-studio` | `G:\...\_并行施工\C-NovelStudio\novel-studio`（目标为空目录） | 未跟随；改用 F: 家那份真实内容 |
| `I:\DSHHome-rc3\profiles\desktop\node_modules\@local\*`（19 个） | 指向 `G:\...\plugins\*` / `I:\DSHHome-rc3\profiles\desktop\*` | 未跟随；按真源逐个单独备份，并在 `desktop/plugins/README.md` 记录重建方式 |

**没有发生任何源文件删除、移动或重命名。**

## 5. 验收用命令

```powershell
# 逐文件比对 sha256
pwsh -File recovery/verify-restore.ps1 -Root <恢复出来的目录>

# 或手工抽查
(Get-FileHash desktop\skills\chai-shu\SKILL.md -Algorithm SHA256).Hash
```
