// EgoUrlOpener —— 把外部传来的 URL 送进 ego lite 的**主窗口**（带地址栏和标签栏的那个）
//
// 背景：ego lite 0.6.1.13 不处理命令行传入的 URL（裸 URL / --single-argument /
// --new-window 全部被丢弃，只认 --app=）。所以直接用 ego.exe 当默认浏览器时，
// 从任何软件点超链接都表现为"没反应"。
//
// 而 --app=<url> 虽然能打开，但开的是一个**独立的 app 窗口**（无地址栏、无标签栏、
// 看起来像个"无头/精简浏览器"），不是用户正在用的主窗口。用户要的是主窗口里开新标签。
//
// 本程序作为默认浏览器的实际命令，按优先级：
//   1) **官方 Skill 通道（首选）** —— 调 ego-browser CLI（Node.js SDK），
//      taskSpace("外部链接") → newPage() → goto(url)。
//      标签落在用户的 ego 主窗口里，带地址栏与标签栏；**不抢前台、不模拟任何按键**。
//      队列式实现：写 req-*.url，脚本处理后写 res-*.json，本程序轮询结果。
//   2) ego 没在运行 → 普通启动 ego，等主窗口出现后再走 1
//   3) 全部失败 → ego.exe --app=<url> --profile-directory="Profile 5" 兜底
//      （独立窗口，但至少带上用户自己的配置与登录态）
//
// 已废弃的做法（保留代码仅供回滚参考，不再调用）：CDP /json/new、主窗口 UI 自动化
// （强制前置 + Ctrl+T + Ctrl+L + SendInput 打字）。后者会抢焦点、可能在别的软件里打字，
// 且被用户明确否决。
//
// 编译（请用 64 位 csc，保证 INPUT 结构体布局正确）：
//   C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:winexe /out:EgoUrlOpener.exe EgoUrlOpener.cs
// 日志：D:\DSH_Cache\logs\ego-url-opener.log

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

class EgoUrlOpener
{
    const string EgoExe = @"C:\Program Files\Citro Labs\ego lite\Application\ego.exe";
    const int CdpPort = 9224;
    const string LogDir = @"D:\DSH_Cache\logs";
    const string LogFile = @"D:\DSH_Cache\logs\ego-url-opener.log";

    // ---------- Win32 ----------
    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool SetWindowTextW(IntPtr hWnd, string lpString);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowTextLengthW(IntPtr hWnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Explicit, Size = 40)]
    struct INPUT
    {
        [FieldOffset(0)] public uint type;
        [FieldOffset(8)] public KEYBDINPUT ki;
    }
    [DllImport("user32.dll", SetLastError = true)]
    static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    const uint INPUT_KEYBOARD = 1;
    const uint KEYEVENTF_KEYUP = 0x0002;
    const uint KEYEVENTF_UNICODE = 0x0004;

    const ushort VK_CONTROL = 0x11;
    const ushort VK_T = 0x54;
    const ushort VK_L = 0x4C;
    const ushort VK_RETURN = 0x0D;
    const ushort VK_MENU = 0x12;
    const ushort VK_ESCAPE = 0x1B;

    const int SW_RESTORE = 9;
    const int SW_SHOW = 5;

    // ---------- 日志 ----------
    static void Log(string msg)
    {
        try
        {
            Directory.CreateDirectory(LogDir);
            FileInfo fi = new FileInfo(LogFile);
            if (fi.Exists && fi.Length > 512 * 1024) fi.Delete();
            File.AppendAllText(LogFile,
                DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + msg + Environment.NewLine,
                Encoding.UTF8);
        }
        catch { }
    }

    [STAThread]
    static int Main(string[] args)
    {
        string url = PickUrl(args);

        if (url == null || url.Length == 0)
        {
            Log("REQ (no url) -> just start browser");
            if (!IsEgoRunning()) StartEgo(null);
            return 0;
        }

        url = NormalizeUrl(url);
        Log("REQ " + Shorten(url));

        // 注意：不要用 ego-browser 的 TaskSpace 通道。
        // 实测（2026-10-29，ego 0.6.1.13）：taskSpace + newPage 返回 ok:true，标签确实开出来了，
        // 但它在 AI 的独立工作区里 —— Page.bringToFront、Target.activateTarget、finish({keep})
        // 全都不会让它出现在用户的普通窗口里（窗口标题始终是用户自己的标签）。
        // 用它 = 用户看到"点了没反应"，比 --app 更糟。这是 ego 的设计边界：AI 空间与用户空间不互通。

        // 1) 次选：ego 带调试端口在跑 → CDP 在已有窗口开新标签。
        //    前提：ego 以 --user-data-dir="F:\ego-ud-link"（junction → 真实 User Data）
        //    + --remote-debugging-port=9224 启动。默认数据目录被 chrome.dll 写死拒绝开端口。
        if (PortListening())
        {
            if (OpenViaCdp(url)) { Log("OK  via CDP new tab (main window)"); return 0; }
            Log("cdp port open but /json/new failed -> fallback");
        }

        // 3) 兜底：--app 独立可见窗口（无地址栏，仅在 skill 与 CDP 都不可用时使用）。
        // 实测（2026-10-28，ego 0.6.1.13）：ego 只放行 --app=；--single-argument / --new-window /
        // --new-tab / --url= / --open-url= / 裸 URL 全部被丢弃（History 零命中）。
        if (OpenViaApp(url)) { Log("OK  via --app window (focused, no address bar)"); return 0; }

        if (!IsEgoRunning())
        {
            Log("ego not running, starting ...");
            StartEgo(null);
            WaitForMainWindow(12000);
            if (OpenViaApp(url)) { Log("OK  via --app (after start)"); return 0; }
        }

        Log("command sent, app window not detected yet");
        return 0;
    }

    // ---------- --app 通道：开可见窗口并置前 ----------
    static bool OpenViaApp(string url)
    {
        HashSet<IntPtr> before;
        try { before = EgoWindows(); } catch { before = new HashSet<IntPtr>(); }

        Log("--app -> profile 5");
        StartEgo("--app=" + Quote(url) + " --profile-directory=\"Profile 5\"");

        for (int i = 0; i < 80; i++)   // 最多等 8 秒
        {
            Thread.Sleep(100);
            HashSet<IntPtr> now;
            try { now = EgoWindows(); } catch { continue; }
            IntPtr best = IntPtr.Zero;
            foreach (IntPtr h in now)
            {
                if (before.Contains(h)) continue;
                if (best == IntPtr.Zero) Thread.Sleep(120);
                Log("new window: " + GetTitle(h) + "  hwnd=" + h);
                // 每个新出现的窗口都写标题 —— ego 会先建一个初始窗口，页面上屏的是另一个句柄，
                // 只挑第一个会写错对象（实测 2026-10-29：SetWindowText 本身有效，是选错了窗口）。
                ShowUrlInTitle(h, url);
                best = h;
            }
            if (best != IntPtr.Zero) { ForceForeground(best); return true; }
        }
        return false;
    }

    // --app 窗口天生没有地址栏（这是 PWA 窗口的定义）。
    // 实测（2026-10-29 主人反馈）：只重写 5 秒不够 —— 页面加载完会把自己的标题盖上去，
    // 用户点完链接再看就是页面标题，看不到网址。所以改成**长期持续重写**（约 10 分钟），
    // 并且把完整网址放进剪贴板，随时可以 Ctrl+V 粘出来。
    static void ShowUrlInTitle(IntPtr h, string url)
    {
        string t = url.Length > 118 ? url.Substring(0, 118) + "…" : url;

        try
        {
            Thread cb = new Thread(delegate ()
            {
                try { System.Windows.Forms.Clipboard.SetText(url); } catch { }
            });
            cb.SetApartmentState(ApartmentState.STA);
            cb.IsBackground = true;
            cb.Start();
            cb.Join(1200);
        }
        catch { }

        Thread th = new Thread(delegate ()
        {
            // 600 × 1000ms ≈ 10 分钟，足够用户看完再切走
            for (int i = 0; i < 600; i++)
            {
                try
                {
                    if (GetTitle(h) != t) SetWindowTextW(h, t);
                }
                catch { }
                Thread.Sleep(1000);
            }
        });
        th.IsBackground = true;
        th.Start();

        // ★ 必须在这里等一会儿。这是本轮踩到的真坑（2026-10-29）：
        // 后台线程会随 Main 返回、进程退出而被直接杀掉 —— 之前写标题从来没生效过，
        // 不是因为 SetWindowText 无效（实测有效、且不会被 Chromium 覆盖），
        // 而是因为进程活得比页面加载还短。等 8 秒足够覆盖「页面加载完成后重写标题」那一次。
        th.Join(8000);
    }

    // 当前所有可见的 ego 窗口（不含无标题的辅助窗口）
    static HashSet<IntPtr> EgoWindows()
    {
        HashSet<IntPtr> set = new HashSet<IntPtr>();
        HashSet<uint> pids = EgoPids();
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            if (GetWindowTextLengthW(h) == 0) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (pids.Contains(pid)) set.Add(h);
            return true;
        }, IntPtr.Zero);
        return set;
    }

    // ---------- 官方 Skill 通道 ----------
    const string QueueDir = @"D:\DSH_Cache\cache\tmp\ego-open";
    const string EgoBrowserCli = @"F:\Users\Administrator\.local\share\ego\active_version_dir\ego-browser.exe";
    const string EgoBrowserScript = @"I:\DSHHome\tools\EgoUrlOpener\open-queue.mjs";

    static bool OpenViaSkill(string url)
    {
        try
        {
            Directory.CreateDirectory(QueueDir);
            string id = DateTime.Now.Ticks.ToString() + "-" + Guid.NewGuid().ToString("N");
            string reqPath = Path.Combine(QueueDir, "req-" + id + ".url");
            string resPath = Path.Combine(QueueDir, "res-" + id + ".json");
            File.WriteAllText(reqPath, url, new UTF8Encoding(false));

            string cli = File.Exists(EgoBrowserCli) ? EgoBrowserCli : "ego-browser";
            var psi = new ProcessStartInfo(cli);
            psi.Arguments = "nodejs -e \"await import('file:///I:/DSHHome/tools/EgoUrlOpener/open-queue.mjs')\"";
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WorkingDirectory = Path.GetDirectoryName(EgoBrowserScript);
            try { Process.Start(psi); }
            catch (Exception ex) { Log("skill spawn fail: " + ex.Message); return false; }

            for (int i = 0; i < 250; i++)   // 最多等 25 秒（实测正常 2~4 秒）
            {
                Thread.Sleep(100);
                if (!File.Exists(resPath)) continue;
                string txt = File.ReadAllText(resPath, Encoding.UTF8);
                try { File.Delete(resPath); } catch { }
                Log("skill result: " + Shorten(txt));
                return txt.IndexOf("\"ok\":true", StringComparison.Ordinal) >= 0;
            }
            Log("skill timeout (no result in 25s)");
            return false;
        }
        catch (Exception ex)
        {
            Log("skill exception: " + ex.Message);
            return false;
        }
    }

    // ---------- 参数解析 ----------
    static string PickUrl(string[] args)
    {
        if (args == null) return null;
        foreach (string raw in args)
        {
            if (raw == null) continue;
            string a = raw.Trim().Trim('"');
            if (a.Length == 0) continue;
            if (a.StartsWith("--")) continue;
            if (a.IndexOf("://", StringComparison.Ordinal) > 0) return a;
            if (a.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase)) return a;
        }
        foreach (string raw in args)
        {
            if (raw == null) continue;
            string a = raw.Trim().Trim('"');
            if (a.Length > 0 && !a.StartsWith("--")) return a;
        }
        return null;
    }

    // 规范成 ASCII 可打形式（中文 → %XX，空格 → %20）
    static string NormalizeUrl(string raw)
    {
        try
        {
            if (raw.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                raw.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                raw.StartsWith("file://", StringComparison.OrdinalIgnoreCase) ||
                raw.StartsWith("ftp://", StringComparison.OrdinalIgnoreCase))
            {
                return new Uri(raw).AbsoluteUri;
            }
        }
        catch { }
        return raw;
    }

    static string Shorten(string s)
    {
        return s.Length <= 160 ? s : s.Substring(0, 160) + "...(" + s.Length + ")";
    }

    // ---------- 进程 / 端口 ----------
    static bool IsEgoRunning()
    {
        try { return Process.GetProcessesByName("ego").Length > 0; }
        catch { return false; }
    }

    static HashSet<uint> EgoPids()
    {
        HashSet<uint> set = new HashSet<uint>();
        try
        {
            foreach (Process p in Process.GetProcessesByName("ego")) set.Add((uint)p.Id);
        }
        catch { }
        return set;
    }

    static bool PortListening()
    {
        try
        {
            using (System.Net.Sockets.TcpClient c = new System.Net.Sockets.TcpClient())
            {
                IAsyncResult ar = c.BeginConnect("127.0.0.1", CdpPort, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(250)) return false;
                c.EndConnect(ar);
                return true;
            }
        }
        catch { return false; }
    }

    // ---------- CDP ----------
    static bool OpenViaCdp(string url)
    {
        string[] candidates = new string[] { url, Uri.EscapeDataString(url) };
        foreach (string cand in candidates)
        {
            try
            {
                string endpoint = "http://127.0.0.1:" + CdpPort + "/json/new?" + cand;
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(endpoint);
                req.Method = "PUT";
                req.Timeout = 2500;
                req.ReadWriteTimeout = 2500;
                req.Proxy = null;
                req.KeepAlive = false;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    int code = (int)resp.StatusCode;
                    if (code >= 200 && code < 300) return true;
                    Log("cdp http " + code);
                }
            }
            catch (Exception ex)
            {
                Log("cdp attempt failed: " + ex.GetType().Name + " " + ex.Message);
            }
        }
        return false;
    }

    // ---------- 找主窗口 ----------
    static string GetTitle(IntPtr h)
    {
        try
        {
            int len = GetWindowTextLengthW(h);
            if (len <= 0) return "";
            StringBuilder sb = new StringBuilder(len + 2);
            GetWindowTextW(h, sb, sb.Capacity);
            return sb.ToString();
        }
        catch { return ""; }
    }

    // 枚举 ego 的可见顶层窗口：
    //   首选「标题以 " - ego" 结尾」的（正常主窗口标题格式：页面标题 - ego）
    //   其次取面积最大的（排除 --app 小窗、PWA 窗、InkOS Studio 之类）
    static IntPtr FindEgoMainWindow()
    {
        HashSet<uint> pids = EgoPids();
        if (pids.Count == 0) return IntPtr.Zero;

        IntPtr bestEgo = IntPtr.Zero;
        long bestEgoArea = -1;
        IntPtr bestAny = IntPtr.Zero;
        long bestAnyArea = -1;

        EnumWindowsProc cb = delegate(IntPtr h, IntPtr lp)
        {
            if (!IsWindowVisible(h)) return true;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (!pids.Contains(pid)) return true;

            string title = GetTitle(h);
            if (title.Length == 0) return true;
            if (title == "ego" || title == "ego lite") return true;

            RECT r;
            if (!GetWindowRect(h, out r)) return true;
            long w = r.Right - r.Left;
            long ht = r.Bottom - r.Top;
            if (w < 300 || ht < 200) return true;
            long area = w * ht;

            if (area > bestAnyArea) { bestAnyArea = area; bestAny = h; }

            if (title.EndsWith("- ego", StringComparison.Ordinal))
            {
                if (area > bestEgoArea) { bestEgoArea = area; bestEgo = h; }
            }
            return true;
        };

        try { EnumWindows(cb, IntPtr.Zero); }
        catch (Exception ex) { Log("enum failed: " + ex.Message); }

        if (bestEgo != IntPtr.Zero) return bestEgo;
        return bestAny;
    }

    static IntPtr WaitForMainWindow(int timeoutMs)
    {
        int waited = 0;
        while (waited < timeoutMs)
        {
            IntPtr h = FindEgoMainWindow();
            if (h != IntPtr.Zero) return h;
            Thread.Sleep(200);
            waited += 200;
        }
        return IntPtr.Zero;
    }

    // ---------- 强制前置 ----------
    static void ForceForeground(IntPtr h)
    {
        if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
        else ShowWindow(h, SW_SHOW);
        BringWindowToTop(h);

        // 不发任何键盘事件（主人要求不许模拟按键）：直接走 AttachThreadInput 提权前台
        if (SetForegroundWindow(h)) return;

        try
        {
            IntPtr fg = GetForegroundWindow();
            uint fgPid, tmp;
            uint fgTid = GetWindowThreadProcessId(fg, out fgPid);
            uint myTid = GetCurrentThreadId();
            if (fgTid != myTid)
            {
                AttachThreadInput(myTid, fgTid, true);
                SetForegroundWindow(h);
                BringWindowToTop(h);
                AttachThreadInput(myTid, fgTid, false);
            }
        }
        catch { }
    }

    static bool IsEgoForeground(IntPtr target)
    {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return false;
        if (fg == target) return true;
        // 同一进程也算（Chromium 有时前台是它的子窗口）
        uint a, b;
        GetWindowThreadProcessId(fg, out a);
        GetWindowThreadProcessId(target, out b);
        return a == b && a != 0;
    }

    // ---------- 键盘 ----------
    static void TapKey(ushort vk)
    {
        INPUT[] arr = new INPUT[2];
        arr[0].type = INPUT_KEYBOARD;
        arr[0].ki.wVk = vk;
        arr[1].type = INPUT_KEYBOARD;
        arr[1].ki.wVk = vk;
        arr[1].ki.dwFlags = KEYEVENTF_KEYUP;
        SendInput(2, arr, Marshal.SizeOf(typeof(INPUT)));
    }

    static void SendCtrl(ushort vk)
    {
        INPUT[] arr = new INPUT[4];
        arr[0].type = INPUT_KEYBOARD; arr[0].ki.wVk = VK_CONTROL;
        arr[1].type = INPUT_KEYBOARD; arr[1].ki.wVk = vk;
        arr[2].type = INPUT_KEYBOARD; arr[2].ki.wVk = vk; arr[2].ki.dwFlags = KEYEVENTF_KEYUP;
        arr[3].type = INPUT_KEYBOARD; arr[3].ki.wVk = VK_CONTROL; arr[3].ki.dwFlags = KEYEVENTF_KEYUP;
        SendInput(4, arr, Marshal.SizeOf(typeof(INPUT)));
    }

    // 逐字符 Unicode 输入（不碰剪贴板）
    static void SendUnicodeText(string text, int chunk)
    {
        if (chunk <= 0) chunk = 400;
        int i = 0;
        while (i < text.Length)
        {
            int take = Math.Min(chunk, text.Length - i);
            INPUT[] arr = new INPUT[take * 2];
            for (int k = 0; k < take; k++)
            {
                char ch = text[i + k];
                arr[k * 2].type = INPUT_KEYBOARD;
                arr[k * 2].ki.wScan = ch;
                arr[k * 2].ki.dwFlags = KEYEVENTF_UNICODE;
                arr[k * 2 + 1].type = INPUT_KEYBOARD;
                arr[k * 2 + 1].ki.wScan = ch;
                arr[k * 2 + 1].ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            }
            SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
            i += take;
            if (i < text.Length) Thread.Sleep(15);
        }
    }

    // ---------- 主流程：在主窗口里开新标签并导航 ----------
    // 实测：ego 从后台被拉到前台时，新标签页需要一点时间才把地址栏准备好；
    // 按下 Ctrl+T 后立刻 Ctrl+L+打字，字符会被吞掉（结果停在"新标签页"）。
    // 所以这里按标题判定是否真的导航成功，失败就加长延时重试；
    // 重试时若"新标签页"已经开出来了，就**不再**按 Ctrl+T（免得留一堆空白标签）。
    static bool OpenViaUi(IntPtr hwnd, string url)
    {
        try
        {
            string origTitle = GetTitle(hwnd);
            Log("ui start, orig=" + origTitle);
            bool needNewTab = true;

            for (int attempt = 1; attempt <= 3; attempt++)
            {
                int settle = attempt == 1 ? 320 : (attempt == 2 ? 620 : 900);
                int afterTab = attempt == 1 ? 520 : (attempt == 2 ? 820 : 1100);

                ForceForeground(hwnd);
                Thread.Sleep(settle);

                // ★ 安全闸门：前台不是 ego 就一个字都不打（避免打进微信等软件）
                if (!IsEgoForeground(hwnd))
                {
                    Log("ui a" + attempt + ": abort, foreground is not ego");
                    continue;
                }

                if (needNewTab)
                {
                    SendCtrl(VK_T);
                    Thread.Sleep(afterTab);
                    if (!IsEgoForeground(hwnd))
                    {
                        Log("ui a" + attempt + ": abort after ctrl+t, focus lost");
                        continue;
                    }
                }

                SendCtrl(VK_L);
                Thread.Sleep(attempt == 1 ? 300 : 480);

                if (!IsEgoForeground(hwnd))
                {
                    Log("ui a" + attempt + ": abort after ctrl+l, focus lost");
                    continue;
                }

                SendUnicodeText(url, 400);
                Thread.Sleep(attempt == 1 ? 280 : 420);

                TapKey(VK_RETURN);
                Thread.Sleep(900);

                string now = GetTitle(hwnd);
                Log("ui a" + attempt + " -> title=" + now
                    + " (needNewTab=" + needNewTab + ")");

                bool isBlank = now.IndexOf("新标签页") >= 0;
                if (!isBlank && now != origTitle) return true;   // 已导航到目标页

                if (isBlank) needNewTab = false;  // 新标签已开，下一轮只补地址
                // 否则仍是原页面：说明 Ctrl+T 没生效，下一轮继续带 newTab

                Thread.Sleep(350);
            }

            Log("ui gave up after 3 attempts");
            return false;
        }
        catch (Exception ex)
        {
            Log("ui exception: " + ex.GetType().Name + " " + ex.Message);
            return false;
        }
    }

    // ---------- 启动 ego ----------
    static void StartEgo(string arguments)
    {
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo(EgoExe);
            if (!string.IsNullOrEmpty(arguments)) psi.Arguments = arguments;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            Process.Start(psi);
        }
        catch (Exception ex)
        {
            Log("start ego failed: " + ex.Message);
        }
    }

    static string Quote(string s)
    {
        return "\"" + s.Replace("\"", "") + "\"";
    }
}
