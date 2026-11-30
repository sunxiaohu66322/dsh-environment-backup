# Recovery · 恢复入口

三个入口，各自独立可用：

| 脚本 | 做什么 | 安全设计 |
|---|---|---|
| `restore-desktop.ps1` | 恢复 Desktop 定制资产（指令/规则/脚本/profile/skills/presets/插件源码） | 默认拒绝写真实 `DSH_HOME`；默认不覆盖已有文件 |
| `restore-cli.ps1` | 恢复 CLI（当前只有 ACP profile 配置层） | 同上 |
| `restore-full.ps1` | Desktop + CLI + projects 一次到底，最后自动验收 | 同上 |
| `verify-restore.ps1` | 按 `manifests/file-hashes.json` 逐文件比对 sha256 | 退出码 0/1，可直接进 CI |

## 铁律：先隔离，后生产

```powershell
# 1) 克隆
git clone https://github.com/<OWNER>/dsh-environment-backup.git D:\DSH_Cache\bak
# 2) 恢复到隔离目录（默认行为）
pwsh -File D:\DSH_Cache\bak\recovery\restore-desktop.ps1 -TargetRoot D:\DSH_Cache\restore-test
# 3) 验收
pwsh -File D:\DSH_Cache\bak\recovery\verify-restore.ps1 -TargetRoot D:\DSH_Cache\restore-test
#    期望输出：一致 1233 / 不一致 0 / 缺失 0
```

**不要** `-TargetRoot $env:DSH_HOME` 直接盖生产环境 —— 脚本会拦，`-Force` 是你自己按的，
按之前先确认你有回滚副本。

## 恢复脚本检查什么

- DSH 版本兼容性：脚本不猜版本，恢复后在 DSH 设置里核对（本仓库基线对应 DSH 0.22 rc3 / profile `desktop`）
- 依赖：`node_modules` 不入库，需 `pnpm install --frozen-lockfile`
- 路径：插件用 junction 接回，见 `desktop/plugins/README.md`
- 配置完整性 / 插件与技能加载 / 模型配置 / MCP：`verify-restore.ps1` 管文件指纹，
  加载与功能验证必须真开 DSH 点一遍（清单见下）

## 恢复后的人工验收清单

1. DSH 能起来，`profiles/desktop` 加载成功（不是报错空壳）
2. 插件列表里 19 个 `@local/*` 该有的有、该标缺失的标缺失
3. 技能列表里 30 个 skill 都在，随便打开一个看正文（例：`chai-shu`）
4. 模型 provider 列表与 `settings-legacy.yaml` 一致，发一条消息能回
5. MCP：`codegraph` / `craft` / `agent-desktop` 三个 server 能列出工具
6. 任务图谱服务能起（`projects/task-graph/启动图服务.cmd`）
