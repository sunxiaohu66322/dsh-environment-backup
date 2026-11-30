# PROJECTS_INDEX · DSH 软件资产总索引

**这是一张导航表，不是备份本体。** 独立项目的源码放在各自的仓库里，本仓库只记录"它在哪、什么状态"。

最后更新：2026-11-30（第二阶段）

---

## 一、仓库总表

| # | 仓库 | 私有 | 内容 | 文件数 | 容量 | 恢复测试 |
|---|---|---|---|---|---|---|
| 1 | [`dsh-environment-backup`](https://github.com/sunxiaohu66322/dsh-environment-backup) | ✅ | DSH 环境本体：指令 / 规则 / profile / 插件 / 技能 / preset / MCP / 模型配置 / 项目源码 | 1,764 | 36.2 MB | ✅ 通过 |
| 2 | [`dsh-local-service-center`](https://github.com/sunxiaohu66322/dsh-local-service-center) | ✅ | 本地服务控制中心 v1.6.0（PyQt6 桌面工具）完整源码 + 状态库 | 553 | 2.2 MB | ✅ 通过 |
| 3 | [`dsh-project-navigation`](https://github.com/sunxiaohu66322/dsh-project-navigation) | ✅ | 项目导航 9180（Python 标准库服务 + Vite/React 原型）源码 + 设计文档 | 126 | 1.8 MB | ✅ 通过 |
| 4 | [dsh-desktop-app](https://github.com/sunxiaohu66322/dsh-desktop-app) | ✅ | **自己调试过的 DSH 桌面端**：上游 0.2.2-rc.3 + 本地 7 处改动的完整 diff / 改后源码 / 构建配置 / 恢复脚本 | 20 | 1.5 MB | ✅ 通过 |

---

## 二、逐项目明细

| 项目 | GitHub 仓库 | 本地源码位置 | 状态 | 最新版本 | 已备份 | 恢复测试 | 与 DSH 的关系 |
|---|---|---|---|---|---|---|---|
| **DSH Desktop 程序本体** | dsh-desktop-app | J:\dsh-022rc3 | 生产在用 | 0.2.2-rc.3 + 本地 7 处改动 | ✅ 20 文件 | ✅ | **本体（程序）** |
| **DSH Desktop 环境配置** | dsh-environment-backup | I:\DSHHome-rc3（profile desktop） | 生产稳定 | DSH 0.22 rc3 | ✅ 1,764 文件 | ✅ | 本体（配置） |
| **DSH CLI（ACP）** | 同上 `cli/` | `I:\DSHHome-rc3\profiles\acp` | 未验收，仅配置层 | — | ⚠️ 只有 4 个配置文件 | ✅（配置层） | 本体（建设中） |
| **本地服务控制中心** | `dsh-local-service-center` | `G:\…\default-workspace\本地服务控制中心` | 生产在用 | **v1.6.0**（`app/paths.py`） | ✅ 553 文件 | ✅ | 生态入口：DSH 相关服务的启停 / 端口门牌 / 资产台账 |
| **项目导航** | `dsh-project-navigation` | `G:\…\default-workspace\项目导航` | 生产在用（9180 + 公网） | 见 `NAV_CURRENT_STATE.md` | ✅ 126 文件 | ✅ | 生态：长期项目的状态总线 |
| **真贾维斯 / G-autonomy** | `dsh-environment-backup` → `projects/jarvis-autonomy/` | `G:\…\default-workspace\真贾维斯` | 阶段交付（第二/三阶段） | 见各交付 md | ✅ 147 文件 | ✅ | 直接关联：CLI/Desktop 能力矩阵、ACP 打通、OMB 接管 |
| **T16 目标校准** | 同上 → `projects/jarvis-autonomy/G-autonomy/T16-calibration/` | `…\真贾维斯\G-autonomy\T16-calibration` | 有代码 + 基线 | `goal-baseline.json` | ✅ | ✅ | 关联：DSH 目标校准插件的前身 |
| **任务图谱（9134）** | `dsh-environment-backup` → `projects/task-graph/` | `G:\…\default-workspace\任务图谱` | 生产在用 | — | ✅ 72 文件（不含 graph.db） | ✅ | 关联：任务状态机，与 task-board 只读镜像 |
| **任务地图（xmind）** | 同上 → `projects/task-graph/*.xmind` | 同上 | 在用 | — | ✅ 2 份 xmind + 约定文档 | ✅ | 关联：给人看的进度节点图 |
| **OpenMausBot（OMB）中继** | 同上 → `projects/jarvis-autonomy/relay/` | `…\真贾维斯\relay`（`omb-relay.mjs` 等） | 阶段交付 | — | ✅ 3 个文件 + 交付文档 | ✅ | 关联：外部代理接入与账本 |
| **Plane 集成** | ❌ 未建仓 | 只有研究文档 `p5-arch/V3-01-Plane源码研究.md` | **只有方案，没有源码** | — | ❌ | — | 关联：任务编排外部对接（未实现） |
| **JS 任务编排系统** | ❌ 未建仓 | 未找到独立源码树（相关能力在 `真贾维斯\G-autonomy`） | 未成形 | — | ⚠️ 部分（G-autonomy 已含） | — | — |

---

## 三、刻意没有纳入的东西

| 内容 | 在哪 | 为什么不进 Git |
|---|---|---|
| `sessions/`（9.7 GB）、`attachments/`、`dsh-checkpoint-rewind/`（363 MB） | `I:\DSHHome-rc3` | 历史会话与运行时数据 |
| `graph-memory/`（107 MB）、各 `*.db` | 同上 | 运行时数据库 |
| `.credentials.yaml`（37 KB）、`.env` | 同上 | **凭据，任何情况不入库** |
| `项目导航\data\public\` 601 份快照（10 MB） | 项目导航 | 自动生成的发布产物，可由内部真源重建 |
| `项目导航\bin\cloudflared.exe`（55 MB）、`data\tunnel_token.txt` | 项目导航 | 二进制 + 隧道凭据 |
| `本地服务控制中心\dist\`（exe 打包产物）、`.venv\` | 控制中心 | 构建产物，按 `.spec` 可重建 |
| `_flow_audit/`（219 MB）、`_分析包/`（61 MB） | 项目导航 | 审计与打包中间产物 |
| 拆书车间 / 写书车间 / 报告站 / 通知中继等业务系统 | `G:\…\default-workspace\*` | 属业务项目，不属 DSH 软件资产；后续可各自建仓 |

---

## 四、恢复顺序（换电脑 / 重装）

```
1) git clone dsh-environment-backup        → 恢复 DSH_HOME（指令/规则/profile/插件/技能/preset）
2) git clone dsh-local-service-center      → 恢复服务启停工具（含台账数据）
3) git clone dsh-project-navigation        → 恢复项目状态总线
4) 手工：填凭据（.env / .credentials.yaml）、重建 @local/* junction、pnpm install
5) 逐项验收：见各仓库的 recovery/README 或 README 的「恢复」节
```

DSH 本体（`@deepseek-ai/*`）不在任何仓库里 —— 它由官方安装包 + `pnpm-lock.yaml` 决定。
