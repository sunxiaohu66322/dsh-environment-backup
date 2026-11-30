# @local/dsh-nowindow · 闪窗控制台

抓现行 + 根治 Windows 上反复弹出的**控制台黑框**（闪窗）。

两半，各有各的用处：

| 工具 | 干什么 | 什么时候用 |
| :-- | :-- | :-- |
| `nowindow_watch` | 后台采样**每个新出现的窗口**，记下 owner 进程、全路径、父进程链 | 用户说「一直弹窗/黑框/抢焦点」时 —— **先 start 采样、让用户复现一次、再 tail 拿铁证**，闪现 0.1 秒的进程也留痕 |
| `nowindow_scan` | 静态扫代码里**缺 no-window 标志**的启动点，每条给精确修法 | 写新的常驻服务之前；以及「还有哪些地方会闪」的预防性排查 |

`nowindow_watch` **按需运行，默认不启动**（只有 `autoStart: true` 才会在插件加载时自动起）。起采样用 `action="start"`，父进程是 DSH 本身 —— **DSH 退出，采样器 1 秒内自己结束**（每 25 tick 检查一次父 PID）。停止走 `watch.stop` 文件而不是硬杀，所以日志里一定留下 `watch-stop` 边界。

**用完即 `stop`。** 采样在跑 = 常驻一个 40 ms 轮询循环，并且把期间出现的**所有**新窗口记进日志 —— 平时没必要。主人说「用一下弹窗控制」时才起，诊断完就停。

## 为什么要做成工具：同一件事做过三轮

- **2026-07-21**（给 WSL CC / 下一个 AI 的两份交接）：103 每约 1 分钟弹 cmd/conhost，连弹 3–4 个。查出来源是 `HermesWebUI-Watchdog`（wscript → VBS → powershell → conhost）、`SSHGuardianWatchdog`（死任务，路径不存在，每次触发报错弹窗）、`sync_to_101.py` 的 scp。当时用 `monitor_conhost_popup.py` 每 60 秒快照可见 conhost 验证。
- **2026-07-23**（墨工交接）：仍弹。三个层面：计划任务 `cmd.exe /c powershell.exe -WindowStyle Hidden`（`-WindowStyle Hidden` 只对 powershell 生效，外层 cmd 照样闪）、NSSM 服务崩溃-重启循环、启动项 3 个 `.bat`（改成 `VBS Run(..., 0, False)`）。
- **2026-10-03**：又弹。真凶是 `拆书服务器.py`（9100 看板每 5 秒拉一次 `/api/state` → 真跑一次 `nvidia-smi`，缓存只有 3 秒）、`server_8791.py` 的 tasklist、`ollama守护.py` 的 powershell。改了 6 个文件加 `CREATE_NO_WINDOW`。

**每轮都是从零开始查**，这才是做成工具的理由 —— 有了采样器，"刚才闪的是什么"变成一次 tail。

## 病灶库（历史沉淀，`nowindow_scan` 的规则就是从这来的）

| 病灶 | 判据 | 修法 |
| :-- | :-- | :-- |
| **无控制台父进程 spawn 控制台程序**（主因） | 父进程是 pythonw / 计划任务宿主；窗口 owner 是 tasklist / nvidia-smi / powershell 一类 | Python `creationflags=subprocess.CREATE_NO_WINDOW`（0x08000000）；Node `windowsHide: true`；PowerShell `Start-Process -WindowStyle Hidden` |
| **`-WindowStyle Hidden` 盖不住外层 cmd** | 计划任务动作写成 `cmd /c powershell -WindowStyle Hidden ...` | 去掉 cmd 中间层，用 `pythonw.exe` 直启脚本 |
| **VBS `Run(..., 0, False)` 只隐藏直接子进程** | VBS 里再调 powershell | 同上：取消中间层；或让 VBS 直启 pythonw |
| **`CREATE_NO_WINDOW` 与 `DETACHED_PROCESS` 并用** | 两个标志同时出现 | MSDN 明确不该组合，可能留孤儿 conhost **反而**触发弹窗 —— 只留 `CREATE_NO_WINDOW` |
| **Windows OpenSSH `ssh.exe`/`scp.exe`** | subprocess 里出现 scp/ssh | 加标志也没用（已知行为）。改用库调用（paramiko） |
| **死任务** | 计划任务指向不存在的脚本 | 每次触发因找不到文件报错弹窗 → **禁用任务**，不是改标志 |
| **`.bat` 被无控制台父进程调用** | 计划任务/启动项里的 .bat | .bat 本身是控制台程序，必然闪 → 换成 pythonw 直启，或 VBS 包一层 |

**通用规律（一句话）**：*不弹窗是要显式要求的，不是默认行为。* 写任何常驻服务的 subprocess 前先问一句：**父进程有控制台吗？没有就必须显式隐藏。**

## 用法

在 DSH 会话里（**按需四步**）：

1. `nowindow_watch` `action="start"` —— 起采样（默认 `mode="console"`）。**它不会自己启动。**
2. 让用户复现一次「弹窗」。
3. `nowindow_watch` `action="tail"` `limit=30` —— 看捕获。每条带 `exe` / `path` / `chain`；`baseline: true` 表示这个窗口在采样器启动前就存在（**别把常驻窗口当成凶手**）。链上某个进程还活着时，按 PID 取它的命令行：`Get-CimInstance Win32_Process -Filter "ProcessId=<PID>" | Select-Object -ExpandProperty CommandLine`
4. `action="stop"` —— 收工。**诊断完就停，别留它常驻。**

补充：

- `action="start"` `mode="all"` —— 换成记录**所有**新窗口，用于「在弹但控制台模式抓不到」（弹窗可能是 `#32770` 对话框，不是控制台类）。切换模式会自动重启采样器。
- `action="clear"` —— 清空日志，避免上一轮的 `baseline` 行混进这次判断。
- `nowindow_scan` `path="J:\some\project"` —— 扫缺标志的启动点。

日志：`<logDir>/popups.jsonl`（默认 `default-workspace\logs\nowindow`）。`watch.ps.log` 收采样器自己的 stdout/stderr（Add-Type 编译失败之类看这里）。

## 两个刻意的设计取舍（都是量过之后定的）

1. **轮询 40ms，不用 `SetWinEventHook`。** 事件钩子要把原生回调打回 PowerShell 脚本块并自己跑消息循环，退出/回收时容易死锁。EnumWindows 在原生侧一轮 1–3 ms，40 ms 周期足够接住 ~100 ms 的闪现（实测 30 ms 闪现 4/4 命中）。**已知边界：低于约 40 ms 的窗口仍可能漏。**
2. **归属信息全走原生 API，一次 WMI 都不做。** 第一版用 `Get-CimInstance` 取进程名/父进程/命令行，实测每次 150–500 ms，一条记录要查 5 层 —— **每抓到一条新记录，采样循环就被堵约 2.5 秒，这段时间所有闪现一律漏掉**（实测 75 秒只抓到启动那一刻的 4 个常驻窗口，4 次刻意造的 30 ms 闪现 **0 命中**）。改用 `CreateToolhelp32Snapshot` 一次取回全表（约 1–5 ms）+ `QueryFullProcessImageName` 取全路径后，30 ms 闪现 **4/4 命中**。代价：不再记命令行 —— 需要时按 PID 单独查一次（那条进程通常是常驻的，查得到）。

**已知边界**：启动器退出得比采样还快时（wscript 启动 cmd 后立刻退出），链条会断在 `?(pid NNNN 已退出)`。PID 仍然记下来，它是查安全日志 4688 的钥匙。

## 验证

```powershell
cd G:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-nowindow
node verify.mjs      # 21 项断言，全过
```

`verify.mjs` 用 `wscript.exe` + VBS `Run(..., 1, True)` 造可见窗口 —— wscript 是 GUI 子系统程序、自身没有控制台，所以它启动的每个控制台程序都会拿到一个新的**可见**窗口：这正是本插件要暴露的机制，可在无 Python 依赖的情况下按需复现。

⚠️ **验证会产生真实可见的黑框**（每次运行 5 个，约 25 秒）。**主人正在用电脑时不要跑。**

## 注册

- 插件源码：本目录；`package.json` 的 `dsh.bundle.patch` 指向同目录 `cordis.patch.yml`（一行 `insert`）。
- profile：`I:\DSHHome\profiles\desktop\package.json` —— `dependencies` 里 `link:` 一行 + `dsh.profile.bundles` 里一行，然后 `pnpm install` 建 `node_modules\@local\dsh-nowindow` 符号链接。
- **改完必须重启 DSH 才加载**（bundle 在启动时装载）。重启后：设置 → 插件列表里应出现「闪窗控制台」。
- 改了 `watch-console.ps1` **不用重启 DSH**，但要让新脚本生效需重启采样器（`nowindow_watch` `action="stop"` 再 `start`）。

## 编码坑（踩过一次）

`watch-console.ps1` **必须带 UTF-8 BOM**。Windows PowerShell 5.1 读无 BOM 的 `.ps1` 会按系统 ANSI 码页（本机 GBK）解码，脚本里的中文字面量必然乱码 —— 实测 `已退出` 被写成 `宸查€€鍑?`。加 BOM（`EF BB BF`）后 5.1 与 7 都正确。修复方式：
```powershell
$c = Get-Content -Raw -Encoding utf8 $p
Set-Content -Path $p -Value $c -Encoding utf8BOM -NoNewline
```
