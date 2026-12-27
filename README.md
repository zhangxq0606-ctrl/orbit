<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Orbit" width="72" height="72" />
  <h1>Orbit</h1>
  <p>面向日常使用多款 AI 命令行工具开发者的轻量桌面管理器——「恒星」管理已装版本、「星座」以深空 3D 星野收录 13 款主流 AI CLI、「星轨」只读观测全部 13 款本地 Token 消耗与昼夜节律。</p>
  <p>
    简体中文 · <a href="README_EN.md">English</a> ·
    <a href="https://orbit.captainxq.me">官方网站</a> ·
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
- **首次打开**：Orbit 扫描本机已安装的 CLI 归入「恒星」并自动检查更新；也可随时切到「星座」浏览全部 13 款海内外主流 AI CLI（Codex、Claude Code、Antigravity、OpenCode、Kimi Code、Pi Coding Agent、GitHub Copilot、Gemini CLI、Qwen Code、MiniMax Code、Qoder CLI、OpenClaw、Hermes Agent）按需一键安装，或在「星轨」查看本机跨 CLI 的 Token 与昼夜节律记录。需要代理时可在设置页切换系统代理、直连或本机 HTTP 端口。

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
  Get-FileHash .\Orbit_0.5.3_x64-setup.exe -Algorithm SHA256
  ```
  ```bash
  # macOS
  shasum -a 256 Orbit_0.5.3_aarch64.dmg
  ```

</details>

## 核心特点

- **「恒星 / 星座 / 星轨」三视图**：恒星页专注管理本机已装 CLI，避免未装工具刷屏；星座页以大尺度 3D 深空星野与无框融底地平线呈现 13 款主流工具（默认聚焦未装主星、已装退为远景星珠），支持按星团与命令名检索、原地浏览定位、安装前 Node 版本体检及装前预览详情；星轨页纯本地只读解析全部 13 款账本（含 Antigravity 精确 Token 与项目归因），以深空光变曲线与无框三栏呈现用量、节律与缓存效率。
- **官方渠道与真实复核**：按各工具原始安装渠道检查、一键安装、更新与干净卸载（Windows 兼容标准与 nvm-windows / fnm / 自定义 npm 目录及 WinGet，macOS 兼容 Homebrew、nvm 与原生脚本）；发现多入口冲突或 CLI 正在运行时主动拦截，执行后重新核对本机实际版本号。
- **可观测下载与应用内更新**：本机纯透传回环测速代理实时展示网速与累计流量，长时间卡顿可受控中止；Orbit 自身发现新版时支持免签名 SHA-256 校验的应用内更新（零层顶栏提醒，支持取消与本地缓存复用）。
- **13 款全量中文更新摘要**：云端定时同步预清洗官方原文与静态中文摘要（`orbit-data.captainxq.me`），无摘要时自动回退排版展示官方日志，离线保留上次缓存。
- **三款 CLI 原地无损调校与本地隐私**：支持 Codex、OpenCode、Kimi Code 上下文参数原地调校并可一键恢复默认或撤回；无需注册账号、无遥测上报，不读取对话正文也不上传任何 API Key。

> Windows 与 macOS（Apple Silicon）安装包均已通过离线单测与云端正式出包校验，最新版本号以 [GitHub Releases](https://github.com/zhangxq0606-ctrl/orbit/releases) 页面为准，欢迎通过 [Issues](https://github.com/zhangxq0606-ctrl/orbit/issues) 反馈不同机器的环境差异。

## 界面速览

<p align="center">
  <img src="docs/images/orbit-updating.webp" alt="Orbit 实时下载测速与阶段复核" width="100%" />
  <br />
  <sub><b>实时下载测速与阶段复核</b>：纯透传回环测速代理实时显示速率与已下载流量，按「准备 → 下载与安装 → 版本复核」推进。</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/orbit-notes.webp" alt="OpenCode 结构化中文更新摘要" width="100%" />
      <br />
      <sub><b>结构化中文更新摘要</b>：按新增与修复梳理版本要点，保留官方发布页入口与离线缓存。</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="docs/images/orbit-context.webp" alt="Codex 上下文窗口原地调校" width="100%" />
      <br />
      <sub><b>原地无损调校上下文</b>：直调主模型与各子模型上下文窗口，支持一键恢复默认与即时撤回。</sub>
    </td>
  </tr>
</table>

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
- 代码签名政策：[CODE_SIGNING_POLICY.md](CODE_SIGNING_POLICY.md)
- 开源协议：[MIT License](LICENSE)

<p align="center">
  <br />
  <img src="docs/images/orbit-about.webp" alt="Orbit — 让你的 AI CLI，始终在轨。" width="320" />
</p>
