<#
.SYNOPSIS
  Microsoft Intune 64-bit SYSTEM Remediation Script — Deploy Layer 3 agency-config.json
.DESCRIPTION
  Writes a validated, pure-declarative Layer 3 agency-config.json to the read-only OS-wide
  managed location (C:\ProgramData\Google\Antigravity\agency-config.json) so all managed
  endpoints pick up agency branding, GCP project guardrails, and optional Tier B Hub URL
  with zero per-agency code forks. Includes a 64-bit guard and symlink/reparse-point refusal.
#>
[CmdletBinding()]
param(
  [string]$SourceConfigPath = (Join-Path $PSScriptRoot 'agency-config.json'),
  [string]$ExpectedSha256 = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not [Environment]::Is64BitProcess) {
  Write-Output 'ERROR: Must execute in 64-bit PowerShell (set Intune "Run script in 64-bit PowerShell" = Yes).'
  exit 10
}

function Test-NoReparsePoint {
  param([string]$TargetPath)
  $cur = $TargetPath
  while ($cur -and (Test-Path -LiteralPath $cur)) {
    $item = Get-Item -LiteralPath $cur -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      throw "Refusing reparse point/junction at: $cur"
    }
    $parent = Split-Path -Path $cur -Parent
    if ($parent -eq $cur) { break }
    $cur = $parent
  }
}

if (-not (Test-Path -LiteralPath $SourceConfigPath -PathType Leaf)) {
  Write-Output "ERROR: Missing source config at $SourceConfigPath"
  exit 11
}

if ($ExpectedSha256) {
  if ($ExpectedSha256 -notmatch '^[0-9A-Fa-f]{64}$') {
    Write-Output 'ERROR: ExpectedSha256 must be a 64-character hex string.'
    exit 12
  }
  $actual = (Get-FileHash -LiteralPath $SourceConfigPath -Algorithm SHA256).Hash
  if ($actual -ine $ExpectedSha256) {
    Write-Output "ERROR: SHA-256 mismatch. Expected=$ExpectedSha256 Actual=$actual"
    exit 13
  }
}

$raw = Get-Content -LiteralPath $SourceConfigPath -Raw -Encoding UTF8
$parsed = $raw | ConvertFrom-Json
if ($parsed.schemaVersion -ne '1.0' -or -not $parsed.org.id -or -not $parsed.brand.primaryHex) {
  Write-Output 'ERROR: Invalid Layer 3 agency-config.json (missing schemaVersion 1.0, org.id, or brand.primaryHex).'
  exit 14
}
if ($parsed.brand.primaryHex -notmatch '^#[0-9A-Fa-f]{6}$') {
  Write-Output 'ERROR: Invalid brand.primaryHex format.'
  exit 14
}

$targetDir = Join-Path $env:ProgramData 'Google\Antigravity'
$targetFile = Join-Path $targetDir 'agency-config.json'

New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
Test-NoReparsePoint -TargetPath $targetDir
if (Test-Path -LiteralPath $targetFile) {
  Test-NoReparsePoint -TargetPath $targetFile
}

$tmpFile = "$targetFile.tmp.$PID"
[IO.File]::WriteAllText($tmpFile, $raw, [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $tmpFile -Destination $targetFile -Force

# Restrict write access to Administrators and SYSTEM; standard Users get Read-Only.
$acl = Get-Acl -LiteralPath $targetFile
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new('NT AUTHORITY\SYSTEM', 'FullControl', 'Allow'))
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new('BUILTIN\Administrators', 'FullControl', 'Allow'))
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new('BUILTIN\Users', 'ReadAndExecute', 'Allow'))
Set-Acl -LiteralPath $targetFile -AclObject $acl

Write-Output "Deployed managed Layer 3 agency-config.json (org=$($parsed.org.id)) to $targetFile"
exit 0
