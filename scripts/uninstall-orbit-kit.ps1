<#
.SYNOPSIS
  Removes ONLY allowlisted orbit-* plugins under ~/.gemini/config/plugins/.
.DESCRIPTION
  Preserves all unrelated plugin suites, personal skills, and workspace memory under
  ~/.gemini/antigravity/plugin_data/orbit-kit/ unless -PurgeMemoryData is explicitly passed.
#>
[CmdletBinding()]
param(
  [string]$ConfigDir = (Join-Path $HOME ".gemini\config"),
  [switch]$PurgeMemoryData
)

$ErrorActionPreference = "Stop"
$PluginsDir = Join-Path $ConfigDir "plugins"
$Allowed = @(
  "orbit-hub",
  "orbit-onboarding",
  "orbit-design",
  "orbit-cloud",
  "orbit-security",
  "orbit-automations",
  "orbit-pack-gov",
  "orbit-pack-higher-ed",
  "orbit-admin",
  "orbit-agency-skills"
)

$removed = 0
foreach ($name in $Allowed) {
  $target = Join-Path $PluginsDir $name
  if (Test-Path -LiteralPath $target) {
    $item = Get-Item -LiteralPath $target -Force
    if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
      Write-Host "Skipping symlink/reparse point: $target"
      continue
    }
    if (Test-Path -LiteralPath (Join-Path $target "plugin.json")) {
      Remove-Item -LiteralPath $target -Recurse -Force
      Write-Host "Removed $target"
      $removed++
    }
  }
}

if ($PurgeMemoryData) {
  $dataDir = Join-Path $HOME ".gemini\antigravity\plugin_data\orbit-kit"
  if (Test-Path -LiteralPath $dataDir) {
    Remove-Item -LiteralPath $dataDir -Recurse -Force
    Write-Host "Removed Orbit Kit data directory: $dataDir"
  }
}

Write-Host "Removed $removed orbit-* plugin(s). Unrelated suites and personal skills were preserved."
