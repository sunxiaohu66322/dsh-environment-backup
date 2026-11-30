@echo off
rem Task Graph launcher. Started by scheduled task at logon.
rem Encoding: GBK (codepage 936), CRLF. cmd.exe needs CRLF and cannot read a
rem bare-LF file (every line gets shredded) nor the wrong codepage (paths turn
rem into "????"). Both were hit on 2026-10-04.
rem
rem Liveness test does NOT use "findstr >nul": findstr returns 0 even with zero
rem matches, so that check is always true and the service never starts.
chcp 936 >nul
cd /d "G:\Users\Administrator\Documents\deepseek-harness\default-workspace\任务图谱"

set PY=F:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe
set PORT=9134
set LOG=logs\taskgraph.log

if not exist logs mkdir logs

netstat -ano | findstr /R /C:"LISTENING" | findstr /C:":%PORT% " > "%TEMP%\tg_port.txt" 2>nul
for %%A in ("%TEMP%\tg_port.txt") do set SZ=%%~zA
del "%TEMP%\tg_port.txt" >nul 2>&1
if not "%SZ%"=="0" (
  echo [%DATE% %TIME%] port %PORT% in use, skip>>"%LOG%"
  exit /b 0
)

echo ===== task graph start %DATE% %TIME% =====>>"%LOG%"
rem Do NOT use "start "" /B" with a redirect here: cmd binds the redirect to
rem `start`, the script argument is lost, and python opens a REPL.
"%PY%" "图服务.py" --dist ".\web\dist">>"%LOG%" 2>&1
exit /b 0
