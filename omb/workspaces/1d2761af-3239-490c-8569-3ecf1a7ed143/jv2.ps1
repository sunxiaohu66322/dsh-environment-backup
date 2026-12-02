$ErrorActionPreference = 'Continue'
$dir = 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\真贾维斯\jarvis-view'
$out = 'D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\jv2.txt'
Remove-Item $out -ErrorAction SilentlyContinue
function L($s) { Add-Content -Path $out -Value ([string]$s) -Encoding UTF8 }
function Fetch($u) {
  try {
    $req = [System.Net.HttpWebRequest]::Create($u)
    $req.Proxy = $null; $req.Timeout = 10000; $req.ReadWriteTimeout = 10000
    $resp = $req.GetResponse()
    $sr = New-Object System.IO.StreamReader($resp.GetResponseStream())
    $t = $sr.ReadToEnd(); $sr.Close(); $resp.Close(); return $t
  } catch { return 'ERROR: ' + $_.Exception.Message }
}

L ('BEGIN ' + (Get-Date).ToString('s'))

L '=== STOP MY EARLIER LONG-RUNNING SCRIPT ==='
try {
  $ps = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction Stop | Where-Object { $_.CommandLine -like '*jarvis_view_fix.ps1*' -or $_.CommandLine -like '*jarvis_view_start.ps1*' -or $_.CommandLine -like '*jarvis_view_diag.ps1*' }
  if ($ps) { foreach ($p in $ps) { L ('kill_ps=' + $p.ProcessId); Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } } else { L 'none' }
} catch { L ('err=' + $_.Exception.Message) }

L '=== CLEAN STRAY CMD (run-loop.bat) ==='
try {
  $c = Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction Stop | Where-Object { $_.CommandLine -like '*run-loop.bat*' }
  if ($c) { foreach ($x in $c) { L ('kill_cmd=' + $x.ProcessId); Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue } } else { L 'none' }
} catch { L ('err=' + $_.Exception.Message) }

L '=== PORT BEFORE ==='
try {
  $c0 = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $c0) { L ('listen_before pid=' + $x.OwningProcess) }
} catch { L 'free_before' }

L '=== BACKUP ==='
$vbsPath = Join-Path $dir 'start-hidden.vbs'
$bak = Join-Path $dir ('start-hidden.vbs.bak-' + (Get-Date).ToString('yyyyMMdd-HHmmss'))
Copy-Item -Path $vbsPath -Destination $bak -Force -ErrorAction SilentlyContinue
L ('backup=' + $bak + ' exists=' + (Test-Path $bak))

L '=== WRITE NEW VBS ==='
$vbs = @'
' jarvis-view hidden launcher (ASCII only, no console, restarts node if it exits)
Dim sh, q, d, nodeExe, srv, logFile, cl
Set sh = CreateObject("WScript.Shell")
q = Chr(34)
d = "G:\Users\Administrator\Documents\deepseek-harness\default-workspace\" & ChrW(30495) & ChrW(36158) & ChrW(32500) & ChrW(26031) & "\jarvis-view"
nodeExe = q & "C:\Program Files\nodejs\node.exe" & q
srv = q & d & "\server.mjs" & q
logFile = q & d & "\server.log" & q
cl = "cmd.exe /s /c " & q & nodeExe & " " & srv & " >> " & logFile & " 2>&1" & q
Do
  sh.Run cl, 0, True
  WScript.Sleep 3000
Loop
'@
[System.IO.File]::WriteAllText($vbsPath, $vbs, (New-Object System.Text.ASCIIEncoding))
L ('written ok, size=' + (Get-Item $vbsPath).Length + ' mtime=' + (Get-Item $vbsPath).LastWriteTime.ToString('s'))

L '=== START ==='
try {
  $w = Start-Process -FilePath 'C:\Windows\System32\wscript.exe' -ArgumentList ('"' + $vbsPath + '"') -WindowStyle Hidden -PassThru -ErrorAction Stop
  L ('wscript_pid=' + $w.Id)
} catch { L ('start_error=' + $_.Exception.Message) }
Start-Sleep -Seconds 6

L '=== PORT AFTER ==='
try {
  $c2 = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $c2) {
    $pn = 'unknown'; try { $pn = (Get-Process -Id $x.OwningProcess -ErrorAction Stop).ProcessName } catch { }
    L ('listen pid=' + $x.OwningProcess + ' name=' + $pn)
  }
} catch { L 'not_listening' }

L '=== NODE jarvis-view ==='
try {
  $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop
  $found = $false
  foreach ($p in $procs) { if ($p.CommandLine -like '*jarvis-view*') { $found = $true; L ('node_pid=' + $p.ProcessId + ' cmd=' + $p.CommandLine) } }
  if (-not $found) { L 'no_jarvis_view_node' }
} catch { L ('err=' + $_.Exception.Message) }

L '=== PING_BEGIN ==='
$ping = Fetch 'http://127.0.0.1:19200/api/ping'
L $ping
L '=== PING_END ==='

L '=== STATE_BEGIN ==='
$state = Fetch 'http://127.0.0.1:19200/api/state'
L $state
L '=== STATE_END ==='
L ('state_len=' + $state.Length)
try {
  $o = $state | ConvertFrom-Json
  L 'state_parse=ok'
  L ('has_tasks=' + ($null -ne $o.tasks)); L ('has_bots=' + ($null -ne $o.bots))
  L ('tasks_count=' + (@($o.tasks)).Count); L ('bots_count=' + (@($o.bots)).Count)
} catch { L ('state_parse=FAILED ' + $_.Exception.Message) }

L '=== LOG TAIL ==='
$log = Join-Path $dir 'server.log'
if (Test-Path $log) { L (((Get-Content $log -Tail 10) -join ' / ')) } else { L 'no_log' }
L 'DONE'
