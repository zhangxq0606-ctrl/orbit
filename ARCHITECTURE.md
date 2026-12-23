# 架构与实现边界

## 当前运行结构

桌面端采用 Tauri 2 与系统 WebView，避免随每个应用分发浏览器内核。React、TypeScript 和 Vite 负责界面，Rust 管理进程与网络。代价是两端渲染差异需要真机复核。

- [深空背景](src/space) 使用本地 WebP 星空、颗粒和五款行星扇区。[行星组件](src/Horizon.tsx) 响应系统减弱动效偏好、窗口焦点和可见性。[样式](src/style.css) 采用单层静态行星贴图与柔和切换幅度，常态仅轻收左缘并保持中下部亮度，展开更新说明时通过 `.horizon` 的 `--limb-fade` 遮罩压暗表面、保住外圈大气亮弧；切换时仅保留进出两层，失焦暂停动画与画布，系统减弱模式保留静态星景。背景、地平线与黑洞不跟随指针；[天体画布](src/BlackHole.tsx) 裁回右上局部（`560×480`）并离屏缓存静态光子环与吸积盘骨架，窗口隐藏或切入设置页 1.2 秒后自动缩容释放 Canvas 显存缓冲。
- [更新轨道](src/updateOrbit.ts) 只读取当前工具状态，复用黑洞画布。未跳过的可用版本与排队任务显示彗星，实际执行时向内收拢并保持绕行，不表示百分比。复核成功或失败时分别播放一次吸入光波或琥珀色扰动。切换工具、隐藏窗口和系统减弱动效时不补播历史结果。
- [交互动效](src/interaction.ts) 按当前可见位置重定向侧栏指示器，刷新旋转绑定实际检查状态。全量手动检查触发单次光波。原生折叠区通过 CSS 渐进增强，减弱模式直接切换；顶栏聚焦单核品牌与全局操作，不再保留未成型的「银河」占位。
- [界面](src/main.tsx) 采用纯深色单主题的连页索引，启动期由隐藏预布尺寸窗口与 0.45 秒同画布星轨揭幕协同避免最大化白屏闪动；配合 [工具注册表](src/tools.ts)、[容错存储](src/storage.ts)、[天体画布](src/BlackHole.tsx)（右上局部画布，按真实时间步长归一化 60fps 基准防高刷超速，滚动淡出由 CSS 变量直驱零重渲染，静默遵循系统减弱动效偏好）与 [图标模块](src/Icons.tsx)（五款官方精确矢量标志与单例 SVG 渐变定义）。详情页按需挂载当前选中项（内存保留滚动与更新说明展开态），1 秒更新计时器与网速波形收口至 [遥测组件](src/components/PulseBox.tsx)，结构化脱敏诊断收口至 [诊断抽屉](src/components/DiagDrawer.tsx)（本地占用等自明拦截不展开冗余抽屉），路径、历史与受控卸载收口至 [信息弹窗](src/components/InfoModal.tsx)（可卸载渠道底部明确标注「路径、历史与卸载」），应用内更新交互收口至 [更新弹窗](src/components/AppUpdateModal.tsx)（发现新版时顶栏 `Orbit` 旁直接显示零层 `新版 vX.Y.Z ↑` 入口，设置页星盘中心同步显示 `v当前 → 最新`），顶层包裹 [错误边界](src/components/ErrorBoundary.tsx) 防异常缓存白屏。更新说明由 [阅读组件](src/Notes.tsx) 以杂志双栏（短领词自动左栏对齐、无框柔底等宽命令、放大图例）渲染中文摘要，选中未跳过的待更新 CLI 时自动展开，`最新版 / 当前版` 切换排在标题行右侧顶替日期（单版本仍显示日期）；左下角由 [独立设置页](src/SettingsPage.tsx) 以光学天体环绕星盘承载网络连接、开源仓库、多版本更新日志与电影扉页式「关于 Orbit」；详情页更新说明下方由 [上下文面板](src/ContextPanel.tsx) 原地管理三款原生支持工具的窗口与压缩参数（Codex 已挂载时自动静默补齐新模型缓存，OpenCode / Kimi 支持一键恢复默认，所有写操作仅在当次成功反馈旁提供即时撤回）。
- [任务管理](src/library.ts) 并行读、串行写，统一编排更新、一键官方安装与受控卸载（安装/卸载结束后自动继续消费排队任务，中止或失败后均重新复核本机状态）。排队任务可撤出，执行中允许切换详情；跨主版本与 Codex 排除在批量更新外，逐项确认。队列运行、切换间隙与暂停态均向后端同步关窗保护，失败清理与队列网络复查解耦防竞态；结构化日志固定 24 小时制时间戳。
- [桌面桥接](src-tauri/src/main.rs) 开放窗口显形、本机检测、版本查询、单版原文、更新、受控安装与卸载（[生命周期模块](src-tauri/src/lifecycle.rs)）、应用新版本提醒与下载校验安装（[应用更新模块](src-tauri/src/app_updater.rs)）、代理检测、队列关窗态同步、受限官方页面（严格 URL 校验并在 Unix 回收子进程）及三款 CLI 的上下文读写与单步恢复命令；版本缓存原子写入 `cache/` 子目录，并向 `logs/orbit.log` 落盘脱敏滚动诊断日志。[工具目录](src-tauri/src/catalog.rs) 收口五款 CLI 元信息与按平台区分的 npm 入口路径；[子进程与脱敏](src-tauri/src/process.rs) 统一进程组运行、CSI/OSC 控制符清洗与流式脱敏。[上下文引擎](src-tauri/src/context.rs) 依托 [配置存储](src-tauri/src/config_store.rs)（统一用户目录、跨进程锁覆盖读写与单步恢复、Unix 保留 `0600` 权限与锁死 `.orbit-undo`、UTF-8 BOM 兼容、首次写入失败清理孤儿备份）与 [无损 JSONC](src-tauri/src/jsonc.rs)（兼容 BOM、保持行尾注释归属、拦截目标路径重复键并支持无损删键恢复默认）受控读写三家配置，Codex 体检统一使用 `toml_edit`。[写入保护](src-tauri/src/safety.rs) 用本地文件锁防多实例写入，macOS 通过 `ps comm` 与带空格边界前缀检测占用，Windows 同时比对原始与规范化路径（兼容 8.3 短路径与目录联接）并对无权读路径的同名提权进程保守拦截。
- [应用更新模块](src-tauri/src/app_updater.rs) 实现免签名、SHA-256 校验的半自动应用内更新：按当前平台（Windows `_x64-setup.exe` / macOS `_aarch64.dmg`）从 GitHub Releases 流式下载至暂存文件（`SHA256SUMS.txt` 上限 64 KB，安装包上限 120 MB），核对哈希通过后再原子落位，复用已校验本地缓存并支持随时取消；校验通过后 Windows 拉起安装向导并退出，macOS 唤起 DMG 并附一键放行命令。
- [更新引擎](src-tauri/src/engine.rs) 覆盖 Windows x64 与 macOS Apple Silicon 常见渠道（原生二进制、官方脚本、npm、WinGet 与 Homebrew），Windows 兼容默认 `%APPDATA%\npm` 及 `nvm-windows` / `fnm` / 自定义 `npm_config_prefix` 等用户级全局目录（严格核验官方包目录归属并拒绝系统目录与孤立假入口），明确区分官方已发版但 WinGet/Homebrew 仓库尚未收录的情况；HTTP 重试基于结构化瞬态错误且响应体积统一做 `limit + 1` 显式判超限。更新与安装共用 [流量计量](src-tauri/src/meter.rs)（`127.0.0.1:0`，每次生成随机 `Proxy-Authorization` 口令校验、剥离鉴权头与强制短连接防 120 秒假死、单条隧道结束即注销句柄防累积、退出/中止时即时切断全部存量隧道、拦截回环 SSRF）。
- [网络](src-tauri/src/network.rs) 内置 5 秒 TTL 系统代理探测缓存与按路由键复用的共享 HTTP 客户端（另有大文件下载专用客户端），自动模式读取环境变量并补齐 Windows `ProxyOverride` 与 macOS `ExceptionsList` 系统绕过列表；手动回环 HTTP 端口优先于环境绕过列表，直连禁用客户端代理并向子进程传入 `NO_PROXY=*`。官方版本请求禁用自动重定向；设置页连通性诊断并行探测 `registry.npmjs.org/-/ping` 与 `HEAD github.com`。
- [桌面测试](tests/desktop.mjs) 在 .tmp 新建独立 APPDATA、PATH、WebView2 数据与 npm 前缀，安装两款旧版。仅测试进程使用回环调试，点击更新前核对两个目标的路径。

## 已接入渠道

- Codex 通过 `HEAD https://github.com/openai/codex/releases/latest` 的跳转头严格校验 `rust-v` 稳定版本（不走限流的 GitHub REST API，不自动跟随跳转）。支持 Windows 原生程序与 npm 渠道、macOS Homebrew 与原生渠道。
- Claude Code 查询 downloads.claude.ai 发布渠道，读取用户设置的 stable 或 latest（缺省 latest）。支持双端原生程序与 `@anthropic-ai/claude-code` npm 全局安装（`alt_npm`，`bin/claude.exe`）、Windows WinGet（未装时一键安装默认首选）与 macOS Homebrew 渠道。
- Antigravity 查询 Google 对应平台（Windows amd64 / macOS darwin_arm64）清单，支持原生程序与 macOS Homebrew 渠道，原文与中文摘要统一读取官方仓库 `google-antigravity/antigravity-cli` 发布标签。
- OpenCode 2 与 Kimi Code 支持用户级 npm 目录（核对官方源与作用域），并在 macOS 同时支持官方脚本与 Homebrew 渠道。原文分别读取 anomalyco/opencode 和 MoonshotAI/kimi-code 的 CLI 发布标签。

Windows x64 使用[独立进程组](src-tauri/src/job.rs)（Job Object），macOS/Unix 使用 POSIX 独立进程组（`process_group(0)` + `kill(-pgid, SIGKILL)`）。Windows 命令挂起创建、加入组后再恢复执行，确认主进程退出且组内无活动进程后收尾，关闭组句柄时系统清理剩余进程。检查系统代理每次限 3 秒，版本及占用检查各 8 秒，npm 源检查 12 秒。安装命令限 15 分钟，中止后等退出最多 4 秒，读流收尾每路最多 1 秒。中止接口 5 秒无回执或受理后 8 秒仍未确认退出时恢复重试入口。

写入前记下待核对版本，重新打开或手动检查时先核对本机安装，不自动续写。安装缺失或入口冲突时保留记录，能确认版本时再写入历史并清除待复核标记。中止不会撤销安装程序已完成的写入。单项失败后按队列中各工具的 HTTPS 版本源核对本地代理。仅暂停确认受断连影响的项，其余按原顺序继续。探测异常不新增暂停，手动恢复时仍无法核实的项保留暂停。

[更新说明](src-tauri/src/releases.rs) 仅在用户展开或切换且没有对应缓存时读取：优先拉取云端预清洗原文 `/raw/<tool>/<version>.json`（由摘要站托管，免 HTML 解析且可在 CI 热修），未命中时回退免限流 GitHub `releases.atom`（上限 1.5 MB），再对超出 Atom 最近 10 条的历史版本回退单版标签页 HTML 提取；实体解码改为按 ASCII 字节扫描，避免多字节字符切片越界。每次写入仅缓存当前版与最近查到的版本。原文读取失败不改变版本检查结果。

[中文摘要](src-tauri/src/summaries.rs) 定义纯静态单版 JSON 契约（`schema: 1`，按工具与精确版本寻址，摘要限 64 KB、预清洗原文 `/raw/<tool>/<version>.json` 限 256 KB，均校验 `sourceUrl` 须与官方发布页完全一致，覆盖全部五款 CLI）。客户端不内置密钥，也不允许界面传入任意摘要 URL，仅在 Rust 侧按优先级读取受控环境变量 `CLI_LIBRARY_SUMMARY_DIR`（绝对路径且防越界，用于本地验收）、`CLI_LIBRARY_SUMMARY_URL`（仅 https 或本机回环，禁用重定向；传 `off`/`none` 可显式关闭）或内置默认只读地址 `https://orbit-data.captainxq.me`（Cloudflare Pages 托管）。缺失、断网或校验失败时静默回退排版后的官方日志；命中摘要时以 2B 分节呼吸轨呈现，底部仅留唯一官方发布页入口（不设页内英文切换）。

[阅读缓存](src/notesCache.ts) 为每次挂载建立请求作用域，并将请求去重与失败冷却提升至组件外按工具、版本和代理共享。切换代理或版本卸载后丢弃旧结果，原文与摘要共用这一规则。中文摘要按本机成功获取时间计，2 小时后在下次检查或展开时后台复验，旧缓存无时间戳时同样复验。失败保留已有内容，60 秒内不重复尝试同一版本。

独立生成端 [generate-summaries.mjs](scripts/generate-summaries.mjs) 仅用 Node 内置能力，兼容任何 OpenAI 接口，默认幂等跳过已生成版本（支持 `--force` 强制重刷）。先优先请求 `/releases/latest`（单次响应上限 10 MB，仅 HTTP 404 时回退 `per_page=30` 列表）并落盘预清洗原文 `/raw/<tool>/<version>.json`（正文上限 180 KB），再经高信号 CLI 章节脱水（过滤 `Changelog` / `Documentation` / `Chores` / `Desktop` 等噪声，不动原文）按行截断后调模型生成摘要；逐工具独立处理来源、模型、校验和写入，区分永久与瞬时 HTTP 错误。每份 JSON 经校验后同目录临时写入再替换，输出不含上游正文的安全结构化诊断（`finish` / 长度 / 思考与 JSON 模式）与 GitHub Step Summary 报告。生成端默认 `max_tokens: 4096`（截断自动扩至 `8192`），阿里云百炼兼容端点默认传 `enable_thinking: false`（HTTP 400 自动依次回退去掉思考开关与 `response_format`），并按失败类型执行最多 3 级递进重试（截断缩输入扩上限、格式错关 JSON 模式加纠偏提示）；提示词收敛为 40 字内导语与 `**2~6字短领词**` 精炼一句（68 字内，零复读、去夸张词与开发者噪声，破坏性变更并入 `breaking` 条目、`riskNote` 固定空串）；由海外 GitHub Actions（[.github/workflows/generate-summaries.yml](.github/workflows/generate-summaries.yml)）每 30 分钟错峰（`7,37 * * * *`）调用仓库变量 `SUMMARY_MODEL` 指定的模型，先部署至 Cloudflare Pages（`orbit-summaries` / `orbit-data.captainxq.me`，`/*/*.json` 与 `/raw/*/*.json` 均设 24 小时边缘缓存）再推送独立孤儿分支 `summaries`，部分失败时仍先发布已成功项再由独立 `report-failures` 任务标红告警。

## 跨渠道设计边界与后续能力

新版独立选型。界面负责展示与操作，平台和渠道差异由适配层处理。

- **安装识别**。区分工具、实际安装和调用入口。多个入口指向同一安装时只更新一次，例如 T3 的两个 agy 入口。存在多份安装时保留各自来源，目标不明确时停止写入。
- **检查与执行**。按实际安装渠道查询版本，区分本地结果、缓存和本次查询。执行前复查目标与来源，调用官方支持的工具或原包管理器。执行后复核同一安装的版本，将命令结束与版本验证分开记录。
- **反馈契约**。按渠道提供可确认的运行状态，阶段、速度、进度、诊断和重试能力均可缺省。无可靠数据时不插值、不编造阶段。重试前核查上次任务是否结束及目标版本是否已生效。
- **发布说明**。按工具与发布版本关联官方发布页和单版中文摘要。生成端放在海外（如 GitHub Actions）预生成纯静态 JSON，国内云服务器按需仅作纯静态镜像托管，不设实时调模型后端 API；客户端独立访问官方来源，不提交本地配置、账号或执行日志。
- **可扩展与留白边界**。已通过声明式工具目录、统一渠道适配层、结构化错误/进度契约与前端按需挂载完成架构升级；第二主视图（未来在只读「星轨」或共享「卫星」间择一）仅保留扩展槽，不在本体体验未打穿前耦合进核心路径。
