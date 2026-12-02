$ErrorActionPreference = 'Continue'
$dir = 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\真贾维斯\jarvis-view'
$out = 'D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\jarvis_view_probe.txt'
$sb = New-Object System.Text.StringBuilder
function W($s) { [void]$sb.AppendLine($s) }

function Fetch($u) {
  try {
    $req = [System.Net.HttpWebRequest]::Create($u)
    $req.Proxy = $null
    $req.Timeout = 15000
    $req.ReadWriteTimeout = 15000
    $resp = $req.GetResponse()
    $sr = New-Object System.IO.StreamReader($resp.GetResponseStream())
    $t = $sr.ReadToEnd()
    $sr.Close()
    $resp.Close()
    return $t
  } catch {
    return 'ERROR: ' + $_.Exception.Message
  }
}

W '=== ENV ==='
W ('time=' + (Get-Date).ToString('s'))
W ('node_exe_exists=' + (Test-Path 'C:\Program Files\nodejs\node.exe'))
$np = Get-Command node.exe -ErrorAction SilentlyContinue
if ($np) { W ('node_in_path=' + $np.Source) } else { W 'node_in_path=none' }
W ('vbs_exists=' + (Test-Path ($dir + '\start-hidden.vbs')))
W ('bat_exists=' + (Test-Path ($dir + '\run-loop.bat')))
W ('mjs_exists=' + (Test-Path ($dir + '\server.mjs')))

W '=== PORT 19200 BEFORE ==='
$listening = $false
try {
  $conn = Get-NetTCPConnection -LocalPort 19200 -ErrorAction Stop
  if ($conn) {
    foreach ($x in $conn) {
      $pn = 'unknown'
      try { $pn = (Get-Process -Id $x.OwningProcess -ErrorAction Stop).ProcessName } catch { }
      W ('port19200 ' + $x.State + ' ' + $x.LocalAddress + ':' + $x.LocalPort + ' pid=' + $x.OwningProcess + ' name=' + $pn)
      if ($x.State -eq 'Listen') { $listening = $true }
    }
  }
} catch {
  W 'port19200=free'
}

W '=== NODE PROCESSES (server.mjs) ==='
try {
  $procs = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop
  $found = $false
  foreach ($p in $procs) {
    if ($p.CommandLine -like '*server.mjs*') {
      $found = $true
      W ('node_pid=' + $p.ProcessId + ' cmd=' + $p.CommandLine)
    }
  }
  if (-not $found) { W 'no_server_mjs_process' }
} catch { W 'cim_error=' + $_.Exception.Message }

if (-not $listening) {
  W '=== START ==='
  try {
    $args = '"' + $dir + '\start-hidden.vbs"'
    $w = Start-Process -FilePath 'wscript.exe' -ArgumentList $args -WindowStyle Hidden -PassThru -ErrorAction Stop
    W ('wscript_started_pid=' + $w.Id)
  } catch {
    W ('start_error=' + $_.Exception.Message)
  }
  Start-Sleep -Seconds 5
} else {
  W '=== START SKIPPED: port already listening ==='
}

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
  W ('state_parse=ok')
  W ('has_tasks=' + ($null -ne $o.tasks))
  W ('has_bots=' + ($null -ne $o.bots))
  W ('tasks_count=' + (@($o.tasks)).Count)
  W ('bots_count=' + (@($o.bots)).Count)
} catch {
  W ('state_parse=FAILED ' + $_.Exception.Message)
}

W '=== PORT 19200 AFTER ==='
try {
  $conn2 = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $conn2) {
    $pn = 'unknown'
    try { $pn = (Get-Process -Id $x.OwningProcess -ErrorAction Stop).ProcessName } catch { }
    W ('listen pid=' + $x.OwningProcess + ' name=' + $pn)
  }
} catch { W 'no_listener_after' }

W '=== LOG TAIL ==='
$log = $dir + '\server.log'
if (Test-Path $log) {
  try { W ((Get-Content $log -Tail 20) -join "`n") } catch { W ('log_error=' + $_.Exception.Message) }
} else { W 'no_log_file' }

[System.IO.File]::WriteAllText($out, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
