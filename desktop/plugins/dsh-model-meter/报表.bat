@echo off
REM dsh-model-meter 报表一键生成 + 上线（复用现有报告站 19195，不另建发布通道）
REM 用法：
REM   报表.bat              今日
REM   报表.bat --days 7     最近 7 天
REM   报表.bat --days 30    最近 30 天
REM   报表.bat --from 2026-10-25 --to 2026-11-03
setlocal
set "PLUGIN=G:\Users\Administrator\Documents\deepseek-harness\default-workspace\plugins\dsh-model-meter"
set "PY=F:\pyenvs\douyin\Scripts\python.exe"
set "SITE=G:\Users\Administrator\Documents\deepseek-harness\default-workspace\报告站"
set "OUT=%PLUGIN%\reports\model-meter-report.md"

if not exist "%PLUGIN%\reports" mkdir "%PLUGIN%\reports"

node "%PLUGIN%\scripts\stats.mjs" %* --out "%OUT%"
if errorlevel 1 (
  echo [FAIL] 统计脚本执行失败
  exit /b 1
)

"%PY%" "%SITE%\发报告.py" "%OUT%" --project "模型用量与成本" --conclusion D --tags "token,成本,显卡,Qwen,OpenCodeGo"
if errorlevel 1 (
  echo [FAIL] 发布失败
  exit /b 1
)
echo [OK] 报表已生成并上线
endlocal
