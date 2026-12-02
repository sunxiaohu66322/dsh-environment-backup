@echo off
rem ego-ai-ask launcher
rem   ask.cmd --prompt "question" --out D:\DSH_Cache\cache\tmp\answer.json
rem   ask.cmd --hidden ...    (hidden window via wscript; see NOTE below)
rem exit: 0 ok / 2 args / 3 ego or cookie unreachable / 4 no entry
rem       5 not logged in / 6 answer timeout / 7 internal
rem
rem NOTE 2026-11-28: the wscript hidden path hangs before the page loads
rem (measured twice: 270s and 116s, no JSON returned), while calling node
rem directly succeeds in 60-92s. So direct node is the default; --hidden
rem is kept only for experiments.
setlocal
set "DIR=%~dp0"
set "HIDDEN="
if /i "%~1"=="--hidden" ( set "HIDDEN=1" & shift )

if defined HIDDEN (
  if not exist "%DIR%ask.vbs" ( echo ego-ai-ask: launcher not found & exit /b 3 )
  cscript.exe //nologo //B "%DIR%ask.vbs" %*
) else (
  node "%DIR%ask.mjs" %*
)
set "RC=%ERRORLEVEL%"
endlocal & exit /b %RC%
