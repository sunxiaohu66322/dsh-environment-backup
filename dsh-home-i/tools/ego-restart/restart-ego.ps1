# ego 一键重启 + 扩展自愈
# 1) 体检：快捷方式长度、每个 --load-extension 路径是否真有 manifest.json
# 2) 自愈：发现失效项就按 Extensions 实际目录重建参数（改前备份）
# 3) 关闭：杀掉全部 ego 进程（含自动重生的）
# 4) 启动：用桌面快捷方式重开，核对进程数 / 9224 / 扩展项

$ErrorActionPreference = 'SilentlyContinue'
$LNK      = 'F:\Users\Administrator\Desktop\ego.lnk'
$LNK_SM   = ''
$EXT_DIR  = 'F:\ego-ext-store'
$EXT_LINK = 'F:\ego-ext-store'
$EXTRA    = 'F:\ego-cxl'
$PORT     = 9224

function Line { param([string]$t, [string]$c='Gray') Write-Host $t -ForegroundColor $c }

Write-Host ''
Line '============================================' 'Cyan'
Line '        ego 一键重启 + 扩展自愈' 'Cyan'
Line '============================================' 'Cyan'
Write-Host ''

$sh = New-Object -ComObject WScript.Shell

# ---------- 1. 体检 ----------
Line '[1/5] 体检' 'White'

$broken = @()
$extItems = @()
if (Test-Path $LNK) {
    $s = $sh.CreateShortcut($LNK)
    $argLen = $s.Arguments.Length
    Line ("      参数长度: $argLen 字符  (硬上限 1023)") $(if ($argLen -gt 1000) {'Red'} else {'Green'})

    $m = [regex]::Match($s.Arguments, '--load-extension="([^"]*)"')
    if ($m.Success) {
        $extItems = $m.Groups[1].Value -split ','
        foreach ($p in $extItems) {
            if (-not (Test-Path (Join-Path $p.Trim() 'manifest.json'))) { $broken += $p.Trim() }
        }
    }
    Line ("      扩展条目: $($extItems.Count) 项，失效 $($broken.Count) 项") $(if ($broken.Count) {'Yellow'} else {'Green'})
    foreach ($b in $broken) { Line ("        [坏] $b") 'Red' }

    # profile 必须钉死在 Profile 5（用户日常数据 900MB / 529 书签都在这里）
    if ($s.Arguments -match '--profile-directory="?Profile 5"?') {
        Line '      profile: ✓ Profile 5' 'Green'
    } else {
        Line '      profile: ✗ 未指定或不是 Profile 5（会打开空配置）' 'Red'
    }
} else {
    Line "      错误：找不到 $LNK" 'Red'
}

# ---------- 2. 自愈 ----------
Write-Host ''
Line '[2/5] 自愈' 'White'

# 先算出"目录里实际有"的期望清单（不管有没有坏项）
$expect = @()
if (Test-Path $EXT_DIR) {
    Get-ChildItem $EXT_DIR -Directory | Where-Object { $_.Name -notlike '_*' } | Sort-Object Name | ForEach-Object {
        $vers = Get-ChildItem $_.FullName -Directory | Select-Object -Expand Name
        foreach ($v in $vers) {
            if (Test-Path (Join-Path $_.FullName "$v\manifest.json")) {
                $expect += "$EXT_LINK\$($_.Name)\$v"
                break
            }
        }
    }
}
if (Test-Path (Join-Path $EXTRA 'manifest.json')) { $expect += $EXTRA }

# 与参数里现有的比对：坏项 或 数量/内容不一致 → 都要重建
$pfOK = $false
if (Test-Path $LNK) {
    $pfOK = ($sh.CreateShortcut($LNK).Arguments -match '--profile-directory="?Profile 5"?')
}$curKey = (($extItems | ForEach-Object { $_.Trim() }) | Sort-Object) -join '|'
$expKey = (($expect   | ForEach-Object { $_.Trim() }) | Sort-Object) -join '|'
$needFix = ($broken.Count -gt 0) -or ($curKey -ne $expKey) -or (-not $pfOK)

if ($needFix) {
    if ($broken.Count -gt 0) {
        Line ("      发现 $($broken.Count) 项失效") 'Yellow'
    } elseif ($curKey -ne $expKey) {
        Line ("      参数 $($extItems.Count) 项 ≠ 目录 $($expect.Count) 项（有插件装了没生效）") 'Yellow'
    } else {
        Line '      profile 未钉在 Profile 5（会打开空配置）' 'Yellow'
    }
}

if (-not $needFix) {
    Line '      无需修复，参数与目录完全一致' 'Green'
} elseif (-not (Test-Path $EXT_DIR)) {
    Line '      扩展目录不存在，跳过自愈' 'Yellow'
} else {
    $rebuild = $expect

    # 必须保留 --profile-directory，否则会落到空 profile（用户日常数据在 Profile 5）
    $newArgs = '--profile-directory="Profile 5" --user-data-dir="F:\ego-ud-link" --remote-debugging-port=9224 --load-extension="' + ($rebuild -join ',') + '"'
    if ($newArgs.Length -lt 1000 -and $rebuild.Count -gt 0) {
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
        foreach ($lnk in @($LNK, $LNK_SM)) {
            if (-not (Test-Path $lnk)) { continue }
            Copy-Item $lnk "$lnk.bak-自愈-$stamp" -Force
            $t = $sh.CreateShortcut($lnk)
            $t.Arguments = $newArgs
            $t.Save()
        }
        Line ("      ✓ 已按实际目录重建: $($rebuild.Count) 项，$($newArgs.Length) 字符") 'Green'
        $extItems = $rebuild
        $broken = @()
    } else {
        Line ("      重建失败（项数 $($rebuild.Count) / 长度 $($newArgs.Length)），保持原样") 'Red'
    }
}

# ---------- 3. 关闭 ----------
Write-Host ''
Line '[3/5] 关闭所有 ego 进程' 'White'
Line "      关闭前: $(@(Get-Process ego -ErrorAction SilentlyContinue).Count) 个"
taskkill /F /IM ego.exe /T 2>&1 | Out-Null

$waited = 0
for ($i = 0; $i -lt 40; $i++) {
    if (@(Get-Process ego -ErrorAction SilentlyContinue).Count -eq 0) { break }
    Start-Sleep -Milliseconds 500
    $waited++
    if ($waited % 4 -eq 0) { taskkill /F /IM ego.exe /T 2>&1 | Out-Null }
}
$left = @(Get-Process ego -ErrorAction SilentlyContinue).Count
if ($left -eq 0) {
    Line "      ✓ 已全部关闭（约 $([math]::Round($waited*0.5,1)) 秒）" 'Green'
} else {
    Line "      仍有 $left 个，强制终止" 'Yellow'
    Stop-Process -Name ego -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

# ---------- 4. 启动 ----------
Write-Host ''
Line '[4/5] 重新启动' 'White'
if (-not (Test-Path $LNK)) {
    Line '      错误：快捷方式不存在' 'Red'
    Write-Host ''; Read-Host '按回车退出'; exit 1
}
Start-Process -FilePath $LNK
Line '      已发出启动命令'

$n = 0
for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    $n = @(Get-Process ego -ErrorAction SilentlyContinue).Count
    if ($n -ge 5) { break }
}
Line ("      当前进程: $n 个") $(if ($n -ge 5) {'Green'} else {'Yellow'})

# ---------- 5. 核对 ----------
Write-Host ''
Line '[5/5] 结果核对' 'White'
Start-Sleep -Seconds 6

$p = @(Get-Process ego -ErrorAction SilentlyContinue)
Line ("      ego 进程 : $($p.Count) 个")
if ($p.Count -gt 0) {
    Line ("      内存占用 : $([math]::Round(($p | Measure-Object WorkingSet64 -Sum).Sum/1MB,0)) MB")
}
if (Test-NetConnection 127.0.0.1 -Port $PORT -InformationLevel Quiet -WarningAction SilentlyContinue) {
    Line "      调试端口 : ✓ $PORT 已开放" 'Green'
} else {
    Line "      调试端口 : ✗ $PORT 未开放（外部链接会退回新窗口）" 'Yellow'
}
$stillBad = 0
foreach ($x in $extItems) { if (-not (Test-Path (Join-Path $x.Trim() 'manifest.json'))) { $stillBad++ } }
if ($extItems.Count -gt 0) {
    Line ("      扩展文件 : $($extItems.Count - $stillBad)/$($extItems.Count) 有效") $(if($stillBad){'Red'}else{'Green'})
}

Write-Host ''
Line '完成。' 'Cyan'
Write-Host ''
Read-Host '按回车关闭'


