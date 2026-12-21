<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Orbit" width="72" height="72" />
  <h1>Orbit</h1>
  <p>A lightweight desktop manager for AI CLIs — check versions, update safely, read concise release summaries, and tune context settings in place.</p>
  <p>
    <a href="README.md">简体中文</a> · English ·
    <a href="https://github.com/zhangxq0606-ctrl/orbit/releases">Download</a> ·
    <a href="https://github.com/zhangxq0606-ctrl/orbit/issues">Issues</a>
  </p>
</div>

![Orbit preview](docs/images/orbit-preview.png)

## Quick Start

- **Requirements**: Windows 10 / 11 (x64) or macOS 11+ (Apple Silicon).
- **Download**: Grab the installer from [GitHub Releases](https://github.com/zhangxq0606-ctrl/orbit/releases):
  - **Windows x64**: `Orbit_*_x64-setup.exe` (per-user install, no admin UAC prompt, embeds Microsoft WebView2 bootstrapper).
  - **macOS (Apple Silicon)**: `Orbit_*_aarch64.dmg` — drag `Orbit.app` into Applications.
- **First Launch**: Orbit scans installed CLIs (Codex CLI, Claude Code, Antigravity CLI, OpenCode, Kimi Code CLI) and checks official channels. Configure proxy mode (system / direct / local HTTP port) under Settings → General.

<details>
<summary>Unsigned beta first-run notes & SHA-256 verification</summary>

- **Windows SmartScreen**: Click **More info → Run anyway** on the initial unsigned warning. Fresh Windows 11 machines with strict Smart App Control enabled block unsigned installers.
- **macOS Gatekeeper**: After moving `Orbit.app` to Applications, clear the quarantine attribute if macOS reports the app as damaged:
  ```bash
  xattr -dr com.apple.quarantine /Applications/Orbit.app
  ```
- **Verify SHA-256** against `SHA256SUMS.txt` from the same release:
  ```powershell
  Get-FileHash .\Orbit_0.1.0_x64-setup.exe -Algorithm SHA256
  ```
  ```bash
  shasum -a 256 Orbit_0.1.0_aarch64.dmg
  ```

</details>

## Highlights

- **Official channels & real verification**: Updates strictly follow each CLI's native channel, block conflicting entrypoints or active processes, and re-verify the installed version afterward instead of trusting exit code 0.
- **Controlled execution & cancellation**: Streams redacted diagnostics on demand and stops the entire child process group when timed out or cancelled; version checks and updates never depend on a custom backend.
- **Built-in Chinese release summaries**: Reads static JSON summaries from `orbit-data.captainxq.me` with automatic fallback to formatted official release notes and offline cache.
- **Lossless in-place context tuning**: Manages Codex's standalone model catalog without touching `config.toml`, preserves comments in OpenCode's JSONC, and preserves hooks in Kimi Code's TOML — with one-click restore.
- **Local-first by design**: No login, no telemetry, and no key uploads. Uninstalling Orbit preserves app cache by default and never touches your CLI binaries or user CLI configs.

> Public beta (`v0.1.0`): Windows installer and cross-version npm upgrades (OpenCode / Kimi Code) are end-to-end verified; real cross-version upgrades for native CLIs (Codex / Claude Code / Antigravity) and macOS paths are actively being validated. Report path quirks via [Issues](https://github.com/zhangxq0606-ctrl/orbit/issues).

## Build from Source

Requires Node.js 22+ and Rust stable (MSVC Build Tools + WebView2 on Windows; Xcode Command Line Tools on macOS).

```bash
npm ci --no-audit --no-fund
npm run version:check
npm test
node --test scripts/generate-summaries.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build
```

## Docs & License

- Architecture: [ARCHITECTURE.md](ARCHITECTURE.md)
- License: [MIT License](LICENSE)
