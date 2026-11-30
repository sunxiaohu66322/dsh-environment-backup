<#
.SYNOPSIS
  恢复 CLI 端（当前只有 ACP profile 配置层）。

.DESCRIPTION
  CLI 尚未验收，本脚本只把 cli/configs/acp 落到目标 profile 目录。
  将来 cli/source 有源码后，本脚本会自动一并复制。

.EXAMPLE
  pwsh -File recovery/restore-cli.ps1 -TargetRoot D:\DSH_Cache\restore-cli
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TargetRoot,
    # 映射表文件名；restore-full 传 restore-map.json 以便合并进同一份验收表
    [string]$MapFile = 'restore-map-cli.json',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TargetRoot = [System.IO.Path]::GetFullPath($TargetRoot)

New-Item -ItemType Directory -Force -Path $TargetRoot | Out-Null

$map = @()
function Copy-Mapped {
    param([string]$RepoRel, [string]$DestAbs)
    $src = Join-Path $RepoRoot $RepoRel
    if (-not (Test-Path $src)) { return }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $DestAbs) | Out-Null
    if ((Test-Path $DestAbs) -and -not $Force) { Write-Warning "已存在，跳过: $DestAbs" }
    else { Copy-Item -LiteralPath $src -Destination $DestAbs -Force:$Force }
    $script:map += [pscustomobject]@{ repo_path = $RepoRel.Replace('\', '/'); dest_path = $DestAbs; category = 'cli' }
}

Get-ChildItem (Join-Path $RepoRoot 'cli/configs/acp') -File | ForEach-Object {
    Copy-Mapped "cli/configs/acp/$($_.Name)" (Join-Path $TargetRoot "profiles/acp/$($_.Name)")
}
foreach ($sub in 'source', 'patches', 'tests', 'reports') {
    $d = Join-Path $RepoRoot "cli/$sub"
    if (-not (Test-Path $d)) { continue }
    Get-ChildItem $d -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring((Join-Path $RepoRoot 'cli').Length).TrimStart('\')
        Copy-Mapped "cli/$($rel.Replace('\','/'))" (Join-Path $TargetRoot "cli/$rel")
    }
}

$mapPath = Join-Path $TargetRoot $MapFile
$existing = @()
if ((Test-Path $mapPath) -and $MapFile -eq 'restore-map.json') {
    $existing = @(Get-Content -LiteralPath $mapPath -Raw -Encoding UTF8 | ConvertFrom-Json)
}
(@($existing) + $map) | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $mapPath -Encoding UTF8

Write-Host "CLI 配置已恢复到: $TargetRoot" -ForegroundColor Green
Write-Host "注意：CLI 适配层源码尚未纳入（见 cli/README.md）。"
