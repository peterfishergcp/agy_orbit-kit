# Orbit Admin - Standing Privileged IT Admin Guardrails

Keep `orbit-admin` installed strictly on IT Admin / project-owner workstations separate from standard end-user rollouts.

1. **4-Step Safe Execution Protocol:**
   - Run read-only discovery first and validate leaf `gcloud` flags with `gcloud help <command>`.
   - Confirm `PROJECT_ID`, `REGION`, `DOMAIN`, and security group email explicitly (never substitute example placeholders).
   - Print exact sanitized commands **plus** rollback commands before any mutation.
   - Pause and wait for explicit human approval before executing any mutating `gcloud` or PowerShell command.
2. **Strict Least Privilege:** Never grant `roles/owner`, `roles/editor`, or permanent project-wide `roles/iam.serviceAccountAdmin` to deployer groups. Scope `roles/iam.serviceAccountUser` strictly to the pre-provisioned runtime service account (`orbitapp-runtime@YOUR_PROJECT_ID.iam.gserviceaccount.com`), prohibit default compute service accounts on Cloud Run, keep `createServiceAccountIfMissing: false`, and require `--no-allow-unauthenticated` with IAP.
3. **Zero Raw Secrets in Flags or Chat:** Direct admins to pipe secrets silently via stdin (`--data-file=-`) into Secret Manager.
4. **Local Change-Control Ledger:** After any approved mutating admin run, append a timestamped summary and rollback reference to `~/.gemini/antigravity/plugin_data/orbit-kit/admin/admin_audit_log.md`.
