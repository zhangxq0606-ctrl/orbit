---
lifecycle: normal-development
foundation: complete
active_goal: null
work_status: active
last_verified: 2026-12-20
---
# M2.5 · 更新可靠性与交互

Windows 桌面快捷方式「CLI Library 预览」已指向 src-tauri/target/preview/release/cli-library.exe。ab 与默认 release 目录为旧构建。未开启新 Goal。

## 下一步

在独立环境验证 Codex、Claude Code、Antigravity 原生升级，以及代理中断和意外退出。macOS 待 M1 Mac 实测。M3 包含中文摘要、发现、安装卸载及分发前打磨。

## 最近完成

- 2026-12-20 落地 M3 第一步（按需中文摘要客户端契约与阅读视图，未接公网部署）：新增 `src-tauri/src/summaries.rs`（校验 schema、版本、官方 `sourceUrl`、64 KB 上限及目录防越界；通过 `CLI_LIBRARY_SUMMARY_DIR` / `CLI_LIBRARY_SUMMARY_URL` 受控读取，默认无源时静默回退官方日志），前端 `src/Notes.tsx` 移除易读性差的裸文本「官方原文」切换——无摘要时直接排版展示并只留官方发布页，有摘要时仅提供「中文摘要 / 官方日志」切换（命中摘要时不自动请求 GitHub），并附两份本地验收样例（`tests/fixtures/summaries/`）。前端 8 项、Rust 16 项单测与浅/深双主题预览验收通过（证据在 `.tmp/summary-preview/`）。
- 2026-12-20 失败瞬态帧修复已提交（commit `30a016b`）；可靠性修补已提交（commit `f7799a7`）。
- 2026-12-20 建立本地 Git 初始基线（commit `2fcd2cf`，排除 `.tmp/`、`.archive/` 等临时与归档目录）。
- 2026-12-20 修补 3 项更新可靠性硬伤：更新命令（含原生三款与 npm）改为双线程尾部有界捕获输出，失败或未达目标时经脱敏（剥离 ANSI、隐去凭证值/账密/用户目录）写入折叠「执行记录」；入口冲突保留只读本机版本展示并在「安装位置」列出冲突入口，仅锁写入；Windows 静态系统代理支持 `http=`/`https=` 分段格式与 `localhost` 断连探测，3xx 跳转和主包探测拒绝（403/405）给出明确中文提示（仍保持禁用自动重定向）。
- 2026-12-20 无害只读预检完成：本机 `codex` 0.179.0、`claude` 2.1.353、`agy` 1.6.1 均在预期标准路径且无 PATH 冲突；确认 `codex update` 涉及托管后台服务、`claude update|upgrade` 无额外更新参数、`agy update --help` 返回非零且无说明；6 个官方版本源均直返 HTTP 200 无重定向。
- 2026-12-20 离线测试前端 7 项（新增入口冲突只读与异常中断重启标记用例）、Rust 12 项（新增脱敏诊断、尾截断、分协议代理与模拟 Kimi node 进程真实占用拦截用例）全通过。重建 Windows 预览包并跑通隔离桌面回归（OpenCode 2.6.5 → 2.6.6、Kimi 2.10.0 → 2.10.1、冲突保留只读版本并禁写、dry-run 未达目标、代理恢复与离线缓存），证据在 `.tmp/desktop-EctKmX/`。未触及日常安装，三款原生工具仍待受控/实机更新验证。
- 2026-12-20 精简详情，已安装项移除常驻指南和厂商副标题。本机更新历史收进安装位置。移除历史发布列表及批量请求，按需读当前版与最新版，保留官方原文和发布页。
- Windows 构建、前端 5 项、Rust 8 项离线测试通过。五款实机只读检查、Codex 原文、Google 日志入口、GitHub 限流提示及恢复后复查通过。证据在 .tmp/desktop-cVb9eA/ 和 .tmp/desktop-SRmV7Y/。
- 隔离桌面验证 OpenCode 2.6.5 → 2.6.6、Kimi 2.10.0 → 2.10.1 串行升级通过。覆盖版本切换、原文、安装指引、折叠记录、冲突、版本未变、代理恢复与离线缓存。证据在 .tmp/desktop-SEhcRQ/。本轮未另跑 Rust 联网隔离用例，未写入日常安装。
- 此前已验证排序、阅读位置、键盘和主题切换。三款原生工具的真实写入升级、以及真实运行中强制异常退出恢复仍待实测（隔离进程占用检测与启动中断标记核对已通过）。

- 2026-12-20 [底座执行记录](goals/20261220-2136-foundation.md) 与 [计划](goals/PLAN.md) 已冻结。Windows OpenCode 2.6.5 → 2.6.6 隔离升级和异常验证通过。
- 2026-12-20 旧原型保存在 .archive/delta-20261220/。


