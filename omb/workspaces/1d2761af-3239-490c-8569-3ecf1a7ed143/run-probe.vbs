' runner: run probe script with no console window
Set sh = CreateObject("WScript.Shell")
sh.Run "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ""D:\DSH_Cache\cache\tmp\omb-a-isolated\workspaces\1d2761af-3239-490c-8569-3ecf1a7ed143\jarvis_view_start.ps1""", 0, False
