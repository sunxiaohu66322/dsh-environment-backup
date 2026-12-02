$ErrorActionPreference = 'Continue'
$dir = 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\真贾维斯\jarvis-view'
$out = 'D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\jarvis_view_final.txt'
$sb = New-Object System.Text.StringBuilder
function W($s) { [void]$sb.AppendLine([string]$s) }
function Fetch($u) {
  try {
    $req = [System.Net.HttpWebRequest]::Create($u)
    $req.Proxy = $null; $req.Timeout = 15000; $req.ReadWriteTimeout = 15000
    $resp = $req.GetResponse()
    $sr = New-Object System.IO.StreamReader($resp.GetResponseStream())
    $t = $sr.ReadToEnd(); $sr.Close(); $resp.Close(); return $t
  } catch { return 'ERROR: ' + $_.Exception.Message }
}

W ('time=' + (Get-Date).ToString('s'))

W '=== FILE FACTS ==='
foreach ($f in @('start-hidden.vbs','run-loop.bat')) {
  $p = Join-Path $dir $f
  if (Test-Path $p) {
    $b = [System.IO.File]::ReadAllBytes($p)
    $i = [System.IO.FileInfo]$p
    $hex3 = ($b[0..([Math]::Min(2, $b.Length - 1)]) | ForEach-Object { $_.ToString('X2') }) -join ' '
    $text = [System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8)
    $lines = ($text -split "`r`n").Count
    W ($f + ' size=' + $b.Length + ' mtime=' + $i.LastWriteTime.ToString('s') + ' first3=' + $hex3 + ' lines=' + $lines)
  } else { W ($f + ' MISSING') }
}

W '=== OTHER COPIES ==='
foreach ($root in @('G:\Users\Administrator\Documents\deepseek-harness','J:\SimonApp\AI-Workspace\deepseek-harness','J:\SimonApp\AI-Workspace')) {
  if (Test-Path $root) {
    $f = Get-ChildItem -Path $root -Filter 'start-hidden.vbs' -Recurse -ErrorAction SilentlyContinue -Depth 6
    if ($f) { foreach ($x in $f) { W ('copy: ' + $x.FullName + ' size=' + $x.Length + ' mtime=' + $x.LastWriteTime.ToString('s')) } }
    else { W ('root ' + $root + ' : none') }
  } else { W ('root ' + $root + ' : not present') }
}

W '=== ENV ==='
W ('node_exe=' + (Test-Path 'C:\Program Files\nodejs\node.exe'))
$nv = & 'C:\Program Files\nodejs\node.exe' --version 2>&1
W ('node_version=' + ($nv -join ' '))
$r = & cmd.exe /c dir /b "$dir" 2>&1
W ('cmd_dir_unicode=' + (($r | Select-Object -First 8) -join ' | '))

W '=== CLEAN STRAY CMD (only my earlier run-loop.bat launcher) ==='
try {
  $c = Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction Stop | Where-Object { $_.CommandLine -like '*run-loop.bat*' }
  if ($c) { foreach ($x in $c) { W ('kill_stray_cmd=' + $x.ProcessId); Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue } } else { W 'no_stray_cmd' }
} catch { W ('clean_error=' + $_.Exception.Message) }
Start-Sleep -Milliseconds 800

W '=== PORT BEFORE ==='
try {
  $c0 = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $c0) { W ('listen_before pid=' + $x.OwningProcess) }
} catch { W 'free_before' }

W '=== BACKUP + REWRITE start-hidden.vbs ==='
$vbsPath = Join-Path $dir 'start-hidden.vbs'
$bak = Join-Path $dir ('start-hidden.vbs.bak-' + (Get-Date).ToString('yyyyMMdd-HHmmss'))
try { Copy-Item -Path $vbsPath -Destination $bak -Force -ErrorAction Stop; W ('backup=' + $bak) } catch { W ('backup_error=' + $_.Exception.Message) }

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
try {
  [System.IO.File]::WriteAllText($vbsPath, $vbs, (New-Object System.Text.ASCIIEncoding))
  W 'vbs_written=ok'
} catch { W ('vbs_write_error=' + $_.Exception.Message) }
W '--- vbs now (verbatim) ---'
W ([System.IO.File]::ReadAllText($vbsPath, [System.Text.Encoding]::ASCII))
W '--- end vbs ---'

W '=== START (hidden) ==='
try {
  $w = Start-Process -FilePath 'C:\Windows\System32\wscript.exe' -ArgumentList ('"' + $vbsPath + '"') -WindowStyle Hidden -PassThru -ErrorAction Stop
  W ('wscript_pid=' + $w.Id)
} catch { W ('start_error=' + $_.Exception.Message) }
Start-Sleep -Seconds 7

W '=== PORT 19200 ==='
try {
  $c2 = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $c2) {
    $pn = 'unknown'; try { $pn = (Get-Process -Id $x.OwningProcess -ErrorAction Stop).ProcessName } catch { }
    W ('listen pid=' + $x.OwningProcess + ' name=' + $pn)
  }
} catch { W 'not_listening' }

W '=== NODE (jarvis-view) ==='
try {
  $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop
  $found = $false
  foreach ($p in $procs) { if ($p.CommandLine -like '*jarvis-view*') { $found = $true; W ('node_pid=' + $p.ProcessId + ' cmd=' + $p.CommandLine) } }
  if (-not $found) { W 'no_jarvis_view_node' }
} catch { W ('cim_error=' + $_.Exception.Message) }

W '=== PING ==='
W 'PING_BEGIN'
W (Fetch 'http://127.0.0.1:19200/api/ping')
W 'PING_END'
W '=== STATE ==='
$state = Fetch 'http://127.0.0.1:19200/api/state'
W 'STATE_BEGIN'
W $state
W 'STATE_END'
W ('state_len=' + $state.Length)
try {
  $o = $state | ConvertFrom-Json
  W 'state_parse=ok'
  W ('has_tasks=' + ($null -ne $o.tasks)); W ('has_bots=' + ($null -ne $o.bots))
  W ('tasks_count=' + (@($o.tasks)).Count); W ('bots_count=' + (@($o.bots)).Count)
} catch { W ('state_parse=FAILED ' + $_.Exception.Message) }

W '=== LOG TAIL ==='
$log = Join-Path $dir 'server.log'
if (Test-Path $log) { try { W (((Get-Content $log -Tail 15) -join "`n")) } catch { W ('logerr=' + $_.Exception.Message) } } else { W 'no_log' }

[System.IO.File]::WriteAllText($out, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
