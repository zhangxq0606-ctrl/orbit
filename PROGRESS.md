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

- 2026-12-20 精简详情，已安装项移除常驻指南和厂商副标题。本机更新历史收进安装位置。移除历史发布列表及批量请求，按需读当前版与最新版，保留官方原文和发布页。
- Windows 构建、前端 5 项、Rust 8 项离线测试通过。五款实机只读检查、Codex 原文、Google 日志入口、GitHub 限流提示及恢复后复查通过。证据在 .tmp/desktop-cVb9eA/ 和 .tmp/desktop-SRmV7Y/。
- 隔离桌面验证 OpenCode 2.6.5 → 2.6.6、Kimi 2.10.0 → 2.10.1 串行升级通过。覆盖版本切换、原文、安装指引、折叠记录、冲突、版本未变、代理恢复与离线缓存。证据在 .tmp/desktop-SEhcRQ/。本轮未另跑 Rust 联网隔离用例，未写入日常安装。
- 此前已验证排序、阅读位置、键盘和主题切换。原生升级、真实占用拦截和异常退出恢复仍待实测。

- 2026-12-20 [底座执行记录](goals/20261220-2136-foundation.md) 与 [计划](goals/PLAN.md) 已冻结。Windows OpenCode 2.6.5 → 2.6.6 隔离升级和异常验证通过。
- 2026-12-20 旧原型保存在 .archive/delta-20261220/。


