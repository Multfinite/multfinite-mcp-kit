<#
.SYNOPSIS
  SW-E5.1 (interface I7 part 1): doctor report generator -> dist/doctor-report.json.

.DESCRIPTION
  Thin PowerShell wrapper over doctor.mjs (same Node core as doctor.sh).
  Reads kit.config.yaml, validates it against kit.schema.json, probes every
  configured machine/service, and writes dist/doctor-report.json. An invalid
  config fails with an error naming the section/field and exit != 0; an
  unreachable machine is a report entry with status "error", never skipped.
  With -CheckOnly the exit code is 0 only when all checks passed (CI gate
  SW-E7.1c). Node is found via -NodeBin, KIT_NODE_BIN, or PATH; if missing,
  the wrapper fails naming node. secrets/ is never read; no absolute paths
  or IP addresses are hardcoded (see doctor.mjs header).

.EXAMPLE
  pwsh -File ./doctor.ps1
  pwsh -File ./doctor.ps1 -CheckOnly
#>
[CmdletBinding()]
param(
    [string]$Config,
    [string]$Schema,
    [string]$PathsEnv,
    [string]$Upstreams,
    [string]$Output,
    [int]$TimeoutMs,
    [string]$NodeBin,
    [int]$RestartTimeoutMs,
    [switch]$RestartGateway,
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'

function Fail {
    param([Parameter(Mandatory)][string]$Message)
    [Console]::Error.WriteLine("doctor: error: $Message")
    exit 1
}

$scriptDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($scriptDir)) { $scriptDir = (Get-Location).Path }

if ([string]::IsNullOrWhiteSpace($NodeBin)) {
    if (-not [string]::IsNullOrWhiteSpace($env:KIT_NODE_BIN)) { $NodeBin = $env:KIT_NODE_BIN }
    else { $NodeBin = 'node' }
}
$nodeFound = if ($NodeBin -match '[/\\]') {
    Test-Path -LiteralPath $NodeBin -PathType Leaf
} else {
    $null -ne (Get-Command $NodeBin -ErrorAction SilentlyContinue)
}
if (-not $nodeFound) {
    Fail "node executable '$NodeBin' not found (required to run doctor.mjs): install Node.js so node is on PATH, or set KIT_NODE_BIN / -NodeBin to its location"
}

$nodeArgs = @((Join-Path $scriptDir 'doctor.mjs'))
if (-not [string]::IsNullOrWhiteSpace($Config)) { $nodeArgs += @('--config', $Config) }
if (-not [string]::IsNullOrWhiteSpace($Schema)) { $nodeArgs += @('--schema', $Schema) }
if (-not [string]::IsNullOrWhiteSpace($PathsEnv)) { $nodeArgs += @('--paths-env', $PathsEnv) }
if (-not [string]::IsNullOrWhiteSpace($Upstreams)) { $nodeArgs += @('--upstreams', $Upstreams) }
if (-not [string]::IsNullOrWhiteSpace($Output)) { $nodeArgs += @('--output', $Output) }
if ($PSBoundParameters.ContainsKey('TimeoutMs')) { $nodeArgs += @('--timeout-ms', [string]$TimeoutMs) }
if ($PSBoundParameters.ContainsKey('RestartTimeoutMs')) { $nodeArgs += @('--restart-timeout-ms', [string]$RestartTimeoutMs) }
if ($RestartGateway) { $nodeArgs += '--restart-gateway' }
if ($CheckOnly) { $nodeArgs += '--check-only' }

& $NodeBin @nodeArgs
exit $LASTEXITCODE
