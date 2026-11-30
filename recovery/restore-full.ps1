<#
.SYNOPSIS
  完整环境恢复：Desktop 定制资产 + CLI 配置 + 项目源码，全部落到一个隔离目录。

.EXAMPLE
  pwsh -File recovery/restore-full.ps1 -TargetRoot D:\DSH_Cache\restore-full
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TargetRoot,
    [string]$PluginRoot,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TargetRoot = [System.IO.Path]::GetFullPath($TargetRoot)

Write-Host "==== 1/3 Desktop ====" -ForegroundColor Cyan
& pwsh -NoProfile -File (Join-Path $PSScriptRoot 'restore-desktop.ps1') `
    -TargetRoot $TargetRoot -PluginRoot $PluginRoot -Force:$Force

Write-Host "`n==== 2/3 CLI ====" -ForegroundColor Cyan
& pwsh -NoProfile -File (Join-Path $PSScriptRoot 'restore-cli.ps1') `
    -TargetRoot $TargetRoot -Force:$Force

Write-Host "`n==== 3/3 Projects ====" -ForegroundColor Cyan
$projSrc = Join-Path $RepoRoot 'projects'
$projDst = Join-Path $TargetRoot '_projects'
if (Test-Path $projSrc) {
    New-Item -ItemType Directory -Force -Path $projDst | Out-Null
    Copy-Item -Path (Join-Path $projSrc '*') -Destination $projDst -Recurse -Force:$Force
    Write-Host "项目源码 → $projDst"
}

Write-Host "`n==== 验收 ====" -ForegroundColor Cyan
& pwsh -NoProfile -File (Join-Path $PSScriptRoot 'verify-restore.ps1') -TargetRoot $TargetRoot
