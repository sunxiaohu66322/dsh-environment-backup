# CHANGELOG

格式：每次提交写五段 —— **改了什么 / 为什么 / 影响范围 / 验证结果 / 回滚方式**。
只贴最终文件、不留变更记录的提交视为不合格。

---

## [desktop-baseline] 2026-11-30

### 改了什么
首次建立 `dsh-environment-backup` 私有仓库，纳入 Desktop 端定制资产：

- `shared/`：MASTER.md、AGENTS.md、prompt-inject.md、rules/ 全部、scripts/、家级 cordis.patch.yml
- `desktop/profiles/desktop/`：cordis.patch.yml（63 KB）、package.json、pnpm-lock.yaml、pnpm-workspace.yaml
- `desktop/plugins/`：14 个插件（11 完整 + 3 残片）
- `desktop/skills/`：30 个 skill（全部含 SKILL.md）
- `desktop/presets/`：5 个 preset + router-laya（含 Python 服务源码）
- `desktop/models/`：settings-legacy.yaml（已脱敏）
- `desktop/mcp/`：MCP Server 清单与说明
- `cli/configs/acp/`：ACP profile 配置层（CLI 本体尚未验收）
- `projects/jarvis/`、`projects/task-graph/`
- `recovery/`：restore-desktop.ps1、restore-full.ps1、verify-restore.ps1
- `manifests/`：desktop-inventory.json、file-hashes.json、cli-inventory.json

### 为什么
2026-11-30 清理事故（`dsh-cache-clean.py` 顺 junction 进入代码仓库删除文件）暴露了
"定制环境无异地副本"这个单点风险。建立长期可追溯、可恢复的 GitHub 私有备份。

### 影响范围
**只读**。源目录（`I:\DSHHome-rc3`、`G:\...\default-workspace`、`F:\...\dsh-home`）
未做任何写入、删除、移动、重命名。备份为纯副本。

### 验证结果
- 逐文件 sha256 写入 `manifests/file-hashes.json`，共 1233 条
- 重解析点跳过记录 1 条（`任务图谱\web\node_modules` → `I:\react-flow-demo\node_modules`）
- 源目录读取失败 0 条
- 隔离目录克隆 + 恢复测试：见下方"恢复测试"条目

### 回滚方式
删除远端仓库即可，本地环境不受影响（本仓库是副本，不是迁移）。

### 恢复测试（2026-11-30 实跑，不是"应该可以"）

```
git clone https://github.com/sunxiaohu66322/dsh-environment-backup.git final
→ HEAD ee24f48

pwsh -File recovery/verify-restore.ps1
  清单条目: 1233  一致: 1233  不一致: 0  缺失: 0   全部一致 ✅

pwsh -File recovery/restore-full.ps1 -TargetRoot D:\DSH_Cache\restore-verify\target-final
→ 恢复完成，随后自动验收：
  清单条目: 1233  一致: 1233  不一致: 0  缺失: 0   全部一致 ✅
```

首次克隆时曾出现 961 项指纹不符，根因是 checkout 的 CRLF 转换（不是丢文件），
已在提交 `f1fefe7` 用 `.gitattributes`（`* -text`）修掉并重新克隆复验通过。

---

## 模板（下次照这个写）

```
## [标签] YYYY-MM-DD
### 改了什么
### 为什么
### 影响范围
### 验证结果（含实跑命令与输出）
### 回滚方式
```
