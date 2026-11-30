# Recover Task Graph service on 9134. ASCII only:
# Windows PowerShell 5.1 reads .ps1 as GBK, which mangles UTF-8 literals.
$ErrorActionPreference = 'Continue'
Set-Location 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\任务图谱'

$t = Get-ScheduledTask | Where-Object { $_.TaskName -like '*9134*' }
$TN = $t.TaskName
Write-Host "=== 1. task ==="
Write-Host "name = $TN"
Write-Host "state = $($t.State)"
Get-ScheduledTaskInfo -TaskName $TN | Select-Object LastRunTime, LastTaskResult, NextRunTime | Format-List

Write-Host "=== 2. action ==="
$t.Actions | ForEach-Object { "EXE=$($_.Execute) | ARG=$($_.Arguments) | WD=$($_.WorkingDirectory)" }

Write-Host "=== 3. port ==="
netstat -ano | Select-String ':9134'

Write-Host "=== 4. probe before ==="
python _探测.py

Write-Host "=== 5. restart ==="
schtasks /End /TN $TN 2>&1 | Out-String | Write-Host
Start-Sleep -Seconds 2
Get-CimInstance Win32_Process -Filter "Name like '%python%'" |
    Where-Object { $_.CommandLine -like '*9134*' } | ForEach-Object {
        Write-Host "  kill $($_.ProcessId)"
        Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
    }
Start-Sleep -Seconds 1
schtasks /Run /TN $TN 2>&1 | Out-String | Write-Host

$up = $false
for ($i = 1; $i -le 40; $i++) {
    Start-Sleep -Milliseconds 800
    $r = python _探测.py
    if ("$r" -like '*ok*') { Write-Host "  OK round $i : $r"; $up = $true; break }
}
if (-not $up) {
    Write-Host "  still down: $(python _探测.py)"
    Write-Host "  state = $((Get-ScheduledTask | Where-Object { $_.TaskName -like '*9134*' }).State)"
    Write-Host "  --- fallback: run launcher .cmd directly ---"
    $cmd = Get-ChildItem -Filter '*.cmd' | Select-Object -First 1
    Write-Host "  launching $($cmd.Name)"
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', $cmd.Name -WorkingDirectory (Get-Location).Path -WindowStyle Hidden
    for ($i = 1; $i -le 20; $i++) {
        Start-Sleep -Milliseconds 800
        $r = python _探测.py
        if ("$r" -like '*ok*') { Write-Host "  OK fallback round $i : $r"; $up = $true; break }
    }
    if (-not $up) { Write-Host "  FAIL both paths" }
}

Write-Host ""
Write-Host "=== 6. progress pipeline ==="
python _查进度.py
