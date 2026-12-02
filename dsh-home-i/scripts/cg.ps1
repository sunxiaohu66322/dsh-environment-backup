# CodeGraph 一键入口：新项目开图 / 老项目重建 / 用量核查
# 用法:
#   pwsh -File I:\DSHHome-rc3\scripts\cg.ps1 here            # 在当前目录建图（自动补排除规则）
#   pwsh -File I:\DSHHome-rc3\scripts\cg.ps1 init <路径>      # 给指定项目根建图/重建
#   pwsh -File I:\DSHHome-rc3\scripts\cg.ps1 status [路径]    # 看索引状态
#   pwsh -File I:\DSHHome-rc3\scripts\cg.ps1 audit [天数]     # 真实用量核查（默认30天）
#   pwsh -File I:\DSHHome-rc3\scripts\cg.ps1 here -ExcludeNovel  # 小说/视频类项目额外排除正文与素材
param(
  [Parameter(Position = 0)] [ValidateSet('here', 'init', 'status', 'audit')] [string] $Action = 'here',
  [Parameter(Position = 1)] [string] $Target,
  [switch] $ExcludeNovel
)

$ErrorActionPreference = 'Stop'
$CG = 'E:\NodePackages\codegraph.cmd'
$PY = 'F:\Users\Administrator\AppData\Local\Programs\Python\Python313\python.exe'
$AUDIT = 'I:\DSHHome-rc3\scripts\cg-audit.py'

if (-not (Test-Path $CG)) { throw "codegraph CLI 不在 $CG" }

function Resolve-Root([string] $p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return (Get-Location).Path }
  $full = [System.IO.Path]::GetFullPath($p)
  if (-not (Test-Path $full -PathType Container)) { throw "目录不存在: $full" }
  return $full
}

$DEFAULT_EXCLUDE = @(
  'node_modules/', 'dist/', 'build/', 'out/', 'coverage/', '.git/',
  '__pycache__/', '.pytest_cache/', '.mypy_cache/', '.ruff_cache/', 'venv/', '.venv/', 'vendor/',
  '_backup*/', '_archive*/', '产出/',
  '*.map', '*.pyc', '*.pyo', '*.min.js', '*.log', '*.tmp', '*.bak', '*.bak-*', '*.mine-*', '*.ts.bak*',
  '*.db', '*.sqlite', '*.sqlite3', '*.png', '*.jpg', '*.jpeg', '*.gif', '*.mp4',
  '*.safetensors', '*.ckpt', '*.pt', '*.onnx',
  '.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.crt', '*.cer',
  '.codegraph/', 'local.codegraph/'
)

$NOVEL_EXCLUDE = @(
  'books/*/chapters/', 'books/*/versions/', 'story/*.md', 'story/*.bak*',
  'chapters/', 'datasets/', 'facesets/', 'output/', 'logs/', '素材/', '产出/',
  '*.md.bak*', '*.broken-*', '*.txt', '*.jsonl'
)

function Ensure-Exclude([string] $root, [switch] $novel) {
  $cfg = Join-Path $root 'codegraph.json'
  if (Test-Path $cfg) { Write-Host "[cg] 已有排除规则: $cfg（不动）"; return }
  $list = [System.Collections.Generic.List[string]]::new()
  foreach ($x in $DEFAULT_EXCLUDE) { $list.Add($x) }
  if ($novel) { foreach ($x in $NOVEL_EXCLUDE) { $list.Add($x) } }
  $obj = [ordered]@{ exclude = $list.ToArray() }
  ($obj | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath $cfg -Encoding UTF8
  Write-Host "[cg] 已写排除规则: $cfg ($($list.Count) 条)"
}

switch ($Action) {
  'here' {
    $root = Resolve-Root $Target
    Ensure-Exclude $root -novel:$ExcludeNovel
    Write-Host "[cg] 项目根: $root"
    Push-Location $root
    try { & $CG init -y; Write-Host '--- status ---'; & $CG status } finally { Pop-Location }
  }
  'init' {
    $root = Resolve-Root $Target
    Ensure-Exclude $root -novel:$ExcludeNovel
    Write-Host "[cg] 项目根: $root"
    Push-Location $root
    try { & $CG init -y; Write-Host '--- status ---'; & $CG status } finally { Pop-Location }
  }
  'status' {
    $root = Resolve-Root $Target
    Push-Location $root
    try { & $CG status } finally { Pop-Location }
  }
  'audit' {
    $days = if ([string]::IsNullOrWhiteSpace($Target)) { 30 } else { [int]$Target }
    Write-Host "[cg] 核查最近 $days 天的真实 codegraph_explore 调用（zstd 多帧解压会话日志，不改任何文件；约需 1–3 分钟）"
    & $PY $AUDIT $days
  }
}
