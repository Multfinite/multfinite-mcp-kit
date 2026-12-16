<#
.SYNOPSIS
  SW-E3.1 (interface I3): resolve upstream hosts into dist/upstreams.conf.

.DESCRIPTION
  Reads kit.config.yaml (default: the file next to this script; override with
  -Config or KIT_CONFIG) and writes generated dist/upstreams.conf in the
  frozen format of reference/upstreams-format.md (SW-E1.3): one
  `upstream <machine> <service> host=... port=... path=... enabled=... source=...`
  line per (machine, service) from the `machines:` section.

  Host resolution order per (machine, service) -- first hit wins, and the
  winning step is recorded as `source`:
    1. env      Environment override:
                  KIT_HOST_<MACHINE>_<SERVICE>, then KIT_HOST_<MACHINE>
                  (<MACHINE>/<SERVICE> uppercased, '-' -> '_').
    2. mdns     mDNS result: KIT_MDNS_HOST_<MACHINE>_<SERVICE>, then
                  KIT_MDNS_HOST_<MACHINE> (injected by the SW-E3.2 gateway
                  integration), or, with -MdnsLookup, a live probe of
                  "<machine>.local" via Resolve-DnsName.
    3. specific machines[].host from kit.config.yaml.
    4. fallback KIT_FALLBACK_HOST_<MACHINE>_<SERVICE>,
                  KIT_FALLBACK_HOST_<MACHINE>, then KIT_FALLBACK_HOST.

  A host candidate must be a hostname or an IPv4 token without whitespace;
  an invalid candidate is warned about and skipped (next step is tried).
  A numeric address from the runtime environment is written only into the
  generated dist/ file, never into tracked files (reference/upstreams-format.md S3).

  Missing entry = warning, not an error: if no step yields a host, or the
  service has no valid `port` in the config (the format requires a port on
  every entry, reference/upstreams-format.md S2/S3), the (machine, service) pair is
  omitted with a `resolve-hosts: warning: ...` line on stderr and the run
  still exits 0. A missing config, a malformed machines: section, or a
  duplicate (machine, service) pair exits != 0 and removes any stale
  upstreams.conf so it cannot be mistaken for valid output.

  Output directory: -DistDir if given, else DIST_DIR from dist/paths.env
  (SW-E1.2, I2) when that generated file exists, else paths.dist_dir from
  the config resolved against the kit root. The file is written atomically
  (temp file + rename) with LF line endings. dist/upstreams.conf is a
  generated artifact: never commit it (see upstreams.example.conf).

.EXAMPLE
  pwsh -File ./resolve-hosts.ps1
  pwsh -File ./resolve-hosts.ps1 -MdnsLookup
#>
[CmdletBinding()]
param(
    [string]$Config,
    [string]$DistDir,
    [switch]$MdnsLookup
)

$ErrorActionPreference = 'Stop'
$script:TargetPath = $null

function Fail {
    param([Parameter(Mandatory)][string]$Message)
    [Console]::Error.WriteLine("resolve-hosts: error: $Message")
    if ($script:TargetPath -and (Test-Path -LiteralPath $script:TargetPath)) {
        Remove-Item -LiteralPath $script:TargetPath -Force
    }
    exit 1
}

function Warn {
    param([Parameter(Mandatory)][string]$Message)
    [Console]::Error.WriteLine("resolve-hosts: warning: $Message")
}

function ConvertTo-EnvSegment {
    param([Parameter(Mandatory)][string]$Slug)
    return ($Slug.ToUpperInvariant() -replace '-', '_')
}

function Test-HostToken {
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Value)
    if ($Value -match '^\d{1,3}(\.\d{1,3}){3}$') { return $true }
    return $Value -match '^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*$'
}

function Get-EnvCandidate {
    param([Parameter(Mandatory)][string[]]$Names)
    foreach ($name in $Names) {
        $v = [Environment]::GetEnvironmentVariable($name)
        if (-not [string]::IsNullOrWhiteSpace($v)) { return @{ Name = $name; Value = $v.Trim() } }
    }
    return $null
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

# --- Parse paths.dist_dir + root, and the machines: section ------------------
function Clean-YamlValue {
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Raw)
    $v = $Raw.Trim() -replace '\s+#.*$', ''
    if ($v.Length -ge 2 -and (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'")))) {
        $v = $v.Substring(1, $v.Length - 2)
    }
    return $v.Trim()
}

$pathValues = @{}
$machines = [System.Collections.Generic.List[object]]::new()
$currentMachine = $null
$currentService = $null
$section = $null
$inServices = $false
foreach ($line in [IO.File]::ReadAllLines($script:ConfigPath)) {
    if ($line -match '^\s*(#.*)?$') { continue }
    if ($line -match '^(paths|machines):\s*(#.*)?$') {
        $section = $Matches[1]; $inServices = $false; continue
    }
    if ($line -notmatch '^\s') { $section = $null; $inServices = $false; continue }
    if ($section -eq 'paths' -and $line -match '^\s+(root|dist_dir):\s*(.+?)\s*$') {
        $pathValues[$Matches[1]] = Clean-YamlValue $Matches[2]
        continue
    }
    if ($section -ne 'machines') { continue }
    if ($line -match '^(\s*)-\s+name:\s*(.+?)\s*$') {
        # List-item indent distinguishes levels: machine items sit at the
        # `machines:` indent, service items deeper under `services:`.
        $indent = $Matches[1].Length
        $name = Clean-YamlValue $Matches[2]
        if ($inServices -and $indent -gt 2 -and $null -ne $currentMachine) {
            $currentService = @{ Name = $name }
            $currentMachine.Services.Add($currentService)
        } else {
            $currentMachine = @{ Name = $name; Host = $null; Services = [System.Collections.Generic.List[object]]::new() }
            $machines.Add($currentMachine)
            $currentService = $null
            $inServices = $false
        }
        continue
    }
    if ($line -match '^\s+services:\s*(#.*)?$') { $inServices = $true; continue }
    if ($line -match '^\s+host:\s*(.+?)\s*$' -and -not $inServices -and $null -ne $currentMachine) {
        $currentMachine.Host = Clean-YamlValue $Matches[1]; continue
    }
    if ($inServices -and $null -ne $currentService -and $line -match '^\s+(port|enabled):\s*(.+?)\s*$') {
        $k = $Matches[1]; $v = Clean-YamlValue $Matches[2]
        $currentService[$k] = $v
    }
}
if (-not $pathValues.ContainsKey('dist_dir')) {
    Fail "paths.dist_dir is missing in $script:ConfigPath; dist/upstreams.conf cannot be located"
}
if ($machines.Count -eq 0) {
    Fail "no machines: entries found in $script:ConfigPath; dist/upstreams.conf cannot be generated"
}
$kitRoot = $kitBase
if ($pathValues.ContainsKey('root') -and $pathValues['root'] -ne '.') {
    $kitRoot = [IO.Path]::GetFullPath((Join-Path $kitBase $pathValues['root']))
}

# --- Resolve the output directory --------------------------------------------
if (-not [string]::IsNullOrWhiteSpace($DistDir)) {
    $outDir = [IO.Path]::GetFullPath($DistDir)
} else {
    $outDir = [IO.Path]::GetFullPath((Join-Path $kitRoot $pathValues['dist_dir']))
    $pathsEnv = Join-Path $outDir 'paths.env'
    if (Test-Path -LiteralPath $pathsEnv -PathType Leaf) {
        foreach ($envLine in [IO.File]::ReadAllLines($pathsEnv)) {
            if ($envLine -match '^DIST_DIR=(.*)$') {
                $v = $Matches[1].Trim()
                if ($v.StartsWith('"') -and $v.EndsWith('"')) { $v = $v.Substring(1, $v.Length - 2) }
                if (-not [string]::IsNullOrWhiteSpace($v)) { $outDir = $v }
            }
        }
    }
}
$script:TargetPath = Join-Path $outDir 'upstreams.conf'

# --- Resolve hosts in order env -> mdns -> specific -> fallback --------------
$entries = [System.Collections.Generic.List[string]]::new()
$seen = @{}
foreach ($machine in $machines) {
    $mSlug = $machine.Name
    if ($mSlug -notmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$') {
        Fail "machine name '$mSlug' in $script:ConfigPath is not a slug"
    }
    if ($machine.Services.Count -eq 0) {
        Warn "machine '$mSlug' has no services in $script:ConfigPath; nothing to resolve"
        continue
    }
    $mEnv = ConvertTo-EnvSegment $mSlug
    foreach ($service in $machine.Services) {
        $sSlug = $service.Name
        $pair = "$mSlug/$sSlug"
        if ($seen.ContainsKey($pair)) {
            Fail "duplicate (machine, service) pair '$pair' in $script:ConfigPath"
        }
        $seen[$pair] = $true
        if ($sSlug -notmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$') {
            Fail "service name '$sSlug' (machine '$mSlug') in $script:ConfigPath is not a slug"
        }
        $sEnv = ConvertTo-EnvSegment $sSlug

        $port = $null
        if ($service.ContainsKey('port')) {
            $portRaw = [string]$service['port']
            $parsedPort = 0
            if ([int]::TryParse($portRaw, [ref]$parsedPort) -and $parsedPort -ge 1 -and $parsedPort -le 65535) {
                $port = $parsedPort
            }
        }
        if ($null -eq $port) {
            Warn "no valid port for $pair in $script:ConfigPath (services[].port, 1-65535, is required on every upstreams.conf entry); entry omitted"
            continue
        }
        $enabled = 'true'
        if ($service.ContainsKey('enabled')) {
            $ev = ([string]$service['enabled']).ToLowerInvariant()
            if ($ev -eq 'true' -or $ev -eq 'false') { $enabled = $ev }
            else { Warn "service $pair has invalid enabled value '$ev'; using true" }
        }

        $hostValue = $null
        $source = $null
        $candidates = @(
            @{ Source = 'env';      Lookup = Get-EnvCandidate @("KIT_HOST_${mEnv}_${sEnv}", "KIT_HOST_${mEnv}") },
            @{ Source = 'mdns';     Lookup = Get-EnvCandidate @("KIT_MDNS_HOST_${mEnv}_${sEnv}", "KIT_MDNS_HOST_${mEnv}") }
        )
        foreach ($cand in $candidates) {
            if ($null -eq $cand.Lookup) { continue }
            $v = ([string]$cand.Lookup.Value).Trim()
            if (Test-HostToken $v) { $hostValue = $v; $source = $cand.Source; break }
            Warn "invalid host candidate '$v' from $($cand.Source) ($($cand.Lookup.Name)) for $pair; ignored"
        }
        if ($null -eq $hostValue -and $MdnsLookup) {
            try {
                $dns = Resolve-DnsName "$mSlug.local" -Type A -ErrorAction Stop |
                    Where-Object { $_.IPAddress } | Select-Object -First 1
                if ($dns -and (Test-HostToken ([string]$dns.IPAddress))) {
                    $hostValue = [string]$dns.IPAddress; $source = 'mdns'
                }
            } catch {
                Warn "mDNS lookup for $pair ('$mSlug.local') failed: $($_.Exception.Message)"
            }
        }
        if ($null -eq $hostValue) {
            $rest = @(
                @{ Source = 'specific'; Lookup = if ($machine.Host) { @{ Name = "machines[$mSlug].host"; Value = [string]$machine.Host } } else { $null } },
                @{ Source = 'fallback'; Lookup = Get-EnvCandidate @("KIT_FALLBACK_HOST_${mEnv}_${sEnv}", "KIT_FALLBACK_HOST_${mEnv}", 'KIT_FALLBACK_HOST') }
            )
            foreach ($cand in $rest) {
                if ($null -eq $cand.Lookup) { continue }
                $v = ([string]$cand.Lookup.Value).Trim()
                if (Test-HostToken $v) { $hostValue = $v; $source = $cand.Source; break }
                Warn "invalid host candidate '$v' from $($cand.Source) ($($cand.Lookup.Name)) for $pair; ignored"
            }
        }
        if ($null -eq $hostValue) {
            Warn "no host resolved for $pair (env -> mdns -> specific -> fallback all empty); entry omitted"
            continue
        }
        $entries.Add("upstream $mSlug $sSlug host=$hostValue port=$port path=/$mSlug/$sSlug/mcp enabled=$enabled source=$source")
    }
}

# --- Write dist/upstreams.conf atomically (LF, format version 1) -------------
try {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
} catch {
    Fail "cannot create output directory '$outDir': $($_.Exception.Message)"
}
$lines = @(
    '# upstreams-format: 1',
    '# Generated by resolve-hosts (SW-E3.1, interface I3) from kit.config.yaml; do not edit by hand.',
    '# Generated artifact: never commit real values; format in reference/upstreams-format.md (SW-E1.3).',
    '# Resolution order: env -> mdns -> specific -> fallback.'
) + $entries
$tmpPath = Join-Path $outDir (".upstreams.conf.tmp." + $PID)
try {
    $utf8NoBom = New-Object Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($tmpPath, (($lines -join "`n") + "`n"), $utf8NoBom)
    Move-Item -LiteralPath $tmpPath -Destination $script:TargetPath -Force
} catch {
    if (Test-Path -LiteralPath $tmpPath) { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue }
    Fail "cannot write $($script:TargetPath): $($_.Exception.Message)"
}
Write-Output "resolve-hosts: wrote $($script:TargetPath) ($($entries.Count) entries)"
exit 0
