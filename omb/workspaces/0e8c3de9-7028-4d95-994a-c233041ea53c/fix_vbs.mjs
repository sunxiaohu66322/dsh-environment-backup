import fs from 'fs';
import { execFileSync } from 'child_process';

const log = [];
const L = (s) => log.push(s);

const vbsPath = 'G:\\Users\\Administrator\\Documents\\deepseek-harness\\default-workspace\\小浣熊自动签到\\dashboard\\start_dashboard.vbs';
const bakPath = vbsPath + '.bak-20261201-2230';

// 1) backup
fs.copyFileSync(vbsPath, bakPath);
L('备份: ' + bakPath + '  ' + fs.statSync(bakPath).size + 'B');

// 2) new content, ASCII only
const content = String.raw`' Silent launcher: raccoon dashboard (localhost:19487)
' Exit quietly if it is already running.
' 2026-12-01 fix: MSXML probe raised 800C0005 (msxml3.dll) and popped a WSH dialog when the
'   probe failed at logon. Replaced with WinHTTP (ignores the system proxy) and removed the
'   non-short-circuit "And" that read http.Status after a failed Send.
Dim sh, fso, here, py, script, up, wh

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
py = "F:\pyenvs\douyin\Scripts\python.exe"
script = here & "\server.py"

up = False
On Error Resume Next
Set wh = CreateObject("WinHttp.WinHttpRequest.5.1")
If Err.Number = 0 Then
  wh.SetTimeouts 500, 500, 500, 800
  wh.Open "GET", "http://127.0.0.1:19487/api/health", False
  If Err.Number = 0 Then
    wh.Send
    If Err.Number = 0 Then
      If wh.Status = 200 Then
        up = True
      End If
    End If
  End If
End If
Err.Clear
On Error GoTo 0

If up Then
  WScript.Quit 0
End If

If Not fso.FileExists(script) Then
  WScript.Quit 1
End If

sh.CurrentDirectory = here
If fso.FileExists(py) Then
  sh.Run """" & py & """ """ & script & """", 0, False
End If
WScript.Quit 0
`;

fs.writeFileSync(vbsPath, content, 'latin1');
L('写入: ' + vbsPath + '  ' + fs.statSync(vbsPath).size + 'B');
L('');

// 3) resolve the Startup shortcut target
const lnk = 'F:\\Users\\Administrator\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\小浣熊积水面板.lnk';
L('=== 启动快捷方式 ===');
try {
  const buf = fs.readFileSync(lnk);
  const u16 = buf.toString('utf16le');
  const strs = u16.match(/[\x20-\x7e\\:.\u4e00-\u9fa5]{6,}/g) || [];
  const seen = new Set();
  for (const s of strs) {
    if (/\.(vbs|exe|bat|cmd|py|lnk)|dashboard|raccoon|19487/i.test(s) && !seen.has(s)) {
      seen.add(s);
      L('   ' + s.slice(0, 200));
    }
  }
  const ansi = buf.toString('latin1');
  const ansiHits = ansi.match(/[\x20-\x7e]{6,}/g) || [];
  for (const s of ansiHits) {
    if (/\.(vbs|exe|bat|cmd|py)/i.test(s) && !seen.has(s)) { seen.add(s); L('   [A] ' + s.slice(0, 200)); }
  }
} catch (e) { L('   lnk 读不到: ' + e.message); }
L('');

// 4) test-run the fixed VBS with cscript
L('=== 实测 cscript ===');
try {
  const r = execFileSync('cscript', ['//nologo', vbsPath], { encoding: 'buffer', timeout: 20000 });
  L('   exit=0 stdout=' + JSON.stringify(r.toString('utf8').trim()));
} catch (e) {
  L('   exit=' + (e.status ?? 'timeout') + ' stdout=' + JSON.stringify((e.stdout || Buffer.from('')).toString('utf8').trim()) + ' stderr=' + JSON.stringify((e.stderr || Buffer.from('')).toString('utf8').trim()));
}

fs.writeFileSync('D:\\DSH_Cache\\cache\\tmp\\omb-a-isolated\\workspaces\\0e8c3de9-7028-4d95-994a-c233041ea53c\\fix_report.txt', log.join('\n'), 'utf8');
