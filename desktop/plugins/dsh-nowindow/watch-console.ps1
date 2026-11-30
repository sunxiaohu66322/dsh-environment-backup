<#
  watch-console.ps1 — 记录本机新出现的可见窗口（默认只记控制台黑框）与它的出处。

  由 dsh-nowindow 插件以 windowsHide 拉起；也可手工跑：
    powershell -NoProfile -ExecutionPolicy Bypass -File watch-console.ps1 `
      -LogDir <目录> [-ParentPid <pid>] [-IntervalMs 40] [-Mode console|all]
    停止：在 -LogDir 下建一个名为 watch.stop 的空文件（插件就是这么停的），
    脚本会在下一个 tick 走 finally 收尾并删掉自己的 watch.pid。

  三个设计取舍，都是量过之后定的：

  1) 轮询而不是 SetWinEventHook。事件钩子要把原生回调打回 PowerShell 脚本块并自己跑消息循环，
     退出/回收时容易死锁；EnumWindows 在原生侧一轮 1–3 ms，40 ms 周期足够接住 ~100 ms 的闪现
     （低于约 40 ms 的窗口仍可能漏掉，这是本脚本的已知边界）。

  2) 类名过滤写在 C# 里。PowerShell 的 per-window 回调约 0.1 ms/窗口，300 个窗口一轮就是 30 ms，
     比整个轮询周期还长；下沉到原生代码后一轮 1–3 ms。

  3) 归属信息全部走原生 API，一次 WMI 都不做。第一版用 Get-CimInstance 取进程名/父进程/命令行，
     实测每次查询 150–500 ms，而一个窗口要查 5 层 —— 每抓到一条新记录，采样循环就被堵住约 2.5 秒，
     这 2.5 秒内所有闪现一律漏掉（实测 75 秒观察期只抓到启动那一刻的 4 个常驻窗口，
     4 次刻意造的 30 ms 闪现 0 命中）。现在改用 CreateToolhelp32Snapshot 一次取回全表
     （进程名 + 父 PID，约 1–5 ms）再配 QueryFullProcessImageName 取全路径，
     单条记录的归属成本降到 1 ms 级，轮询节奏不再被打断。
     代价：不再记录命令行。需要哪条链上进程的命令行时，按 PID 单独查一次即可
     （那条进程通常是常驻的，查得到）。
#>
param(
  [Parameter(Mandatory = $true)][string]$LogDir,
  [int]$ParentPid = 0,
  [int]$IntervalMs = 40,
  [ValidateSet('console', 'all')][string]$Mode = 'console',
  [int]$MaxLines = 5000,
  [int]$KeepLines = 2000
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
$logPath = Join-Path $LogDir 'popups.jsonl'
$pidPath = Join-Path $LogDir 'watch.pid'
$stopPath = Join-Path $LogDir 'watch.stop'
Remove-Item -LiteralPath $stopPath -Force -ErrorAction SilentlyContinue

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class NWWin {
  public IntPtr Handle;
  public uint Pid;
  public string Class;
  public string Title;
}

public class NWProc {
  public uint Pid;
  public uint Parent;
  public string Name;
}

[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct PROCESSENTRY32 {
  public uint dwSize;
  public uint cntUsage;
  public uint th32ProcessID;
  public IntPtr th32DefaultHeapID;
  public uint th32ModuleID;
  public uint cntThreads;
  public uint th32ParentProcessID;
  public int pcPriClassBase;
  public uint dwFlags;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
}

public static class NW {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);

  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 pe);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 pe);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder name, ref uint size);

  const uint TH32CS_SNAPPROCESS = 0x2;
  const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

  static readonly string[] ConsoleClasses = { "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS" };

  public static List<NWWin> Snapshot(bool consoleOnly) {
    var list = new List<NWWin>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var cb = new StringBuilder(256);
      GetClassName(h, cb, cb.Capacity);
      var cls = cb.ToString();
      if (consoleOnly && Array.IndexOf(ConsoleClasses, cls) < 0) return true;
      var tb = new StringBuilder(1024);
      GetWindowText(h, tb, tb.Capacity);
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      list.Add(new NWWin { Handle = h, Pid = pid, Class = cls, Title = tb.ToString() });
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static Dictionary<uint, NWProc> ProcTable() {
    var map = new Dictionary<uint, NWProc>();
    IntPtr snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return map;
    try {
      var pe = new PROCESSENTRY32();
      pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
      if (Process32First(snap, ref pe)) {
        do {
          if (!map.ContainsKey(pe.th32ProcessID)) {
            map[pe.th32ProcessID] = new NWProc { Pid = pe.th32ProcessID, Parent = pe.th32ParentProcessID, Name = pe.szExeFile };
          }
          pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
        } while (Process32Next(snap, ref pe));
      }
    } finally {
      CloseHandle(snap);
    }
    return map;
  }

  public static string ProcPath(uint pid) {
    IntPtr h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
    if (h == IntPtr.Zero) return "";
    try {
      var sb = new StringBuilder(1024);
      uint size = (uint)sb.Capacity;
      return QueryFullProcessImageName(h, 0, sb, ref size) ? sb.ToString() : "";
    } catch {
      return "";
    } finally {
      CloseHandle(h);
    }
  }
}
'@

function Write-Record($record) {
  try { ($record | ConvertTo-Json -Compress -Depth 4) | Add-Content -LiteralPath $logPath -Encoding UTF8 }
  catch { }
}

Set-Content -LiteralPath $pidPath -Value $PID -Encoding ASCII
Write-Record ([ordered]@{
  t          = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff')
  event      = 'watch-start'
  pid        = $PID
  mode       = $Mode
  intervalMs = $IntervalMs
})

$seen = @{}
$appended = 0
$ticks = 0
$consoleOnly = ($Mode -ne 'all')

try {
  while ($true) {
    $snap = [NW]::Snapshot($consoleOnly)
    $table = [NW]::ProcTable()
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $first = ($ticks -eq 0)

    foreach ($w in $snap) {
      $key = $w.Handle.ToString()
      if ($seen.ContainsKey($key)) { $seen[$key] = $now; continue }
      $seen[$key] = $now

      $procPid = [uint32]$w.Pid
      $exeName = ''
      $exePath = ''
      if ($table.ContainsKey($procPid)) { $exeName = [string]$table[$procPid].Name }
      $exePath = [NW]::ProcPath($procPid)

      $chain = New-Object System.Collections.ArrayList
      $cursor = $procPid
      $hops = 0
      while ($cursor -ne 0 -and $hops -lt 6) {
        if (-not $table.ContainsKey($cursor)) {
          # The parent already exited (a launcher such as wscript or a scheduled
          # task's cmd is usually gone within ~100 ms). Its PID is still worth
          # recording: it is the key for the 4688 audit record of that process.
          [void]$chain.Add(("?(pid {0} 已退出)" -f $cursor))
          break
        }
        $p = $table[$cursor]
        $ppath = [NW]::ProcPath($cursor)
        $entry = "{0}({1})" -f $p.Name, $cursor
        if ($ppath -ne '') { $entry = $entry + " @ " + $ppath }
        [void]$chain.Add($entry)
        $cursor = [uint32]$p.Parent
        $hops++
      }

      Write-Record ([ordered]@{
        t        = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff')
        hwnd     = $key
        cls      = $w.Class
        title    = $w.Title
        pid      = $procPid
        exe      = $exeName
        path     = $exePath
        chain    = ($chain -join ' <- ')
        baseline = $first
      })
      $appended++
    }

    if ($seen.Count -gt 800) {
      foreach ($k in @($seen.Keys)) { if (($now - $seen[$k]) -gt 8000) { [void]$seen.Remove($k) } }
    }

    if ($appended -gt $MaxLines) {
      $keep = Get-Content -LiteralPath $logPath -Tail $KeepLines
      Set-Content -LiteralPath $logPath -Value $keep -Encoding UTF8
      $appended = $KeepLines
    }

    if (Test-Path -LiteralPath $stopPath) { break }

    if ($ParentPid -gt 0 -and ($ticks % 25) -eq 0) {
      if (-not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) { break }
    }

    $ticks++
    Start-Sleep -Milliseconds $IntervalMs
  }
}
finally {
  Write-Record ([ordered]@{
    t     = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss.fff')
    event = 'watch-stop'
    pid   = $PID
  })
  Remove-Item -LiteralPath $pidPath -Force -ErrorAction SilentlyContinue
}
