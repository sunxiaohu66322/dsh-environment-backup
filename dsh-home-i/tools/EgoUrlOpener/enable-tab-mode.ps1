$ErrorActionPreference = 'Continue'
$lnkPath = 'F:\Users\Administrator\Desktop\simon - ego (lite).lnk'
$port    = 9224

function Test-Port {
    param([int]$p)
    try {
        $r = Invoke-WebRequest -Uri "http://127.0.0.1:$p/json/version" -TimeoutSec 2 -UseBasicParsing
        if ($r.StatusCode -eq 200) { return $r.Content }
    } catch { }
    return $null
}

Write-Host ''
Write-Host '====================================================' -ForegroundColor Cyan
Write-Host '  让点链接时在浏览器里开新标签（带地址栏的那种）'     -ForegroundColor Cyan
Write-Host '====================================================' -ForegroundColor Cyan
Write-Host ''

# 1) 已经就绪就直接退出
if (Test-Port $port) {
    Write-Host "调试端口 $port 已经开着，不需要重启。" -ForegroundColor Green
    Write-Host '现在从任何软件点链接，都会在浏览器里开新标签。'
    Write-Host ''
    Read-Host '按回车关闭'
    exit 0
}

if (-not (Test-Path $lnkPath)) {
    Write-Host "找不到快捷方式：$lnkPath" -ForegroundColor Red
    Read-Host '按回车关闭'
    exit 1
}

# 2) 需要重启
$procs = @(Get-Process -Name ego -ErrorAction SilentlyContinue)
if ($procs.Count -eq 0) {
    Write-Host 'ego 当前没有在运行，直接带参数启动。'
} else {
    Write-Host "ego 正在运行（$($procs.Count) 个进程）。" -ForegroundColor Yellow
    Write-Host ''
    Write-Host '要让它带上调试端口，必须先把它完全关一次。' -ForegroundColor Yellow
    Write-Host '关掉后浏览器一般会自动恢复刚才的标签页。' -ForegroundColor Yellow
    Write-Host ''
    Write-Host '（如果你现在正在浏览器里填东西，先取消，填完再跑一次。）'
    Write-Host ''
    $ans = Read-Host '现在关闭并重启 ego ？输入 y 继续，直接回车取消'
    if ($ans -ne 'y' -and $ans -ne 'Y') {
        Write-Host ''
        Write-Host '已取消，什么都没改。' -ForegroundColor Yellow
        Read-Host '按回车关闭'
        exit 1
    }

    Write-Host ''
    Write-Host '正在关闭 ego ……'

    if (-not ('WinMsg' -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class WinMsg {
    [DllImport("user32.dll")]
    public static extern bool PostMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);
}
"@
    }

    foreach ($p in $procs) {
        if ($p.MainWindowHandle -ne 0) {
            [void][WinMsg]::PostMessage($p.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
        }
    }

    $gone = $false
    for ($i = 0; $i -lt 12; $i++) {
        Start-Sleep -Milliseconds 700
        if (-not (Get-Process -Name ego -ErrorAction SilentlyContinue)) { $gone = $true; break }
    }

    if (-not $gone) {
        Write-Host '普通关闭没成功，改为强制结束。'
        Get-Process -Name ego -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
    Write-Host 'ego 已关闭。'
}

# 3) 带参数启动
Write-Host ''
Write-Host "正在带调试端口 $port 启动 ego ……"
$sh = New-Object -ComObject WScript.Shell
$sc = $sh.CreateShortcut($lnkPath)
Start-Process -FilePath $sc.TargetPath -ArgumentList $sc.Arguments

# 4) 轮询等待
$ready = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 800
    if (Test-Port $port) { $ready = $true; break }
}

Write-Host ''
Write-Host '====================================================' -ForegroundColor Cyan
if ($ready) {
    Write-Host " 成功：调试端口 $port 已就绪" -ForegroundColor Green
    Write-Host '====================================================' -ForegroundColor Cyan
    Write-Host ''
    Write-Host '从现在起，从微信 / QQ / 输入法 / 任何软件点链接：' -ForegroundColor Green
    Write-Host '  → 会在 ego 窗口里开一个新标签，带地址栏、带标签栏。'
    Write-Host ''
    Write-Host '你可以立刻去试一个。'
} else {
    Write-Host " 没成功：调试端口 $port 没起来" -ForegroundColor Yellow
    Write-Host '====================================================' -ForegroundColor Cyan
    Write-Host ''
    Write-Host '说明浏览器不认这个数据目录这条路，需要换别的办法。' -ForegroundColor Yellow
    Write-Host ''
    Write-Host '好消息：点链接现在仍然能用 —— 会开独立窗口（没有地址栏）。' -ForegroundColor Yellow
    Write-Host '不会变成「点了没反应」。'
}
Write-Host ''
Read-Host '按回车关闭'
