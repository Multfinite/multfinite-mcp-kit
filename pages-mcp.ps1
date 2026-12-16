<#
.SYNOPSIS
  SW-E2.4 (interface I5): pages-mcp wrapper for PowerShell.

.DESCRIPTION
  All MCP logic lives in pages-mcp.mjs and all kit.config.yaml changes go
  through config-api.mjs (SW-E1.4 contract); this wrapper only forwards
  arguments to node and propagates its exit code. Default transport is stdio;
  -Serve switches to Streamable HTTP on -Host/-Port/-Path.

.EXAMPLE
  pwsh -File ./pages-mcp.ps1
  pwsh -File ./pages-mcp.ps1 -Serve -Port 0
#>
[CmdletBinding()]
param(
    [string]$Config,
    [string]$Schema,
    [switch]$Serve,
    [string]$HostName,
    [int]$Port = -1,
    [string]$Path
)

$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($scriptDir)) { $scriptDir = (Get-Location).Path }

$nodeArgs = @((Join-Path $scriptDir 'pages-mcp.mjs'))
if (-not [string]::IsNullOrWhiteSpace($Config)) { $nodeArgs += @('--config', $Config) }
if (-not [string]::IsNullOrWhiteSpace($Schema)) { $nodeArgs += @('--schema', $Schema) }
if ($Serve) {
    $nodeArgs += @('--serve')
    if (-not [string]::IsNullOrWhiteSpace($HostName)) { $nodeArgs += @('--host', $HostName) }
    if ($Port -ge 0) { $nodeArgs += @('--port', $Port.ToString()) }
    if (-not [string]::IsNullOrWhiteSpace($Path)) { $nodeArgs += @('--path', $Path) }
}

& node @nodeArgs
exit $LASTEXITCODE
