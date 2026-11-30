@echo off
rem Task Graph observer launcher. Started by scheduled task every minute.
rem
rem Encoding: GBK (codepage 936), CRLF -- same rule as the service launcher.
rem   cmd.exe cannot read a bare-LF file (lines get shredded) and the wrong
rem   codepage turns the Chinese path into "????". Both were hit on 2026-10-04
rem   for the service; this file follows the same rules.
chcp 936 >nul
cd /d "G:\Users\Administrator\Documents\deepseek-harness\default-workspace\任务图谱"

set PY=F:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe
set LOG=logs\observer.log

if not exist logs mkdir logs

rem Never flash a console: this runs every minute.
"%PY%" "观察者.py" --once >>"%LOG%" 2>&1
