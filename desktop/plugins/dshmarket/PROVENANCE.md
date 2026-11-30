# 来源说明 · dshmarket 1.66.8

| 项 | 值 |
|---|---|
| 包名 / 版本 | `dshmarket` **1.66.8** |
| 来源 | `https://registry.npmjs.org/dshmarket/-/dshmarket-1.66.8.tgz` |
| tarball sha256 | `b2b94cb2c8533a152a5fe93c7f79ec320ec8a241e74d1852ce294f9549588236` |
| 文件数 | 177（已剔除 `node_modules`） |
| 为什么可以确认是同一份 | `I:\DSHHome-rc3\profiles\desktop\package.json` 里写死 `"dshmarket": "1.66.8"`（registry 依赖，不是 `link:`）；`profiles/desktop/node_modules/dshmarket` 已被清空，但**版本号是可核对的硬证据** |

## 背景

- 本地 `I:\DSHHome-rc3\plugins-imported\dsh-market` 是 dshmarket 的一个 git 工作区副本，
  2026-11-30 被清空（只剩 `.git`，`HEAD`/`config` 也没了）。
- 该 `.git` 的 pack 里还能 `fsck` 出 20 个游离提交，但**最新只到 1.30.0 时代（2026-09-09）**，
  远旧于在装的 1.66.8 —— 故不采用，改为按锁定版本从 npm 取回。

## 恢复方式

```powershell
cd $env:DSH_HOME\profiles\desktop
# 两种都可以：
pnpm add dshmarket@1.66.8
# 或用本目录的离线副本：
mklink /J node_modules\dshmarket <本目录>
```

装完在 `package.json` 的 `dsh.profile.bundles` 里确认 `dshmarket` 仍在列。
