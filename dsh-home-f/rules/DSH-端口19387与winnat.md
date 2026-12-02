# DSH 端口 19387 与 winnat 保留端口（从 AGENTS.md 迁出 · 2026-11-03）

> 原位置：`AGENTS.md` 铁律 21 之后。为给新铁律腾预算迁到此处，内容一字未改。

**端口 19387 写死在 `apps/desktop-host/src/index.ts:30`。重启 DSH 一律走桌面
`DSH-Desktop-Start.cmd`；不要自己 `pnpm run start:desktop` 去拉第二个实例。**

- **`listen EACCES: permission denied 127.0.0.1:19387` 只有一个来源**：本机动态端口段被改成
  **10000–64999**，Hyper-V 的 `winnat` **每次启动都从这段里随机划走几块保留端口**
  （实测：`24319-24418 / 42329-42428 / 63473-63572` → 重启 winnat 后变成
  `15651-15750 / 17836-17935 / 18244-18343`）。划到 19387，DSH 就启动失败、15 个依赖
  `webServer` 的插件全部排队，并弹出**误导性的**「Disable third-party plugins」对话框 ——
  **与插件无关**：崩溃日志里 "Failed plugins" 只有 `webserver` 一个，是
  `apps/desktop/src/fatal-recovery.ts:73` 只认 `EADDRINUSE`、EACCES 掉进通用分支所致。

### 起不来时先做这三步（照抄，别猜）

```powershell
Get-ChildItem 'I:\DSHHome-userdata\logs\crash-*.log' | Sort LastWriteTime -Desc | Select -First 1  # 最新崩溃日志
netsh int ipv4 show excludedportrange protocol=tcp                                                  # 19387 落在哪种段里
Get-Content 'I:\DSHHome-userdata\logs\dsh-port-guard.log' -Tail 10                                  # 预检/开机任务干了什么
```

**判据**：崩溃日志里 `Failed plugins` **只有 `webserver` 一条**、其余十几个是 "waiting for services"
→ **端口问题，与任何插件无关，不要禁用插件**（那个「Disable third-party plugins」按钮是误诊）。
`Failed plugins` 里出现**别的插件名**才是插件问题，另查。

### 修法与两个入口（都在跑）

把 19387 与 19222（渲染调试口，同在抽签区）登记进 **Windows 人工排除段** —— 人工排除段
**winnat 不得占用、普通应用仍可正常 bind**（实测 `50000-50059` 用 `127.0.0.1` 与 `0.0.0.0` 都绑得成功），
**持久、跨重启有效**。成功一次即永久生效，故设两个入口互为备份：

| 入口                              | 触发            | 身份             | 做什么                                                                     |
|:--------------------------------- |:--------------- |:---------------- |:-------------------------------------------------------------------------- |
| 计划任务 **`DSH端口预占 (开机)`** | 开机 +30s       | SYSTEM / Highest | `DSH-Desktop-Preflight.ps1 -RegisterOnly`。那时 DSH 必然没起、端口必然空闲 |
| **`DSH-Desktop-Start.cmd`**       | 每次启动 DSH 前 | 当前用户         | 同一脚本不带参数：先拒第二个实例 → 等端口释放 → 再确保占坑                 |

- **留证**：两者都写 `I:\DSHHome-userdata\logs\dsh-port-guard.log`（ASCII，超 256KB 轮转 `.old`）。
  `[boot-reserve]` = 开机任务、`[launch]` = 启动预检、`add-FAILED … :: <netsh 原文>` = 失败原因。
- ⚠️ **加排除要求端口空闲**，占用中 netsh 回 `另一个程序正在使用此文件` ⇒
  **不能趁 DSH 开着补登记**（19387 被 DSH 持有，只能等下次开机或下次启动）。
- ⚠️ **动态段内的端口会被临时端口借走**（2026-10-04 实测：47003/47004/47101/47102 连续失败；
  受控测试 7 个里也栽 1 个），故脚本**失败重试 5 次 × 2 秒**。这是偶发，**不是权限问题**。
- ✅ **SYSTEM 身份能加排除**（受控实测 7 个成功 6 个）；本机 `EnableLUA=0`（UAC 关着），
  所以双击 `.cmd` 也不会因权限失败 —— **别再把失败归因于"没管理员权限"**。
- 端口被别的东西占用报 `EADDRINUSE`（实测），**EACCES 只对应 winnat 保留块**，两者要分清。

### 没做的事（更强，但代价更大）

把动态端口段**改回 Windows 默认 `49152–65535`**，19387/19222 就**结构性免疫**（`<49152` 永不进抽签池），
连排除段都不需要。**没做是因为它是全局改动**（影响所有程序的临时端口数量，且不知当初是谁、为何改宽）。
要动需无 Docker/WSL 在跑：`net stop winnat` → `netsh int ipv4 set dynamicport tcp start=49152 num=16384`
→ `net start winnat`。**要动先问主人。**
