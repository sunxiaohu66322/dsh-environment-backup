$ErrorActionPreference = 'Continue'
$dir = 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\真贾维斯\jarvis-view'
$out = 'D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\jarvis_view_final.txt'
$sb = New-Object System.Text.StringBuilder
function W($s) { [void]$sb.AppendLine([string]$s) }

function Fetch($u) {
  try {
    $req = [System.Net.HttpWebRequest]::Create($u)
    $req.Proxy = $null
    $req.Timeout = 15000
    $req.ReadWriteTimeout = 15000
    $resp = $req.GetResponse()
    $sr = New-Object System.IO.StreamReader($resp.GetResponseStream())
    $t = $sr.ReadToEnd()
    $sr.Close(); $resp.Close()
    return $t
  } catch { return 'ERROR: ' + $_.Exception.Message }
}

W ('time=' + (Get-Date).ToString('s'))

W '=== BINARY CHECK OF run-loop.bat / start-hidden.vbs ==='
foreach ($f in @('run-loop.bat','start-hidden.vbs','server.mjs')) {
  $p = $dir + '\' + $f
  $b = [System.IO.File]::ReadAllBytes($p)
  $hex3 = ($b[0..2] | ForEach-Object { $_.ToString('X2') }) -join ' '
  $bom = 'no-bom'
  if ($hex3 -eq 'EF BB BF') { $bom = 'utf8-bom' }
  W ($f + ' size=' + $b.Length + ' first3=' + $hex3 + ' ' + $bom)
}
$enc = [System.Text.Encoding]::GetEncoding(936).GetBytes('真贾维斯')
W ('bat_line_utf8_ok=' + ([System.Text.Encoding]::UTF8.GetString([System.Text.Encoding]::UTF8.GetBytes('真贾维斯')))
W '=== CMD PATH TEST (unicode via command line) ==='
$r = & cmd.exe /c dir /b "$dir" 2>&1
W ('dir_via_cmd=' + (($r | Select-Object -First 6) -join ' | '))
W '=== NODE ==='
W ('node_exists=' + (Test-Path 'C:\Program Files\nodejs\node.exe'))
$nv = & 'C:\Program Files\nodejs\node.exe' --version 2>&1
W ('node_version=' + ($nv -join ' '))

W '=== CLEAN MY STRAY CMD ==='
try {
  $c = Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" -ErrorAction Stop | Where-Object { $_.CommandLine -like '*run-loop.bat*' }
  if ($c) { foreach ($x in $c) { W ('stray_cmd_pid=' + $x.ProcessId + ' killing'); Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue } }
  else { W 'no_stray_cmd' }
} catch { W ('clean_error=' + $_.Exception.Message) }
Start-Sleep -Seconds 1

W '=== START SUPERVISOR (hidden) ==='
$vbs = 'D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\run-jarvis-view.vbs'
W ('vbs_exists=' + (Test-Path $vbs))
try {
  $w = Start-Process -FilePath 'C:\Windows\System32\wscript.exe' -ArgumentList ('"' + $vbs + '"') -WindowStyle Hidden -PassThru -ErrorAction Stop
  W ('wscript_pid=' + $w.Id)
} catch { W ('start_error=' + $_.Exception.Message) }
Start-Sleep -Seconds 6

W '=== PORT 19200 ==='
try {
  $c2 = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $c2) {
    $pn = 'unknown'
    try { $pn = (Get-Process -Id $x.OwningProcess -ErrorAction Stop).ProcessName } catch { }
    W ('listen pid=' + $x.OwningProcess + ' name=' + $pn)
  }
} catch { W 'not_listening' }

W '=== NODE PROCESSES (server.mjs) ==='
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
  W ('has_tasks=' + ($null -ne $o.tasks))
  W ('has_bots=' + ($null -ne $o.bots))
  W ('tasks_count=' + (@($o.tasks)).Count)
  W ('bots_count=' + (@($o.bots)).Count)
} catch { W ('state_parse=FAILED ' + $_.Exception.Message) }

W '=== LOG TAIL ==='
$log = $dir + '\server.log'
if (Test-Path $log) { try { W (((Get-Content $log -Tail 15) -join "`n")) } catch { W ('logerr=' + $_.Exception.Message) } } else { W 'no_log' }

[System.IO.File]::WriteAllText($out, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
