---
lifecycle: normal-development
foundation: complete
active_goal: null
work_status: active
last_verified: 2026-12-21
---
# M2.5 → M3 · 更新可靠性、中文摘要与跨平台准备

本地 Git 分支 `main`，已关联 GitHub 私有仓 `zhangxq0606-ctrl/cli-library`（`origin`）。产品已正式定名 **Orbit**（4C 尾迹星锚标志，顶栏「恒星 / 银河」）；线上中文摘要源已部署至 `https://orbit-data.captainxq.me` 并接入客户端默认只读源。R5 已完成 Windows x64 NSIS 正式安装包配置、非提权自动化验收与本机图形向导实装确认（应用标识定型为 `me.captainxq.orbit`、主程序 `orbit.exe`）。未开启新 Goal。

## 下一步

1. **推送远端并跑通云端双端 CI 与线上摘要**：提交本轮改动并获准 `push` 后，核验 `ci.yml`（Web + Windows + macOS 26 三路全绿），并手动触发修复后的 `generate-summaries.yml`（启用 `force`）重刷五款线上中文摘要。
2. **MacBook Pro M1 真机实测收尾**：已完成 M1 离线单测与 `npm run tauri -- build` 出包、访达最小 PATH 启动、识别/代理/摘要/上下文读写；已补 Codex 的 Windows npm 与 macOS Homebrew 应用内升级、Antigravity 的 Homebrew 应用内升级、Claude 的 Homebrew/WinGet、OpenCode/Kimi 官方脚本与 Homebrew 渠道，待真机与 Windows 侧验证各渠道实际升级。
3. **合并 `feat/website` 并接通官网双端分发**：等官网分支收口后迁入 `main`，接上双端下载按钮、未签名放行指引、Cloudflare Pages 同域 `/dl/*` 转发与版本号联动脚本，部署至 `orbit.captainxq.me`。
4. **内测发版收口**：「银河」页暂缓不插队；跑通公开仓安全体检并确定公开仓库名后，打 `v0.1.0` 标签由 `release.yml` 生成带 `SHA256SUMS.txt` 的双端内测 Release 草稿，抽检无误后发布宣发。
5. **待外部条件就绪后验证**：三款原生 CLI 本机当前均已是最新（Codex 0.179.0、Claude Code 2.1.353、Antigravity 1.6.1），待发新版后实测真实升级与脱敏记录。

## 最近完成

- 2026-12-21 完成双端多渠道更新优化：Codex 补 Windows npm 渠道、macOS Homebrew 应用内升级与 npm 阶段反馈/超时重试；Antigravity 接 Homebrew 应用内升级；Claude 补 Homebrew（stable/latest 渠道对齐）与 WinGet；OpenCode、Kimi 补官方脚本与 Homebrew 渠道并修正原生进程占用匹配，安装位置按实际渠道显示。离线单测与 arm64 打包通过，隔离 HOME 下 OpenCode/Kimi 脚本渠道更新与版本复核通过；Windows 侧（Codex npm、Claude WinGet、Kimi 脚本）与真实 Homebrew 升级待船长实测。

- 2026-12-21 完成 M1 真机出包与首轮验收修复：产出 arm64 `Orbit.app`（15.30 MiB）与 `Orbit_0.1.0_aarch64.dmg`（6.43 MiB），离线单测全过；修复真实 Mac 进程列表超过 64 KB 导致占用检查失败、进程匹配误判，补齐 Codex npm 全局安装渠道与 Antigravity Homebrew cask 入口识别（更新时提示 `brew upgrade`）。访达最小 PATH 启动下三款已装 CLI 识别、版本、系统代理、中文摘要与隔离 HOME 上下文读写验证通过，真实自动升级待隔离环境补测，视觉/动效/银河页与官网目录未动。

- 2026-12-21 完成 macOS Apple Silicon 跨平台代码准备与双端 CI/发版工作流前置：实现 Unix 进程组控制（`job.rs`）、macOS 系统代理读取（`scutil --proxy`）、`ps` 占用检测、macOS GUI 搜索路径与五款 CLI/Antigravity `darwin_arm64` 清单适配、`/usr/bin/open` 浏览器打开，新增 `tauri.macos.conf.json`、`ci.yml` 与 `release.yml`（双端 `.exe`/`.dmg` + `SHA256SUMS.txt` 草稿），并修复 `generate-summaries.yml` 的 `secrets` 条件语法缺陷。本机 3 份 YAML 校验、65 项离线单测与 Windows 正式包回归全通过；macOS 真机编译与 CLI 路径实测待切至 M1 Mac 验证。

- 2026-12-21 R5 闭环：完成 Windows x64 NSIS 正式安装包配置、身份定型（`me.captainxq.orbit` / `orbit.exe`）、版本校验/哈希脚本与防锁覆盖升级钩子，产出 `0.1.0` 正式包（零 VC++ 运行库依赖，内置 WebView2 可见引导器）。离线 62 项测试、本机非提权五段真 NSIS 自动化实测（中文空格路径安装、0.1.1 覆盖升级保设置、只读目录启动、保留/清空双分支卸载且不碰用户 CLI 配置与旧预览目录）及船长本机双击实装正常打开均已通过，证据存 `.tmp/r5/Orbit-R5.md`。未另建独立系统账户与缺 WebView2 裸机验证。

- 2026-12-21 R4 本机 Windows x64 预览验收通过，可进入 R5 制作安装包，暂不公开分发。64 项测试通过，另实测中文空格目录下 OpenCode 2.6.5 → 2.6.6、Kimi Code 2.10.0 → 2.10.1、占用重试、代理恢复、强制退出重开、下载卡住后中止、三款配置恢复及只读保护。日常 12 个路径前后比对一致。高刷默认动效进程组 CPU 约 2.8%–3.1%，减弱约 0.1%。本机证据存于 .tmp/r4/Orbit-R4.md。仍待干净标准账户安装卸载、原生三款升级、长时间资源验收和线上摘要工作流验证。

- 2026-12-21 发布审计 R3 完成手动代理与自动绕过规则修复、按工具暂停队列、清空缓存失效保护与同版本摘要复查。摘要脚本分工具处理失败，保留已有有效文件。前端 21 项、Rust 34 项、生成脚本 7 项通过，跳过 2 项联网测试。Windows 预览已重建。本机回环测试验证手动代理与直连，Edge 模拟验证晚到摘要和原文、同版更新及清空后手动重读。WebView2 隔离前缀复测重启恢复通过。未运行真实联网升级，未修改或触发 CI/CD，摘要部署条件仍待处理。

- 2026-12-21 发布审计 R2 已绑定单次更新标识，Windows 进程组覆盖预检、安装与子进程清理。中止失败或超时可重试，退出后复核，重启时本机状态不明则保留待复核标记。前端 16 项、Rust 32 项、摘要 6 项通过，跳过 2 项联网测试。隔离进程验证父退子留、进程组关闭与预检超时，模拟界面验证失败重试和复核。Windows 预览已重建，WebView2 用隔离 Kimi 样例和预置中断记录实测退出重开。未中断真实安装，仍待联网隔离升级验收。

- 2026-12-21 发布审计 R1 已修复 Kimi 重复表、Codex 空缓存覆盖、OpenCode 空对象丢注释及常见凭证漏遮盖。三款上下文面板支持确认恢复上一版。同目录明文备份可能含密钥，避免分享。前端 13 项、摘要 6 项、Rust 28 项通过，跳过 2 项联网测试。独立样例通过 Python tomllib 复验。Windows 预览已重建，Edge 模拟桥接验证三款恢复、取消及拦截复制内容。未进行真实升级或日常配置写入。中止与重启复核见 R2。

- 2026-12-21 将 feat/deep-space 的 P0 至 P2 视觉增量合入 main 工作区，保留下载心跳、中止复核与代理兼容改动。桌面预览已重建，前端 13 项、Rust 24 项离线测试及隔离桌面交互回归通过，批量成功和失败用模拟数据验证，未触发真实升级。

- 2026-12-21 完成更新下载抗卡死与兼容性加固（未 commit）：新增双线程流式脱敏心跳（`ping`/`live:` 1 秒节流，消除大包下载误报停滞）与静默 ≥45s/运行 ≥60s 浮现的受控进程树中止逃生口（`taskkill /T /F` + 强制复核本机版本）；补全大小写代理变量透传；npm 公共镜像源（如 npmmirror）在未覆写私有作用域时当次临时走官方源且不改 `.npmrc`；顺手修复代理切换后 `Notes.tsx` 未清空摘要重试状态的问题。前端 9 项、摘要脚本 6 项、Rust 24 项离线单测、联网摘要单测及预览版重建全通过；隔离桌面回归（`.tmp/desktop-CM7CL3/`）前四段（冲突隔离、dry-run 复核、新版设置页代理恢复、2.6.6 2B 中文摘要实渲染）通过，切「当前版 v2.6.5」拉 GitHub 原文时因共享代理 IP 额度耗尽中止，待额度/节点恢复后补跑完后半段批量升级。

- 2026-12-21 完成第一梯队能力、设置页方案 1 重构、Antigravity 日志接入与 Codex 查版免限流：重构 `Notes.tsx` 为 2B 分节呼吸轨并收紧 `generate-summaries.mjs` 提示词（五款全覆盖，Antigravity 接入 `antigravity.google/docs/changelog.md` 及官网滞后诚实提示）；左下角改为「常规 / 关于」独立分栏设置页；落地恒星页三家原地上下文管理（Codex 独立目录与「复制给 Agent 配置」、OpenCode 无损 JSONC、Kimi Code 保钩子 TOML）；Codex 查最新版改走官网 `HEAD /releases/latest` 跳转头避开 GitHub 匿名限流。离线单测、联网空跑与桌面预览版构建通过。

- 2026-12-21 接通真实中文更新摘要与「恒星 / 银河」顶栏：在私有仓配置阿里云百炼 `deepseek-v4.1-flash-1214` 密钥并通过 GitHub Actions 生成首批四款真中文摘要；通过 Cloudflare Pages 创建 `orbit-summaries` 项目并绑定 `https://orbit-data.captainxq.me`；客户端 `summaries.rs` 接入默认只读源（保留环境变量覆盖与静默回退）；同步升级工作流为每 2 小时写入 `summaries` 孤儿分支并直推 CF Pages；顶栏换为「恒星 / 银河」并去掉左侧冗余小标题。

- 2026-12-21 完成品牌换装：正式定名 **Orbit** 并落地 4C 尾迹星锚标志，更新 `mark.svg`、`src-tauri/icons/`（`icon.ico` / `icon.icns` / `icon.png`）、窗口标题、顶栏标志与文档。
- 2026-12-21 完成 UI 大幅视觉重构并同步至桌面预览版：确定纯深色单主题与「1A 丝滑天体引力 + 连页索引」方案，拆分 `src/BlackHole.tsx` 与 `src/Icons.tsx`，同步重构 `src/main.tsx`、`src/Notes.tsx`、`src/style.css` 与 `index.html`（去装饰英文小字、安装位置与历史收入底部轻注脚弹窗、失败自动展开执行记录与复制，清零侧栏压字、滚动条与 SVG 重复 ID 等前端债）；同步更新 `tests/desktop.mjs` 选择器与文档，离线单测、前端编译与桌面预览版构建通过（全流程联网隔离桌面回归待下一轮执行）。

- 2026-12-20 完成 M2.5→M3 基线收口与建仓：离线三件套（前端 8 项、摘要脚本 4 项、Rust 16 项）与去掉裸文本切换后的全流程隔离桌面回归（`.tmp/desktop-DrYKQZ/`）全部通过，并创建私有仓 `zhangxq0606-ctrl/cli-library` 作为双端同步基线。
- 2026-12-20 新增零依赖摘要生成脚本 `scripts/generate-summaries.mjs`（OpenAI 兼容接口、幂等跳过、`per_page=30` 兼容 Kimi 混杂标签）与 4 项离线单测，附默认仅手动触发的 GitHub Actions 模板；真实联网空跑 4 款全部命中。决定：生成端走海外 CI，国内云服务器仅按需做纯静态 JSON 镜像，不建实时调模型 API 后端。
- 2026-12-20 落地 M3 静态中文摘要契约与阅读视图（commit `7f760c6`）：`src-tauri/src/summaries.rs` 严校验 schema、版本、官方 `sourceUrl`、64 KB 上限及目录防越界；`src/Notes.tsx` 已砍掉易读性差的裸文本「官方原文」切换，无摘要时直接排版展示并只留官方发布页，有摘要时仅切换「中文摘要 / 官方日志」。前端 8 项、Rust 16 项及双主题样例预览通过（`.tmp/summary-preview/`），未重跑全流程 `tests/desktop.mjs`。
- 2026-12-20 修复更新成功/失败瞬态帧闪动（commit `30a016b`），同期核对三款原生 CLI 本机均已是最新。
- 2026-12-20 建立本地 Git 基线（commit `2fcd2cf`）并修补 3 项更新可靠性硬伤（commit `f7799a7`）：命令输出双线程尾部有界捕获并脱敏写入折叠「执行记录」；入口冲突保留只读本机版本并列明冲突来源、仅锁写入；Windows 静态代理支持分段格式、`localhost` 断连与 3xx/403/405 明确提示。离线与隔离桌面回归通过（`.tmp/desktop-EctKmX/`），模拟 Kimi node 进程真实占用拦截通过。
- 2026-12-20 此前已完成详情精简、本机更新历史折叠、单版按需读取官方日志与 GitHub 限流提示（`.tmp/desktop-cVb9eA/`、`.tmp/desktop-SRmV7Y/`、`.tmp/desktop-SEhcRQ/`）；[底座执行记录](goals/20261220-2136-foundation.md) 与 [计划](goals/PLAN.md) 已冻结；旧原型保存在 `.archive/delta-20261220/`。


