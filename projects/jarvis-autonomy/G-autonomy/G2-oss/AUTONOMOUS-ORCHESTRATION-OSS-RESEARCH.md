# 开源自主编排项目研究（OpenHands/automation · LangGraph · Hatchet · Temporal）

- 研究组：G2（只读研究，未改任何生产配置、未装包、未重启服务）
- 抓取日期：2026-11-30｜渠道：GitHub raw（源码正文）+ 各项目官方 docs 的 `.md`/`llms` 纯文本版
- 定位约定：GitHub raw 抓取不带行号，故源码用「文件 + 类/函数/小节名」定位；本地文件给 `行号`。找不到的一律写「未找到」，不编。

---

## ① 一页结论

1. **四个项目是三种东西，不是一个赛道**：OpenHands/automation 是「SaaS 调度器」（定义+派发+运行历史，执行外包给 Agent Server）；LangGraph 是「进程内图执行 + 检查点库」；Hatchet 是「Postgres 为真源的持久任务引擎」；Temporal 是「事件溯源 + 确定性重放的分布式运行时」。
2. **我们真正缺的只有两块**：(a) 执行内部的**断点续跑**；(b) **外部事件入口**（webhook → 事件 → 规则 → 建 Run）。其余（Run 状态机、幂等键、审计、失败终态、worker 不占线程）我们已经有了。
3. **持久执行的粒度，四个项目最高只到「步」**：LangGraph 明确"checkpoint 写在 super-step 边界，不在函数中间"，节点内要再细必须把单元包成 task；Hatchet 是"事件日志重放到断点"；Temporal 是"重放到最后一条事件"；OpenHands **没有**内部续跑（entrypoint 是从头跑的 bash）。
4. **Temporal 的代价是写法被绑死**：会产 Command 的 API 不许乱序/增删、不许用本地时钟与随机数分支、副作用必须进 Activity。把 DSH 这种天生不确定的 agent 循环塞进去，等于每个 LLM 步都进 Activity，收益抵不上运维面（Server + 持久层 + Worker）。
5. **最小引入集（只选一个）**：抄 **LangGraph 的 checkpointer 数据模型**（`checkpoints` + `checkpoint_writes` 两张表 + "写入点在步边界"的约定），**不引入 LangGraph 运行时**。理由：这是我们唯一缺的硬能力，而它本质是两张表 + 一条写入时机约定；反过来引入任何运行时都会和 9134 的 `graph.db` 真源打架。
6. **必须自建的三块**：步级检查点（含 writes 表）、外部事件入口（带 `provider_event_id` 唯一去重）、退避 + 僵尸 watchdog（到点判失败、真回调来了可翻案）。
7. 许可证四家全 MIT（逐字取自各自 LICENSE），无商用限制；需注意的是各家的**云产品**（Hatchet Cloud / Temporal Cloud / LangSmith·Agent Server）是独立商业产品，不在 OSS 许可范围内。

---

## ② 四项目逐个

### 2.1 OpenHands/automation —— 调度器与执行器彻底分离

| # | 能力点 | 有无 | 怎么实现（出处） |
|---|---|---|---|
|1|Event-driven trigger|有|`POST /v1/events/{org_id}/{source}` 收 webhook → HMAC 验签 → JMESPath 取 event_key → 按 trigger 的 `on` 匹配 → 落 `integration_events` 并同事务建 PENDING run（[S2] `CustomWebhook`/`IntegrationEvent`）|
|2|Durable execution|半有|Run 状态机持久在 DB（PENDING/RUNNING/COMPLETED/FAILED/CANCELLED/SKIPPED），派发/执行/回调三段解耦；**执行内部无断点**，沙箱丢即 FAILED（[S2] `AutomationRunStatus`、[S4]）|
|3|Schedule / Webhook|都有|cron：`scheduler_loop` 每 N 秒轮询，`FOR UPDATE SKIP LOCKED` 领一批，due 的建 PENDING run，非法 cron 直接停用 automation（[S3]）；webhook 见 1|
|4|>30 分钟保活|有（靠外部进程）|只 `start_command` 拿 `command_id` 就断连——"Entrypoint started (command_id=…), disconnecting"（[S5] `execute_in_context`）；DB 里 RUNNING + `timeout_at` 预置为 `bash 开始 + timeout + margin`（[S4] 第 8 步）|
|5|Retry / 退避 / 幂等键|部分|任务级**不重试**（终态即终态）；瞬时限额用 `deferred_until` + `deferral_count` 做有界指数退避（[S2]/[S4] `expire_aged_deferred_runs`）；连续失败 → `maybe_disable_unhealthy_automation` 停用 automation（[S6]）；事件去重靠 `(org_id, source, provider_event_id)` 唯一索引（partial index，[S2]）|
|6|Dynamic DAG|无|没有图概念：一个 automation = 一次 entrypoint 运行（[S1] 边界说明 + [S2]）|
|7|Human-in-the-loop|无暂停原语|只有 `keep_alive` / `continue_conversation`：同 `subject_key`（Slack 线程 / PR）复用同一个沙箱与会话，下一条事件接上（[S2] `subject_key`/`subject_released_at`）|
|8|Workflow versioning|未找到|只有 `AutomationChangeEvent` 变更审计（**只记字段名不记值**，[S2]）；插件型 automation 把 `ref` 钉成 commit SHA（[S6] `_resolve_plugin_spec_runtime_fields(pin_ref=…)`）|
|9|Idempotency|有（事件级 + 状态级）|`integration_events` 唯一索引去重投递；`AutomationKV`/`AutomationKVMeta` 用 `$version` 做乐观并发（[S2]）|
|10|多 Agent 调度|无|一次 run = 一个 conversation 跑在一个 agent server 上（[S1]、[S6] `_conversation_start`）|

**重点专研：Automation Server 与 Agent Server 怎么分、怎么通信、状态存哪**
- **分工**：Automation Service 拥有「automation 定义、cron、webhook、run 历史、派发、沙箱生命周期编排」；Agent Server 与 `software-agent-sdk` 拥有「agent/tool 行为、workspace、events、API」（[S1] "Repository boundaries"）。
- **通信是两段式 HTTP，没有长连接也没有消息队列**：
  ① 派发：`POST {openhands_api}/api/v1/sandboxes` 建沙箱 → 轮询到 `RUNNING` → 从响应里取 `agent_server_url` + `session_key`（[S5] `_create_and_wait`）→ 用 SDK `AsyncRemoteWorkspace(host=agent_url, api_key=session_key)` 上传 tarball / `.env`、`execute_command` 或 `start_command`（[S5]）。
  ② 回收：沙箱里的 SDK 退出时 `POST /v1/runs/{id}/complete`（[S6] `complete_run`）。
- **状态存哪**：全在 Automation Service 自己的 Postgres/SQLite（SQLAlchemy + Alembic；SQLite 启动自动迁移，Postgres 需 `AUTOMATION_RUN_MIGRATIONS_ON_STARTUP`，多副本用 advisory lock 排队，[S1]）。`automation_runs` **兼作队列表**——"This table doubles as the event queue — the poller picks up PENDING rows"（[S2]）。会话与事件本体留在 Agent Server，本地只存 `conversation_id` / `sandbox_id` / `bash_command_id`（[S2]）。
- **一致性技巧（值得抄）**：`complete_run` 用 `UPDATE … WHERE status=RUNNING` 做乐观锁，`rowcount==0` 时若自己是 COMPLETED、库里是 watchdog 写的 `FAILED … "Timed out: "` 且前缀匹配，则**翻案**为 COMPLETED，否则 409（[S6]）。并发准入另加一把事务级 advisory lock，避免两个副本各自读同一个 RUNNING 计数导致超额（[S4] `_lock_dispatch_admission`）。

### 2.2 LangGraph —— 检查点库，不是编排系统

| # | 能力点 | 有无 | 怎么实现（出处） |
|---|---|---|---|
|1|Event-driven trigger|无|库本体只有 `invoke`/`stream`；事件驱动要外层自建（[S8] 全篇未提 trigger）|
|2|Durable execution|有|每个 **super-step** 落一次 checkpoint；同一 super-step 内每节点完成即写 `checkpoint_writes`（pending writes），其它节点失败重跑时不必重算已完成节点（[S8]）|
|3|Schedule / Webhook|无|未找到（库内无调度器）|
|4|>30 分钟|有（不释放资源）|节点级 `timeout=TimeoutPolicy(run_timeout=…, idle_timeout=…)` + `runtime.heartbeat()` 续命；进程崩了只能从上一个 super-step 重来（[S10]）|
|5|Retry / 退避|有（节点级）|`RetryPolicy(max_attempts=3, initial_interval=0.5, backoff_factor=2.0, max_interval=128, jitter=True, retry_on=…)`；文档明说重试是**整节点重跑 = at-least-once**，且要求幂等键「必须从已持久化的状态推导」（[S10]）|
|6|Dynamic DAG|部分|编译后节点集固定；运行期可条件路由 / `Command(goto=…)` / `Send` 动态扇出（[S10]、[S9]）；`update_state` 能改状态但产生新 checkpoint（[S8]）|
|7|HITL|有|`interrupt(payload)` + `Command(resume=…)`（[S9]）|
|8|Versioning|未找到|无版本化原语；只在 checkpoint 结构里留了 `v<4` 的兼容分支（[S7] `PRUNE_HEADS_SQL` 中 `(c.checkpoint ->> 'v')::int < 4`）|
|9|Idempotency|无内置|文档把责任推给应用：自备 idempotency key，并警告「节点返回前崩溃 → key 没落盘 → 重试换了新 key」（[S10]）|
|10|多 Agent|子图|子图以节点形式挂载，`checkpoint_ns = "node_name:uuid"`（嵌套用 `|` 连接）；无跨进程 worker / 队列（[S8]）|

**重点专研：checkpointer 实现、表结构、interrupt 恢复、恢复粒度**
- **表结构（Postgres，逐字取自源码 `MIGRATIONS`，[S7]）**：
  - `checkpoints(thread_id, checkpoint_ns DEFAULT '', checkpoint_id, parent_checkpoint_id, type, checkpoint JSONB, metadata JSONB, PK(thread_id, checkpoint_ns, checkpoint_id))`
  - `checkpoint_blobs(thread_id, checkpoint_ns, channel, version, type, blob BYTEA, PK(thread_id, checkpoint_ns, channel, version))`（后有 `ALTER … blob DROP not null`）
  - `checkpoint_writes(thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, blob, PK(thread_id, checkpoint_ns, checkpoint_id, task_id, idx))`，后续迁移加 `task_path TEXT DEFAULT ''`
  - 索引：`checkpoints_thread_id_idx` / `checkpoint_blobs_thread_id_idx` / `checkpoint_writes_thread_id_idx`
  - 版本号表 `checkpoint_migrations(v INTEGER PRIMARY KEY)`；写入用 `ON CONFLICT … DO UPDATE`（[S7] `UPSERT_*_SQL`）
  - 值**分两处存**：非原始类型进 `checkpoint_blobs`；`None/str/int/float/bool` 内联在 `checkpoint->'channel_values'`，没有 blob 行（[S7] `_build_delta_stage1_sql` 注释）
  - SQLite 版为独立包 `langgraph-checkpoint-sqlite`（[S8] 库列表）；其 DDL 未逐行取证 → **未找到行号级证据**，按上表同构理解
- **interrupt / 恢复**：`interrupt()` 靠**抛异常**冒泡到 runtime 停下、存 checkpoint，等 `Command(resume=…)`；恢复时**整个节点从头重跑**（interrupt 之前的代码会再执行一遍）；一个节点内多个 interrupt 按**索引**匹配，所以不许条件跳过、不许 `while True` 循环；不许包裸 `try/except`（会吃掉这个异常）；`thread_id` 就是续跑指针（[S9]）。
- **持久执行的恢复粒度 = 步级（super-step）**，不是"函数内任意位置"。原话："Checkpoints are written at super-step boundaries, not mid-function"，且"Graph writes from a failed attempt are discarded"（[S10]）。要在节点内部再细化，只能把每个工作单元包成 task（[S10] "wrap each unit in a task"）。落盘时机由 `durability` 决定：`sync`（下一步开始前同步写完）/`async`（异步写，进程崩可能丢）/`exit`（只在结束或 interrupt 时写）（[S8]）。

### 2.3 Hatchet —— Postgres 当唯一真源的持久任务引擎

| # | 能力点 | 有无 | 怎么实现（出处） |
|---|---|---|---|
|1|Event-driven|有|事件推送（SDK 或 webhook）→ 按 event key 匹配 → 触发 runs（[S11]、[S17]）|
|2|Durable execution|有|Postgres 是唯一真源，状态迁移事务化，API/Engine 可重启不丢状态（[S16]）|
|3|Schedule / Webhook|都有|cron runs / scheduled runs（[S16] README 功能表）；webhook：每租户独立 URL、支持 HMAC/basic/API key、用 CEL 从 payload+headers 生成 event key 与 scope（[S17]）|
|4|>30 分钟|有（零占用）|`durable sleep` 与事件等待期间**不占资源**，任务可被 evict 出 worker 释放 slot，条件满足再重新调度（[S12]、[S13]）|
|5|Retry / 退避|有|retry policy + 可选指数退避（[S16] 功能表）；**at-least-once** 明示，要求任务幂等（[S16] "Core reliability guarantees"）|
|6|Dynamic DAG|无|"the structure of a DAG is fixed when you define it"；运行期只能用 `skip_if` / `cancel_if` / `or_` 条件决定跑不跑（[S14]）|
|7|HITL|有|事件等待 + 超时 `or_(SleepCondition, UserEventCondition)` 就是"等人批但设死线"的标准写法（[S14]）|
|8|Versioning|未找到|架构页、DAG 页、durable 页均未涉及版本化原语|
|9|Idempotency|有内置|TTL 型 / 状态型两种 + CEL key 表达式；冲突抛 `IdempotencyCollisionError` 并带回已有 run id（[S15]）|
|10|多 Agent|无 agent 语义|只有通用 worker 路由（labels / worker affinity）与 child spawning（[S16] 功能表）|

**重点专研：Event Wait / Durable Sleep / DAG 三者机制**
- **Event Wait**：`await ctx.aio_wait_for_event(key, "input.user_id == '1234'")`；等待期间任务"即便被中断重排，事件仍会被处理，恢复时从 durable event log 读到它"（[S11]）。`scope` + `lookback_window` 用来防"事件先到、等待后建立"的竞态，代价是**推事件时也必须带同一个 scope**（[S11]）。
- **Durable Sleep**：`ctx.aio_sleep_for(...)` / `ctx.aio_wait_for(SleepCondition(duration=…), UserEventCondition(...), OrGroup([...]))`；与 `time.sleep` 的差别是"跨进程重启仍按原时长"（[S12]）。因为唤醒时刻存在引擎侧，睡眠期间 worker 上什么都不占（[S12]/[S13]）。
- **DAG 定义**：`@workflow.task(parents=[...])` 声明依赖，父输出用 `ctx.task_output(p)` 取；并行由引擎按依赖推导；条件用 CEL；等待用 `wait_for=[or_(...)]`，多个 or 组之间是 AND（[S14]）。**声明式 + 定义期固定**。
- **恢复的真实语义**：evict 后恢复 = "在 worker 上重新触发，并把事件日志重放到断点"（[S13] "Task Resumption"）→ 所以文档自己警告：不要在 durable task 里做非幂等写库/发邮件。evict 与 cancel 的区别要读 `context.Cause(ctx)`（`ErrTaskEvicted` vs `ErrTaskCancelled`），否则 evict 会误跑清理逻辑（[S13]）。

### 2.4 Temporal —— 事件溯源 + 确定性重放

| # | 能力点 | 有无 | 怎么实现（出处） |
|---|---|---|---|
|1|Event-driven|有|Signal（异步写）/ Update（同步可等）/ Client 启动（[S21]）|
|2|Durable execution|有|Event History 是 append-only 持久日志；失败后"从最后记录的事件继续"（[S18]、[S20]）|
|3|Schedule / Webhook|Schedule 有；Webhook 无|Schedule 是独立实体（Action + Spec：interval 或 calendar/cron、phase offset、overlap policy、catchup window、backfill、pause）（[S23]）；webhook 无原语，自建 HTTP → Signal/StartWorkflow|
|4|>30 分钟|有（无时限）|"there is no time constraint on how long a Workflow Execution can run"；但事件历史 10,240 警告、51,200 终止（2000 Update / 10000 Signal 也终止），靠 Continue-As-New 续（[S20]）|
|5|Retry|有|Activity Retry Policy + Maximum Attempts；重试是同一次 Activity 的多次 attempt，全部进历史（[S20] "Activity Events"）；Workflow Retry 会换 Run Id，属执行链（[S22]）|
|6|Dynamic DAG|有（命令式）|workflow 是普通代码，运行期决定 spawn 哪些 Activity / Child Workflow；没有声明式图（[S18] "Commands and awaitables"）|
|7|HITL|有|signal + 阻塞等待（"Sending a Signal: progress can block on confirmation that the Signal sent"）；Update 可带 validator 在**接纳前**校验（[S18]、[S21]）|
|8|Versioning|有|两条路：Worker Versioning（官方推荐）或 patching（`GetVersion`/`Patched`）（[S19]）|
|9|Idempotency|有|Workflow Id 在 Namespace 内唯一 + Reuse Policy（Allow Duplicate / Allow Duplicate Failed Only / Reject Duplicate / Terminate if Running）+ Conflict Policy（Fail / Use Existing / Terminate Existing）（[S22]）|
|10|多 Agent|无 agent 概念|Child Workflow + Task Queue 自建（[S18]）|

**重点专研：Workflow/Activity 分离、事件溯源、确定性重放约束、signal/query**
- **分离**：Workflow 只做两件事——发 Command、等 Awaitable；**所有不确定操作（API、LLM、DB）必须进 Activity**，因为"Activities execute outside the replay path and are automatically retried"（[S19] 提示框）。
- **事件溯源**：Command 由 workflow 代码产生，Service 收到后写成 Event 追加到 Event History；重放时逐条比对 Command 与历史里的 Event，不匹配即 non-determinism error（[S19]）。量感：两个串行 Activity（无重试）≈ 11 次状态迁移（[S18] "State Transition"）。
- **确定性重放的硬约束（清单）**：会产 Command 的 API **不许重排/增删**——Timer、Activity（含 local）、Child Workflow、Signal、Nexus 操作、结束方式、`Patched/GetVersion`、Search Attribute/Memo、`SideEffect/MutableSideEffect`；**不许用本地时钟或随机数做分支**，要用 SDK 的 replay-safe API（结果会进历史）（[S19]）。可以改的：Activity/Child Workflow 的入参、返回值、超时、Retry Policy（重放只按 Activity Type + Activity ID 匹配，不比参数）（[S19]）。
- **signal / query / update**：Query 只读、**不能阻塞**、**不入历史**（可在已完成的 workflow 上跑）；Signal 异步写、拿不到返回值；Update 同步、可等结果、会入历史；要"等到某状态再读"就轮询 Query 或写成 Update（[S21]）。
- **其它可借的机制**：Workflow Cache + Sticky Execution（把后续 Workflow Task 粘到同一 worker，命中缓存就不用重放全历史）（[S18]）；`SideEffect` 把一次性非确定结果（如 UUID）记进历史、重放不再执行（[S20]）。

---

## ③ 能力对照表（● 有且成熟／◐ 部分／○ 无）

| 能力 | OpenHands | LangGraph | Hatchet | Temporal | **我们现状** |
|---|---|---|---|---|---|
| Event-driven trigger | ● webhook→event→run | ○ | ● event/webhook | ● signal/update | ◐ 有 Event 表与审计，缺 webhook 入口 |
| Durable execution | ◐ 状态机，无内部续跑 | ● 步级 checkpoint | ● 事件日志重放 | ● 事件溯源+重放 | ◐ Run 行持久，无断点 |
| Schedule | ● 轮询 cron | ○ | ● cron/scheduled | ● Schedule 实体 | ○ 靠系统计划任务 |
| Webhook | ● HMAC+去重 | ○ | ● CEL key+scope | ○ 自建 | ○ |
| >30min 保活 | ● 外部进程+watchdog | ◐ 不释放资源 | ● evict 释放 slot | ● 无时限 | ◐ 进程外执行，无 watchdog |
| Retry/退避 | ◐ 仅限额退避、失败即停用 | ● 节点级 | ● policy+指数退避 | ● Activity policy | ◐ 有 attempt 计数，缺退避 |
| Idempotency | ● 事件唯一索引+KV 版本 | ○ 要求自备 | ● TTL/状态型内置 | ● Workflow Id 策略 | ● `idem_key` 唯一索引 |
| Dynamic DAG | ○ | ◐ 路由可变、节点集固定 | ○ 定义期固定 | ● 命令式 | ○ 真源在图谱，非执行图 |
| Human-in-the-loop | ○ | ● interrupt/resume | ● 事件等待+超时 | ● signal+阻塞 | ◐ 有 ACCEPT/REJECT，无执行挂起 |
| Workflow versioning | ○（仅审计+钉 SHA） | ○ | 未找到 | ● Worker Versioning/patch | ○ |
| 多 Agent 调度 | ○ | ◐ 子图 | ○ 仅 worker 路由 | ○ 仅 child workflow | ● 已有 subagent/team_task |

---

## ④ 对照我们现有系统（五表 + 18190 HTTP 任务服务 + 事件式 Run 结算）

本地证据：`db-schema.sql` 里 `runs`（`exec_state` 11 态 `:20-21`、`result`/`acceptance` **两字段分离** `:22-24`、`idem_key` 唯一索引 `:32,37`、`idem_base` 同意图窗口 `:34,38`、`(task_id, attempt)` 唯一 `:36`）、`artifacts.sha256` 必填 `:49`、`audit.event_id` 作为幂等键且 `kind` 含 `RUN_*`/`ACCEPT`/`REJECT` `:62-69`。

**(A) 已有，直接复用，不要再造**
1. **幂等/去重**：`idem_key` + `ux_runs_idem` + `idem_base` 已等价甚至优于多数轮子的做法（Hatchet 要 CEL 表达式，Temporal 靠 Workflow Id 策略）。缺的只是"外部事件"这一层的去重键。
2. **Run 状态机与终态**：`exec_state` 已有 `queued/dispatched/running/verified/done/failed/blocked/cancelled`，比 OpenHands 的 6 态细；不需要引入任何状态机库。
3. **验收与结果分离**：`result` 与 `acceptance` 分开，正是 LangGraph/Hatchet 都没有的"人判"位；HITL 的**判定**已存在，缺的只是**挂起**。
4. **审计流**：`audit` 只增不改 + 幂等 event_id，就是 Temporal Event History 的轻量版（只是不做重放）。
5. **执行不占线程**：任务服务本就是"派发→回调结算"，和 OpenHands 的 `start_command → disconnecting → POST /complete` 同构，**不需要**为了长任务引入 worker 池。

**(B) 能直接复用开源实现（给具体库/模块）**
1. **`langgraph-checkpoint-sqlite`（`SqliteSaver`/`AsyncSqliteSaver`）+ `langgraph-checkpoint` 的 `BaseCheckpointSaver`** —— 只借它的**两张表模型**与 `put/put_writes/get_tuple/list` 契约。若不想引 Python 依赖，就照 [S7] 的 DDL 手写等价 SQLite 表（列名可微调，语义不变）。
2. **OpenHands 的 `integration_events` 去重设计**（partial unique index on `(org, source, provider_event_id)`）—— 直接照抄成 SQLite 的 `CREATE UNIQUE INDEX … WHERE provider_event_id IS NOT NULL`。
3. **Hatchet 的"等待不占 slot"思路** —— 我们已经天然满足；要抄的只有它的 `eviction policy` 三参数（TTL / capacity / priority），用来决定"休眠的 Run 何时让位"。

**(C) 需适配（说清代价）**
1. **`FOR UPDATE SKIP LOCKED` 多副本领取**（OpenHands/Hatchet 都用）→ 我们是单进程 SQLite：降级为"`UPDATE runs SET exec_state='dispatched' WHERE run_id IN (SELECT … WHERE exec_state='queued' LIMIT n) RETURNING run_id`"单语句原子领取。**代价：几乎为零**；将来上多副本再换 Postgres。
2. **watchdog / 僵尸回收**（OpenHands 的 `timeout_at` + 回调翻案）→ 需要给 `runs` 加 `timeout_at`、`deferral_count`、`deferred_until` 三列 + 一个轮询清道夫。**代价：约一天**，含"回调翻案"的竞态测试。
3. **断点续跑**→ 需要给执行器加"每步结束写一条 checkpoint_write"的约定，并在重启后按 `checkpoint_id` 装载。**代价：真正的工程量在这里**（执行器要能被切成步，且每步幂等）。

**(D) 不建议引入（尤其为避免"为用轮子而重复建设"）**
1. **Temporal（整套）**：要跑 Server + 持久层 + 自己的 Worker；且确定性重放会把 agent 循环逼成"每步一个 Activity"，同时 Event History 51,200 条硬上限对大项目是隐患（[S20]）。运维面与写法约束都远超收益。
2. **Hatchet 自建部署**：Engine + API + Postgres + gRPC worker 四件套，我们单机 SQLite，且它**没有 agent 语义**（多 Agent 只能靠 worker labels 硬凑）。
3. **把 LangGraph 当编排框架**：会与 9134 `graph.db`（任务真源）形成第二套图，直接违反"删掉本库账本一字不少"的契约（`db-schema.sql:5`）。
4. **OpenHands/automation 整体**：它是 SaaS 耦合（sandbox API、按用户/组织铸 API key、GCS tarball），抠出来的只有"runs 兼队列 + watchdog + 回调"这套模式——**抄模式，不搬代码**。

**推荐结论：最小引入集**
- **只引入一个 → LangGraph 的 checkpointer 数据模型**（两张表 + 步边界写入约定），不引运行时。它精准补上我们唯一缺的硬能力，零框架绑定，且能与我们现有 `runs`/`audit` 并存（checkpoint 挂在 `run_id` 下）。
- **必须自建的三块**：(1) `run_checkpoints` + `run_checkpoint_writes`（写入点=每一步结束，绝不在 token 流中间）；(2) 外部事件入口 `inbound_events`（HMAC 验签 + `provider_event_id` 唯一 + 规则匹配 → 建 Run）；(3) 退避 + watchdog（`timeout_at`/`deferral_count` + "到点判 failed、真回调可翻案"）。
- **明确不做**：不做 Dynamic DAG（真源在图谱，执行图没必要可变）、不做 Workflow 代码版本化（我们没有"长跑中的 workflow 代码"这一层）、不引入任何二次调度中心。

---

## ⑤ 许可证

| 项目 | SPDX | 证据 | 商用限制 |
|---|---|---|---|
| OpenHands/automation | **MIT** | LICENSE 首行 "MIT License / Copyright (c) 2026 OpenHands contributors"（[S24]） | 无；保留版权与许可声明即可 |
| langchain-ai/langgraph | **MIT** | "MIT License / Copyright (c) 2024 LangChain, Inc."（[S24]） | 无；注意 LangSmith / Agent Server 是独立商业产品 |
| hatchet-dev/hatchet | **MIT** | "MIT License / Copyright (c) 2023-present Hatchet Technologies Inc."（[S24]） | 无；Hatchet Cloud 另计 |
| temporalio/temporal | **MIT** | "The MIT License / Copyright (c) 2025 Temporal Technologies Inc. / (c) 2020 Uber Technologies, Inc."（[S24]） | 无；Temporal Cloud 另计 |

四家均为 OSI 认可的 MIT，**无 copyleft、无商用禁令**。唯一需在交付文档里点名的是：README/文档里宣传的 Cloud 能力（自动扩缩、多区域、SSO 等）属于各家商业产品，不在上述 OSS 许可内（[S16] "Hatchet Cloud" 章节、[S24]）。

---

## ⑥ 出处索引

| 编号 | 出处 | 渠道 / 定位 |
|---|---|---|
| S1 | `https://github.com/OpenHands/automation` → `README.md` | raw.githubusercontent.com/OpenHands/automation/main/README.md；小节 "Repository boundaries"、"Database Migrations"、"Project Structure" |
| S2 | `openhands/automation/models.py` | 同上仓库 raw；符号 `AutomationRun`（含 "doubles as the event queue" 注释）、`AutomationRunStatus`、`CustomWebhook`、`IntegrationEvent`、`AutomationKV`、`AutomationKVMeta`、`AutomationChangeEvent` |
| S3 | `openhands/automation/scheduler.py` | 同上仓库 raw；模块 docstring、`_fetch_enabled_automations`、`poll_and_schedule`、`scheduler_loop`、`_disable_invalid_cron_automation` |
| S4 | `openhands/automation/dispatcher.py` | 同上仓库 raw；模块 docstring、`_poll_pending_runs`、`_lock_dispatch_admission`、`dispatch_pending_runs`（第 8 步 `update_run_timeout_at`）、`dispatcher_loop` |
| S5 | `openhands/automation/execution.py` | 同上仓库 raw；`_create_and_wait`、`upload_files`、`_start_bash`、`execute_in_context`（"Entrypoint started … disconnecting"） |
| S6 | `openhands/automation/router.py` | 同上仓库 raw；`dispatch_automation`、`complete_run`（乐观 UPDATE + 翻案分支）、`report_run_phase`、`cancel_run`、`_resolve_plugin_spec_runtime_fields`（pin_ref） |
| S7 | `libs/checkpoint-postgres/langgraph/checkpoint/postgres/base.py` | raw.githubusercontent.com/langchain-ai/langgraph/main/…；常量 `MIGRATIONS`（三张表 DDL 逐字）、`SELECT_SQL`、`UPSERT_*_SQL`、`_build_delta_stage1_sql`（内联 vs blob 的注释）、`PRUNE_HEADS_SQL`（`v<4` 兼容） |
| S8 | `https://docs.langchain.com/oss/python/langgraph/checkpointers.md` | 小节 "Super-steps"、"Pending writes"、"Durability modes"、"Checkpointer libraries"、"Row key / index design" |
| S9 | `https://docs.langchain.com/oss/python/langgraph/interrupts.md` | 小节 "Pause using interrupt"、"Resuming interrupts"、"Rules of interrupts"（含"node restarts from the beginning"、索引匹配） |
| S10 | `https://docs.langchain.com/oss/python/langgraph/fault-tolerance.md` | 小节 "Retries"（参数表）、"Retry boundaries and idempotency"（super-step 边界原话）、"Graceful shutdown"（`RunControl`/drain）、"Dynamic timeouts with Send" |
| S11 | `https://docs.hatchet.run/llms/v1/durable-event-waits.md` | "Establishing an event wait"、"Matching CEL expressions"、"Lookback Windows" |
| S12 | `https://docs.hatchet.run/llms/v1/durable-sleep.md` | "Durable Sleep" 全文 + 四语言示例 |
| S13 | `https://docs.hatchet.run/llms/v1/task-eviction.md` | "Configuring Eviction Policies"、"Task Resumption"（事件日志重放到断点）、"Distinguishing Eviction from Cancellation" |
| S14 | `https://docs.hatchet.run/llms/v1/directed-acyclic-graphs.md` | "Defining a workflow/task/依赖"、"Branching with parent conditions"、"or groups"（含"structure is fixed"原话） |
| S15 | `https://docs.hatchet.run/llms/v1/idempotency.md` | "TTL-based"、"Status-based"、"Handling Collisions" |
| S16 | `https://docs.hatchet.run/llms/v1/architecture-and-guarantees.md` + 仓库 `README.md` | 架构三段（API/Engine/Workers）、gRPC、Postgres 真源、"At-least-once task execution"；README 功能表（cron/scheduled、retry+指数退避、worker affinity） |
| S17 | `https://docs.hatchet.run/llms/v1/webhooks.md` | "Creating a webhook" 各字段（event key / scope / static payload / authentication） |
| S18 | `https://docs.temporal.io/workflow-execution.md` | 小节 "Replays"、"Commands and awaitables"、"What is a Command?"、"State Transition"、"Workflow cache"（sticky execution） |
| S19 | `https://docs.temporal.io/workflow-definition.md` | 小节 "Deterministic constraints"（含 tip 与不可重排清单）、"Code changes can cause non-deterministic behavior"、"Versioning Workflows"（Worker Versioning / patching） |
| S20 | `https://docs.temporal.io/workflow-execution/event.md` | "Activity Events"、"Event History"、"Event History limits"（10240/51200/2000/10000）、"Time constraints"、"Reset"、"Side Effect" |
| S21 | `https://docs.temporal.io/encyclopedia/workflow-message-passing.md` | 三种消息定义与选型表（Query 不入历史、Signal 不可等、Update 可等） |
| S22 | `https://docs.temporal.io/workflow-execution/workflowid-runid.md` | "Workflow Id"、"Run Id"、"Workflow Id Reuse Policy"、"Workflow Id Conflict Policy" |
| S23 | `https://docs.temporal.io/schedule.md` | "Action"、"Spec"（interval/calendar/phase offset/jitter）、"Pause"、"Policies"（Overlap/Catchup/Pause-on-failure）、"Backfill" |
| S24 | 四份 LICENSE 原文 | raw.githubusercontent.com/{OpenHands/automation, langchain-ai/langgraph, hatchet-dev/hatchet, temporalio/temporal}/main/LICENSE |
| S25 | 本地现有系统 | `D:\DSH_Cache\cache\tmp\team-workspace-v2\C-task\db-schema.sql:5,12-41,43-56,58-75,77-92`（契约、runs、artifacts、audit、task_meta） |

**未找到（明确声明，不编）**：OpenHands/automation 的 workflow 版本化机制；LangGraph 的 workflow 版本化原语；`langgraph-checkpoint-sqlite` 的具体 DDL 行号；Hatchet 的 workflow 版本化条目；Temporal 的 webhook 原语（确认为"需自建"）。另：README 里 Hatchet "retry policies" 具体参数未逐页读 `/v1/retry-policies`，本报告只采用 README 与架构页能直接佐证的表述。
