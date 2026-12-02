$ErrorActionPreference = 'Continue'
$dir = 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\真贾维斯\jarvis-view'
$out = 'D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\jarvis_view_diag.txt'
$sb = New-Object System.Text.StringBuilder
function W($s) { [void]$sb.AppendLine($s) }

W ('time=' + (Get-Date).ToString('s'))
W ('log_exists=' + (Test-Path ($dir + '\server.log')))

W '=== PROCESSES ==='
try {
  $ps = Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('node.exe','cmd.exe','wscript.exe','conhost.exe') }
  foreach ($p in $ps) {
    W ($p.Name + ' pid=' + $p.ProcessId + ' ppid=' + $p.ParentProcessId + ' cmd=' + $p.CommandLine)
  }
} catch { W ('proc_error=' + $_.Exception.Message) }

W '=== PORT BEFORE ==='
try {
  $c = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $c) { W ('listen pid=' + $x.OwningProcess) }
} catch { W 'free' }

W '=== RUN BAT VIA CMD (hidden) ==='
try {
  $p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', ('"' + $dir + '\run-loop.bat"') -WindowStyle Hidden -PassThru -ErrorAction Stop
  W ('cmd_pid=' + $p.Id)
} catch { W ('cmd_error=' + $_.Exception.Message) }
Start-Sleep -Seconds 4

W '=== PORT AFTER ==='
try {
  $c = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $c) {
    $pn = 'unknown'
    try { $pn = (Get-Process -Id $x.OwningProcess -ErrorAction Stop).ProcessName } catch { }
    W ('listen pid=' + $x.OwningProcess + ' name=' + $pn)
  }
} catch { W 'free_after' }

W '=== PROCESSES AFTER ==='
try {
  $ps2 = Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('node.exe','cmd.exe','wscript.exe') }
  foreach ($p in $ps2) {
    W ($p.Name + ' pid=' + $p.ProcessId + ' ppid=' + $p.ParentProcessId + ' cmd=' + $p.CommandLine)
  }
} catch { W ('proc_error=' + $_.Exception.Message) }

W '=== LOG TAIL ==='
$log = $dir + '\server.log'
if (Test-Path $log) { try { W ((Get-Content $log -Tail 30) -join "`n") } catch { W ('logerr=' + $_.Exception.Message) } } else { W 'no_log' }

[System.IO.File]::WriteAllText($out, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
