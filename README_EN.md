<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Orbit" width="72" height="72" />
  <h1>Orbit</h1>
  <p>A lightweight desktop manager for AI CLIs — check versions, install and update safely, read concise release summaries, and tune context settings in place.</p>
  <p>
    <a href="README.md">简体中文</a> · English ·
    <a href="https://orbit.captainxq.me">Website</a> ·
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
- **First Launch**: Orbit scans installed CLIs (Codex CLI, Claude Code, Antigravity CLI, OpenCode, Kimi Code CLI) and checks official channels. Configure proxy mode (system / direct / local HTTP port) under Settings.

<details>
<summary>Unsigned beta first-run notes & SHA-256 verification</summary>

- **Windows SmartScreen**: Click **More info → Run anyway** on the initial unsigned warning. Fresh Windows 11 machines with strict Smart App Control enabled block unsigned installers.
- **macOS Gatekeeper**: After moving `Orbit.app` to Applications, clear the quarantine attribute if macOS reports the app as damaged:
  ```bash
  xattr -dr com.apple.quarantine /Applications/Orbit.app
  ```
- **Verify SHA-256** against `SHA256SUMS.txt` from the same release:
  ```powershell
  Get-FileHash .\Orbit_0.3.2_x64-setup.exe -Algorithm SHA256
  ```
  ```bash
  shasum -a 256 Orbit_0.3.2_aarch64.dmg
  ```

</details>

## Highlights

- **Official channels & real verification**: Checks, installs, updates, and cleanly uninstalls CLIs via their official channels (supports standard & custom/nvm-windows/fnm npm prefixes on Windows, global npm for Claude Code, and Homebrew/nvm/native scripts on macOS), blocks conflicting entrypoints or active processes, and re-verifies the installed version afterward.
- **Observable updates & in-app self-update**: Local loopback metering shows real transfer speed and bytes downloaded without decrypting TLS; Orbit itself surfaces a zero-layer header update pill and downloads SHA-256 verified installers in app with cancel and cache reuse.
- **Unified Chinese release summaries**: Syncs pre-cleaned official release notes and static summaries from `orbit-data.captainxq.me` every 30 minutes across all five CLIs, with automatic formatted fallback and offline caching.
- **Lossless in-place context tuning**: Auto-syncs Codex's standalone model catalog without touching `config.toml`, preserves comments in OpenCode's JSONC, and preserves hooks in Kimi Code's TOML — with one-click reset to default and instant undo.
- **Local-first by design**: No login, no telemetry, and no key uploads. Uninstalling a CLI or Orbit never touches your personal CLI config directories or API keys.

> Latest release: `v0.3.2`. Both Windows x64 and macOS Apple Silicon installers pass automated tests and release builds. Report environment quirks via [Issues](https://github.com/zhangxq0606-ctrl/orbit/issues).

## Feature Tour

<p align="center">
  <img src="docs/images/orbit-updating.webp" alt="Orbit live download speed and stage verification" width="100%" />
  <br />
  <sub><b>Live download speed & stage verification</b>: Local loopback metering tracks real speed and bytes across Prepare → Download & Install → Verify.</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/orbit-notes.webp" alt="OpenCode structured Chinese release notes" width="100%" />
      <br />
      <sub><b>Structured release summaries</b>: Highlights categorized as added/fixed with official release links and offline caching.</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/orbit-context.webp" alt="Codex in-place context window tuning" width="100%" />
      <br />
      <sub><b>In-place context tuning</b>: Adjust primary and secondary model windows directly with one-click reset and instant undo.</sub>
    </td>
  </tr>
</table>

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
- Code Signing Policy: [CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)
- License: [MIT License](LICENSE)

<p align="center">
  <br />
  <img src="docs/images/orbit-about.webp" alt="Orbit — Keep your AI CLIs on track." width="320" />
</p>
