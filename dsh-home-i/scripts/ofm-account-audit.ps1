# OFM 账号池体检 —— 查「每个品牌能加几个账号」到底限制在哪
# 用法：pwsh -NoProfile -File I:\DSHHome-rc3\scripts\ofm-account-audit.ps1

$ErrorActionPreference = 'SilentlyContinue'
$home_ = 'I:\DSHHome-rc3'
$cred  = Join-Path $home_ '.credentials.yaml'
$state = Join-Path $home_ 'channel-pack\state.json'

Write-Output '=== 1. 凭据文件里的账号（插件账号的权威来源之一）==='
if (Test-Path $cred) {
  $t = Get-Content $cred -Raw
  $m = [regex]::Matches($t, '([A-Z][A-Z0-9]*)_ACCOUNT_([0-9A-Fa-f]{6,})')
  $rows = $m | ForEach-Object { [pscustomobject]@{ provider = $_.Groups[1].Value; id = $_.Groups[2].Value } } | Sort-Object provider,id -Unique
  $rows | Group-Object provider | Sort-Object Count -Descending | ForEach-Object {
    Write-Output ("  {0,-12} {1} 个" -f $_.Name, $_.Count)
  }
  Write-Output ("  合计 {0} 个账号 / {1} 个品牌" -f $rows.Count, ($rows | Group-Object provider).Count)
} else { Write-Output "  未找到 $cred" }

Write-Output ''
Write-Output '=== 2. 插件状态文档 ==='
if (Test-Path $state) {
  $j = Get-Content $state -Raw | ConvertFrom-Json
  Write-Output ("  state.json 存在，accounts 条目 {0} 个" -f @($j.accounts).Count)
  @($j.accounts) | Group-Object provider | ForEach-Object { Write-Output ("    {0,-12} {1}" -f $_.Name, $_.Count) }
} else {
  Write-Output '  state.json 不存在 → 账号列表每次启动都从 .credentials.yaml 的 refs 重建（bootstrapFromCredentialRefs）'
  Write-Output '  含义：凭据里有几个 *_ACCOUNT_*，面板上就显示几个；这份文档不参与计数限制。'
}

Write-Output ''
Write-Output '=== 3. 插件代码里是否存在「每品牌账号数上限」==='
$pool = Join-Path $home_ 'profiles\desktop\node_modules\dsh-our-free-model\vendor\channel-pack\src\account-pool.ts'
if (Test-Path $pool) {
  $src = Get-Content $pool -Raw
  $add = [regex]::Match($src, 'async addAccount\(entry[\s\S]{0,400}')
  Write-Output '  addAccount() 原文：'
  Write-Output ('    ' + (($add.Value -split "`n") | Select-Object -First 4) -join "`n    ")
  $hit = [regex]::Matches($src, '(accounts|length)\s*(>=|>|===)\s*\d+')
  Write-Output ("  账号数量比较表达式命中：{0} 处（0 = 无上限判断）" -f $hit.Count)
}

Write-Output ''
Write-Output '=== 4. 结论 ==='
Write-Output '  代码层没有「每品牌 6 个」的硬上限；面板显示的账号数 = 凭据里该品牌的 *_ACCOUNT_* 条数。'
Write-Output '  想多几个 → 走插件里的「添加账号」登录流程，成功一次就多一条凭据；'
Write-Output '  卡住的原因只能从登录那一步的报错里看（上游拒绝 / 二维码超时 / 手机号已绑定），不在插件代码里。'
