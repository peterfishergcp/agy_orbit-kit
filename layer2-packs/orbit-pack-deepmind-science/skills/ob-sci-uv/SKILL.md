---
name: ob-sci-uv
description: >-
  Checks whether the uv Python package manager is installed and guides auditable
  installation (without blind pipe-to-shell) so Deep Mind Science Python scripts
  can run safely. Use when a Deep Mind Science skill requires uv as a prerequisite.
metadata:
  publisher: google
  upstream: google-deepmind/science-skills
---

# uv (Python Package Manager) - Orbit Hardened Setup

`uv` is a fast Python package manager used by **Deep Mind Science** skills to run their isolated Python CLI scripts (`uv run`). Ensure `uv` is available before running any skill that depends on it.

> **Locked-Down Agency / Enterprise Workstations:** Check with your IT team if software installation requires an approved catalog (Intune Company Portal / Jamf Self Service / Software Center). Behind a corporate TLS inspection proxy, ensure `SSL_CERT_FILE` points to your organization's read-only root CA bundle (or pass `--native-tls` to `uv`).

## Setup

1. Check if `uv` is already available: `uv --version` (or `& uv --version` in PowerShell). If this succeeds, `uv` is ready - skip the remaining steps.
2. Check whether `uv` is installed at its default location but not on `PATH`:
   - **Unix/macOS**: `"$HOME/.local/bin/uv" --version`
   - **Windows (PowerShell)**: `& "$HOME\.local\bin\uv.exe" --version`
   If either succeeds, skip to Step 4.
3. If `uv` is not installed, inform the user that `uv` manages isolated Python environments for Deep Mind Science skills and install it using an **auditable package manager** (avoid blind pipe-to-shell commands):
   - **macOS (Homebrew)**: `brew install uv`
   - **Windows (WinGet)**: `winget install --id=astral-sh.uv -e`
   - **Cross-platform (Python `pipx` / `pip`)**: `pipx install uv` (or `python3 -m pip install --user uv`)
   - **Standalone official binary (inspect before running)**: Download the official release archive and checksum from `https://github.com/astral-sh/uv/releases`, verify its SHA-256 checksum, and place the binary on `PATH` (for example `$HOME/.local/bin`).
4. Add `uv` to `PATH` (if installed under `$HOME/.local/bin`) and verify:
   - **Unix/macOS**: `export PATH="$HOME/.local/bin:$PATH" && uv --version`
   - **Windows (PowerShell)**: `$env:PATH = "$HOME\.local\bin;" + $env:PATH; uv --version`

After setup, bare `uv` commands work cleanly across all Deep Mind Science skills.
