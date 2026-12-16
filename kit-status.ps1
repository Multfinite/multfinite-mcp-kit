<#
.SYNOPSIS
  SW-E2.3 (interface I5 part 3): kit-status wrapper for PowerShell.

.DESCRIPTION
  All status logic lives in kit-status.mjs (single implementation, no drift
  between shells); this wrapper only forwards arguments to node and
  propagates its exit code. Status is computed from generated data only
  (gen-pages output + dist/doctor-report.json); see kit-status.mjs header.

.EXAMPLE
  pwsh -File ./kit-status.ps1
  pwsh -File ./kit-status.ps1 -Serve -Port 0
#>
[CmdletBinding()]
param(
    [string]$Config,
    [string]$OutDir,
    [string]$Generator,
    [string]$Output,
    [string]$GeneratedAt,
    [string]$HostName,
    [int]$Port = -1,
    [switch]$CheckOnly,
    [switch]$Serve
)

$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($scriptDir)) { $scriptDir = (Get-Location).Path }

$nodeArgs = @((Join-Path $scriptDir 'kit-status.mjs'))
if (-not [string]::IsNullOrWhiteSpace($Config)) { $nodeArgs += @('--config', $Config) }
if (-not [string]::IsNullOrWhiteSpace($OutDir)) { $nodeArgs += @('--out-dir', $OutDir) }
if (-not [string]::IsNullOrWhiteSpace($Generator)) { $nodeArgs += @('--generator', $Generator) }
if (-not [string]::IsNullOrWhiteSpace($Output)) { $nodeArgs += @('--output', $Output) }
if (-not [string]::IsNullOrWhiteSpace($GeneratedAt)) { $nodeArgs += @('--generated-at', $GeneratedAt) }
if (-not [string]::IsNullOrWhiteSpace($HostName)) { $nodeArgs += @('--host', $HostName) }
if ($Port -ge 0) { $nodeArgs += @('--port', [string]$Port) }
if ($CheckOnly) { $nodeArgs += '--check-only' }
if ($Serve) { $nodeArgs += '--serve' }

& node @nodeArgs
exit $LASTEXITCODE
