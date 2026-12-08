# Windows Group Policy (GPO) — Zero-Script Layer 3 Config Deployment

Distribute your agency's validated `agency-config.json` without PowerShell scripts using native **Group Policy Preferences (Files)**:

1. Place your approved `agency-config.json` (validated against `layer3-configs/agency-config.schema.json`) on a read-only domain share (for example `\\YOUR_DOMAIN\NETLOGON\Antigravity\agency-config.json`).
2. Open **Group Policy Management** (`gpmc.msc`) and create or edit a GPO linked to your managed Workstation OU.
3. Navigate to **Computer Configuration -> Preferences -> Windows Settings -> Files -> New -> File**:
   - **Action:** `Replace`
   - **Source file(s):** `\\YOUR_DOMAIN\NETLOGON\Antigravity\agency-config.json`
   - **Destination file:** `C:\ProgramData\Google\Antigravity\agency-config.json`
   - **Attributes:** Check `Read-only`
4. Lock NTFS permissions on `C:\ProgramData\Google\Antigravity\` so `SYSTEM` and `Administrators` hold `FullControl` and standard `Users` hold `Read & Execute` only.
5. Verify on a pilot endpoint after `gpupdate /force`:
   ```powershell
   Get-Content "$env:ProgramData\Google\Antigravity\agency-config.json" | ConvertFrom-Json | Select-Object schemaVersion, org
   ```

## Rollback
Change the GPP File action from `Replace` to `Delete`, wait one policy refresh cycle (`~90` minutes), and unlink the GPO. Plugins fall back automatically to neutral civic defaults (`default.agency-config.json`).
