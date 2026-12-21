# AI CLI 工具库项目规则
## 事实源导航
先读 [PROGRESS.md](PROGRESS.md) 确认阶段。产品范围看 [PROJECT.md](PROJECT.md)，设计边界看 [ARCHITECTURE.md](ARCHITECTURE.md)。
## 工作路径
核对更新来源与安装方式，再改适配和界面。不可用真实安装做自动化写入测试。
以各 CLI 官方渠道为准。CC Switch、UniGetUI 仅按需在线参考宏观设计，不在项目内拉取第三方源码。

## Windows x64 验证入口

使用 PowerShell 7、WebView2、MSVC C++ 构建工具、Windows SDK、Rust stable MSVC 和标准路径 Node.js。实测 Node 25.2、npm 11.6、Rust 1.100.1。项目根执行以下命令。

1. 新环境运行 `npm.cmd ci --no-audit --no-fund`，保留 package-lock.json 与 src-tauri/Cargo.lock。
2. `npm.cmd run version:check`、`npm.cmd test`、`node --test scripts/generate-summaries.test.mjs` 与 `cargo test --locked --manifest-path src-tauri/Cargo.toml` 执行离线逻辑检查。
3. `npm.cmd run tauri -- build --no-bundle` 执行类型检查、前端打包和桌面构建，运行 `./src-tauri/target/release/orbit.exe`；`npm.cmd run tauri -- build` 生成正式 Windows NSIS 安装包（`src-tauri/target/release/bundle/nsis/Orbit_<版本>_x64-setup.exe`）。正常启动会读取日常安装，点击更新会实际写入。
4. 真实隔离验证需联网、官方 npm 源和 GitHub 可用。运行 `cargo test --locked --manifest-path src-tauri/Cargo.toml isolated -- --ignored --nocapture`，构建桌面后运行 `node tests/desktop.mjs`。两者分别在 .tmp 下新建独立目录，引擎测试将 OpenCode 2.6.5 升至最新稳定 2.x，桌面测试另加入 Kimi Code 2.10.0 并验证批量升级，保留证据。桌面测试会自动点击更新，禁止改用日常前缀。

本机历史预览快捷方式曾指向 src-tauri/target/preview/release/cli-library.exe（R5 起可执行文件已定名为 orbit.exe）。若需单独重建预览目录，在第 3 步前设置当前 PowerShell 会话的 `$env:CARGO_TARGET_DIR="$pwd\src-tauri\target\preview"`，桌面测试前设置 `$env:LIBRARY_TEST_EXE="$env:CARGO_TARGET_DIR\release\orbit.exe"`。若该文件正被占用，使用另一个构建目录验证，不强制关闭用户窗口。桌面测试覆盖当前版与最新版切换、官方原文和缓存，GitHub 额度耗尽时待恢复后再测。

## macOS Apple Silicon 验证与出包入口

需要 Xcode Command Line Tools、Rust stable（`aarch64-apple-darwin`）与 Node.js 22+。项目根执行：

1. `npm ci --no-audit --no-fund`
2. `npm run version:check && npm test && node --test scripts/generate-summaries.test.mjs && cargo test --locked --manifest-path src-tauri/Cargo.toml`
3. `npm run tauri -- build` 生成 `src-tauri/target/release/bundle/dmg/Orbit_<版本>_aarch64.dmg` 与 `.app`（CI 无图形界面环境须传 `CI=true`）。
4. 未签名 `.app` 拖入「应用程序」后若遇 Gatekeeper 拦截，在终端执行 `xattr -dr com.apple.quarantine /Applications/Orbit.app`。
