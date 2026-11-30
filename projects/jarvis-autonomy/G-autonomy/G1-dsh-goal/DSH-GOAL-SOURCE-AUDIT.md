# DSH-GOAL-SOURCE-AUDIT.md

**审计对象**：本地实际安装的 DSH `0.2.2-rc.3`（`J:\dsh-022rc3`）
**审计日期**：2026-11-30
**方法**：直接读源码与类型定义，未依赖 README
**与上游 `jlu-lujing/dsh-studio` 的关系**：本地安装版自带完整 goal 包族（`packages/goal/`），**下文所有结论基于本地源码**；上游仓库用于核对是否为同一实现（见 §6）

---

## 0. 一句话结论

**DSH Goal 是「单个 Agent 在一个会话内的自动续跑机制」，不是「项目级目标系统」。** 它解决的是「让一个 agent 自己接着干活，直到干完或用完轮数」，完全不感知 Task / Run / Project / Artifact。**要做项目级目标，必须在它外面再建一层，不能把它当 Project Goal 用。**

| 用户问题 | 答案 |
|:--|:--|
| 1. 只管理单个 Agent 的目标？ | **是**（`Map<Agent, DriverState>`，一个 agent 一个当前 goal） |
| 2. 一轮完成后谁触发下一轮？ | `goal-round-driver` 监听 `agent/status → idle`，`agent.followup()` 注入下一条 |
| 3. 支持根据新结果改执行路径？ | **部分**。目标只能 edit 文字；路径靠每轮重读工作区，无显式 plan 结构 |
| 4. 支持多 Goal 并行？ | **同 agent 不行**；不同 agent 各自一个，可并行 |
| 5. 能否在已有 Task/Run ID 上运行？ | **不能**。它只认 Agent/Session，不认 Task/Run |
| 6. 如何避免无意义重复试错？ | 四道闸（见 §4），**但没有「同一动作重复 N 次」检测** |
| 7. 如何从中断 Session 恢复？ | durable phase 从 session log fold 回来；**activation 一律重置为 disarmed，需人 resume** |

---

## 2. 状态与版本机制

### 2.1 身份与乐观锁

```
packages/goal/goal/src/types.ts:17-25
  GoalId = Branded<'GoalId'>
  GoalRef { id, revision }   // revision 每次 durable mutation +1
```

**每个改动都要带 `revision`（compare-and-set）**，传旧 revision 会被拒。这天然防并发覆盖。

### 2.2 持久化阶段 vs 进程本地激活（关键设计）

```
types.ts:44-49   GoalPhase = 'active' | 'paused' | 'blocked' | 'complete'
types.ts:71-72   GoalActivation = 'armed' | 'disarmed'
types.ts:104-105 「Activation is process-local (never persisted)」
```

**这是整个机制最重要的一条**：
- `phase` = 目标在**逻辑上**什么状态 → 写进会话日志，重启后还在
- `activation` = 这个进程**现在是否允许自动续跑** → 纯内存，**重启必丢**

所以：**目标不会因为重启丢失，但自动续跑一定会停，必须有人 `resume` 才恢复。** 这不是 bug，是设计——防止重启后无人值守地跑飞。

### 2.3 持久化形态：会话事件 + fold

```
types.ts:95-106  GoalSnapshotChangeMeta { kind:'goal/change', version:1, operation, goal, roundsStarted, createdAt, updatedAt }
types.ts:119-126 GoalProjectionState { current, seenGoalIds, failure }
index.ts 23.5KB  GoalService
fold.ts  14.6KB  严格重放（reject 非正轮次、跳号、过期 revision、已停阶段、超上限）
```

**没有独立的 goal 数据库表**。goal 是 session event stream 的一部分，从事件流 fold 出来。这符合 DSH「会话日志是唯一真源」的整体设计。

### 2.4 轮次计数

```
types.ts:119  「only these admitted `user/message` events advance `roundsStarted`」
types.ts:121-130 GoalMessageSource { kind:'goal', goalId, revision, round }
```

**只有被承认的 goal 轮次消息才计数**，普通用户消息不计。所以「发了消息但被 reject」不会白烧一轮。

---

## 3. 轮次驱动：一轮结束后到底发生了什么

`packages/goal/goal-round-driver/src/index.ts`（484 行）

### 3.1 触发链（源码路径）

```
:274  ctx.on('agent/status', ...)
        if (status === 'idle') { ... requestDrive(state) }        ← 每次 agent 空闲
:302  ctx.on('goal/changed', ...)  → state.needsCheckpoint = true; requestDrive(state)
:299  requestDrive → :224 串行化 → :146 drive()
```

**触发条件不是定时器，是「agent 变空闲」这个事件。** 没有轮询、没有 setInterval。

### 3.2 drive() 的四道放行闸

```
:106-108  drivable(goal) = phase==='active' && activation==='armed'
:111-117  readyToDrive = fiber ACTIVE && !stopping && agent 仍存活 && status==='idle' && 无竞争消息
:177-181  若有 subagent，先等整棵子代理树跑完（waitForTreeWork）
:182-188  若 roundsStarted >= maxGoalRounds → block(code:'round-limit')，不续跑
```

### 3.3 续跑动作 = 给自己发一条用户消息

```
:190-195  round = roundsStarted + 1
          createUserMessage({ content, source:{kind:'goal', goalId, revision, round} })
:208      agent.followup(message)
```

`prompt.ts:12-25` 渲染的正文（原文）：
```
<goal_round>
Objective: "..."
Round: N/M

Continue working toward the objective in this same session. Treat the current
workspace, tool results, and durable session state as authoritative; inspect
them instead of assuming earlier narration is still current. Make concrete
progress and verify the result. Before claiming completion, gather evidence
that the whole objective is achieved, read the current goal, and mark it complete.
If work remains, leave the goal active for the next round. Follow the configured
goal-tool policy before reporting a blocker.
</goal_round>
```

**注意「inspect them instead of assuming earlier narration is still current」这句** —— 这是对抗「模型自己上一轮的叙述」的唯一手段，也是回答「如何避免重复试错」的第一道闸。

### 3.4 硬终止条件（不需要模型配合）

| 触发 | 动作 | 源码 |
|:--|:--|:--|
| 轮数用尽 | `block(code:'round-limit')` | `:182-188` |
| agent 报错 | `disarm`（保留 phase） | `:262-265` |
| `turn/end` reason=`max-tokens` | `disarm` | `:349-352` |
| agent 被 dispose | `disarm`（phase 保持 active） | `:357-360` |
| 排队失败 | `block(code:'queue-failed')` | `:209-220` |
| 步进前校验失败 | `block(code:'prompt-rejected')` | `:426-437` |

### 3.5 并发安全：一整套防抢跑的栅栏

```
:315-336  inbox inserted / claimed / discarded 三个事件跟踪 attempt 相位
:372-385  validReservation() 在 pre-step 复核：attempt 必须是 claimed、未 stale、
          goal id+revision 仍匹配、phase=active、activation=armed、round 正好是下一个
:400-409  不满足 → attempt.stale = true，reject 这一步，重新 requestDrive
```

**设计意图很清楚**：真人消息可能在任何时刻插进来，goal 轮次不能抢占人的输入。`competingQueued` 标记一旦触发，goal 轮次自动退让。

---

## 4. 工具层与权限边界

### 4.1 三个工具的签名（`tool-goal/src/index.ts`）

```
:196  get_goal()                                       无参数
:208  create_goal(objective, max_goal_rounds?)          objective 必填
:235  update_goal(goal_id, revision, action, objective?, max_goal_rounds?, blocked_reason?)
      action ∈ { edit, pause, resume, complete, blocked }
```

### 4.2 权限边界（`authority.ts`）—— 本次审计最重要的发现

**第一层：必须在自己驱动的回合里**

```
:47-60  goalToolExecution()
  - exec.agent 存在
  - ctx.agents.get(agent.id) === agent      ← 必须是同一个活实例
  - agent.status === 'running'
  - ctx.agents.currentInitiator() === agent ← 必须是自己驱动的回合
  - 存在 open turn
  否则 reject('GOAL_TOOL_DRIVER_REQUIRED')
```

**第二层：改目标必须真人**

```
:79-83  hasDirectHumanInput()
  若 session.header.origin === 'subagent' → 直接 false     ← ★ subagent 永远不行
  否则查本回合有没有 user/message 且 source.kind === 'user'
```

```
:99-102 requireDirectHuman()  → edit / pause / resume 必须过这一关
```

**第三层：标记完成可以放宽**

```
:110-117 completionAuthority()
  真人直接回合  → { kind:'direct-human' }
  或 当前 goal 的精确轮次（round === roundsStarted） → { kind:'goal-round' }
  否则 reject
```

**结论（对用户「Agent 和 subagent 的权限边界」的直接回答）：**

| 操作 | 顶层 agent + 真人消息 | 顶层 agent 的 goal 轮次 | subagent |
|:--|:--|:--|:--|
| `get_goal` | ✅ | ✅ | ✅（只读） |
| `create_goal` | ✅ | — | ❌ |
| `edit`（改目标） | ✅ | ❌ | ❌ |
| `pause` / `resume` | ✅ | ❌ | ❌ |
| `complete` | ✅ | ✅ | ❌ |
| `blocked` | ✅ | ✅ | ❌ |

**一句话：subagent 只能看，不能改。改目标这件事被硬锁在「真人对顶层 agent 说话」这一种入口上。**

### 4.3 这个设计对我们项目的含义

**它正好对应 T16 铁律的工程实现**：目标只有主人能改，agent 只能执行和报告完成/阻塞。**DSH 已经在单 agent 层面实现了「目标不可擅自变更」，我们不需要重造这一层，只需要在项目级复刻同样的边界。**

---

## 5. 能力清单（逐项·带源码位置）

| 能力 | 有/无 | 位置/说明 |
|:--|:--|:--|
| 单 agent 目标自动续跑 | ✅ | `goal-round-driver` 全体 |
| 目标持久化（跨重启） | ✅ | `goal/change` 会话事件 + fold.ts |
| 乐观锁防并发覆盖 | ✅ | `GoalRef.revision` CAS |
| 轮数硬上限 | ✅ | `maxGoalRounds` + `block('round-limit')` |
| 暂停/恢复 | ✅ | `pause` / `resume`，但 resume 需真人 |
| 完成判定 | ✅ | 模型调 `update_goal action=complete`，但要有 evidence |
| 阻塞上报（带机器码） | ✅ | `GoalBlockReason { code, message }` |
| **多次失败自动停** | ❌ | 只有 `agent/error` 一次就 disarm，无「N 次后升级」 |
| **同一动作重复检测** | ❌ | 没有 |
| **显式计划/版本** | ❌ | 无 plan 结构，只有 objective 一段文字 |
| **多 Goal 并行（同 agent）** | ❌ | 单 goal |
| **Task/Run 关联** | ❌ | 完全不知道它们存在 |
| **跨 agent 目标协调** | ❌ | 无 |
| **人工审批中间步骤** | ❌ | 只有 pause/complete 两个粗粒度点 |
| **事件驱动外部触发** | ❌ | 只在 agent idle 时自触发，不监听外部事件 |

---

## 6. 与上游 `jlu-lujing/dsh-studio` 的对应关系

```
[事实] 本地 DSH 0.2.2-rc.3 自带 packages/goal/{goal, goal-round-driver, tool-goal, command-goal}
       共 6 个实现文件 + 4 个测试文件（goal.spec.ts 38KB、goal-round-driver.spec.ts 57.8KB、
       tool-goal.spec.ts 33.9KB、command-goal.spec.ts 15.6KB、goal.e2e.ts 3.4KB）
[事实] docs/subsystems/goal.md 313 行，是有生成的 Cordis API 目录的正式子系统文档
[推断] 上游 dsh-studio 若是把 DSH 的一批插件打包成产品，goal 族很可能就是同一份源码的镜像；
       但我们**不需要去上游拿**——本地这份是运行时真正在跑的那份，且带完整测试
[建议] 上游仓库的价值在于可能含有「Project 层」的实验实现；若它有，值得读；
       若没有，说明项目级目标这一层需要我们自己建
```

**行动建议：** 不必等上游。本地这份已经够用，且是活代码。

---

## 7. 对 G 组设计的直接输入（六条硬结论）

1. **不要想把 Project Goal 映射成一个 DSH Goal** —— 一个 DSH Goal 只能在一个 agent 的一个会话里，而项目跨多 agent、多会话、多天。

2. **可以复用的是「边界模式」，不是代码** —— 「改目标必须真人、agent 只能报告完成/阻塞」这个边界，照抄到项目级；DSH 的实现方式是 `origin !== 'subagent'` + 本回合有真人消息，我们可以用同样的思路（Project Goal 的 edit 只接受 `human:*` actor）。

3. **`roundsStarted` 的设计值得抄** —— 只统计「被承认的轮次」，防止无效尝试烧预算。

4. **`phase` / `activation` 的分离必须抄** —— 目标状态持久化，但「是否自动继续」是运行时状态，进程一重启就归零，必须人工重新授权。**这正好符合「重启后不许无人值守跑飞」的安全要求。**

5. **DSH Goal 不能解决「多个任务并行 + 依赖调度」** —— 那是我们已有任务服务（18190）的职责，两者是**互补不是替代**：任务服务管「谁干什么、什么顺序」，DSH Goal 管「单个 agent 干完一轮后要不要接着干」。

6. **缺的那块必须自研**：跨会话的 Project Goal + Plan Revision + 事件驱动外部触发 + 多 agent 协调。

---

## 8. 证据索引

```
J:\dsh-022rc3\packages\goal\goal\src\types.ts                    149 行  状态与版本机制
J:\dsh-022rc3\packages\goal\goal\src\index.ts                   23.5 KB  GoalService
J:\dsh-022rc3\packages\goal\goal\src\fold.ts                    14.6 KB  严格重放
J:\dsh-022rc3\packages\goal\goal-round-driver\src\index.ts      484 行   轮次驱动（核心）
J:\dsh-022rc3\packages\goal\goal-round-driver\src\prompt.ts      26 行   续跑提示词原文
J:\dsh-022rc3\packages\goal\tool-goal\src\index.ts              12.7 KB  三个工具签名
J:\dsh-022rc3\packages\goal\tool-goal\src\authority.ts          117 行   权限边界（核心）
J:\dsh-022rc3\packages\goal\command-goal\src\index.ts             8.2 KB  /goal 命令
J:\dsh-022rc3\docs\subsystems\goal.md                           313 行   正式子系统文档
J:\dsh-022rc3\packages\goal\goal\src\types.ts:104-105           「activation 从不持久化」
J:\dsh-022rc3\packages\goal\tool-goal\src\authority.ts:80       「origin === 'subagent' → false」
J:\dsh-022rc3\packages\goal\goal-round-driver\src\index.ts:456-459  插件加载一律 disarm
```
