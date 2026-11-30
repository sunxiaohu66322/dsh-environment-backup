# relay-stop.ps1 —— 停止常驻事件消费者
param([switch]$Force)
$ErrorActionPreference = 'Continue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$pend = Join-Path $here 'relay.pid'

if (-not (Test-Path $pend)) {
    Write-Host "没有 pid 文件，可能没在运行"
    exit 0
}
$target = (Get-Content $pend -Raw).Trim()
if (-not $target) { Write-Host "pid 文件为空"; Remove-Item $pend -Force; exit 0 }

$p = Get-Process -Id $target -ErrorAction SilentlyContinue
if (-not $p) {
    Write-Host "pid=$target 已不在运行，清理 pid 文件"
    Remove-Item $pend -Force
    exit 0
}

Stop-Process -Id $target -Force
Start-Sleep -Seconds 2
if (Get-Process -Id $target -ErrorAction SilentlyContinue) {
    Write-Host "❌ 进程 $target 仍在，需手工处理" -ForegroundColor Red
    exit 1
}
Remove-Item $pend -Force
Write-Host "✅ relay 已停止 pid=$target" -ForegroundColor Green
Write-Host "   注意：停下时若事件处于 processing，重启后 10 分钟会被 recover 放回队列"
