# Antigravity GA MDM Pre-Login & Central Configuration (`admin_settings.json`)

This folder provides hardened MDM deployment and rollback reference templates for Antigravity Desktop's OS-enforced **`admin_settings.json`** alongside Orbit Kit's Layer 3 **`agency-config.json`**.

## Two Distinct Managed Files (Keep Paths Separate)

| File | Purpose | macOS Path | Windows Path | Linux Path |
| :--- | :--- | :--- | :--- | :--- |
| **`admin_settings.json`** *(Antigravity GA MDM)* | Pre-login auth lock (`disableConsumerLogin`, `wifProvider`, project/location/license pinning), enterprise proxy/CA, and PayGo/Gateway/air-gapped governance | `/Library/Application Support/Antigravity/admin_settings.json` | `C:\ProgramData\Antigravity\admin_settings.json` | `/etc/antigravity/admin_settings.json` |
| **`agency-config.json`** *(Orbit Kit Layer 3)* | Agency branding, default/allowed GCP projects, vertical packs, pinned release tag, Tier B Hub URL, and skill-sharing policy | `/Library/Application Support/Google/Antigravity/agency-config.json` | `C:\ProgramData\Google\Antigravity\agency-config.json` | `/etc/antigravity/agency-config.json` |

## Schema, Precedence & Metadata Logging Rules

1. **Pre-login controls (`authControls`, `proxy`, `caCertPath`) apply everywhere** before sign-in completes.
2. **Strict `dependentRequired` rule:** If `authControls.gcpProjectId` or `authControls.gcpLocation` is set, **all three** of `gcpProjectId`, `gcpLocation` (`"global" | "us" | "eu"`), and `licenseType` (`"enterprise" | "paygo"`) must be set together.
3. **Precedence:** For signed-in **Gemini Enterprise** subscriptions (`licenseType: "enterprise"`, custom `gateway` OFF), **Cloud Console -> AI developer tools** policy stays authoritative and ignores local runtime governance blocks (`agentControls`, `featureControls`, `browserControls`, `mcpControls`, `pluginControls`). Those local blocks enforce on **PayGo**, **Enterprise Gateway**, and **air-gapped** deployments.
4. **Metadata logging preservation:** Keeping `licenseType: "enterprise"` with custom `gateway` **OFF** preserves Gemini Enterprise `businessaicode.googleapis.com/inference_response` Metadata logging 100% (used by **Orbit Admin -> Tokenomics** and `/ob-admin-user-spend-caps`). Enabling custom `gateway` or `licenseType: "paygo"` bypasses BAIC `inference_response` logging.
5. **Fail-closed safety:** Antigravity Desktop fails closed on malformed JSON or invalid schema fields. Always build and validate `admin_settings.json` in **Orbit Admin -> Configurations -> Antigravity MDM (`admin_settings.json`)** (or via `/ob-admin-mdm-policy`) before deploying.

## Starter Template

Edit [`admin_settings.enterprise.example.json`](admin_settings.enterprise.example.json) and replace `your-sandbox-project-id` with your sandbox, evaluation, or production GCP project ID. Optional `wifProvider` format:

```json
"wifProvider": "locations/global/workforcePools/YOUR_WIF_POOL_ID/providers/YOUR_PROVIDER_ID"
```

---

## Hardened OS Deployment & Rollback Commands

### 1. macOS (Jamf Pro — Run as `root`)

```bash
# Validate JSON and refuse symlinks before install
SRC="./admin_settings.json"
TARGET_DIR="/Library/Application Support/Antigravity"
TARGET_FILE="${TARGET_DIR}/admin_settings.json"

/usr/bin/plutil -lint "${SRC}"
test ! -L "${TARGET_DIR}" && test ! -L "${TARGET_FILE}"

# Atomic root:wheel 0644 install
sudo install -d -m 0755 -o root -g wheel "${TARGET_DIR}"
sudo cp "${SRC}" "${TARGET_FILE}.tmp.$$"
sudo chown root:wheel "${TARGET_FILE}.tmp.$$"
sudo chmod 0644 "${TARGET_FILE}.tmp.$$"
sudo mv -f "${TARGET_FILE}.tmp.$$" "${TARGET_FILE}"
```

**macOS Rollback / Post-Demo Cleanup:**
```bash
sudo rm -f "/Library/Application Support/Antigravity/admin_settings.json"
```

### 2. Windows (Microsoft Intune 64-bit SYSTEM PowerShell)

```powershell
# Require 64-bit process and validate JSON before writing
if (-not [Environment]::Is64BitProcess) { throw 'Must run in 64-bit PowerShell.' }
$src = '.\admin_settings.json'
$raw = Get-Content -LiteralPath $src -Raw -Encoding UTF8
$null = $raw | ConvertFrom-Json

$dir = Join-Path $env:ProgramData 'Antigravity'
$dst = Join-Path $dir 'admin_settings.json'
New-Item -ItemType Directory -Path $dir -Force | Out-Null

# Refuse reparse points / junctions
foreach ($check in @($dir, $dst)) {
  if ((Test-Path -LiteralPath $check) -and (((Get-Item -LiteralPath $check -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)) {
    throw "Refusing reparse point at $check"
  }
}

$tmp = "$dst.tmp.$PID"
[IO.File]::WriteAllText($tmp, $raw, [Text.UTF8Encoding]::new($false))
Move-Item -LiteralPath $tmp -Destination $dst -Force

# Lock ACL: SYSTEM + Administrators FullControl, standard Users ReadAndExecute
$acl = Get-Acl -LiteralPath $dst
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new('NT AUTHORITY\SYSTEM', 'FullControl', 'Allow'))
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new('BUILTIN\Administrators', 'FullControl', 'Allow'))
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new('BUILTIN\Users', 'ReadAndExecute', 'Allow'))
Set-Acl -LiteralPath $dst -AclObject $acl
```

### 3. Windows Group Policy (GPO — Zero-Script GPP Files)

1. Place validated `admin_settings.json` on a read-only domain share (e.g. `\\YOUR_DOMAIN\NETLOGON\Antigravity\admin_settings.json`).
2. In **Group Policy Management** (`gpmc.msc`), configure **Computer Configuration -> Preferences -> Windows Settings -> Files -> New -> File**:
   - **Action:** `Replace`
   - **Source file(s):** `\\YOUR_DOMAIN\NETLOGON\Antigravity\admin_settings.json`
   - **Destination file:** `C:\ProgramData\Antigravity\admin_settings.json`
   - **Attributes:** `Read-only`
3. Restrict NTFS permissions on `C:\ProgramData\Antigravity\` to `SYSTEM` / `Administrators` (`FullControl`) and `Users` (`Read & Execute`).

**Windows Rollback / Post-Demo Cleanup:**
```powershell
Remove-Item -LiteralPath "$env:ProgramData\Antigravity\admin_settings.json" -Force -ErrorAction SilentlyContinue
```

### 4. Linux / Wave 4 Cloud Sandbox (`/etc/antigravity/admin_settings.json`)

Pass `--admin-settings` to `wave4-cloud-sandbox/deploy/deploy-sandbox.sh` (dry-run by default; validates JSON locally before provisioning):

```bash
bash wave4-cloud-sandbox/deploy/deploy-sandbox.sh \
  --project YOUR_PROJECT_ID \
  --region us-east4 \
  --zone us-east4-a \
  --admin-settings mdm-templates/antigravity-mdm/admin_settings.enterprise.example.json
```

**Linux / Wave 4 Sandbox Rollback:**
```bash
sudo rm -f /etc/antigravity/admin_settings.json
```
