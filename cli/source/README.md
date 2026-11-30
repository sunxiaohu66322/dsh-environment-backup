# CLI 适配层源码 —— 待补

本目录**故意为空**。不是漏备份，是**本机没有可备份的 CLI 适配层源码**。

## 已经确认找过的地方（2026-11-30）

| 位置 | 结果 |
|---|---|
| `I:\DSHHome-rc3\profiles\acp\` | 只有 `cordis.patch.yml`（空数组）、`cordis.yml`、`package.json`、`pnpm-workspace.yaml` —— 无源码 |
| `G:\...\default-workspace\` 顶层 | 无 `dsh-task` / `acp-client` / `cli` 相关目录 |
| `I:\DSHHome-rc3\` 顶层 | 无 |
| `J:\dsh-022rc3\`（DSH 本体） | 是官方仓库，不是主人的适配层 |

## 要找的东西

如果主人记得写过，按这些名字找：

- `dsh-task`（任务适配层入口）
- ACP 客户端封装
- Run 账本（run ledger / 任务回传）
- CLI 启动脚本（`dsh.cmd` / `dsh.ps1` / `start-cli.*`）

## 放进来的时候

```
cli/source/           适配层源码
cli/patches/          修复补丁
cli/configs/          配置（ACP profile 已在此）
cli/tests/            自动化测试
cli/reports/          测试报告与能力差异记录
```
