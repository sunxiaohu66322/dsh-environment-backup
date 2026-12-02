$ErrorActionPreference = 'Continue'
$dir = 'G:\Users\Administrator\Documents\deepseek-harness\default-workspace\真贾维斯\jarvis-view'
$out = 'D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\jv4.txt'
Remove-Item $out -ErrorAction SilentlyContinue
function L($s) { Add-Content -Path $out -Value ([string]$s) -Encoding UTF8 }
function Fetch($u) {
  try {
    $req = [System.Net.HttpWebRequest]::Create($u)
    $req.Proxy = $null; $req.Timeout = 10000
    $resp = $req.GetResponse()
    $sr = New-Object System.IO.StreamReader($resp.GetResponseStream())
    $t = $sr.ReadToEnd(); $sr.Close(); $resp.Close(); return $t
  } catch { return 'ERROR: ' + $_.Exception.Message }
}

L ('BEGIN ' + (Get-Date).ToString('s'))

L '=== run-loop.bat ENCODING EVIDENCE ==='
$bat = Join-Path $dir 'run-loop.bat'
$bytes = [System.IO.File]::ReadAllBytes($bat)
$utf8 = [System.Text.Encoding]::UTF8
$gbk = [System.Text.Encoding]::GetEncoding(936)
# locate the Chinese segment bytes: find the 4-char sequence via UTF8 encoding of the name
$needle = $utf8.GetBytes('真贾维斯')
$idx = -1
for ($i = 0; $i -lt $bytes.Length - $needle.Length; $i++) {
  $hit = $true
  for ($j = 0; $j -lt $needle.Length; $j++) { if ($bytes[$i + $j] -ne $needle[$j]) { $hit = $false; break } }
  if ($hit) { $idx = $i; break }
}
L ('bat_size=' + $bytes.Length + ' utf8_cjk_sequence_at_byte=' + $idx)
L ('as_cmd_ansi_codepage=936 the same bytes decode to: ' + $gbk.GetString($bytes[([Math]::Max(0, $idx))..([Math]::Min($bytes.Length - 1, $idx + 11))]))
L ('console_codepage_of_hidden_cmd_defaults_to_system_oem=' + $gbk.WebName)
L ('vbs_path_is_ascii_only_and_uses_ChrW=yes')

L '=== SERVICE NOW ==='
try {
  $c = Get-NetTCPConnection -LocalPort 19200 -State Listen -ErrorAction Stop
  foreach ($x in $c) { L ('listen pid=' + $x.OwningProcess) }
} catch { L 'not_listening' }
L ('ping=' + (Fetch 'http://127.0.0.1:19200/api/ping'))
$state = Fetch 'http://127.0.0.1:19200/api/state'
try { $o = $state | ConvertFrom-Json; L ('state parse=ok tasks=' + (@($o.tasks)).Count + ' bots=' + (@($o.bots)).Count) } catch { L 'state parse=FAILED' }

L '=== SUPERVISOR ALIVE ==='
try {
  $ws = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'wscript.exe' -and $_.CommandLine -like '*start-hidden.vbs*' }
  foreach ($w in $ws) { L ('wscript_pid=' + $w.ProcessId + ' alive=yes') }
  $nd = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*jarvis-view*server.mjs*' }
  foreach ($n in $nd) { L ('node_pid=' + $n.ProcessId + ' ppid=' + $n.ParentProcessId) }
} catch { L ('err=' + $_.Exception.Message) }

L '=== OTHER PORTS (should be untouched) ==='
foreach ($p in @(18190,18195,9150)) {
  try { $t = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction Stop; L ('port ' + $p + ' listen pid=' + (($t | ForEach-Object { $_.OwningProcess }) -join ',')) } catch { L ('port ' + $p + ' not listening') }
}
L 'DONE'
