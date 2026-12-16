# Local CI entry point (SW-E7.1a, I8 part 1). See ci/README.md.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
& node ci/run-local.mjs @args
exit $LASTEXITCODE
