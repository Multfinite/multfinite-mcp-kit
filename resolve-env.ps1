<#
.SYNOPSIS
  SW-E1.2 (interface I2): resolve paths from kit.config.yaml into dist/paths.env.

.DESCRIPTION
  Reads the frozen-schema `paths` section of kit.config.yaml (default: the file
  next to this script) and writes generated dist/paths.env with the full key set:

    paths.root          -> KIT_ROOT
    paths.nginx_prefix  -> NGINX_PREFIX
    paths.logs_dir      -> LOGS_DIR
    paths.dist_dir      -> DIST_DIR

  Config values are relative paths (enforced here, mirroring kit.schema.json:
  no leading slash/backslash, no drive letter, no '..' segment, no whitespace,
  no IPv4 address). They are resolved against the kit root (the directory
  containing the config file) to absolute paths at runtime. No absolute paths
  or IP addresses are hardcoded in this script; every value comes from the
  config. dist/paths.env is a generated artifact: never commit real values
  (see dist/paths.env.example for the committed name-only example).

  Prerequisites: an nginx executable must be available -- `nginx` on PATH or
  the KIT_NGINX_BIN environment variable (-NginxBin parameter). If nginx (or
  the config, or a required paths.* key) is missing, the script prints a clear
  error naming the missing input, removes any stale paths.env so it cannot be
  mistaken for valid output, and exits != 0. On success it exits 0 and also
  sets KIT_ROOT/NGINX_PREFIX/LOGS_DIR/DIST_DIR in the current process
  environment (visible when dot-sourced).

.EXAMPLE
  pwsh -File ./resolve-env.ps1
  pwsh -File ./resolve-env.ps1 -Config ./kit.config.yaml -NginxBin nginx
#>
[CmdletBinding()]
param(
    [string]$Config,
    [string]$NginxBin
)

$ErrorActionPreference = 'Stop'

$script:TargetPath = $null

function Fail {
    param([Parameter(Mandatory)][string]$Message)
    [Console]::Error.WriteLine("resolve-env: error: $Message")
    # A stale paths.env must never look valid after a failed run.
    if ($script:TargetPath -and (Test-Path -LiteralPath $script:TargetPath)) {
        Remove-Item -LiteralPath $script:TargetPath -Force
    }
    exit 1
}

function Test-RelativeConfigPath {
    param(
        [Parameter(Mandatory)][string]$Key,
        [Parameter(Mandatory)][AllowEmptyString()][string]$Value
    )
    if ([string]::IsNullOrWhiteSpace($Value)) {
        Fail "paths.$Key is empty in $script:ConfigPath; set a non-empty relative path (see kit.schema.json)"
    }
    if ($Value -match '^\s|\s$' -or $Value -match '\s') {
        Fail "paths.$Key '$Value' contains whitespace; config paths must be relative paths without whitespace"
    }
    if ($Value -match '^([A-Za-z]:|/|\\|//)' -or $Value -match '://') {
        Fail "paths.$Key '$Value' is absolute; config paths must be relative (absolute paths are resolved only into generated dist/paths.env)"
    }
    if (($Value -split '[/\\]') -contains '..') {
        Fail "paths.$Key '$Value' contains a '..' segment; config paths must stay inside the kit root"
    }
    if ($Value -match '^\d{1,3}(\.\d{1,3}){3}(:\d+)?$') {
        Fail "paths.$Key '$Value' looks like an IPv4 address; config paths must be relative paths, not IP addresses"
    }
}

function Format-EnvValue {
    param([Parameter(Mandatory)][string]$Value)
    if ($Value -match '[\s#"]') {
        $escaped = $Value -replace '\\', '\\' -replace '"', '\"' -replace '\$', '\$' -replace '`', '\`'
        return "`"$escaped`""
    }
    return $Value
}

# --- Locate the config -------------------------------------------------------
$scriptDir = $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($scriptDir)) { $scriptDir = (Get-Location).Path }
if ([string]::IsNullOrWhiteSpace($Config)) {
    if (-not [string]::IsNullOrWhiteSpace($env:KIT_CONFIG)) { $Config = $env:KIT_CONFIG }
    else { $Config = Join-Path $scriptDir 'kit.config.yaml' }
}
$script:ConfigPath = [IO.Path]::GetFullPath($Config)
if (-not (Test-Path -LiteralPath $script:ConfigPath -PathType Leaf)) {
    Fail "config file not found: $script:ConfigPath (pass -Config <path> or set KIT_CONFIG)"
}
$kitBase = Split-Path -Parent $script:ConfigPath

# --- Parse the `paths:` section (simple key: value lines only) ---------------
$values = @{}
$inPaths = $false
foreach ($line in [IO.File]::ReadAllLines($script:ConfigPath)) {
    if ($line -match '^\s*(#.*)?$') { continue }
    if ($line -match '^paths:\s*(#.*)?$') { $inPaths = $true; continue }
    if ($line -notmatch '^\s') { $inPaths = $false; continue }
    if (-not $inPaths) { continue }
    if ($line -match '^\s+(root|nginx_prefix|logs_dir|dist_dir):\s*(.+?)\s*$') {
        $key = $Matches[1]
        $val = $Matches[2].Trim()
        $val = $val -replace '\s+#.*$', ''
        if ($val.Length -ge 2 -and (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'")))) {
            $val = $val.Substring(1, $val.Length - 2)
        }
        if ($values.ContainsKey($key)) {
            Fail "duplicate paths.$key entry in $script:ConfigPath"
        }
        $values[$key] = $val
    }
}
foreach ($required in @('root', 'nginx_prefix', 'logs_dir', 'dist_dir')) {
    if (-not $values.ContainsKey($required)) {
        Fail "paths.$required is missing in $script:ConfigPath (required by kit.schema.json); dist/paths.env cannot be generated"
    }
    Test-RelativeConfigPath -Key $required -Value $values[$required]
}

# --- Resolve values against the kit root -------------------------------------
$kitRoot = [IO.Path]::GetFullPath((Join-Path $kitBase $values['root']))
$resolved = [ordered]@{
    KIT_ROOT      = $kitRoot
    NGINX_PREFIX  = [IO.Path]::GetFullPath((Join-Path $kitRoot $values['nginx_prefix']))
    LOGS_DIR      = [IO.Path]::GetFullPath((Join-Path $kitRoot $values['logs_dir']))
    DIST_DIR      = [IO.Path]::GetFullPath((Join-Path $kitRoot $values['dist_dir']))
}
$script:TargetPath = Join-Path $resolved['DIST_DIR'] 'paths.env'

# --- Prerequisite: nginx executable ------------------------------------------
if ([string]::IsNullOrWhiteSpace($NginxBin)) {
    if (-not [string]::IsNullOrWhiteSpace($env:KIT_NGINX_BIN)) { $NginxBin = $env:KIT_NGINX_BIN }
    else { $NginxBin = 'nginx' }
}
$nginxFound = $false
if ($NginxBin -match '[/\\]') {
    $nginxFound = Test-Path -LiteralPath $NginxBin -PathType Leaf
} else {
    $nginxFound = $null -ne (Get-Command $NginxBin -ErrorAction SilentlyContinue)
}
if (-not $nginxFound) {
    Fail "nginx executable '$NginxBin' not found (required for NGINX_PREFIX): install nginx so it is on PATH, or set KIT_NGINX_BIN / -NginxBin to its location; dist/paths.env is NOT valid"
}

# --- Write dist/paths.env atomically -----------------------------------------
try {
    New-Item -ItemType Directory -Force -Path $resolved['DIST_DIR'] | Out-Null
}
catch {
    Fail "cannot create DIST_DIR '$($resolved['DIST_DIR'])': $($_.Exception.Message)"
}
$lines = @(
    '# Generated by resolve-env (SW-E1.2, interface I2) from kit.config.yaml; do not edit by hand.',
    '# Generated artifact: contains runtime absolute paths, never commit real values.',
    '# Regenerate with resolve-env.ps1 / resolve-env.sh. Keys: KIT_ROOT, NGINX_PREFIX, LOGS_DIR, DIST_DIR.'
)
foreach ($entry in $resolved.GetEnumerator()) {
    $lines += "$($entry.Key)=$(Format-EnvValue $entry.Value)"
}
$tmpPath = Join-Path $resolved['DIST_DIR'] (".paths.env.tmp." + $PID)
try {
    $utf8NoBom = New-Object Text.UTF8Encoding($false)
    [IO.File]::WriteAllLines($tmpPath, $lines, $utf8NoBom)
    Move-Item -LiteralPath $tmpPath -Destination $script:TargetPath -Force
}
catch {
    if (Test-Path -LiteralPath $tmpPath) { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue }
    Fail "cannot write $($script:TargetPath): $($_.Exception.Message)"
}

foreach ($entry in $resolved.GetEnumerator()) {
    [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, 'Process')
}
Write-Output "resolve-env: wrote $($script:TargetPath)"
exit 0
