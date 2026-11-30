# G 组 · 基础设施阻断报告

生成：2026-11-30 06:55
状态：**执行通道全部不可用，G 组无法继续做实测**

---

## 一、故障现象（全部为实测，非推断）

| 工具 | 报错原文 |
|:--|:--|
| `pwsh` | `Error: cannot start "pwsh": Cannot find module 'koffi'` |
| `glob` | `ripgrep provider failure`（走子进程，同样缺 koffi） |
| `grep` | 同上 |
| `web_fetch` | `Cannot find package 'J:\dsh-022rc3\packages\web\web-fetch-http\node_modules\undici\index.js'` |
| `web_search` | `HTTP 405` — 模型商已切到 `opencode-go2`，其 base URL `https://opencode.ai/v1` 不提供搜索端点 |
| craft 执行 | `consent_required` — 本会话授权请求被自动拒绝 |
| agent-desktop 启动 | `AMBIGUOUS_TARGET`（node 多实例）／`APP_NOT_FOUND`（pwsh 需绝对路径）／参数未送达（pwsh 启动即退，pid 恒定） |

**仍然可用**：`read` / `write` / `edit`（纯文件层，不依赖子进程）、`desktop_list_apps`。

---

## 二、根因（已定位到具体文件）

DSH 检出目录 `J:\dsh-022rc3` 的依赖安装**不完整**，恰好缺两个第三方包：

```
@deepseek-ai/dsh-win32-process  (package.json:38)  →  "koffi": "3.1.1"     ❌ 未安装
  require stack: J:\dsh-022rc3\packages\subprocess\win32-process\lib\index.js

web-fetch-http                                     →  "undici"             ❌ 未安装
  imported from: J:\dsh-022rc3\packages\web\web-fetch-http\lib\index.js
```

实测确认：

| 路径 | 结果 |
|:--|:--|
| `J:\dsh-022rc3\node_modules\koffi\package.json` | ❌ not found |
| `J:\dsh-022rc3\node_modules\.pnpm\koffi@3.1.1\node_modules\koffi\package.json` | ❌ not found |
| `J:\dsh-022rc3\packages\subprocess\win32-process\node_modules\@deepseek-ai\dsh-lazy-require\package.json` | ✅ 存在（同一目录的 workspace 链接正常） |
| `J:\dsh-022rc3\node_modules\.modules.yaml` | ✅ 存在（5083 行，pnpm 装过） |

**结论：不是整个 node_modules 没了，而是恰好这两个包没装上**（同目录其它依赖都正常）。最可能是 pnpm install 被中断，或 native 包被 `onlyBuiltDependencies` 跳过。

**时间线**：本会话 03:16 时 pwsh 还能正常用（跑过多次 node 测试）；06:53 恢复时已坏。中间 3h31m 无对话，怀疑期间 DSH 重启过、走了 primary-runtime 重建路径但未装全依赖。

---

## 三、恢复方法（需要你在有 shell 的地方执行）

```powershell
cd J:\dsh-022rc3
pnpm install
# 若 koffi 仍未装上（native 包被跳过），显式装：
pnpm add -w koffi@3.1.1 undici
```

装完**重启 DSH**（走 `DSH-Desktop-Start.cmd`，不要 `pnpm run start:desktop` 拉第二个实例）。

验证是否恢复（任意一条能跑即说明好了）：
```powershell
node -e "require('koffi'); console.log('koffi OK')"
```
然后在 DSH 里让我跑一句 `echo ok` 即可确认 pwsh 回来。

**另外**：`web_search` 的 405 是另一回事 —— 当前模型商 `opencode-go2` 的 base URL 不支持搜索端点。要么切回支持搜索的 provider，要么把 `web-deepseek-api.searchBaseURL` 指到一个可信的搜索端点。这条不影响 G 组主体。

---

## 四、G 组各任务的真实状态

| 任务 | 状态 | 说明 |
|:--|:--|:--|
| **G1** DSH Goal 源码审计 | ✅ **完成** | 8 节报告，带文件:行；已交付 |
| **T16** 目标校准机制 | 🟡 **代码已写，未实测** | `goal-baseline.json`（8 条 CR 规则）+ `calibrate.mjs`。**修的 bug 未验证过** |
| **G0** 现有系统盘点 | 🟡 **部分** | 有进程级真实数据（见下），缺端口/接口实测 |
| **G2** 5 个开源项目研究 | 🔴 **未开始** | 需要网页通道，当前不可用 |
| 第三阶段自主编排引擎 | 🔴 未开始 | 依赖 G2 + 实测能力 |

### T16 的诚实说明

`calibrate.mjs` 第一版自测 **13/21 通过**，失败原因是基线取值路径写错（`baseline.adjustable.plan_revision` 应为 `baseline.adjustable.items.plan_revision`）。已修正，但**修正后的版本一次都没跑过** —— 不能声称「21/21 通过」。等执行通道恢复后第一件事就是补跑。

### G0 已拿到的真实数据（`desktop_list_apps`，非推断）

当前在跑的 GUI 应用 23 个，与 G 组相关的是：

```
OpenMausBot.exe        pid 34216     ← 总控
WorkBuddy-app.exe      pid 44432
WriterX Hermes.exe     pid 30648
ego.exe                pid 17204     ← 浏览器统一入口
Obsidian.exe           pid 29344
本地服务控制中心.exe    pid 13368
python.exe             pid 7788      ← 任务服务等
cmd.exe                pid 7660
electron.exe           pid 45984
```

**注意**：这是 GUI 层可见的应用，端口监听情况（18180/18181/18190/18999/18099/9134）本轮**无法实测**，不能拿历史结论顶替。

---

## 五、恢复后立刻要做的三件事

1. 补跑 `calibrate.mjs --selftest`，拿到真实的 N/N
2. 跑端口 + 健康接口核验（脚本已写好：`_g-verify.mjs`，一次跑完 T16 自测 + 8 端口 + 4 接口 + 依赖检查）
3. 恢复网页通道后做 G2 五项开源研究

恢复后只需让我执行：
```powershell
node "D:\DSH_Cache\cache\tmp\team-workspace-v2\G-autonomy\_g-verify.mjs"
```
它会产出 `_verify-result.json` 与 `_verify-result.md`。
