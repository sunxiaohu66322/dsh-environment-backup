' isolate test: same probe, dead port 19499
Dim up, wh
up = False
On Error Resume Next
Set wh = CreateObject("WinHttp.WinHttpRequest.5.1")
If Err.Number = 0 Then
  wh.SetTimeouts 500, 500, 500, 800
  wh.Open "GET", "http://127.0.0.1:19499/api/health", False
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
WScript.Echo "up=" & up
WScript.Quit 0
