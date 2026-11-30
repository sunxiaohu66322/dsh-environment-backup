# `_upstream-reference` · 上游参考件（**不是**原插件）

这里放的是**从 npm 官方源下载的、与丢失插件同名同功能的上游包**。
它们**不是**本机原来装的那份代码，**不得**冒充原件，也**没有**被写进 `dsh.bundle.patch` /
任一 profile 的 `bundles` 列表。

## 为什么放在这里

本机原有插件源码在 2026-11-30 的清理事故中被删除（`os.remove`，无回收站）。
这两个包是唯一还能在公网找到的、功能相近的实现 —— 留一份，
在原件确实找不回来时至少能对照接口、临时顶上。

## 清单

| 目录 | 版本 | 来源 | 同源判定 |
|---|---|---|---|
| `dsh-everything-search` | 1.0.3 | `registry.npmjs.org`，tarball sha256 `1b9f1109…15c3` | **未证明**。同名同功能（Everything 搜索，es.exe 随包），`cordis.patch.yml` 的 id 也是 `dsh-everything-search`；但本地那份是 `link:` 到 `G:\…\plugins\dsh-everything-search` 的本地副本，没有留下可对比的残留文件 |
| `dsh-setting-restart` | 1.0.0 | `registry.npmjs.org`，tarball sha256 `af47ccf8…e904` | **未证明**。本地那份在 `plugins-imported\dsh-setting-restart`，是 git 克隆（残留 `.git`），无工作区文件可比对 |

## 怎么用

只能作为「接口参考 / 应急替代」：

```powershell
# 想真装机时，先看清它是不是你要的那个
cd <profile>\node_modules
mklink /J @local\dsh-setting-restart <本目录>\dsh-setting-restart
```

装之前请对照 profile 里原来的 config 字段，对不上就说明不是同一个插件。

## 明确排除的（有证据说明是另一个项目，没有收进来）

| 插件 | npm 上的同名包 | 排除证据 |
|---|---|---|
| `dsh-wechat` | v0.17.1（iLink bot 桥） | 本机的 `@local/dsh-wechat` 是「真机驱动微信 + wx_send.py 回读确认」，profile 注释写明不用 iLink 非官方协议 —— **实现路线完全不同** |
| `dsh-notify` | v0.2.1（Windows Toast） | 该包 `cordis.patch.yml` 的 id 是 `dsh-plugin-notify`；本机 `@local/dsh-notify` 是自建 webhook 链路（→ 127.0.0.1:8899 中继 → wx_send.py），**不是同一个插件** |
| `dsh-recall` | v0.1.0–0.3.0 | npm 各版本都没有本机残留的 `lib/log.js`（sha256 `F38D7F26…E981`），文件布局不一致 —— 同名不同源 |
| `dsh-session-shift` | v0.2.0–0.3.0 | 本机残留 `lib/index.js` 91,068 B（sha256 `FB362FF7…C196`），npm 各版本最大 45,798 B —— **本地是定制版**，换上游等于降级 |
