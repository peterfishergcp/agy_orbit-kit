<#
.SYNOPSIS
  Microsoft Intune 64-bit SYSTEM Detection Script — Layer 3 agency-config.json
#>
[CmdletBinding()]
param(
  [string]$ExpectedSha256 = ''
)

if (-not [Environment]::Is64BitProcess) {
  Write-Output 'Non-Compliant: Must run in 64-bit PowerShell.'
  exit 1
}

$targetFile = Join-Path $env:ProgramData 'Google\Antigravity\agency-config.json'
if (-not (Test-Path -LiteralPath $targetFile -PathType Leaf)) {
  Write-Output "Non-Compliant: Missing $targetFile"
  exit 1
}

$item = Get-Item -LiteralPath $targetFile -Force
if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
  Write-Output "Non-Compliant: Reparse point detected at $targetFile"
  exit 1
}

if ($ExpectedSha256 -and ($ExpectedSha256 -match '^[0-9A-Fa-f]{64}$')) {
  $actual = (Get-FileHash -LiteralPath $targetFile -Algorithm SHA256).Hash
  if ($actual -ine $ExpectedSha256) {
    Write-Output "Non-Compliant: Hash drift ($actual != $ExpectedSha256)"
    exit 1
  }
}

Write-Output "Compliant: $targetFile present and verified."
exit 0
