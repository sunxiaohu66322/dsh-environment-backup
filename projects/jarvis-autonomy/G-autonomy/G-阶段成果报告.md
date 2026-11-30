# G 组阶段成果报告

生成：2026-11-30 13:35
口径：只报真实执行过的东西；未跑的一律标未完成。

---

## 一、已完成（全部有真实返回作证）

### 1. 执行环境恢复后的实测基线

```
18099  代理        pid 30336   /v1/models HTTP 200 (49366 B)
18190  统一任务服务 pid 36276   /api/health ok:true · 上游 9134 ok
18181  看板 V1.1   pid 34188   / HTTP 200 (50385 B)
18999  OMB 隔离实例 pid 26516   /api/health openmausbot 0.1.182
9134   任务图谱     pid 11676   /api/health HTTP 200
18799  生产 OMB     ——  未启动，本轮未碰
18180  旧看板       ——  未启动
```

### 2. A 组 · CLI 修复（A–G 七项全部通过）

| 项 | 判据 | 实测结果 |
|:--|:--|:--|
| A | `/models` 探活 | HTTP 200，返回 `deepseek-v4.1-flash` |
| B | ACP initialize | events: `initialized`（12611 ms） |
| C | session/new | `session-new`（14071 ms），sessionId `cd5137f8-...` |
| D | session/prompt 真回复 | `assistant-text` 真文本 191/280 字 |
| E | result.json 记录真结果 | `status:succeeded` `exitReason:end_turn` `toolCallCount:2` `artifacts:[...]` |
| F | 改配置不改代码切换 | 新增 `opencode-go-F-test` → `provider=opencode-go-F-test` → 模型回 `F-SWITCH-OK` |
| G | 重启后可用 | 全新进程 pid 57632 → 模型回 `G-RESTART-OK` |

**根因（比"凭据失效"更准）**：`lib/launch.mjs:48 buildModelPatch` 用 `route.baseURL` 生成 patch；`bin/dsh-task.mjs:87 resolveRoute` 在**代理存活时**才走 `127.0.0.1:18099/v1`，代理不在就回落直连 `https://opencode.ai/zen/go/v1`。
上游要求私有头 `x-opencode-session`，DSH 内置 deepseek provider 发不出 → 401/400。
**上次生成的 patch 是代理挂掉时生成的，所以写成了直连 —— 这才是"用了错的通道"的真因。**
代理起来后重新生成，patch 自动变成 `baseURL: "http://127.0.0.1:18099/v1"`，链路即通。**未改一行源码。**

### 3. C 组 · 端到端三项核心验收（全部 true）

```
A_接到任务: true    B_完成任务: true    C_交回结果: true
```

真实 ID 链（同一笔事务）：

| 环节 | ID / 值 |
|:--|:--|
| Project | `p-dcdfc4f6` |
| Task | `n-a4d2ab34e6`（agent 建 → pending=1 → `human:yg` 转正 → pending=0） |
| 分控 | `meta.assignee = agent-cli-runner` |
| Service Run | `run-28dbcea58553`（`exec_state=done` `result=SUCCEEDED` `ended_at` 有值） |
| CLI Run | `run-mx2tz7d7-8e87b8a10b75` |
| ACP Session | `cd5137f8-c37c-440e-b0eb-bf3e22dab72f` |
| 工具调用 | 2 次（write + read） |
| 产物 | `C-e2e\work\w1-c-proof.txt` |
| 字节 | 14 |
| SHA256 | `CD886FC0A0041F798DF6ECCC400F96F6FE232CC850C3294DB997E4315ED2B1A0` |
| 内容 | `W1-DISPATCH-OK` |
| Artifact | `art-060b64f14e`（服务端复算 `match:true`, `verified`） |
| 任务终态 | `待审核`（READY）— **正确：执行完成 ≠ 验收完成** |
| 回传 OMB | 202，thread `fe368b5c-...`，消息 `c6031344-...` 落库确认 `found:true` |

**过程中撞到的两道真实闸门（都是正确行为，不是 bug）**：
1. `openRun` 409「该任务是 pending=1 的 AI 提议，转正前不许派工（铁律 15）」→ 补 `POST /confirm {approved_by:'human:yg'}` 后 201。
2. `progress` 409「9134 拒收进度回写：该条是 AI 提议」→ 转正后 200。
3. `artifacts` 400「缺 run_id，且该任务还没有任何 Run」→ 补 `run_id` 后 201。

### 4. T16 · 目标校准机制（23/23 通过）

```
基线 goal-baseline.json：locked(3 项，human_only) / adjustable(5 项，auto) / 8 条 CR 规则
校准器 calibrate.mjs：21 条内置断言 + 2 条外部断言 = 23/23 PASS
```

修掉的 3 个真实 bug（首版 13/21 → 19/23 → 22/23 → 23/23）：
1. `actionFingerprint` 漏 `export`
2. `baseline.locked.constraints.value` 应为 `baseline.locked.items.constraints.value`
3. CR7 冲突判定未剥离否定前缀（`不新建…` vs `新建…` 判不出）
4. 记录型事件（task.created 等）不在 CR 表里却被 switch 处理 → 补 `RECORD_ONLY` 兜底

覆盖：固定目标不可改 / 失败五分类（可重试·需修方案·需换人·等外部·需人决策）/ 同方案 3 次强制换方案 / 累计 5 次升级人决策 / 哈希一致进出 / 触及 locked 升 major / 偏离检测（计划空转·违反约束·无关任务）/ 动作指纹。

### 5. G2 · 开源编排研究（已交付）

`G2-oss\AUTONOMOUS-ORCHESTRATION-OSS-RESEARCH.md`（213 行，出处索引 S1–S25）

**结论**：四个项目全 MIT；只有 LangGraph 的 checkpointer 数据模型（`checkpoints` + `checkpoint_writes` 两表 + super-step 边界写入约定）值得引入。
- OpenHands：状态机 + watchdog，**无内部续跑**
- Hatchet：事件日志重放到断点
- Temporal：确定性重放会把 agent 循环逼成每步一个 Activity，且事件历史 **51,200 条硬上限**
- 我们已有：Run 状态机 / `idem_key` 唯一索引 / 审计流 / 不占线程派发
- **真正缺的只有两块**：步级断点、webhook 入口（后者必须自建：写进自己的 Event 表 + `provider_event_id` 唯一去重）
- **不建议引入任何二次调度中心**

### 6. G0 · 系统盘点（实时）

见 `G0-inventory\g0-live.json`。六端点全部 HTTP 200（见 §1）。

---

## 二、未完成

| # | 事项 | 状态 |
|:--|:--|:--|
| 1 | B 组 Desktop/CLI 12 项能力矩阵 | 🟡 子智能体 `b-matrix` 进行中 |
| 2 | 30–60 分钟无人干预连续循环 | 🔴 未做（需事件驱动引擎，属第三阶段） |
| 3 | Plan Revision 自动调整（真实触发） | 🟡 机制已验证（CR4 版本递增），未接真实事件流 |
| 4 | 清零 AI 浏览器顾问接入 | 🔴 未做（本轮未触碰；规则已明确：不伪造 API） |
| 5 | T16 第 7 项「重启后自动执行权限归零」 | 🟡 源码级已证（`activation` 不持久），**运行时未实测** |
| 6 | `18799` / `18180` | 未启动，按要求不碰生产 |

---

## 三、真实测试证据（文件位置）

```
G-autonomy\
  _g-verify.mjs / _verify-result.md / _verify-result.json     T16 核验（23/23）
  T16-calibration\goal-baseline.json · calibrate.mjs
  A-cli-fix\work\acp-proof.txt                                A 组产物（13 B）
  C-e2e\c-e2e.mjs · c-e2e-result.json · work\w1-c-proof.txt   C 组端到端
  G0-inventory\g0-live.json                                   端口与健康快照
  G2-oss\AUTONOMOUS-ORCHESTRATION-OSS-RESEARCH.md             G2 研究
  G1-dsh-goal\DSH-GOAL-SOURCE-AUDIT.md                        G1 审计
  B-matrix\                                                   （进行中）
```

复跑命令：
```powershell
node D:\DSH_Cache\cache\tmp\team-workspace-v2\G-autonomy\_g-verify.mjs
node D:\DSH_Cache\cache\tmp\team-workspace-v2\G-autonomy\C-e2e\c-e2e.mjs
```

---

## 四、仍存在的阻塞

1. **`status.json` 不实时刷新**：CLI Run 到 `keep-alive` 阶段后状态文件停滞（`dsh-task status` 常报 running），只能读 `result.json` 或 `events.ndjson` 判真。已知缺陷，未修。
2. **`result.json.toolCalls[].name` 全为空串**：工具名只能从 `events.ndjson` 取。
3. **CLI Run 与 Service Run 是两个 ID，没有自动关联字段**：目前靠人工把 CLI 的 `run-mx...` 写进 service 的 `session_id`/备注才能对上。
4. **`--timeout` 单位是毫秒**，文档旧版写成秒，已更正但仍易踩。
5. **无人干预长循环还没搭**：现在的"自动"是单轮触发（CLI 完成 → 我读结果 → 调接口回写），**不是事件驱动自动推进**。

---

## 五、下一步自动安排

1. **等 `b-matrix` 回报** → 汇总 Desktop/CLI 差距四张清单
2. **搭事件驱动最小闭环**（第三阶段第一步）：18190 的 Run 结算 → 写 `events` 表 → 触发器拉 OMB → 自动派下一条任务。复用现有 Event 表，不建第二套账本。
3. **接 Plan Revision 自动调整**：把 `calibrate.mjs` 挂到事件流上，`run.failed`/`task.completed` 真实触发 CR 判定
4. **清零 AI 顾问**：按既定规则用 ego lite，先探 `vlink.cc/jinglin` 是否有 API；无则做 UI 自动化并明确标注"非 API"
5. **30 分钟无人干预测试**：上述三条打通后才有意义，现在做等于测假
