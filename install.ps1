param(
  [string]$DefaultModel = ""
)

$ErrorActionPreference = "Stop"

$repoOwner = "YanYiZA"
$repoName = "antigravity-codex-delegate"
$branch = "main"

function Resolve-NodeExe {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $candidates = @(
    "$env:ProgramFiles\nodejs\node.exe",
    "$env:LOCALAPPDATA\Programs\nodejs\node.exe",
    "$env:USERPROFILE\scoop\apps\nodejs\current\node.exe"
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { return $c }
  }
  throw "未找到 Node.js (>= 18.17)，请先安装 Node.js 后重试。"
}

$nodeExe = Resolve-NodeExe
$localInstaller = if ($PSScriptRoot) { Join-Path $PSScriptRoot "scripts\install.mjs" } else { "" }

if ($localInstaller -and (Test-Path $localInstaller)) {
  if ($DefaultModel) {
    & $nodeExe $localInstaller "--default-model=$DefaultModel"
  } else {
    & $nodeExe $localInstaller
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  exit 0
}

$tmpRoot = Join-Path $env:TEMP ("codex-delegate-install-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
$zipPath = Join-Path $tmpRoot "repo.zip"
New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null

try {
  $zipUrl = "https://github.com/$repoOwner/$repoName/archive/refs/heads/$branch.zip"
  Write-Host "正在下载 $zipUrl ..."
  Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing
  Expand-Archive -Path $zipPath -DestinationPath $tmpRoot -Force
  $extracted = Get-ChildItem -Path $tmpRoot -Directory | Select-Object -First 1
  if (-not $extracted) { throw "解压仓库归档失败。" }
  $installer = Join-Path $extracted.FullName "scripts\install.mjs"
  if ($DefaultModel) {
    & $nodeExe $installer "--default-model=$DefaultModel"
  } else {
    & $nodeExe $installer
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item -Recurse -Force $tmpRoot -ErrorAction SilentlyContinue
}
