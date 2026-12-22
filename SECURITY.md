# Security

## Supported versions

Security fixes target the latest published release.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting
(<https://github.com/alexbigdic/byt-harness/security/advisories/new>) rather than a
public issue. Include a description, reproduction steps and the affected version.

## What the sandbox does and does not do

byt-harness runs model-directed tools, so it treats the workspace as untrusted input:

- File paths are resolved against the workspace root and cannot escape it, including
  through symlinks.
- `run_command` uses macOS seatbelt or Linux bubblewrap when available, denies
  network access, limits writes to the workspace and common caches, and denies
  reading credential directories such as `~/.ssh`.
- A denylist refuses privilege escalation, disk formatting, download-and-execute
  patterns and recursive deletes outside the workspace.
- The harness API key is removed from the environment of child processes.
- Permission modes (`read-only`, `plan`, `ask`, `allowlist`, `yolo`) decide which
  tools may modify the workspace.

These are defence-in-depth measures, not a guarantee. A sandbox may be unavailable
(the tool output says so explicitly), and `--yolo` disables approvals entirely.
Do not run byt on untrusted repositories with `--yolo`, and use a container or VM
when strong isolation is required.

## Secrets

API keys are read from the environment or `~/.byt-harness/config.json` (keep it
`chmod 600`). Never commit keys, and never paste recovery codes or tokens into logs.
