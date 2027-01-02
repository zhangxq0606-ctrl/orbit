# 架构与实现边界

## 当前运行结构

桌面端采用 Tauri 2 + 系统 WebView（不随应用分发浏览器内核）；前端为 React + TypeScript + Vite，后端为 Rust 管理进程、文件与网络，官网位于同仓 `website/` 并复用核心组件与单一日志源。平台渲染差异需双端真机复核。

### 前端模块（`src/`）

- **主壳与三视图**（[main.tsx](src/main.tsx)、[style.css](src/style.css)、[tools.ts](src/tools.ts)、[Icons.tsx](src/Icons.tsx)）：纯深色「恒星 / 星座 / 星轨」观测台，隐藏预布尺寸 + 0.45s 同画布揭幕避免最大化白屏。左侧连页索引仅展示本机已安装、操作中或冲突项（空机自动落入星座），底部提供星珠调谐轨浮岛设置入口；顶栏居中光学滑块切视图，有新版时于标志旁展示黑琉璃星光徽。
- **天体画布与轨道动效**（[Horizon.tsx](src/Horizon.tsx)、[BlackHole.tsx](src/BlackHole.tsx)、[updateOrbit.ts](src/updateOrbit.ts)、[interaction.ts](src/interaction.ts)）：[src/space](src/space) 提供星空、颗粒与 9 套行星母版贴图；黑洞画布裁切局部并离屏缓存静态环，失焦或切离详情视图自动暂停并释放缓冲，完整遵循 `prefers-reduced-motion`。
- **三大主视图组件**：[StarChart.tsx](src/components/StarChart.tsx)（13 星 3D 星座发现与无框地平线）、[StarTrails.tsx](src/components/StarTrails.tsx) 与 [trailsModel.ts](src/trailsModel.ts)（本地只读用量观测台）、[SettingsPage.tsx](src/SettingsPage.tsx)（四星无轨引力星盘与四源网络诊断）。
- **详情与调校组件**：[Notes.tsx](src/Notes.tsx)（杂志双栏中文摘要与原文排版）、[ContextPanel.tsx](src/ContextPanel.tsx)（Codex / OpenCode / Kimi 原地上下文调校与单步撤回）、[PulseBox.tsx](src/components/PulseBox.tsx)（实时速率波形）。
- **系统与排障弹层**：[AppUpdateModal.tsx](src/components/AppUpdateModal.tsx)（60fps 霍曼变轨应用内升级浮层）、[TrailShareModal.tsx](src/components/TrailShareModal.tsx)（16:9 / 3:4 无隐私 PNG 原生导出与定位）、[InfoModal.tsx](src/components/InfoModal.tsx)（多入口冲突排查与受控卸载）、[DiagDrawer.tsx](src/components/DiagDrawer.tsx) 与 [ErrorBoundary.tsx](src/components/ErrorBoundary.tsx)。
- **状态编排与缓存**（[library.ts](src/library.ts)、[notesCache.ts](src/notesCache.ts)、[storage.ts](src/storage.ts)、[changelog.ts](src/changelog.ts)）：并行读、串行写，冷启动批量加载本地版本缓存且仅自动查已装恒星工具远程版，切入星座按需补查未装项；`notesCache.ts` 统一托管中文摘要与 1–5 推荐更新评分的内存/持久化缓存与去重预取，供恒星侧栏、版本眉标与更新说明共用；更新/安装/卸载共用进度通道并按操作类型记录 `failedOp` 与路径/版本快照，杜绝跨操作误重试。

### 后端与引擎（`src-tauri/src/`）

- **桥接与目录**（[main.rs](src-tauri/src/main.rs)、[catalog.rs](src-tauri/src/catalog.rs)、[lifecycle.rs](src-tauri/src/lifecycle.rs)）：暴露窗口显形、检测、安装/更新/卸载、应用内升级、星轨扫描、代理诊断、上下文读写与受限外链命令；`catalog.rs` 统一维护 13 款 CLI 渠道规格、`primary_bin` 与 `is_js_entry`；npm 安装前自动核验本机 Node 主版本。
- **检测与升级引擎**（[engine.rs](src-tauri/src/engine.rs)、[process.rs](src-tauri/src/process.rs)、[job.rs](src-tauri/src/job.rs)、[safety.rs](src-tauri/src/safety.rs)）：覆盖原生二进制、官方脚本、npm（兼容 `%APPDATA%\npm`、`nvm-windows`、`fnm` 与自定义前缀）、WinGet 与 Homebrew；Windows 用 Job Object、Unix 用独立进程组管理子进程树并按有界超时收尾。文件锁防多实例写入，Windows 原生进程占用直调 kernel32 Toolhelp + `QueryFullProcessImageNameW`（兼容 8.3 短路径与联接点），多入口静态排查与白名单目录定位由 `discover_entries` / `inspect_entries` / `reveal_entry` 收口。
- **网络、计量与安全配置**（[network.rs](src-tauri/src/network.rs)、[meter.rs](src-tauri/src/meter.rs)、[context.rs](src-tauri/src/context.rs)、[config_store.rs](src-tauri/src/config_store.rs)、[jsonc.rs](src-tauri/src/jsonc.rs)）：单飞 TTL 系统代理探测与四源并行连通性诊断（显式识别提示纯 SOCKS5 / PAC），回环纯透传测速代理（`127.0.0.1:0` 随机口令鉴权、双向共享活跃超时、防回环 SSRF）。配置改写使用跨进程锁、无损 JSONC/TOML 编辑、严格用户级权限备份与单步撤回。
- **免签名应用内更新**（[app_updater.rs](src-tauri/src/app_updater.rs)）：按平台流式拉取 GitHub Releases 安装包，支持有限退避重试、HTTP `206` 断点续传与全阶段取消；落位前及启动安装前双重核验 `SHA256SUMS.txt` 与非软链文件身份，复用已校验本地缓存。
- **本地只读星轨**（[trails.rs](src-tauri/src/trails.rs)）：纯本地只读聚合全部 13 款 CLI 的精确 Token、缓存复用与脱敏末级项目名（含 `rusqlite` 只读与 `ruzstd` 流式解压、Antigravity SQLite+Protobuf 解算），4 线程并行冷扫，增量缓存 `cache/trails-v5.json` 以路径 SHA-256 脱敏且不落盘明文路径。
- **更新说明与中文摘要**（[releases.rs](src-tauri/src/releases.rs)、[summaries.rs](src-tauri/src/summaries.rs)、[generate-summaries.mjs](scripts/generate-summaries.mjs)、[summary-scheduler](workers/summary-scheduler)）：按需读取预清洗原文 `/raw/<tool>/<version>.json` 与单版静态中文摘要（托管于 `orbit-data.bitpirate.cn`，严格校验 `sourceUrl` 匹配官方发布页，并附带 `1–5` 更新推荐分 `updateScore` 与极短依据 `scoreReason`，`schema: 1` 向后兼容旧版无评分缓存），缺失或断网静默回退免限流 GitHub Atom/Tag 页排版；海外 GitHub Actions 定时生成并由 Cloudflare Worker 每 15 分钟探测唤醒。

## 已接入渠道（13 款）

- **Codex & Hermes Agent**：`HEAD /releases/latest` 免限流稳定版识别；Codex 支持 Windows 原生/npm、macOS Homebrew/原生，Hermes 支持原生路径与 `hermes update`。
- **Claude Code**：查询 `downloads.claude.ai` 发布通道（`stable` / `latest`），支持双端原生、`@anthropic-ai/claude-code` npm、Windows WinGet 与 macOS Homebrew。
- **Antigravity**：查询官方平台清单，支持原生与 macOS Homebrew，日志与摘要读取 `google-antigravity/antigravity-cli`。
- **OpenCode 2 / Kimi Code / Pi Coding Agent / GitHub Copilot CLI / Gemini CLI / Qwen Code / MiniMax Code / Qoder CLI / OpenClaw**：统一用户级 npm 全局渠道（兼容作用域与非作用域包，公共镜像临时直连官方源不改本机配置），并按平台兼容 WinGet / Homebrew 与官方脚本，日志对接各自官方 GitHub Releases。

## 跨渠道设计边界与留白

- **安装识别与写入边界**：区分工具、实际安装与调用入口，多入口指向同一副本只更新一次，多份独立安装目标不明确时停止写入；执行前复查目标与来源，执行后以本机真实版本为准；中止不回滚已写入文件，重开仅复核不自动续写。
- **可信反馈与隐私边界**：无可靠数据时不编造百分比或阶段；客户端独立访问官方与只读静态摘要源，不上传本地配置、账号、会话或执行日志；隔离桌面测试位于 [tests/desktop.mjs](tests/desktop.mjs)，严禁触碰日常前缀。
- **架构留白**：保持「恒星 / 星座 / 星轨」三视图收口，不引入账号密钥托管、通用代理中转或第四主视图。
