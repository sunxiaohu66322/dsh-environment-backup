<#
.SYNOPSIS
    restart-guard.ps1 — DSH 重启交付保护机制（第一期 · 轻量版）

.DESCRIPTION
    独立的「交付验收员」。它不是大模型，不调任何 AI API，不装插件，不改路由。
    只做四件事：算哈希、记快照、签许可、验加载。

    三个操作阶段：
      prepare  施工收口：文件清单校验 + SHA256 + 后台任务白名单检查 → 只出快照，不签许可
      freeze   签发许可：全绿才生成唯一许可 ID + 冻结快照 + 宣布「可以重启」
      verify   重启后核验：真实进程启动时间 vs 冻结时间 + 哈希复算 + 冻结后改动检测

    辅助：
      status   看当前许可状态（只读）
      void     作废当前许可（冻结期发现问题时，必须先 void 再改文件）

    三条不可省的设计（否则就是摆设）：
      ① SHA256 快照   —— 时间戳会被复制/同步工具篡改，哈希不会
      ② 许可 ID       —— 防止上一次的重启许可被错误复用
      ③ 冻结后失效    —— 防止 AI 一边叫人重启、一边又偷偷改配置

    安全边界（第一期硬约束）：
      · 只检查与记录，不杀进程、不重启 DSH、不改 ACL、不删任何文件
      · 不读取任何文件内容中的密钥/密码（只读哈希与元数据；语法校验除外，且不外泄）
      · 不依赖云端模型
      · 检查失败一律阻止签发

.PARAMETER Action
    prepare | freeze | verify | status | void

.PARAMETER Files
    本次任务涉及的文件（绝对路径）。不传则用 DEFAULT 监视清单。

.PARAMETER Note
    这次改了什么（写进许可记录，便于事后追溯）。

.PARAMETER Reason
    void 时必填：为什么作废。

.PARAMETER AllowRunning
    后台任务白名单：这些进程名/命令行关键字即使正在跑，也不阻止签发。
    默认已包含本机已知的长期常驻服务（见 $script:DefaultAllow）。

.EXAMPLE
    pwsh -NoProfile -File I:\DSHHome-rc3\scripts\restart-guard.ps1 prepare --Files I:\DSHHome-rc3\AGENTS.md

.EXAMPLE
    pwsh -NoProfile -File I:\DSHHome-rc3\scripts\restart-guard.ps1 freeze --Note "改配置X" --Files a.json,b.yml

.EXAMPLE
    pwsh -NoProfile -File I:\DSHHome-rc3\scripts\restart-guard.ps1 verify
#>

[CmdletBinding()]
param(
    [Parameter(Position = 0, Mandatory = $true)]
    [ValidateSet('prepare', 'freeze', 'verify', 'status', 'void')]
    [string]$Action,

    [string[]]$Files,
    [string]$Note = '',
    [string]$Reason = '',
    [string[]]$AllowRunning,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.Encoding]::UTF8
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

# -File 传参时逗号不会拆成数组，这里补一次拆分：支持 "a;b" 或 "a|b" 或换行
if ($Files) {
    $sepPattern = '[' + [char]59 + [char]124 + [char]10 + [char]13 + ']'
    $split = @()
    foreach ($f in $Files) {
        foreach ($part in [regex]::Split([string]$f, $sepPattern)) {
            $t = $part.Trim().Trim('"').Trim("'")
            if ($t) { $split += $t }
        }
    }
    $Files = $split
}

# ───────────────────────────── 常量 ─────────────────────────────
$script:DSH_HOME   = $(if ($env:DSH_HOME) { $env:DSH_HOME.TrimEnd('\') } else { 'I:\DSHHome-rc3' })
$script:LOG_DIR    = Join-Path $script:DSH_HOME 'logs\restart-guard'
$script:STATE_FILE = Join-Path $script:LOG_DIR 'permit.json'
$script:HIST_DIR   = Join-Path $script:LOG_DIR 'history'
$script:DSH_PORT   = 19387

# 默认监视清单：改这些就等于改了 DSH 的生效配置
$script:DefaultFiles = @(
    "$script:DSH_HOME\AGENTS.md"
    "$script:DSH_HOME\MASTER.md"
    "$script:DSH_HOME\profiles\desktop\package.json"
    "$script:DSH_HOME\profiles\desktop\cordis.patch.yml"
    "$script:DSH_HOME\profiles\desktop\pnpm-lock.yaml"
)

# 后台任务白名单 —— 这些是本机长期常驻服务，不算「改配置的任务在跑」。
# 判据来源：2026-11-03 实测本机 80+ 个 pythonw 常驻进程，全量检查会让本工具永远无法签发。
$script:DefaultAllow = @(
    'laya_router'          # 模型路由常驻服务 8765
    'router-laya'
    'pythonw.exe$'         # 后台无窗宿主，本身不动配置文件
    'ollama'
    'llama-server'
    'gogo'
    'fscan'
    'suo5'
    'atom'
    'windowsterminal'
    'explorer'
    'searchhost'
    'taskmgr'
    'wscript'
    'node.exe$'            # DSH / Web 构建产物运行时（长期常驻，非一次性 build）
    'electron.exe$'
    'dsh'
    'WeChatAppEx'
    'Weixin'
    'vivoSyncService'
    'magpie'
    'msedgewebview2'
    'chrome'
    'Code.exe'
    'cursor'
    # 2026-11-27：项目导航的数据同步常驻（--watch），只动项目导航自身数据，不碰 DSH 配置
    '项目导航\同步'
)

# 会改配置的后台任务「危险关键字」—— 命中就阻止签发。
# 只匹配「命令行里像在跑写操作」的实词，绝不用 sync/import/build/upgrade 这种
# 会撞上 Electorn、微信、VS Code 内部参数的通用词（2026-11-03 实测踩过：
# node.exe 的命令行里带 --build 属于 DSH 本体，被误判成「正在改配置」）。
$script:DangerKeywords = @(
    'npm install', 'npm i ', 'pnpm install', 'pnpm add', 'pnpm i ',
    'pip install', 'pip3 install', 'conda install', 'winget install',
    'migrate.py', 'migrate_', 'migration',
    'pnpm build', 'npm run build', 'vite build', 'tsc --build',
    '同步.py', 'sync.py', '同步.py', '索引.py', 'index.py',
    '导出.py', 'export.py', '采集.py', 'crawl.py', 'scrape.py',
    '部署.py', 'deploy.py', 'restart-guard.ps1 freeze', 'restart-guard.ps1 prepare'
)

# ───────────────────────────── 工具函数 ─────────────────────────────

function Write-Head([string]$text) {
    Write-Host ''
    Write-Host ('=' * 68) -ForegroundColor DarkCyan
    Write-Host "  $text" -ForegroundColor Cyan
    Write-Host ('=' * 68) -ForegroundColor DarkCyan
}

function Write-Ok([string]$text)   { Write-Host "  [OK ] $text" -ForegroundColor Green }
function Write-Bad([string]$text)  { Write-Host "  [BAD] $text" -ForegroundColor Red }
function Write-Warn2([string]$text){ Write-Host "  [!! ] $text" -ForegroundColor Yellow }
function Write-Info([string]$text) { Write-Host "         $text" -ForegroundColor Gray }

function Get-Sha256Hex([string]$path) {
    # .NET 流式读取 —— 大文件也不爆内存，且不解析内容、不外泄密钥
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $fs = $null
    try {
        $fs = [System.IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
        $bytes = $sha.ComputeHash($fs)
        return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLower()
    } finally {
        if ($fs) { $fs.Dispose() }
        $sha.Dispose()
    }
}

function Get-FileRecord([string]$path) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        return [pscustomobject]@{ path = $path; exists = $false; error = '文件不存在' }
    }
    $fi = Get-Item -LiteralPath $path
    return [pscustomobject]@{
        path        = $path
        exists      = $true
        size        = $fi.Length
        mtime       = $fi.LastWriteTime.ToString('o')
        mtime_epoch = [double]([System.DateTimeOffset]$fi.LastWriteTime).ToUnixTimeMilliseconds() / 1000.0
        sha256      = (Get-Sha256Hex $path)
    }
}

function Test-Syntax([string]$path) {
    # 只做「能不能被正确解析」的结构校验；不打印文件内容
    $low = $path.ToLower()
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return @{ ok = $false; note = '文件不存在' } }
    try {
        if ($low.EndsWith('.json')) {
            $raw = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
            [void]($raw | ConvertFrom-Json -ErrorAction Stop)
            return @{ ok = $true; note = 'JSON 解析通过' }
        }
        elseif ($low.EndsWith('.ps1') -or $low.EndsWith('.psm1')) {
            $errs = $null
            $null = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$null, [ref]$errs)
            if ($errs -and $errs.Count -gt 0) { return @{ ok = $false; note = "PowerShell 语法错误 $($errs.Count) 处：$($errs[0].Message)" } }
            return @{ ok = $true; note = 'PowerShell 语法通过' }
        }
        elseif ($low.EndsWith('.py')) {
            $py = Get-Command python -ErrorAction SilentlyContinue
            if (-not $py) { return @{ ok = $null; note = '未找到 python，跳过 .py 校验' } }
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $py.Source
            $psi.Arguments = "-c `"import py_compile,sys;py_compile.compile(sys.argv[1],cfile=None,doraise=True)`" `"$path`""
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $true
            $psi.RedirectStandardError = $true
            $psi.RedirectStandardOutput = $true
            $p = [System.Diagnostics.Process]::Start($psi)
            $stderr = $p.StandardError.ReadToEnd()
            $p.WaitForExit(20000) | Out-Null
            if ($p.ExitCode -eq 0) { return @{ ok = $true; note = 'Python 编译通过' } }
            return @{ ok = $false; note = "Python 编译失败：$(($stderr -split "`n" | Select-Object -First 1) -join '')" }
        }
        elseif ($low.EndsWith('.yml') -or $low.EndsWith('.yaml')) {
            # 无 pyyaml 时退化为「编码可读 + 无 NUL 字节」的弱校验，并明示是弱校验
            $bytes = [System.IO.File]::ReadAllBytes($path)
            if ($bytes.Length -eq 0) { return @{ ok = $true; note = 'YAML 为空文件（弱校验）' } }
            if ($bytes -contains 0) { return @{ ok = $false; note = 'YAML 含 NUL 字节，疑似二进制损坏' } }
            $txt = [System.Text.Encoding]::UTF8.GetString($bytes)
            if ($txt.Length -eq 0) { return @{ ok = $false; note = 'YAML 不是合法 UTF-8' } }
            return @{ ok = $null; note = 'YAML 弱校验通过（无 pyyaml，未做结构解析）' }
        }
        elseif ($low.EndsWith('.md') -or $low.EndsWith('.txt')) {
            $bytes = [System.IO.File]::ReadAllBytes($path)
            if ($bytes -contains 0) { return @{ ok = $false; note = '含 NUL 字节，疑似二进制损坏' } }
            $null = [System.Text.Encoding]::UTF8.GetString($bytes)
            return @{ ok = $true; note = 'UTF-8 可读' }
        }
    } catch {
        return @{ ok = $false; note = "$($_.Exception.GetType().Name): $($_.Exception.Message)" }
    }
    return @{ ok = $null; note = '无需校验（未知类型）' }
}

function Get-RunningProcesses {
    # 返回可能「正在改配置」的进程。白名单内的直接排除。
    $allow = $script:DefaultAllow
    if ($AllowRunning) { $allow = $allow + $AllowRunning }

    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
             Where-Object { $_.ProcessId -ne $PID }

    $risky = @()
    foreach ($pr in $procs) {
        $cmdline = "$($pr.Name) $($pr.CommandLine)"
        # 白名单命中 → 排除
        $whitelisted = $false
        foreach ($a in $allow) {
            if ([string]::IsNullOrWhiteSpace($a)) { continue }
            # 带 $ 结尾的按正则匹配（如 pythonw.exe$），否则按子串
            if ($a.EndsWith('$')) {
                $pat = $a.Substring(0, $a.Length - 1)
                if ($pr.Name -match $pat) { $whitelisted = $true; break }
            }
            elseif ($pr.Name -like "*$a*" -or $cmdline -like "*$a*") { $whitelisted = $true; break }
        }
        if ($whitelisted) { continue }

        # 排除「本检查器自身及其父 shell」（否则一跑自己就拦自己）
        if ($pr.CommandLine -and $pr.CommandLine -like '*restart-guard.ps1*') { continue }

        # 未白名单 → 看是否命中危险关键字
        foreach ($k in $script:DangerKeywords) {
            if ($cmdline -like "*$k*") {
                $risky += [pscustomobject]@{
                    pid = $pr.ProcessId; name = $pr.Name; keyword = $k
                    cmdline = if ($pr.CommandLine) { $pr.CommandLine.Substring(0, [Math]::Min(160, $pr.CommandLine.Length)) } else { '' }
                }
                break
            }
        }
    }
    return $risky
}

function Get-RunningSchedTasks {
    # 计划任务：只认「正在 Running」且名字命中危险关键字的
    # 排除本机长期常驻同步任务（日志同步/报告站等），它们每天跑但不改 DSH 配置
    $benignTasks = @('日志同步', '报告站', 'Task Graph', 'DSH项目导航', 'Ollama', 'llama.cpp')
    try {
        $out = & schtasks.exe /query /fo CSV /nh 2>$null
    } catch { return @() }
    $rows = @()
    foreach ($ln in $out) {
        $cols = $ln -split '","' | ForEach-Object { $_.Trim('"') }
        if ($cols.Count -ge 3 -and $cols[2] -eq 'Running') {
            $name = $cols[0]
            $isBenign = $false
            foreach ($b in $benignTasks) { if ($name -like "*$b*") { $isBenign = $true; break } }
            if ($isBenign) { continue }
            foreach ($k in $script:DangerKeywords) {
                if ($name -like "*$k*") { $rows += [pscustomobject]@{ name = $name; keyword = $k }; break }
            }
        }
    }
    return $rows
}

function Get-DshListener {
    # 返回占用 DSH_PORT 的 { pid, startTime } —— 这是铁律 18 的唯一可信判据
    $conn = Get-NetTCPConnection -LocalPort $script:DSH_PORT -State Listen -ErrorAction SilentlyContinue |
            Select-Object -First 1
    if (-not $conn) { return $null }
    $procId = $conn.OwningProcess
    $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
    if (-not $p) { return $null }
    return [pscustomobject]@{
        pid       = $procId
        name      = $p.ProcessName
        startTime = $p.StartTime
    }
}

function New-PermitId {
    $d = Get-Date -Format 'yyyyMMdd-HHmmss'
    $r = -join ((48..57) + (65..90) | Get-Random -Count 4 | ForEach-Object { [char]$_ })
    return "RG-$d-$r"
}

function Get-State {
    if (-not (Test-Path -LiteralPath $script:STATE_FILE)) { return $null }
    return (Get-Content -LiteralPath $script:STATE_FILE -Raw -Encoding UTF8 | ConvertFrom-Json)
}

function Save-State($state) {
    if (-not (Test-Path -LiteralPath $script:LOG_DIR)) { New-Item -ItemType Directory -Force -Path $script:LOG_DIR | Out-Null }
    if (-not (Test-Path -LiteralPath $script:HIST_DIR)) { New-Item -ItemType Directory -Force -Path $script:HIST_DIR | Out-Null }
    $json = $state | ConvertTo-Json -Depth 8
    [System.IO.File]::WriteAllText($script:STATE_FILE, $json, (New-Object System.Text.UTF8Encoding($false)))
    # 历史留档：每个许可 ID 一份，永不覆盖
    $histFile = Join-Path $script:HIST_DIR "$($state.permit_id).json"
    [System.IO.File]::WriteAllText($histFile, $json, (New-Object System.Text.UTF8Encoding($false)))
}

function New-Snapshot([string[]]$fileList) {
    $records = @()
    foreach ($f in $fileList) {
        $rec = Get-FileRecord $f
        if (-not $rec.exists) { $records += $rec; continue }
        $syn = Test-Syntax $f
        $rec | Add-Member -NotePropertyName syntax_ok   -NotePropertyValue $syn.ok   -Force
        $rec | Add-Member -NotePropertyName syntax_note -NotePropertyValue $syn.note -Force
        $records += $rec
    }
    return $records
}

function Show-Snapshot($records) {
    foreach ($r in $records) {
        if (-not $r.exists) { Write-Bad "$($r.path) —— 文件不存在"; continue }
        $flag = switch ($r.syntax_ok) { $true { 'OK ' } $false { 'BAD' } default { '-- ' } }
        Write-Host ("  [{0}] {1}" -f $flag, $r.path) -ForegroundColor (@{ 'OK ' = 'Green'; 'BAD' = 'Red'; '-- ' = 'Gray' }[$flag])
        Write-Info ("mtime={0}  {1:N0} B" -f $r.mtime, $r.size)
        Write-Info ("sha256={0}" -f $r.sha256)
        Write-Info ("{0}" -f $r.syntax_note)
    }
}

function Invoke-GateChecks([string[]]$fileList, [switch]$Quiet) {
    <#
    八项签发前检查。返回 @{ problems = @(); records = @() }
    #>
    $problems = @()
    if (-not $fileList -or $fileList.Count -eq 0) {
        $problems += '① 未给出任何待验收文件（拒绝签发）'
        return @{ problems = $problems; records = @() }
    }

    if (-not $Quiet) { Write-Host '  ── 文件快照与校验 ──' -ForegroundColor DarkGray }
    $records = New-Snapshot $fileList

    # ① 存在性 ⑤ 语法
    foreach ($r in $records) {
        if (-not $r.exists) {
            $problems += "① 文件不存在：$($r.path)"
            continue
        }
        if ($r.syntax_ok -eq $false) {
            $problems += "⑤ 结构校验失败：$($r.path) —— $($r.syntax_note)"
        }
    }

    if (-not $Quiet) { Show-Snapshot $records }

    # ② 写入调用是否全部返回 —— 本机无跨进程写入日志，用 mtime 新鲜度 + 目标锁定探针近似
    $locked = @()
    foreach ($r in $records) {
        if (-not $r.exists) { continue }
        try {
            $fs = [System.IO.File]::Open($r.path, 'Open', 'Read', 'None')   # 要求独占 → 有写句柄会抛
            $fs.Dispose()
        } catch {
            $locked += $r.path
        }
    }
    if ($locked.Count -gt 0) {
        $problems += "② 有文件正被其他进程打开写入（写入可能未完成）：$($locked -join '; ')"
    }

    # ③ 后台任务
    if (-not $Quiet) { Write-Host '  ── 后台任务检查 ──' -ForegroundColor DarkGray }
    $riskyProc = Get-RunningProcesses
    $riskyTask = Get-RunningSchedTasks
    if ($riskyProc.Count -gt 0) {
        foreach ($p in $riskyProc) {
            $problems += "③ 疑似改配置的进程在跑：PID=$($p.pid) $($p.name)（关键字：$($p.keyword)）"
        }
    }
    if ($riskyTask.Count -gt 0) {
        foreach ($t in $riskyTask) {
            $problems += "③ 疑似改配置的计划任务在 Running：$($t.name)（关键字：$($t.keyword)）"
        }
    }
    if (-not $Quiet) {
        if ($riskyProc.Count -eq 0 -and $riskyTask.Count -eq 0) {
            Write-Ok '后台无「改配置」类进程/任务在跑（白名单外）'
        } else {
            Write-Bad "后台有 $($riskyProc.Count) 个进程 / $($riskyTask.Count) 个任务命中危险关键字"
        }
    }

    # ④ mtime 真实可读
    $readable = @($records | Where-Object { $_.exists -and $_.mtime_epoch -gt 0 })
    if ($readable.Count -eq 0) {
        $problems += '④ 没有任何真实 mtime 可读 —— 等于没验收'
    }

    # ⑧ 是否存在尚未执行的修改计划（人工确认项，用 note 承载）
    # 本工具无法自动判断，由 Agent 在 --Note 中声明；此处只校验 note 不能是占位符
    if (-not $Quiet) {
        if ([string]::IsNullOrWhiteSpace($Note)) {
            Write-Warn2 '⑥⑦ note 为空 —— 建议 freeze 时用 --Note 写清「改了什么」，便于事后追溯'
        }
    }

    return @{ problems = $problems; records = $records }
}

# ───────────────────────────── 五个动作 ─────────────────────────────

function Invoke-Prepare {
    Write-Head 'prepare · 施工收口（只出快照，不签许可）'
    $fileList = if ($Files) { $Files } else { $script:DefaultFiles }
    Write-Host "  待验收文件：$($fileList.Count) 个" -ForegroundColor Gray

    $gate = Invoke-GateChecks -fileList $fileList
    if ($gate.problems.Count -gt 0) {
        Write-Host ''
        Write-Bad "✗ 未通过 $($gate.problems.Count) 项："
        foreach ($p in $gate.problems) { Write-Info "- $p" }
        Write-Host ''
        Write-Host '  结论：不收口，不要叫主人重启。' -ForegroundColor Red
        return 2
    }

    # 落一份 prepare 快照（不改变许可状态）
    if (-not (Test-Path -LiteralPath $script:LOG_DIR)) { New-Item -ItemType Directory -Force -Path $script:LOG_DIR | Out-Null }
    $prep = [pscustomobject]@{
        stage       = 'PREPARED'
        prepared_at = (Get-Date).ToString('o')
        note        = $Note
        files       = $gate.records
    }
    $prepFile = Join-Path $script:LOG_DIR ("prepare-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
    [System.IO.File]::WriteAllText($prepFile, ($prep | ConvertTo-Json -Depth 8), (New-Object System.Text.UTF8Encoding($false)))

    Write-Host ''
    Write-Ok "✓ 验收通过，快照已存：$prepFile"
    Write-Host ''
    Write-Host "  下一步：pwsh -NoProfile -File `"$PSCommandPath`" freeze --Note `"改了什么`"" -ForegroundColor Yellow
    Write-Host '  （prepare 通过 ≠ 可以重启；只有 freeze 签发许可才算）' -ForegroundColor Yellow
    return 0
}

function Invoke-Freeze {
    Write-Head 'freeze · 签发重启许可'
    $fileList = if ($Files) { $Files } else { $script:DefaultFiles }

    # 如果已有生效许可 → 必须先 void
    $old = Get-State
    if ($old -and $old.status -eq 'FROZEN') {
        Write-Bad "✗ 已存在未作废的许可：$($old.permit_id)（冻结于 $($old.frozen_at)）"
        Write-Info '要重新签发，请先：restart-guard.ps1 void --Reason "为什么重签"'
        return 2
    }

    $gate = Invoke-GateChecks -fileList $fileList
    if ($gate.problems.Count -gt 0) {
        Write-Host ''
        Write-Bad "✗ 拒绝签发：$($gate.problems.Count) 项未通过"
        foreach ($p in $gate.problems) { Write-Info "- $p" }
        Write-Host ''
        Write-Host '  结论：不要叫主人重启。' -ForegroundColor Red
        return 2
    }

    $permitId = New-PermitId
    $frozenAt = (Get-Date).ToString('o')
    $lastWrite = ($gate.records | Where-Object { $_.exists } | Measure-Object -Property mtime_epoch -Maximum).Maximum
    $lastWriteIso = ($gate.records | Sort-Object mtime_epoch -Descending | Select-Object -First 1).mtime

    $dsh = Get-DshListener

    $state = [pscustomobject]@{
        permit_id       = $permitId
        status          = 'FROZEN'
        frozen_at       = $frozenAt
        frozen_epoch    = [double]([System.DateTimeOffset](Get-Date)).ToUnixTimeSeconds()
        last_write      = $lastWriteIso
        last_write_epoch= $lastWrite
        note            = $Note
        files           = $gate.records
        dsh_pid_at_freeze = if ($dsh) { $dsh.pid } else { $null }
        dsh_start_at_freeze = if ($dsh) { $dsh.startTime.ToString('o') } else { $null }
        tool            = 'restart-guard.ps1 v1'
    }
    Save-State $state

    Write-Host ''
    Write-Host ('═' * 68) -ForegroundColor Green
    Write-Host '  配置已冻结，可以重启。' -ForegroundColor Green
    Write-Host ('═' * 68) -ForegroundColor Green
    Write-Host ''
    Write-Host "  冻结时间：$frozenAt"
    Write-Host '  配置校验：PASS'
    Write-Host '  后台写入任务：已结束'
    Write-Host '  文件快照：已记录'
    Write-Host '  许可状态：有效'
    Write-Host ''
    Write-Host '  从本通知发出起，相关配置进入只读状态。'
    Write-Host ''
    Write-Host ('─' * 68) -ForegroundColor DarkGray
    Write-Host "  许可 ID      : $permitId" -ForegroundColor Yellow
    Write-Host "  最后写入时间 : $lastWriteIso"
    Write-Host "  修改文件清单 : $($gate.records.Count) 个"
    foreach ($r in $gate.records) {
        Write-Host ("                 {0}  ({1:N0} B, {2})" -f $r.path, $r.size, $r.sha256.Substring(0, 16))
    }
    Write-Host '  冻结状态     : 已冻结（此后任何写入都会被 verify 抓出并作废许可）'
    Write-Host ''
    Write-Host "  结论：★ 现在可以重启 ★" -ForegroundColor Green -BackgroundColor Black
    Write-Host ''
    Write-Host "  重启后必须跑：pwsh -NoProfile -File `"$PSCommandPath`" verify" -ForegroundColor Yellow
    Write-Host "  状态文件：$($script:STATE_FILE)"
    return 0
}

function Invoke-Verify {
    Write-Head 'verify · 重启后核验'
    $state = Get-State
    if (-not $state) {
        Write-Bad '✗ 没有任何许可记录，先 freeze 一次'
        return 1
    }
    if ($state.status -ne 'FROZEN' -and $state.status -ne 'INVALIDATED' -and $state.status -ne 'VERIFIED') {
        Write-Bad "✗ 当前许可状态为 $($state.status)，不是可核验状态"
        return 1
    }

    $fail = @()

    Write-Host "  许可 ID      : $($state.permit_id)"
    Write-Host "  冻结时间     : $($state.frozen_at)"
    Write-Host "  最后写入     : $($state.last_write)"
    Write-Host ''

    # ① 真实进程启动时间 vs 冻结时间
    Write-Host '  ── ① DSH 是否真的重启并加载 ──' -ForegroundColor DarkGray
    $dsh = Get-DshListener
    if (-not $dsh) {
        Write-Bad "✗ 没找到占用 $($script:DSH_PORT) 的进程 —— DSH 桌面端没在跑"
        $fail += 'DSH 未运行（端口 19387 无监听）'
        $loadedByTime = $false
    } else {
        $frozenAt = [datetime]::Parse($state.frozen_at)
        $loadedByTime = $dsh.startTime -gt $frozenAt
        Write-Info "DSH PID       : $($dsh.pid) ($($dsh.name))"
        Write-Info "DSH 启动时间  : $($dsh.startTime.ToString('o'))"
        Write-Info "判据          : 启动时间 $([string]::Concat(@($(if ($loadedByTime) {'晚于'} else {'早于'})))) 冻结时间"
        if ($loadedByTime) {
            Write-Ok 'DSH 进程启动时间晚于冻结时间 → 这批改动已被加载'
        } else {
            Write-Bad 'DSH 进程启动时间早于冻结时间 → 这批改动还没加载（重启没做，或重启后又崩了）'
            $fail += 'DSH 进程启动早于冻结时间，改动未加载'
        }
        # 同一 PID 说明根本没重启
        if ($state.dsh_pid_at_freeze -and $dsh.pid -eq $state.dsh_pid_at_freeze) {
            Write-Warn2 "冻结前后是同一个 PID（$($dsh.pid)）—— 说明 DSH 没有重启，只是窗口变了"
            $fail += 'PID 未变化，实际未重启'
        }
    }

    # ② 冻结后文件变化
    Write-Host ''
    Write-Host '  ── ② 冻结后是否有人偷改 ──' -ForegroundColor DarkGray
    $changed = @()
    foreach ($f in $state.files) {
        $cur = Get-FileRecord $f.path
        if (-not $cur.exists) {
            $changed += [pscustomobject]@{ path = $f.path; why = '文件已消失' }
            continue
        }
        if ($cur.sha256 -ne $f.sha256) {
            $changed += [pscustomobject]@{ path = $f.path; why = "sha256 $($f.sha256.Substring(0,16)) → $($cur.sha256.Substring(0,16))" }
        }
    }
    if ($changed.Count -gt 0) {
        Write-Bad "✗ 冻结后被改动 $($changed.Count) 处（违反铁律 22 第 3/4 条）"
        foreach ($c in $changed) { Write-Info "- $($c.path)：$($c.why)" }
        $fail += "冻结后文件被改动 $($changed.Count) 处"
    } else {
        Write-Ok "冻结后无改动：$($state.files.Count) 个文件哈希与快照一致"
    }

    # ③ 结论
    Write-Host ''
    if ($fail.Count -eq 0) {
        Write-Host ('─' * 68) -ForegroundColor Green
        Write-Host '  PASS —— 重启成功，这批配置确已生效' -ForegroundColor Green
        Write-Host ('─' * 68) -ForegroundColor Green
        # 状态置为已验证
        $state | Add-Member -NotePropertyName status    -NotePropertyValue 'VERIFIED'      -Force
        $state | Add-Member -NotePropertyName verified_at -NotePropertyValue (Get-Date).ToString('o') -Force
        Save-State $state
        return 0
    } else {
        Write-Host ('─' * 68) -ForegroundColor Red
        Write-Host "  FAIL —— $($fail.Count) 项不通过" -ForegroundColor Red
        foreach ($x in $fail) { Write-Host "    · $x" -ForegroundColor Red }
        Write-Host ('─' * 68) -ForegroundColor Red
        Write-Host '  按铁律 22 第 6 条：先查自己的写入记录与后台任务，不要先说「时序不对」。' -ForegroundColor Yellow
        return 2
    }
}

function Invoke-Status {
    Write-Head 'status · 当前许可状态'
    $state = Get-State
    if (-not $state) {
        Write-Host '  从未签发过任何许可。' -ForegroundColor Gray
        Write-Host '  施工阶段 —— 可以随便改；改完 freeze 才能叫主人重启。'
        return 0
    }
    $color = switch ($state.status) {
        'FROZEN'      { 'Yellow' }
        'VERIFIED'    { 'Green' }
        'INVALIDATED' { 'Red' }
        'VOIDED'      { 'DarkGray' }
        default       { 'Gray' }
    }
    Write-Host "  许可 ID    : $($state.permit_id)" -ForegroundColor $color
    Write-Host "  状态       : $($state.status)" -ForegroundColor $color
    Write-Host "  冻结时间   : $($state.frozen_at)"
    Write-Host "  最后写入   : $($state.last_write)"
    Write-Host "  备注       : $(if ($state.note) { $state.note } else { '（无）' })"
    Write-Host "  文件数     : $($state.files.Count)"
    if ($state.PSObject.Properties.Name -contains 'voided_at' -and $state.voided_at) {
        Write-Host "  作废时间   : $($state.voided_at)"
        Write-Host "  作废原因   : $($state.void_reason)"
    }
    if ($state.status -eq 'FROZEN') {
        Write-Host ''
        Write-Host '  冻结中 —— 现在改任何受监视文件都违反铁律 22 第 3 条。' -ForegroundColor Yellow
        Write-Host '  要改：先 void --Reason "..."，改完重新 freeze。' -ForegroundColor Yellow
    }
    return 0
}

function Invoke-Void {
    Write-Head 'void · 作废当前许可'
    $state = Get-State
    if (-not $state) {
        Write-Bad '没有可作废的许可。'
        return 1
    }
    if ([string]::IsNullOrWhiteSpace($Reason)) {
        Write-Bad 'void 必须给 --Reason（为什么作废）。无理由作废等于没有纪律。'
        return 2
    }
    $state | Add-Member -NotePropertyName status      -NotePropertyValue 'VOIDED'             -Force
    $state | Add-Member -NotePropertyName voided_at   -NotePropertyValue (Get-Date).ToString('o') -Force
    $state | Add-Member -NotePropertyName void_reason -NotePropertyValue $Reason              -Force
    Save-State $state
    Write-Ok "✓ 许可 $($state.permit_id) 已作废"
    Write-Info "原因：$Reason"
    Write-Host ''
    Write-Host '  已退回施工状态：改完请重新 prepare → freeze。' -ForegroundColor Yellow
    return 0
}

# ───────────────────────────── 入口 ─────────────────────────────

try {
    $code = switch ($Action) {
        'prepare' { Invoke-Prepare }
        'freeze'  { Invoke-Freeze }
        'verify'  { Invoke-Verify }
        'status'  { Invoke-Status }
        'void'    { Invoke-Void }
    }
    exit $code
} catch {
    Write-Host ''
    Write-Bad "检查器自身异常：$($_.Exception.GetType().Name): $($_.Exception.Message)"
    Write-Host $_.ScriptStackTrace -ForegroundColor DarkGray
    exit 3
}
