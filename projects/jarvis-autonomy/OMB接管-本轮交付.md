# OMB 接管阶段 · 本轮交付

生成：2026-11-30 15:00
口径：只报真实跑通的。

---

## 一句话

**OMB 的真 Web UI 已经建出来、起起来、并且我用真浏览器配对登录后，从界面里发出一条真实任务 —— 这是「主人能用 OMB」的第一步实证。**

---

## 二、本轮实际完成

### 1. 构建并上线 OMB Web UI（此前 18999 只有 API，没有页面）

```
命令  node node_modules\vite\bin\vite.js build   （D:\OpenMausBot）
结果  ✓ built in 1m 48s，dist/ 生成（App 2.66 MB / DataPanel 1.15 MB 等）
启动  openmausbot serve --port 18999 --data-dir D:\DSH_Cache\cache\tmp\omb-a-isolated
health {"app":"openmausbot","version":"0.1.182","pid":20460,"static":true}
首页  HTTP 200，返回 index.html，title=MausBot
```

**关键变化**：`"static": false` → **`true`**。之前主人打开 18999 只会看到 404，现在有真界面。

### 2. 主人可用的入口与操作方法（已实测）

```
① 起服务（已起）
   cd D:\OpenMausBot
   node --experimental-strip-types server/openmausbot.ts serve --port 18999 --data-dir D:\DSH_Cache\cache\tmp\omb-a-isolated --label g-omni

② 取一次性配对链接（关键：必须带 --port 18999，否则 CLI 找 8799 会报「no server」）
   node --experimental-strip-types server/openmausbot.ts pair --port 18999 --label 主人
   → Pairing code 6MNV-NCN9-FXCU
   → Browser on this machine  http://127.0.0.1:18999/pair#code=6MNV-NCN9-FXCU

③ 浏览器打开该链接 → 填码 → 点「连接」→ 自动跳回工作台
```

### 3. 从 OMB 真 UI 发出真实任务（不是 DSH 模拟 API）

用 ego lite 真浏览器（0.6.3.17）执行，全程真实点击：

```
round-03  打开配对链接        → 停在 /pair 页
round-04  填码 + 点「连接」    → /api/bots: 401 → 200，跳回 /
          页面渲染出「收件箱 / MausBot / w1-acp-bot / a-probe-bot」与历史消息
round-05  打开 w1-acp-bot 会话 → 找到 textarea 输入区
          输入 [OMB-UI-TEST] 任务 → 点「发送消息」按钮
          验证 GET /api/threads/fe368b5c-.../messages
          → HTTP 200，消息总数 40，found: true（含 OMB-UI-TEST）
```

**这一步证明：主人从 OMB 的实际交互入口可以发出任务，消息真落库。**

### 4. D 组·修掉两个真实风险

| 风险 | 处理 |
|:--|:--|
| 清理脚本「tmp 根下不限后缀全删」 | `ALL_SUFFIX_ROOTS` 清空 → 只删 `.log/.jsonl/.tmp` |
| 交付物放在 tmp 里会被 7 天后清掉 | 新增 `PROTECTED_PREFIXES`（team-workspace-v2 / g-autonomy 永不删） |
| 交付物仍在 tmp | 已迁出 125 个文件 → `G:\...\default-workspace\真贾维斯\G-autonomy\` |

备份：`dsh-cache-clean.py.bak-allsuffix-20261130-144812`，`py_compile` 通过。
清理任务 `DSH缓存清理 (每日)` 仍为 **Disabled**。

### 5. T0 铁律（D 组 §6，已完成）

见上一轮：`dsh-master-rules` 重写 + CLI 实测 `T0_PRESENT`（模型抄出原文）。

---

## 三、未完成（下一步）

| 组 | 事项 | 状态 |
|:--|:--|:--|
| A | OMB 创建**正式 Task**（18190） | 未接：OMB 的 bot 现在是 openaiCompat 聊天模型，不是 ACP 驱动 |
| A | 任务分给职能分控 → 调 DSH CLI | 未接（需给 bot 挂 ACP 驱动 + computer=local） |
| A | 结果回 OMB 并向主人报告 | 未接 |
| B | 事件驱动自主编排 | 未开始 |
| C | T16 接真实事件流 | 未开始（23/23 机制已验证） |
| E | ChatGPT Planner 接入 | 未开始 |

---

## 四、当前阻塞

1. **OMB bot 的执行驱动**：`config.json` 里 bot 走 `openaiCompat`（直连 18099 聊天），要让它真调 DSH CLI，得改用 ACP 驱动（`instances.deepseek.driver=acp` + `cli` 指向 dsh），并设 `computer` 指向本机执行器。**这是 A 组剩下 6 步的关键一跳。**
2. **配对码 15 分钟过期**：主人自己要登录时，需现跑一次 `pair --port 18999` 取新码。
3. **清理脚本仍 Disabled**：等主人确认修复无误后再启用。

---

## 五、证据文件

```
G:\...\default-workspace\真贾维斯\
  G-autonomy\                         ← 已迁出的全部交付物（125 文件）
    P0-事故最终报告.md
    G-阶段成果报告.md
    P0-recovery\{scene-snapshot.json, t0-recovery-evidence.json, backup-partial\}
  ego\
    round-01..05.mjs                   ← 真实点击脚本（可复跑）
    omb-18999.png / omb-paired.png / omb-pair-done.png / omb-task-sent.png
D:\OpenMausBot\dist\                   ← 新构建的 UI
D:\DSH_Cache\cache\tmp\omb-a-isolated\_serve.out.log
```
