# Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

> **Note:** SignPath Foundation enrollment is being prepared / pending approval. Until signing is enabled in CI, official Windows releases remain unsigned and are accompanied by `SHA256SUMS.txt` checksums.

## Scope — What Is Signed

- **Signed artifacts:** Official Windows installer binaries (`Orbit_<version>_x64-setup.exe`) and the primary application executable (`orbit.exe`) built from tagged releases of this repository.
- **Exclusions:** Third-party AI CLI tools installed, located, or updated by Orbit (Codex CLI, Claude Code, Antigravity CLI, OpenCode, and Kimi Code CLI) are downloaded directly from their respective official channels and are not modified or signed by this project.

## Build and Signing Process

- All signed release artifacts are built exclusively from tagged commits in the public repository [`zhangxq0606-ctrl/orbit`](https://github.com/zhangxq0606-ctrl/orbit) via GitHub Actions (`.github/workflows/release.yml`) on GitHub-hosted runners.
- Local builds performed on maintainer machines are never signed with the Foundation certificate.
- Private signing keys are stored in hardware security modules (HSM) managed by SignPath. Maintainers do not have direct access to private keys.
- Published release assets include `SHA256SUMS.txt` generated in the same workflow run.

## Team Roles and Members

All members holding commit, review, or signing-approval roles use Multi-Factor Authentication (MFA) on both GitHub and SignPath.

- **Committers / Authors:**
  - [zhangxq0606-ctrl](https://github.com/zhangxq0606-ctrl)
- **Reviewers:**
  - [zhangxq0606-ctrl](https://github.com/zhangxq0606-ctrl)
- **Approvers / Release Managers:**
  - [zhangxq0606-ctrl](https://github.com/zhangxq0606-ctrl)

*(Solo-maintainer project: the same maintainer currently holds all roles.)*

## Privacy Policy

- **No telemetry or tracking in the desktop app:** Orbit desktop does not collect usage telemetry, analytics, or personal data, and never reads or uploads users' local CLI credentials, API keys, or execution logs.
- **Network access:** The desktop app only connects to external endpoints required for its core features:
  - Official release endpoints of the supported CLIs (GitHub, npm registry, `downloads.claude.ai`, Google Antigravity manifests) to check versions and run official installers/updaters.
  - Read-only static release notes and Chinese summary JSONs hosted at `https://orbit-data.captainxq.me` (no user data is uploaded; can be disabled via environment variable).
  - GitHub Releases (`zhangxq0606-ctrl/orbit`) to check for new Orbit versions and download installers only when confirmed by the user.
- **Website note:** The separate public project website may collect anonymous, aggregate page-view and download-click counts without cookies or personal identifiers; this does not run inside the desktop application.

## Reporting Security Issues or False Positives

If you suspect binary tampering, find a security vulnerability, or encounter an antivirus false positive on an official release, please report it via [GitHub Issues](https://github.com/zhangxq0606-ctrl/orbit/issues).
