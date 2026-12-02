$ErrorActionPreference = 'Continue'
$dir = 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\真贾维斯\jarvis-view'
$out = 'D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\jv3.txt'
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
function PortOwner {
  try {
    $c = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
    $r = @()
    foreach ($x in $c) { $pn = 'unknown'; try { $pn = (Get-Process -Id $x.OwningProcess -ErrorAction Stop).ProcessName } catch { }; $r += ($x.OwningProcess.ToString() + '/' + $pn) }
    return ($r -join ', ')
  } catch { return 'none' }
}

L ('BEGIN ' + (Get-Date).ToString('s'))

L '=== VBS ON DISK (verbatim) ==='
$vp = Join-Path $dir 'start-hidden.vbs'
L ((Get-Content $vp -Raw))
L ('vbs_size=' + (Get-Item $vp).Length)

L '=== BACKUPS PRESENT ==='
Get-ChildItem $dir -Filter 'start-hidden.vbs.bak-*' -ErrorAction SilentlyContinue | ForEach-Object { L ('bak=' + $_.Name + ' size=' + $_.Length) }

L '=== SUPERVISOR PROCESS ==='
try {
  $ws = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'wscript.exe' -and $_.CommandLine -like '*start-hidden.vbs*' }
  if ($ws) { foreach ($w in $ws) { L ('supervisor_wscript_pid=' + $w.ProcessId) } } else { L 'supervisor_not_found' }
} catch { L ('err=' + $_.Exception.Message) }

L '=== NOW ==='
L ('port_owner_now=' + (PortOwner))
L ('ping_now=' + (Fetch 'http://127.0.0.1:19200/api/ping'))

L '=== RESTART TEST: stop node, expect auto-relaunch ==='
$before = Fetch 'http://127.0.0.1:19200/api/ping'
L ('ping_before_kill=' + $before)
$m = [regex]::Match($before, '"pid":(\d+)')
if ($m.Success) {
  $target = [int]$m.Groups[1].Value
  L ('killing_node_pid=' + $target)
  Stop-Process -Id $target -Force -ErrorAction SilentlyContinue
} else { L 'no_pid_in_ping' }
Start-Sleep -Seconds 2
L ('port_2s_after_kill=' + (PortOwner))
Start-Sleep -Seconds 9
L ('port_11s_after_kill=' + (PortOwner))
L ('ping_after_kill=' + (Fetch 'http://127.0.0.1:19200/api/ping'))

L '=== HOMEPAGE ==='
$h = Fetch 'http://127.0.0.1:19200/'
L ('home_len=' + $h.Length)
if ($h.Length -gt 0) {
  $head = $h.Substring(0, [Math]::Min(140, $h.Length))
  $head = $head -replace "`r", ' ' -replace "`n", ' '
  L ('home_head=' + $head)
}

L '=== OTHER COPIES CHECK ==='
$other = 'J:\SimonApp\AI-Workspace\deepseek-harness\default-workspace\真贾维斯\jarvis-view'
L ('other_dir_exists=' + (Test-Path $other))
if (Test-Path $other) { Get-ChildItem $other | ForEach-Object { L ('other: ' + $_.Name + ' ' + $_.Length) } }

L '=== STATE SUMMARY ==='
$state = Fetch 'http://127.0.0.1:19200/api/state'
try { $o = $state | ConvertFrom-Json; L ('parse=ok tasks=' + (@($o.tasks)).Count + ' bots=' + (@($o.bots)).Count + ' updated=' + $o.updated) } catch { L 'parse=FAILED' }

L '=== LOG TAIL ==='
$log = Join-Path $dir 'server.log'
if (Test-Path $log) { L (((Get-Content $log -Tail 12) -join ' / ')) } else { L 'no_log' }
L 'DONE'
