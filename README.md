<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Orbit" width="72" height="72" />
  <h1>Orbit</h1>
  <p>面向日常使用多款 AI 命令行工具开发者的轻量桌面管理器——巡检版本、安心更新、读中文更新摘要、原地调校上下文配置。</p>
  <p>
    简体中文 · <a href="README_EN.md">English</a> ·
    <a href="https://github.com/zhangxq0606-ctrl/orbit/releases">下载安装包</a> ·
    <a href="https://github.com/zhangxq0606-ctrl/orbit/issues">问题反馈</a>
  </p>
</div>

![Orbit 界面预览](docs/images/orbit-preview.png)

## 快速开始

- **系统要求**：Windows 10 / 11（x64）或 macOS 11+（Apple Silicon）。
- **下载安装**：前往 [GitHub Releases](https://github.com/zhangxq0606-ctrl/orbit/releases) 下载对应安装包：
  - **Windows x64**：`Orbit_*_x64-setup.exe`（仅当前用户安装，无需管理员权限，内置微软 WebView2 轻引导器）。
  - **macOS (Apple Silicon)**：`Orbit_*_aarch64.dmg`，打开后将 `Orbit.app` 拖入「应用程序」。
- **首次打开**：Orbit 自动扫描本机已安装的 CLI（Codex CLI、Claude Code、Antigravity CLI、OpenCode、Kimi Code CLI），展示当前版本、最新版本与中文更新摘要；需要代理时可在左下角「设置 → 常规」切换系统代理、直连或本机 HTTP 端口。

<details>
<summary>未签名内测版首次运行提示与 SHA-256 校验方法</summary>

- **Windows SmartScreen**：首次运行若弹出「Windows 已保护你的电脑」，点击「更多信息」→「仍要运行」；在严格开启 Smart App Control 的全新 Win11 机器上暂不支持未签名包。
- **macOS Gatekeeper**：将 `Orbit.app` 拖入「应用程序」后，若提示「已损坏，无法打开」，在终端执行：
  ```bash
  xattr -dr com.apple.quarantine /Applications/Orbit.app
  ```
- **完整性校验**：下载同批次 `SHA256SUMS.txt` 比对哈希：
  ```powershell
  # Windows (PowerShell)
  Get-FileHash .\Orbit_0.1.0_x64-setup.exe -Algorithm SHA256
  ```
  ```bash
  # macOS
  shasum -a 256 Orbit_0.1.0_aarch64.dmg
  ```

</details>

## 核心特点

- **只认官方渠道与真实结果**：按各工具原始安装渠道检查与更新，发现多入口冲突或 CLI 正在运行时主动拦截；更新结束重新核对本机实际版本号，不把退出码 0 当成成功。
- **可中断、可复核的更新过程**：下载与安装输出经脱敏后按需查看，长时间卡顿可受控中止整棵子进程树；本机版本检查与更新不依赖第三方中转后端。
- **内置中文更新摘要**：默认读取静态摘要站 `orbit-data.captainxq.me`，无摘要时自动回退排版展示官方日志；离线保留上次缓存，不影响本地查版与更新。
- **三款 CLI 原地无损调校**：Codex 读写独立模型目录不直改主配置，OpenCode 保留 JSONC 注释，Kimi Code 保留现有钩子；改写前自动备份，支持一键确认恢复。
- **数据完全留在本地**：无需注册账号、无遥测上报，不读取也不上传你的 API Key；卸载 Orbit 时默认保留应用缓存，即使勾选清空也绝不触碰本机任何 CLI 本体与配置目录。

> 当前为公开内测版（`v0.1.0`）：Windows 侧已完成 OpenCode / Kimi Code 跨版本升级与安装包全链路验收；三款原生 CLI（Codex / Claude Code / Antigravity）实际跨版本升级与 macOS 全渠道仍在持续实测完善，欢迎通过 [Issues](https://github.com/zhangxq0606-ctrl/orbit/issues) 反馈路径差异。

## 源码开发

需要 Node.js 22+、Rust stable（Windows 需 MSVC 构建工具与 WebView2，macOS 需 Xcode Command Line Tools）。

```bash
npm ci --no-audit --no-fund
npm run version:check
npm test
node --test scripts/generate-summaries.test.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build
```

## 相关文档与许可

- 设计边界与技术架构：[ARCHITECTURE.md](ARCHITECTURE.md)
- 开源协议：[MIT License](LICENSE)
