' jarvis-view guard v3  (ASCII only, no console window, can never block)
'
' v3 changes (single instance, no more double-launch races):
'   1) single-instance lock per port: <jarvis-view>\guard-<port>.lock
'      - the instance that CREATES the lock is the owner: only the owner may
'        kill stale node children or launch a node
'      - an instance that finds a live lock is standby: it only watches, and it
'        promotes itself only after the lock heartbeat is older than STALE_SECS
'   2) the owner rewrites the lock every second (heartbeat), so a crashed owner
'      is detected in <= 25 s and exactly one standby takes over. Two guards can
'      no longer race into "one binds, the other dies with EADDRINUSE".
'   3) KillStale only touches nodes this guard family could have spawned:
'      created at/after guard start (30 s tolerance), older than 15 s, and
'      carrying this port's marker. Production 19200 never kills the 19299 test
'      node, and the 19299 test never kills the production node.
'   4) every start line records port/script/token/role, so guard.log can never
'      be ambiguous again. Compile self-tests must log to guard-compile.log.
'
' v2 rationale kept:
'   1) old code: sh.Run cl, 0, True   -> waits for the child cmd to exit
'   2) server.mjs keeps a node alive after listen EADDRINUSE, so True hung
'   -> this version launches node non-blocking (0, False) and never waits
Option Explicit

Const GUARD_PORT = "19200"
Const STALE_SECS = 25
Const PING_BASE = "http://127.0.0.1:"

Dim sh, fso, q, d, nodeExe, srv, logFile, cl, glogPath, lockPath, tok
Dim role, fail, lastGuard, backoffUntil, saidStandby, guardStart

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
q = Chr(34)
d = "G:\Users\Administrator\Documents\deepseek-harness\default-workspace\" & ChrW(30495) & ChrW(36158) & ChrW(32500) & ChrW(26031) & "\jarvis-view"
nodeExe = q & "C:\Program Files\nodejs\node.exe" & q
srv = q & d & "\server.mjs" & q

If GUARD_PORT = "19200" Then
  logFile = q & d & "\server.log" & q
  glogPath = d & "\guard.log"
  cl = "cmd.exe /s /c " & q & nodeExe & " " & srv & " >> " & logFile & " 2>&1" & q
Else
  logFile = q & d & "\test-server-" & GUARD_PORT & ".log" & q
  glogPath = d & "\guard-" & GUARD_PORT & ".log"
  cl = "cmd.exe /s /c " & q & "set JARVIS_VIEW_PORT=" & GUARD_PORT & "&& " & nodeExe & " " & srv & " --jp" & GUARD_PORT & "x >> " & logFile & " 2>&1" & q
End If
lockPath = d & "\guard-" & GUARD_PORT & ".lock"

tok = HexToken()
role = "standby"
fail = 0
saidStandby = False
guardStart = Now
lastGuard = DateAdd("s", -10, Now)
backoffUntil = DateAdd("s", -1, Now)

GLog "guard v3 start port=" & GUARD_PORT & " script=" & WScript.ScriptName & " tok=" & tok

Do
  If role = "owner" Then
    Heartbeat
    If DateDiff("s", lastGuard, Now) >= 5 Then
      lastGuard = Now
      GuardOnce
    End If
    WScript.Sleep 1000
  Else
    If Acquire() Then
      role = "owner"
      lastGuard = DateAdd("s", -10, Now)
      GLog "role=owner port=" & GUARD_PORT & " tok=" & tok
    Else
      If Not saidStandby Then
        saidStandby = True
        GLog "role=standby (lock held by a live owner) port=" & GUARD_PORT & " tok=" & tok
      End If
    End If
    WScript.Sleep 3000
  End If
Loop

Sub GuardOnce()
  Dim p
  If DateDiff("s", Now, backoffUntil) > 0 Then Exit Sub
  p = PingPid()
  If p <> "" Then
    fail = 0
    Exit Sub
  End If
  WScript.Sleep 2000
  p = PingPid()
  If p <> "" Then
    fail = 0
    Exit Sub
  End If
  GLog "port " & GUARD_PORT & " not answering -> drop tagged stale nodes, launch one"
  Heartbeat
  KillStale
  Heartbeat
  sh.Run cl, 0, False
  WScript.Sleep 8000
  p = PingPid()
  If p <> "" Then
    GLog "server up: " & p
    fail = 0
  Else
    fail = fail + 1
    GLog "launch did not bind (consecutive failures=" & fail & ")"
    If fail >= 5 Then
      GLog "backing off 60 s"
      backoffUntil = DateAdd("s", 60, Now)
      fail = 0
    End If
  End If
End Sub

Sub GLog(msg)
  Dim f
  On Error Resume Next
  Set f = fso.OpenTextFile(glogPath, 8, True)
  If Err.Number = 0 Then
    f.WriteLine CStr(Now) & "  " & msg
    f.Close
  End If
  Err.Clear
  On Error GoTo 0
End Sub

Function HexToken()
  Dim i, s, c
  Randomize
  s = ""
  For i = 1 To 8
    c = Int(Rnd() * 16)
    s = s & Mid("0123456789ABCDEF", c + 1, 1)
  Next
  HexToken = s
End Function

Function Acquire()
  Dim f
  Acquire = False
  Set f = Nothing
  On Error Resume Next
  Set f = fso.CreateTextFile(lockPath, False)
  If Err.Number <> 0 Then
    Err.Clear
    If IsLockStale() Then
      fso.DeleteFile lockPath, True
      Err.Clear
      Set f = fso.CreateTextFile(lockPath, False)
    End If
  End If
  If Err.Number = 0 Then
    If Not (f Is Nothing) Then
      f.WriteLine "tok=" & tok
      f.WriteLine "since=" & CStr(Now)
      f.WriteLine "script=" & WScript.ScriptName
      f.Close
      Err.Clear
      On Error GoTo 0
      Acquire = True
      Exit Function
    End If
  End If
  Err.Clear
  On Error GoTo 0
End Function

Sub Heartbeat()
  Dim f
  On Error Resume Next
  Set f = fso.OpenTextFile(lockPath, 2, True)
  If Err.Number = 0 Then
    If Not (f Is Nothing) Then
      f.Write "tok=" & tok & " port=" & GUARD_PORT & " hb=" & CStr(Now) & "                              "
      f.Close
    End If
  End If
  Err.Clear
  On Error GoTo 0
End Sub

Function IsLockStale()
  Dim fl, secs
  IsLockStale = True
  On Error Resume Next
  Set fl = fso.GetFile(lockPath)
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  secs = DateDiff("s", fl.DateLastModified, Now)
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  On Error GoTo 0
  If secs > STALE_SECS Then
    IsLockStale = True
  Else
    IsLockStale = False
  End If
End Function

Function PingPid()
  Dim h, t
  PingPid = ""
  On Error Resume Next
  Set h = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  h.setTimeouts 1000, 1000, 2000, 2500
  h.open "GET", PING_BASE & GUARD_PORT & "/api/ping", False
  h.send
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  t = h.responseText
  If InStr(t, """pid""") > 0 Then PingPid = t
  Err.Clear
  On Error GoTo 0
End Function

Sub KillStale()
  Dim svc, ps, p, c2, cd, mine
  On Error Resume Next
  Set svc = GetObject("winmgmts:\\.\root\cimv2")
  Set ps = svc.ExecQuery("Select ProcessId,CommandLine,CreationDate from Win32_Process where Name='node.exe'")
  For Each p In ps
    c2 = ""
    c2 = p.CommandLine
    If Len(c2) > 0 Then
      If InStr(c2, "jarvis-view") > 0 Then
        If InStr(c2, "server.mjs") > 0 Then
          mine = False
          If GUARD_PORT = "19200" Then
            If InStr(c2, "--jp") = 0 Then mine = True
          Else
            If InStr(c2, "--jp" & GUARD_PORT & "x") > 0 Then mine = True
          End If
          If mine Then
            cd = ""
            cd = p.CreationDate
            If StartedWithThisGuard(cd) Then
              If IsOlderThan(cd, 15) Then
                sh.Run "taskkill /F /PID " & p.ProcessId, 0, True
                GLog "killed tagged stale node pid=" & p.ProcessId
              End If
            End If
          End If
        End If
      End If
    End If
  Next
  Err.Clear
  On Error GoTo 0
End Sub

Function CdToDate(cd)
  Dim s, dt
  CdToDate = Null
  If IsNull(cd) Then Exit Function
  s = CStr(cd)
  If Len(s) < 14 Then Exit Function
  On Error Resume Next
  dt = CDate(Mid(s, 1, 4) & "-" & Mid(s, 5, 2) & "-" & Mid(s, 7, 2) & " " & Mid(s, 9, 2) & ":" & Mid(s, 11, 2) & ":" & Mid(s, 13, 2))
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit Function
  End If
  Err.Clear
  On Error GoTo 0
  CdToDate = dt
End Function

Function StartedWithThisGuard(cd)
  Dim dt
  StartedWithThisGuard = False
  dt = CdToDate(cd)
  If IsNull(dt) Then Exit Function
  If Not IsDate(dt) Then Exit Function
  If DateDiff("s", dt, guardStart) <= 30 Then StartedWithThisGuard = True
End Function

Function IsOlderThan(cd, secs)
  Dim dt
  IsOlderThan = False
  dt = CdToDate(cd)
  If IsNull(dt) Then Exit Function
  If Not IsDate(dt) Then Exit Function
  If DateDiff("s", dt, Now) > secs Then IsOlderThan = True
End Function
