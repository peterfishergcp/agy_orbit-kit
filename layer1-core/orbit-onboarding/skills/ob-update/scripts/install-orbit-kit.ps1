<#
.SYNOPSIS
  Zero-%TEMP% SHA-256-verified 1-command Windows installer for Orbit Kit for Antigravity (orbit-*).
.DESCRIPTION
  Zero-flag default auto-detects local dist/ bundles when run from a checkout/unzip, or downloads
  pinned release tag orbit-v1.6.2 from GitHub (or -BaseUrl for an internal agency HTTPS mirror).
  Installs Layer 1 Core + Gov Pack by default; pass -WithAdmin or -Profile full for IT Admin workstations.
  Validates SHA-256 checksums, blocks Zip-Slip and Zip-Bomb entries, and preserves personal skills and toggles.
#>
[CmdletBinding()]
param(
  [string]$LocalDir = "",
  [string]$Repo = "",
  [string]$BaseUrl = "",
  [string]$Ref = "orbit-v1.6.2",
  [ValidateSet("", "core", "gov", "higher-ed", "science", "deepmind-science", "all-packs", "full")]
  [string]$Profile = "",
  [string[]]$Packs = $null,
  [switch]$WithAdmin,
  [switch]$Reinstall,
  [string]$ConfigPath = "",
  [string]$ConfigDir = (Join-Path $HOME ".gemini\config")
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$DefaultRepo = "peterfishergcp/agy_orbit-kit"

if ($Ref -notmatch '^orbit-v\d+\.\d+\.\d+(-[a-z0-9.]+)?$') {
  throw "Ref '$Ref' rejected: must match pinned release tag orbit-vX.Y.Z."
}

# Zero-flag smart source detection: prefer local checkout dist/ when present, else default pinned GitHub repo.
if ([string]::IsNullOrWhiteSpace($LocalDir) -and [string]::IsNullOrWhiteSpace($Repo) -and [string]::IsNullOrWhiteSpace($BaseUrl)) {
  $parentDir = Split-Path -Parent $PSScriptRoot
  if ($parentDir -and (Test-Path -LiteralPath (Join-Path (Join-Path $parentDir "dist") "orbit-layer1-core.zip"))) {
    $LocalDir = $parentDir
  } else {
    $Repo = $DefaultRepo
  }
}

if (-not [string]::IsNullOrWhiteSpace($Repo) -and $Repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
  throw "Invalid -Repo format (expected owner/repo)."
}
if (-not [string]::IsNullOrWhiteSpace($BaseUrl) -and $BaseUrl -notmatch '^https://[A-Za-z0-9._:/-]+$') {
  throw "Invalid -BaseUrl format (must start with https://)."
}

# Resolve profile / default pack selection (default: Core + Gov Pack; Admin stays opt-in).
if (-not [string]::IsNullOrWhiteSpace($Profile)) {
  switch ($Profile) {
    "core"      { $Packs = @(); $WithAdmin = $false }
    "gov"       { $Packs = @("gov") }
    "higher-ed"        { $Packs = @("higher-ed") }
    "science"          { $Packs = @("science") }
    "deepmind-science" { $Packs = @("science") }
    "all-packs"        { $Packs = @("gov", "higher-ed", "science") }
    "full"             { $Packs = @("gov", "higher-ed", "science"); $WithAdmin = $true }
  }
} elseif ($null -eq $Packs) {
  $Packs = @("gov")
}

$AllowedTop = @("orbit-hub","orbit-onboarding","orbit-design","orbit-cloud","orbit-security","orbit-automations","orbit-pack-gov","orbit-pack-higher-ed","orbit-pack-deepmind-science","orbit-admin")
$PluginsDir = Join-Path $ConfigDir "plugins"
$StageDir = Join-Path $ConfigDir (".orbit-kit-stage-" + $PID)
New-Item -ItemType Directory -Path $PluginsDir -Force | Out-Null
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null

$Bundles = [System.Collections.Generic.List[string]]::new()
$Bundles.Add("orbit-layer1-core.zip")
foreach ($p in $Packs) {
  switch ($p.ToLowerInvariant()) {
    "gov" { $Bundles.Add("orbit-pack-gov.zip") }
    "higher-ed" { $Bundles.Add("orbit-pack-higher-ed.zip") }
    "science" { $Bundles.Add("orbit-pack-deepmind-science.zip") }
    "deepmind-science" { $Bundles.Add("orbit-pack-deepmind-science.zip") }
    "" { }
    default { throw "Unknown vertical pack '$p' (supported: gov, higher-ed, science)." }
  }
}
if ($WithAdmin) { $Bundles.Add("orbit-admin.zip") }

$GhToken = $env:GITHUB_TOKEN
if ([string]::IsNullOrWhiteSpace($GhToken) -and -not [string]::IsNullOrWhiteSpace($Repo) -and (Get-Command gh -ErrorAction SilentlyContinue)) {
  try { $GhToken = (& gh auth token 2>$null).Trim() } catch { $GhToken = "" }
}

function Fetch-OrbitArtifact([string]$Name, [string]$Dest) {
  if (-not [string]::IsNullOrWhiteSpace($LocalDir)) {
    Copy-Item -LiteralPath (Join-Path (Join-Path $LocalDir "dist") $Name) -Destination $Dest -Force
    return
  }
  if (-not [string]::IsNullOrWhiteSpace($BaseUrl)) {
    $uri = ($BaseUrl.TrimEnd('/')) + "/" + $Name
    Invoke-WebRequest -UseBasicParsing -MaximumRedirection 3 -Uri $uri -OutFile $Dest
    return
  }
  $relUri = "https://github.com/$Repo/releases/download/$Ref/$Name"
  $rawUri = "https://raw.githubusercontent.com/$Repo/$Ref/dist/$Name"
  try {
    Invoke-WebRequest -UseBasicParsing -MaximumRedirection 3 -Uri $relUri -OutFile $Dest
    return
  } catch { }
  try {
    Invoke-WebRequest -UseBasicParsing -MaximumRedirection 3 -Uri $rawUri -OutFile $Dest
    return
  } catch { }
  if (-not [string]::IsNullOrWhiteSpace($GhToken)) {
    if (Get-Command gh -ErrorAction SilentlyContinue) {
      & gh release download $Ref --repo $Repo --pattern $Name --dir (Split-Path -Parent $Dest) --clobber 2>$null
      if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Dest)) { return }
    }
    $headers = @{ Authorization = "Bearer $GhToken" }
    Invoke-WebRequest -UseBasicParsing -MaximumRedirection 3 -Headers $headers -Uri $rawUri -OutFile $Dest
    return
  }
  throw "Could not download $Name from $Repo@$Ref (if private, sign in with 'gh auth login' or set GITHUB_TOKEN)."
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$ResolvedPlugins = [System.IO.Path]::GetFullPath($PluginsDir)

function Stop-OrbitSidecars {
  try {
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue
    foreach ($proc in $procs) {
      if ($proc.CommandLine -and $proc.CommandLine -match 'orbit-(hub|onboarding|design|admin)[\\/]+sidecars[\\/]+orbit-(hub|skills|preview|admin)[\\/]+main\.mjs') {
        Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
      }
    }
  } catch { }
}

$PreservedDisabled = [System.Collections.Generic.List[string]]::new()

try {
  if ($Reinstall) {
    Stop-OrbitSidecars
    foreach ($name in $AllowedTop) {
      $pdir = Join-Path $ResolvedPlugins $name
      if (-not (Test-Path -LiteralPath $pdir)) { continue }
      $item = Get-Item -LiteralPath $pdir -Force
      if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { continue }
      if (-not (Test-Path -LiteralPath (Join-Path $pdir "plugin.json"))) { continue }
      Get-ChildItem -LiteralPath $pdir -Filter "SKILL.md.disabled" -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
        $rel = $_.FullName.Substring($ResolvedPlugins.Length + 1) -replace '\.disabled$', ''
        $PreservedDisabled.Add($rel)
      }
      Remove-Item -LiteralPath $pdir -Recurse -Force
    }
    Write-Host "Clean reinstall prepared (preserved $($PreservedDisabled.Count) disabled skill toggle(s))."
  }

  foreach ($b in $Bundles) {
    $zipDest = Join-Path $StageDir $b
    $shaDest = Join-Path $StageDir ($b + ".sha256")
    Fetch-OrbitArtifact $b $zipDest
    Fetch-OrbitArtifact ($b + ".sha256") $shaDest

    $expected = ((Get-Content -LiteralPath $shaDest -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
    if ($expected -notmatch '^[a-f0-9]{64}$') { throw "Invalid SHA-256 sidecar for $b." }
    $actual = (Get-FileHash -LiteralPath $zipDest -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $expected) { throw "SHA-256 mismatch for $b (expected $expected, got $actual)." }

    $archive = [System.IO.Compression.ZipFile]::OpenRead($zipDest)
    try {
      if ($archive.Entries.Count -gt 4000) { throw "Archive entry count cap (4000) exceeded in $b." }
      [long]$totalUncompressed = 0
      foreach ($entry in $archive.Entries) {
        if ($entry.FullName.EndsWith("/")) { continue }
        $totalUncompressed += $entry.Length
        if ($totalUncompressed -gt 83886080) { throw "Archive uncompressed size cap (80 MB) exceeded in $b." }
        $parts = $entry.FullName -split '[/\\]'
        if ($parts -contains ".." -or $entry.FullName.StartsWith("/")) { throw "Zip-Slip entry blocked: $($entry.FullName)" }
        if ($AllowedTop -notcontains $parts[0]) { throw "Disallowed top-level plugin directory: $($parts[0])" }
        $target = [System.IO.Path]::GetFullPath((Join-Path $ResolvedPlugins $entry.FullName))
        if (-not $target.StartsWith($ResolvedPlugins + [System.IO.Path]::DirectorySeparatorChar)) {
          throw "Resolved target escapes plugins directory: $($entry.FullName)"
        }
        $parent = Split-Path -Parent $target
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        if ([System.IO.Path]::GetFileName($target) -eq "SKILL.md" -and (Test-Path -LiteralPath ($target + ".disabled"))) {
          $target = $target + ".disabled"
        }
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
      }
    } finally {
      $archive.Dispose()
    }
    Write-Host "Verified & extracted $b (sha256=$($actual.Substring(0,16))...)"
  }

  if ($Reinstall -and $PreservedDisabled.Count -gt 0) {
    foreach ($rel in $PreservedDisabled) {
      $full = [System.IO.Path]::GetFullPath((Join-Path $ResolvedPlugins $rel))
      if ($full.StartsWith($ResolvedPlugins + [System.IO.Path]::DirectorySeparatorChar) -and (Test-Path -LiteralPath $full)) {
        Move-Item -LiteralPath $full -Destination ($full + ".disabled") -Force
      }
    }
  }

  Stop-OrbitSidecars

  if (-not [string]::IsNullOrWhiteSpace($ConfigPath)) {
    $raw = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8
    $parsed = $raw | ConvertFrom-Json
    if ($parsed.schemaVersion -ne "1.0") { throw "Invalid agency-config.json: schemaVersion 1.0 required." }
    $dstCfg = Join-Path $ConfigDir "agency-config.json"
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($dstCfg, ($parsed | ConvertTo-Json -Depth 12), $utf8NoBom)
    Write-Host "Installed validated Layer 3 config -> $dstCfg"
  }
} finally {
  if (Test-Path -LiteralPath $StageDir) { Remove-Item -LiteralPath $StageDir -Recurse -Force -ErrorAction SilentlyContinue }
}

Write-Host "Done. Reload Window or restart Antigravity Desktop to activate orbit-* panels."
