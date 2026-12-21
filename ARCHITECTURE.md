# 架构与实现边界

## 当前运行结构

桌面端采用 Tauri 2 与系统 WebView，避免随每个应用分发浏览器内核。React、TypeScript 和 Vite 负责界面，Rust 管理进程与网络。代价是两端渲染差异需要真机复核。

- [深空背景](src/space) 使用本地 WebP 星空、颗粒和五款行星扇区。[行星组件](src/Horizon.tsx) 统一系统与手动减弱偏好、窗口焦点和可见性。[样式](src/style.css) 以等比扇区拼接模拟极轴自转，切换时仅保留进出两层，阅读时降低亮度。失焦暂停自转与画布，减弱模式保留静态星景。背景、地平线与黑洞不跟随指针，黑洞沿用原始粒子和星点，按显示刷新节奏绘制，无额外帧率上限。
- [更新轨道](src/updateOrbit.ts) 只读取当前工具状态，复用黑洞画布。未跳过的可用版本与排队任务显示彗星，实际执行时向内收拢并保持绕行，不表示百分比。复核成功或失败时分别播放一次吸入光波或琥珀色扰动。切换工具、隐藏窗口和减弱动效时不补播历史结果。
- [交互动效](src/interaction.ts) 按当前可见位置重定向侧栏指示器，刷新旋转绑定实际检查状态。全量手动检查触发单次光波。原生折叠区通过 CSS 渐进增强，减弱模式直接切换；银河尚未开放，导航下划线仅在预告期间临时移位。
- [界面](src/main.tsx) 采用纯深色单主题的连页索引，配合 [天体画布](src/BlackHole.tsx)（Canvas 2D 参数化吸积盘，支持设置内手动减弱动效与系统偏好）与 [图标模块](src/Icons.tsx)（单例 SVG 渐变定义）。每款工具的本机、缓存、实时查询与执行状态彼此独立；五个详情页叠放保留各自滚动位置。更新说明由 [阅读组件](src/Notes.tsx) 以 2B 分节呼吸轨渲染中文摘要，底部仅留唯一 `官方发布页 ↗`（无摘要时自动页内排版兜底官方日志）；左下角由 [独立设置页](src/SettingsPage.tsx) 聚合网络设置、偏好（减弱黑洞动效、清空摘要缓存）与关于 Orbit（含 2B 轨线内置更新日志）；恒星页内由 [上下文面板](src/ContextPanel.tsx) 原地管理三款原生支持工具的窗口与压缩参数；安装位置与更新历史收进底部轻注脚弹窗；失败时自动展开脱敏执行记录并支持一键复制。排序、选中项、跳过版本、执行历史、动效偏好与代理模式仅存本地。
- [任务管理](src/library.ts) 并行读、串行写。排队任务可撤出，执行中允许切换详情。跨主版本与 Codex 排除在批量更新外，逐项确认。失败不影响后续任务。手动重试前刷新本机与远端状态，只有仍符合相同更新条件才继续。
- [桌面桥接](src-tauri/src/main.rs) 开放本机检测、版本查询、单版原文、更新、代理检测、受限官方页面及三款 CLI 的上下文读写命令。界面不能传任意路径或命令。[上下文引擎](src-tauri/src/context.rs) 仅从用户主目录受控解析三家配置：Codex 原子读写 `~/.codex/model-catalog.json` 并只读体检 `~/.codex/config.toml`（绝不直改主配置，未挂载或存在全局覆盖时由前端生成含精确路径的 Agent 配置提示词）；OpenCode 以零依赖 JSONC 字节定位修补 `~/.config/opencode/opencode.jsonc`（无损保留注释与结构，写前反解析校验）；Kimi Code 以保节编辑更新 `~/.kimi-code/config.toml` 的 `[loop_control]`（完整保留既有 `[[hooks]]` 与注释）。[写入保护](src-tauri/src/safety.rs) 用本地文件锁防止同一用户下多实例同时写入。进程检查匹配可执行文件路径或 Kimi 入口命令行，无法覆盖所有包装器。更新期间拦截关闭并提示原因。缓存按工具保存版本与时间，不作为写入依据。
- [更新引擎](src-tauri/src/engine.rs) 仅启用 Windows x64 常见渠道。检查 PATH、安装位置、包装脚本、包元数据和实际版本。发现入口冲突时仍保留只读版本展示并标记冲突来源路径，仅阻止写入更新；WindowsApps 下 Codex 桌面内置程序单独排除。路径核对不能证明发行者身份。目标版本变化或原位置版本复核不符时不报成功。更新命令输出按尾部有界读取，失败或未达目标时经脱敏（隐去 ANSI、凭证值、URL 账密与用户目录）后通过 `diag:` 事件写入折叠执行记录，不污染主报错文案。
- [网络](src-tauri/src/network.rs) 自动模式优先继承已有代理环境，未配置时尝试 Windows 单地址或 `http=`/`https=` 分段静态代理（拒绝 socks/带路径/带账密配置）。支持直连与手动回环 HTTP 端口，仅对新进程传递设置。官方版本请求禁用自动重定向，遇到 3xx 明确提示已停止自动跟随；断连探测覆盖 `127.0.0.1` 与 `localhost`。诊断请求实际版本源，npm 额外检测主包响应头（区分 403/405 拒绝探测与 3xx 跳转），不能保证所有依赖、PAC 或外部工具都遵循同一代理。
- [桌面测试](tests/desktop.mjs) 在 .tmp 新建独立 APPDATA、PATH、WebView2 数据与 npm 前缀，安装两款旧版。仅测试进程使用回环调试，点击更新前核对两个目标的路径。

## 已接入渠道

- Codex 通过 `HEAD https://github.com/openai/codex/releases/latest` 的跳转头严格校验 `rust-v` 稳定版本（不走限流的 GitHub REST API，不自动跟随跳转）。用户本地 Programs/OpenAI/Codex/bin 下的原生程序调用 update，提示可能重启服务。
- Claude Code 查询 downloads.claude.ai 发布渠道。读取用户设置的 stable 或 latest，缺省 latest。用户 .local/bin 原生程序调用 update，不推断组织策略。
- Antigravity 查询 Google Windows amd64 清单，用户本地 agy/bin 原生程序调用 update，原文跳转官方日志。
- OpenCode 2 与 Kimi Code 使用用户级 npm 目录。核对官方源与作用域，要求标准 Program Files Node。按包名查询 npm latest 并指定版本更新至原前缀。原文分别读取 anomalyco/opencode 和 MoonshotAI/kimi-code 的 CLI 标签。

查询设超时，npm 限制网络请求重试。未设安装脚本整体超时或强制中断。写入前记下待核对版本，重新打开按实际安装检测，不自动续写。发生失败且确认选用的本地 IPv4 回环代理不通时暂停余项，等待手动恢复。

[更新说明](src-tauri/src/releases.rs) 仅在用户展开或切换且没有对应缓存时按标签查询 GitHub 单版发布（Codex / Claude Code / OpenCode / Kimi Code）或读取 Google 官方 Markdown 日志（`https://antigravity.google/docs/changelog.md` 中 `?tab=cli` 章节），校验版本、稳定状态和正文。每次写入仅缓存当前版与最近查到的版本，不请求发布列表。若 Google 官方日志滞后于客户端最新二进制版本，客户端如实提示并支持按需查看最近已收录版本（绝不冒充当前版）。GitHub 返回 403 或 429 且明确告知额度为零时，提示稍后重试。原文读取失败不改变版本检查结果。

[中文摘要](src-tauri/src/summaries.rs) 定义纯静态单版 JSON 契约（`schema: 1`，按工具与精确版本寻址，限 64 KB，校验 `sourceUrl` 须与官方发布页完全一致，现已覆盖全部五款 CLI，其中 Antigravity 额外维护 `agy/latest.json` 供官网滞后时按需展开）。客户端不内置密钥，也不允许界面传入任意摘要 URL，仅在 Rust 侧按优先级读取受控环境变量 `CLI_LIBRARY_SUMMARY_DIR`（绝对路径且防越界，用于本地验收）、`CLI_LIBRARY_SUMMARY_URL`（仅 https 或本机回环，禁用重定向；传 `off`/`none` 可显式关闭）或内置默认只读地址 `https://orbit-data.captainxq.me`（Cloudflare Pages 托管）。缺失、断网或校验失败时静默回退排版后的官方日志；命中摘要时以 2B 分节呼吸轨呈现，底部仅留唯一官方发布页入口（不设页内英文切换）。

独立生成端 [generate-summaries.mjs](scripts/generate-summaries.mjs) 仅用 Node 内置能力，兼容任何 OpenAI 接口，默认幂等跳过已生成版本（支持 `--force` 强制重刷），提示词收敛为 45 字内导语与 `**短领词**` 单句要点（破坏性变更并入 `breaking` 条目、不再底部复读 `riskNote`）；由海外 GitHub Actions（[.github/workflows/generate-summaries.yml](.github/workflows/generate-summaries.yml)）定时调用阿里云百炼 `deepseek-v4.1-flash-1214` 增量写入独立孤儿分支 `summaries` 并自动部署至 Cloudflare Pages（`orbit-summaries` / `orbit-data.captainxq.me`）。

## 跨渠道设计边界与后续能力

新版独立选型。界面负责展示与操作，平台和渠道差异由适配层处理。

- **安装识别**。区分工具、实际安装和调用入口。多个入口指向同一安装时只更新一次，例如 T3 的两个 agy 入口。存在多份安装时保留各自来源，目标不明确时停止写入。
- **检查与执行**。按实际安装渠道查询版本，区分本地结果、缓存和本次查询。执行前复查目标与来源，调用官方支持的工具或原包管理器。执行后复核同一安装的版本，将命令结束与版本验证分开记录。
- **反馈契约**。按渠道提供可确认的运行状态，阶段、速度、进度、诊断和重试能力均可缺省。无可靠数据时不插值、不编造阶段。重试前核查上次任务是否结束及目标版本是否已生效。
- **发布说明**。按工具与发布版本关联官方发布页和单版中文摘要。生成端放在海外（如 GitHub Actions）预生成纯静态 JSON，国内云服务器按需仅作纯静态镜像托管，不设实时调模型后端 API；客户端独立访问官方来源，不提交本地配置、账号或执行日志。
- **生态扩展**。未来按 Agent 与资源的关联支持双向查询，保留用户级和项目级来源。发现文件、已配置、已启用、运行正常分别需要独立证据。轨道只负责导航，不决定数据组织。
