# Orbit Security - Always-On Secure Engineering Guardrails

1. **Zero Hardcoded Secrets or SA Keys:** Never commit API keys, passwords, OAuth secrets, signing keys, or service-account JSON private keys. Use ADC, Workforce Identity Federation, or Google Cloud Secret Manager (`--set-secrets`). Exclude `.env*`, `*credentials*.json`, `*.pem`, and `*.key` in `.gitignore`, `.dockerignore`, and `.gcloudignore`.
2. **Parameterized Queries & Safe Process Calls:** Use named/positional SQL parameters (`@param`, `$1`) and read-only `SELECT` / `WITH` views for analytics with `maximumBytesBilled`. Never invoke shell interpolation (`shell: true`) on untrusted strings.
3. **XSS, Storage & Loopback Defaults:** Prohibit `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, and `new Function`. Never store auth or session tokens in `localStorage` or `sessionStorage`. Default local dev servers to `127.0.0.1` and serve static assets from explicit allowlists.
4. **Identity Passthrough:** Never route multi-user connector traffic through a shared privileged service account; enforce per-user OAuth / IAP identities and source ACLs.
