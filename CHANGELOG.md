# CHANGELOG

## [stage2-assets] 2026-11-30 —— 第二阶段：抢救插件 + 纳入独立软件

### 改了什么
1. **插件抢救**（全盘只读搜索 G/F/I/J/D/E/H 盘 + npm 官方源 + 旧 Git 仓库）：
   - 救回 dshmarket **1.66.8**（177 文件）—— 版本与 profiles/desktop/package.json 锁定值完全一致，
     放入 desktop/plugins/dshmarket/，附 PROVENANCE.md（tarball sha256 + 判定依据）
   - 收 2 个**上游参考件**（dsh-everything-search@1.0.3、dsh-setting-restart@1.0.0），
     放 desktop/plugins/_upstream-reference/，**未证明同源、不进 bundles**，README 写明
   - 确认 2 个 npm 同名包**是另一个项目**（dsh-notify / dsh-wechat），拒收并留证据
   - 3 个残片（qwen-bridge / 
ecall / session-shift）经哈希与体积比对，判定为本机定制版，
     **不替换上游**
2. **纳入独立软件**：
   - 新建私有仓库 [dsh-local-service-center](https://github.com/sunxiaohu66322/dsh-local-service-center)：553 文件 / 2.2 MB
   - 新建私有仓库 [dsh-project-navigation](https://github.com/sunxiaohu66322/dsh-project-navigation)：126 文件 / 1.8 MB
3. **新增 PROJECTS_INDEX.md**：三个仓库 + 全部 DSH 关联项目的总索引（含未建仓的 Plane / 编排系统）
4. **纳入 真贾维斯**（含 T16 目标校准、G-autonomy 能力矩阵、OMB 中继）→ projects/jarvis-autonomy/，147 文件
5. 更新 STATUS.md：§3 重写为「完整 13 / 残片 3 / 上游参考 2 / 完全缺失 12」，附 7 条已排除的找回途径

### 为什么
第一阶段只覆盖 DSH 环境本体；本阶段补齐可救回的插件资产，并把两个生产中的独立软件纳入版本管理，
形成「环境 + 软件」两层备份体系。

### 影响范围
**只读**。所有源目录零写入、零删除、零移动、零重命名。
两个新仓库的源目录（G:\…\本地服务控制中心、G:\…\项目导航）同样只读；
项目导航\配置.json 的 sync_token 入库时为 <REDACTED>，隧道凭据未入库。

### 验证结果
- 本仓库：1,566 文件 / 35.30 MB，逐文件 sha256
- 密钥扫描：本仓库 0 命中；控制中心 552 文件 0 命中；项目导航 124 文件 0 命中
- 三个仓库均执行：全新克隆 → sha256 全量比对 → 隔离恢复 → 恢复后再次比对，全部通过：

  ```
  dsh-environment-backup  @7fd0a61  清单 1566 / 一致 1566 / 不一致 0 / 缺失 0
    → restore-full.ps1 → 恢复后 1566 / 1566 ✅
  dsh-local-service-center @a4dd2bd  清单 553 / 一致 553 / 0 / 0
    → restore.ps1 → 恢复后 553 / 553 ✅
  dsh-project-navigation   @aef7606  清单 126 / 一致 126 / 0 / 0
    → restore.ps1 → 恢复后 126 / 126 ✅
  ```

### 回滚方式
本仓库 git revert 到 `a538456`（第一阶段终态）；两个新仓库直接删除即可。

---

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