# Plugins · 恢复后如何接回 DSH

插件在 DSH 里不是"放进目录就生效"，而是 **profile 的 `node_modules` 里要有指向源码目录的链接，
且 `package.json` 的 `dsh.profile.bundles` 里要列出包名**。恢复时两步都不能漏。

## 1. 本仓库里的插件都是"源码目录"

`desktop/plugins/<name>/` 对应恢复后的 `<插件源目录>/<name>/`。
建议恢复到例如 `G:\...\default-workspace\plugins\`（与原来一致），这样 `pnpm-lock.yaml` 里的
`link:` 路径能直接对上。

## 2. 链接关系（原环境实测，19 条 junction）

`I:\DSHHome-rc3\profiles\desktop\node_modules\@local\` 下：

| 链接名 | 真实目标 |
|---|---|
| `dsh-call-optimize` | `G:\...\plugins\dsh-call-optimize` ⚠️ 源码已丢 |
| `dsh-cognition-meter` | `G:\...\plugins\dsh-cognition-meter` ⚠️ 源码已丢 |
| `dsh-desktop` | `G:\...\plugins\dsh-desktop` ✅ |
| `dsh-everything-search` | `G:\...\plugins\dsh-everything-search` ⚠️ 源码已丢 |
| `dsh-master-rules` | `G:\...\plugins\dsh-master-rules` ✅ |
| `dsh-memhub-search` | `G:\...\plugins\dsh-memhub-search` ⚠️ 源码已丢 |
| `dsh-mozhu` | `G:\...\plugins\dsh-mozhu` ⚠️ 源码已丢 |
| `dsh-nanomuse-bridge` | `G:\...\plugins\dsh-nanomuse-bridge` ✅（仓库里是从 `nanoMuse项目总管` 救回的副本） |
| `dsh-notify` | `G:\...\plugins\dsh-notify` ⚠️ 源码已丢 |
| `dsh-nowindow` | `G:\...\plugins\dsh-nowindow` ⚠️ 源码已丢 |
| `dsh-plugin-pojia` | `I:\DSHHome-rc3\profiles\desktop\pojia` ⚠️ 源码已丢 |
| `dsh-preset-jarvis-lab` | `I:\DSHHome-rc3\profiles\desktop\jarvis-lab` ✅（对应 `desktop/presets/jarvis-lab`） |
| `dsh-preset-liangshen` | `I:\DSHHome-rc3\profiles\desktop\liangshen` ✅ |
| `dsh-preset-value-mode` | `I:\DSHHome-rc3\profiles\desktop\value-mode` ✅ |
| `dsh-recall` | `G:\...\plugins\dsh-recall` ⚠️ 残片 |
| `dsh-scene9136` | `F:\...\WriterX Hermes\dsh-home\profiles\hermes\node_modules\@local\dsh-scene9136` ⚠️ 源码已丢 |
| `dsh-session-shift` | `G:\...\plugins\dsh-session-shift` ⚠️ 残片（主体 `lib/index.js` 在） |
| `dsh-taskgraph-focus` | `G:\...\plugins\dsh-taskgraph-focus` ⚠️ 源码已丢 |
| `dsh-wechat` | `G:\...\plugins\dsh-wechat` ⚠️ 源码已丢 |

## 3. 重建步骤

```powershell
# 1) 把本仓库 desktop/plugins/* 放回插件源目录（例如 G:\...\default-workspace\plugins\）
# 2) 在 profile 目录重建链接（Windows 用 junction，需管理员或开发者模式）
cd $env:DSH_HOME\profiles\desktop
foreach ($p in Get-ChildItem 'G:\...\default-workspace\plugins' -Directory) {
    cmd /c "mklink /J `"node_modules\@local\$($p.Name)`" `"$($p.FullName)`""
}
# 3) 装依赖
pnpm install --frozen-lockfile
# 4) 核对 package.json 的 dsh.profile.bundles 是否列全
```

## 4. 残片说明

`dsh-qwen-bridge`（1 文件）、`dsh-recall`（1 文件）、`dsh-session-shift`（1 文件）
是事故后剩下的残片，**不能直接加载**。详见 `../STATUS.md §3.2`。
它们进仓库是为了"有据可查 + 有主体可续写"，不是为了冒充完整。
