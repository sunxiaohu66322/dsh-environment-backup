@echo off
rem M3 deploy: syntax check -> test instance on 19297 -> restart 19200 via guard v3 -> acceptance
rem ASCII only. All paths via %~dp0 so the Chinese folder name never appears in this file.
setlocal
cd /d "%~dp0"
set LOG=%~dp0_m3deploy.log
set NODE="C:\Program Files\nodejs\node.exe"
echo ==== M3 deploy start %DATE% %TIME% ==== > "%LOG%"

%NODE% --check "%~dp0server.mjs" >> "%LOG%" 2>&1
if errorlevel 1 goto fail
%NODE% --check "%~dp0projects-api.mjs" >> "%LOG%" 2>&1
if errorlevel 1 goto fail
echo CHECK_OK >> "%LOG%"

rem ---- 1) test instance on 19297 (tagged --jp19297x so the 19200 guard ignores it) ----
set JARVIS_VIEW_PORT=19297
start "" /b %NODE% "%~dp0server.mjs" --jp19297x
set /a n=0
:twait
timeout /t 2 /nobreak >nul
%NODE% -e "fetch('http://127.0.0.1:19297/api/ping').then(r=>r.text()).then(t=>{console.log(t);process.exit(0)}).catch(e=>{process.exit(1)})" >> "%LOG%" 2>&1
if not errorlevel 1 goto tup
set /a n+=1
if %n% lss 20 goto twait
echo TEST_PORT_TIMEOUT >> "%LOG%"
goto fail
:tup
echo TEST_PORT_UP >> "%LOG%"
%NODE% "%~dp0_m3test.mjs" 19297 >> "%LOG%" 2>&1
echo test19297_exit=%ERRORLEVEL% >> "%LOG%"
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":19297" ^| findstr LISTENING') do set TPID=%%a
if defined TPID taskkill /F /PID %TPID% >> "%LOG%" 2>&1
echo TEST_INSTANCE_STOPPED >> "%LOG%"

rem ---- 2) production restart: kill old node, guard v3 brings it back within ~15s ----
set JARVIS_VIEW_PORT=
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":19200" ^| findstr LISTENING') do set PPID=%%a
echo old_pid_19200=%PPID% >> "%LOG%"
if defined PPID taskkill /F /PID %PPID% >> "%LOG%" 2>&1
set /a n=0
:pwait
timeout /t 2 /nobreak >nul
%NODE% -e "fetch('http://127.0.0.1:19200/api/ping').then(r=>r.text()).then(t=>{console.log(t);process.exit(0)}).catch(e=>{process.exit(1)})" >> "%LOG%" 2>&1
if not errorlevel 1 goto pup
set /a n+=1
if %n% lss 45 goto pwait
echo PROD_TIMEOUT >> "%LOG%"
goto fail
:pup
echo PROD_UP >> "%LOG%"

rem ---- 3) acceptance on production ----
%NODE% "%~dp0_m3test.mjs" 19200 >> "%LOG%" 2>&1
echo test19200_exit=%ERRORLEVEL% >> "%LOG%"
echo ---- guard.log tail ---- >> "%LOG%"
type "%~dp0guard.log" >> "%LOG%" 2>&1
echo ---- server.log tail ---- >> "%LOG%"
type "%~dp0server.log" >> "%LOG%" 2>&1
goto done

:fail
echo DEPLOY_FAILED >> "%LOG%"
:done
echo ==== M3 deploy end %DATE% %TIME% ==== >> "%LOG%"
endlocal
exit /b 0
