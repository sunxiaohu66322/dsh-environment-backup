<#
.SYNOPSIS
  验收恢复结果：按 manifests/file-hashes.json 逐文件比对 sha256。

.DESCRIPTION
  两种用法：
    1) 验收仓库克隆本身是否完整（不传 -TargetRoot）：
       pwsh -File recovery/verify-restore.ps1
    2) 验收恢复出来的目录（传 -TargetRoot，读该目录下的 restore-map.json）：
       pwsh -File recovery/verify-restore.ps1 -TargetRoot D:\DSH_Cache\restore-test

  退出码：0 = 全部一致；1 = 有缺失或指纹不符。
#>
[CmdletBinding()]
param(
    [string]$TargetRoot
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$hashFile = Join-Path $RepoRoot 'manifests/file-hashes.json'
if (-not (Test-Path $hashFile)) { throw "找不到 $hashFile" }

$manifest = Get-Content -LiteralPath $hashFile -Raw -Encoding UTF8 | ConvertFrom-Json
$entries = $manifest.files

$checkRoot = $RepoRoot
$mapping = @{}
if ($TargetRoot) {
    $checkRoot = [System.IO.Path]::GetFullPath($TargetRoot)
    $mapPath = Join-Path $checkRoot 'restore-map.json'
    if (-not (Test-Path $mapPath)) { throw "找不到 $mapPath（先跑 restore-desktop.ps1）" }
    (Get-Content -LiteralPath $mapPath -Raw -Encoding UTF8 | ConvertFrom-Json) | ForEach-Object {
        $mapping[$_.repo_path] = $_.dest_path
    }
}

$okCount = 0; $bad = @(); $missing = @()

foreach ($e in $entries) {
    if ($TargetRoot) {
        if (-not $mapping.ContainsKey($e.repo_path)) { $missing += "$($e.repo_path) (未在映射表中)"; continue }
        $path = $mapping[$e.repo_path]
    }
    else {
        $path = Join-Path $checkRoot ($e.repo_path -replace '/', '\')
    }
    if (-not (Test-Path -LiteralPath $path)) { $missing += $e.repo_path; continue }
    $actual = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLower()
    if ($actual -eq $e.sha256.ToLower()) { $okCount++ }
    else { $bad += "$($e.repo_path) 期望 $($e.sha256) 实际 $actual" }
}

Write-Host ""
Write-Host "== 验收结果 ==" -ForegroundColor Cyan
Write-Host ("校验根: {0}" -f $checkRoot)
Write-Host ("清单条目: {0}" -f $entries.Count)
Write-Host ("一致:     {0}" -f $okCount) -ForegroundColor Green
Write-Host ("不一致:   {0}" -f $bad.Count) -ForegroundColor ($(if ($bad.Count) { 'Red' } else { 'Green' }))
Write-Host ("缺失:     {0}" -f $missing.Count) -ForegroundColor ($(if ($missing.Count) { 'Yellow' } else { 'Green' }))

if ($bad.Count) { Write-Host "`n-- 指纹不符 --" -ForegroundColor Red; $bad | Select-Object -First 30 | ForEach-Object { Write-Host "  $_" } }
if ($missing.Count) { Write-Host "`n-- 缺失 --" -ForegroundColor Yellow; $missing | Select-Object -First 30 | ForEach-Object { Write-Host "  $_" } }

if ($bad.Count -or $missing.Count) { exit 1 }
Write-Host "`n全部一致 ✅" -ForegroundColor Green
exit 0
