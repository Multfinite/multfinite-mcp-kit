<#
.SYNOPSIS
  SW-E2.2 (interface I4): gen-pages wrapper for PowerShell.

.DESCRIPTION
  All generation logic lives in gen-pages.mjs (single implementation, no drift
  between shells); this wrapper only forwards arguments to node and propagates
  its exit code. Generated pages are build output under dist/ (see
  templates/README.md); regenerate at any time, never edit them by hand.

.EXAMPLE
  pwsh -File ./gen-pages.ps1
  pwsh -File ./gen-pages.ps1 -Config ./kit.config.yaml -OutDir ./dist
#>
[CmdletBinding()]
param(
    [string]$Config,
    [string]$OutDir,
    [string]$TemplatesDir,
    [string]$GeneratedAt
)

$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($scriptDir)) { $scriptDir = (Get-Location).Path }

$nodeArgs = @((Join-Path $scriptDir 'gen-pages.mjs'))
if (-not [string]::IsNullOrWhiteSpace($Config)) { $nodeArgs += @('--config', $Config) }
if (-not [string]::IsNullOrWhiteSpace($OutDir)) { $nodeArgs += @('--out-dir', $OutDir) }
if (-not [string]::IsNullOrWhiteSpace($TemplatesDir)) { $nodeArgs += @('--templates-dir', $TemplatesDir) }
if (-not [string]::IsNullOrWhiteSpace($GeneratedAt)) { $nodeArgs += @('--generated-at', $GeneratedAt) }

& node @nodeArgs
exit $LASTEXITCODE
