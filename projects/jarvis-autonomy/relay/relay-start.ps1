# relay-start.ps1 —— 后台常驻启动事件消费者（独立测试用，不改开机启动）
param(
    [int]$Minutes = 0,
    [int]$Rounds = 0,
    [int]$MaxAttempts = 3
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $here 'omb-relay.mjs'
$logDir = Join-Path $here '..\relay-logs'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$out = Join-Path $logDir "relay-run-$stamp.out.log"
$err = Join-Path $logDir "relay-run-$stamp.err.log"
$pend = Join-Path $here 'relay.pid'

if (Test-Path $pend) {
    $old = (Get-Content $pend -Raw).Trim()
    if ($old -and (Get-Process -Id $old -ErrorAction SilentlyContinue)) {
        Write-Host "已在运行 pid=$old（先 stop 再启动）" -ForegroundColor Yellow
        exit 0
    }
}

$argv = @($script, '--max-attempts', $MaxAttempts)
if ($Minutes -gt 0) { $argv += @('--minutes', $Minutes) }
if ($Rounds -gt 0) { $argv += @('--rounds', $Rounds) }

$p = Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' -ArgumentList $argv `
    -WorkingDirectory $here -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $out -RedirectStandardError $err
$p.Id | Set-Content $pend -Encoding UTF8
Start-Sleep -Seconds 2
if (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) {
    Write-Host "✅ relay 已常驻 pid=$($p.Id)" -ForegroundColor Green
    Write-Host "   stdout: $out"
    Write-Host "   stderr: $err"
    Write-Host "   停止:  .\relay-stop.ps1"
} else {
    Write-Host "❌ 启动失败，看 $err" -ForegroundColor Red
    Get-Content $err -Tail 20 -ErrorAction SilentlyContinue
}
