@echo off
chcp 65001 >nul
title Enable Ego New-Tab Mode
set "PS1=%~dp0enable-tab-mode.ps1"

where pwsh >nul 2>nul
if %errorlevel%==0 (
    pwsh -NoProfile -ExecutionPolicy Bypass -File "%PS1%"
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%"
)
