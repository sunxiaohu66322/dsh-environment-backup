' ego-ai-ask · 隐藏窗口启动器（窗口模式 0 = 不出现在前台、不抢焦点）
' 路径按本文件所在目录推导，整个 scripts 目录可以整体搬走。
Option Explicit
Dim sh, fso, nodeExe, scriptPath, cmd, i, rc, a
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

nodeExe = "C:\Program Files\nodejs\node.exe"
scriptPath = fso.GetParentFolderName(WScript.ScriptFullName) & "\ask.mjs"

If Not fso.FileExists(nodeExe) Then
  WScript.Echo "ego-ai-ask: node.exe not found: " & nodeExe
  WScript.Quit 3
End If
If Not fso.FileExists(scriptPath) Then
  WScript.Echo "ego-ai-ask: ask.mjs not found: " & scriptPath
  WScript.Quit 3
End If

cmd = """" & nodeExe & """ """ & scriptPath & """"
For i = 0 To WScript.Arguments.Count - 1
  a = Replace(WScript.Arguments(i), """", "")
  cmd = cmd & " """ & a & """"
Next

rc = sh.Run(cmd, 0, True)
WScript.Quit rc
