<#
.SYNOPSIS
  从本仓库恢复 DSH Desktop 定制资产到一个目标目录（默认沙箱目录，绝不直接覆盖生产环境）。

.DESCRIPTION
  只复制，不删除、不覆盖（除非显式 -Force）。
  恢复完成后在目标根写 restore-map.json（repo_path -> dest_path），供 verify-restore.ps1 验收。

.EXAMPLE
  pwsh -File recovery/restore-desktop.ps1 -TargetRoot D:\DSH_Cache\restore-test
  pwsh -File recovery/restore-desktop.ps1 -TargetRoot I:\DSHHome-restore -TargetIsDshHome
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$TargetRoot,
    # 目标是否要按 DSH_HOME 布局展开（skills/、rules/、profiles/ 直接落在根下）
    [switch]$TargetIsDshHome,
    # 插件源目录（插件不属于 DSH_HOME，单独落地）
    [string]$PluginRoot,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$TargetRoot = [System.IO.Path]::GetFullPath($TargetRoot)

if (-not (Test-Path $RepoRoot)) { throw "找不到仓库根: $RepoRoot" }

# 生产环境护栏：默认拒绝直接写真实的 DSH_HOME
$RealHome = $env:DSH_HOME
if ($RealHome -and $TargetRoot.TrimEnd('\') -ieq ([System.IO.Path]::GetFullPath($RealHome)).TrimEnd('\') -and -not $Force) {
    throw "拒绝直接恢复到生产 DSH_HOME ($TargetRoot)。先恢复到隔离目录，确认后再手工合并；确需覆盖请加 -Force。"
}

New-Item -ItemType Directory -Force -Path $TargetRoot | Out-Null
if (-not $PluginRoot) { $PluginRoot = Join-Path $TargetRoot '_plugins-src' }
New-Item -ItemType Directory -Force -Path $PluginRoot | Out-Null

$map = @()
function Copy-Mapped {
    param([string]$RepoRel, [string]$DestAbs, [string]$Category)
    $src = Join-Path $RepoRoot $RepoRel
    if (-not (Test-Path $src)) { Write-Warning "缺文件: $RepoRel"; return }
    $destDir = Split-Path -Parent $DestAbs
    New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    if ((Test-Path $DestAbs) -and -not $Force) {
        Write-Warning "已存在，跳过（不覆盖）: $DestAbs"
    }
    else {
        Copy-Item -LiteralPath $src -Destination $DestAbs -Force:$Force
    }
    $script:map += [pscustomobject]@{
        repo_path = $RepoRel.Replace('\', '/')
        dest_path = $DestAbs
        category  = $Category
    }
}

function Copy-TreeMapped {
    param([string]$RepoRelDir, [string]$DestAbsDir, [string]$Category)
    $srcDir = Join-Path $RepoRoot $RepoRelDir
    if (-not (Test-Path $srcDir)) { Write-Warning "缺目录: $RepoRelDir"; return }
    Get-ChildItem -LiteralPath $srcDir -Recurse -File | ForEach-Object {
        $rel = $_.FullName.Substring($srcDir.Length).TrimStart('\')
        Copy-Mapped -RepoRel (Join-Path $RepoRelDir $rel) -DestAbs (Join-Path $DestAbsDir $rel) -Category $Category
    }
}

Write-Host "== 恢复 DSH Desktop 定制资产 ==" -ForegroundColor Cyan
Write-Host "仓库: $RepoRoot"
Write-Host "目标: $TargetRoot"
Write-Host "插件: $PluginRoot"

# --- 家级指令与规则 ---
foreach ($f in 'MASTER.md', 'AGENTS.md', 'prompt-inject.md') {
    Copy-Mapped "shared/instructions/$f" (Join-Path $TargetRoot $f) 'instructions'
}
Copy-TreeMapped 'shared/agent-rules' (Join-Path $TargetRoot 'rules') 'rules'
Copy-TreeMapped 'shared/common-assets/scripts' (Join-Path $TargetRoot 'scripts') 'scripts'
foreach ($f in 'cordis.patch.yml', 'disk-guard.yaml', 'dsh-memoir.settings.json',
              'gpu-lease.json', 'skin-center-active.json') {
    Copy-Mapped "shared/common-assets/$f" (Join-Path $TargetRoot $f) 'home-config'
}

# --- profile ---
Copy-TreeMapped 'desktop/profiles/desktop' (Join-Path $TargetRoot 'profiles/desktop') 'profile'
Copy-Mapped 'desktop/models/settings-legacy.yaml' (Join-Path $TargetRoot 'settings-legacy.yaml') 'models'

# --- skills / presets ---
Copy-TreeMapped 'desktop/skills' (Join-Path $TargetRoot 'skills') 'skills'
Copy-TreeMapped 'desktop/presets' (Join-Path $TargetRoot '.agent-presets') 'presets'

# --- 插件（源码目录，恢复后需重建 junction，见 desktop/plugins/README.md）---
Copy-TreeMapped 'desktop/plugins' $PluginRoot 'plugins'

$mapPath = Join-Path $TargetRoot 'restore-map.json'
$map | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $mapPath -Encoding UTF8

$ok = ($map | Measure-Object).Count
Write-Host ""
Write-Host "恢复完成：$ok 个文件" -ForegroundColor Green
Write-Host "映射表：$mapPath"
Write-Host ""
Write-Host "还需手工完成：" -ForegroundColor Yellow
Write-Host "  1) 凭据：.env / .credentials.yaml 不入库，按 desktop/models/README.md 重建"
Write-Host "  2) 插件链接：按 desktop/plugins/README.md 用 mklink /J 重建 @local/* 链接"
Write-Host "  3) 依赖：在 profile 目录 pnpm install --frozen-lockfile"
Write-Host "  4) 验收：pwsh -File recovery/verify-restore.ps1 -TargetRoot `"$TargetRoot`""
