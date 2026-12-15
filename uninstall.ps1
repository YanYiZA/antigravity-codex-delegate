$ErrorActionPreference = "Stop"
$installer = Join-Path $PSScriptRoot "scripts\install.mjs"
if (-not (Test-Path $installer)) {
  throw "未找到 scripts\install.mjs，请在仓库根目录执行。"
}
node $installer --uninstall
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
