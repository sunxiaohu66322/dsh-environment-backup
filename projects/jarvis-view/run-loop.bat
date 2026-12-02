@echo off
setlocal
cd /d "%~dp0"
:loop
"C:\Program Files\nodejs\node.exe" "%~dp0server.mjs" >> "%~dp0server.log" 2>&1
timeout /t 3 /nobreak >nul
goto loop
