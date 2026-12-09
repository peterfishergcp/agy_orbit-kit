# Remote Cloud Sandbox Operating Rule (`remote-cloud-auth.md`)

Apply these standing rules automatically whenever Antigravity Desktop is connected to a remote Linux Cloud Sandbox over SSH (`SSH Host`):

1. **Headless Authentication Only (No Browser OAuth Inside Remote SSH):**
   - Never run interactive browser-based login commands (`gcloud auth login`, `gh auth login --web`) inside a remote headless sandbox session.
   - Rely on attached least-privilege workload identity (GCE metadata server ADC), short-lived impersonated tokens, or Secret Manager (`--set-secrets`) where explicitly approved by IT.
   - Never copy or store service account JSON key files (`*credentials*.json`, `*.pem`, `*.key`) or `.env` secrets inside the sandbox filesystem or git working trees.

2. **Non-Root Tool Installs (`~/.local/bin`):**
   - Install user-scoped CLI helpers strictly inside `~/.local/bin` (zero `sudo` global package overrides and zero `curl ... | sh` pipe-to-shell commands).

3. **Private-VPC & Egress Discipline:**
   - Assume the sandbox has no public IP address and all outbound connections traverse logged Cloud NAT or Private Google Access.
   - Bind any local dev/test preview listeners strictly to `127.0.0.1` and forward ports explicitly over the existing IAP SSH tunnel rather than opening VPC firewall rules.

4. **Zero Local Endpoint Leakage:**
   - Keep agency source code, datasets, and temporary work files inside `~/workspace` on the remote sandbox rather than downloading sensitive data back to the local endpoint laptop.
