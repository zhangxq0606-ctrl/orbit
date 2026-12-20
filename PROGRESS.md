---
lifecycle: normal-development
foundation: complete
active_goal: null
work_status: active
last_verified: 2026-12-20
---
# M2.5 → M3 · 更新可靠性、中文摘要与跨平台准备

本地 Git 分支 `main`，已关联 GitHub 私有仓 `zhangxq0606-ctrl/cli-library`（`origin`）。桌面快捷方式「CLI Library 预览」指向 `src-tauri/target/preview/release/cli-library.exe`（已同步最新构建；双击打开不带 `CLI_LIBRARY_SUMMARY_DIR`，按设计不显示本地验收样例）。未开启新 Goal。

## 下一步

1. **UI 大胆探索与重构**：先出 3 套视觉气质和空间结构差异明显的交互预览样稿（覆盖双主题、五款工具状态、批量队列、中文摘要与报错诊断，预留「发现」页顶部入口）；选定方向后拆模块落地并清零已知布局/体验债（侧栏矮窗压字、滚动条观感、macOS 字体与等宽数字回退、失败时折叠「执行记录」缺引导、Antigravity SVG 渐变 id 重复、弹窗点遮罩不关），同步回归 `tests/desktop.mjs`。
2. **真实中文摘要闭环**：在私有仓配置模型密钥并手动触发 `generate-summaries.yml` 生成第一批真中文摘要与静态托管（生成放海外 GitHub Actions，国内云服务器仅按需作纯静态 JSON 镜像），客户端实测真实加载与回退。
3. **macOS 跨平台代码准备与云端编译**：抽离 `engine.rs`、`safety.rs`、`main.rs`、`network.rs` 中的 Windows 专属路径/进程/代理与打开浏览器逻辑，补充 macOS arm64 编译自检 CI 模板。
4. **Mac 真机适配与「发现」轻量页**：切到 M1 Mac 逐项适配并实测五款 CLI 渠道与双端观感；随后补充精选 CLI 的只读「发现」页（暂不开放自动安装/卸载）。
5. **待外部条件就绪后验证**：三款原生 CLI 本机当前均已是最新（Codex 0.179.0、Claude Code 2.1.353、Antigravity 1.6.1），待发新版后实测真实升级与脱敏记录；真实进程强制异常退出恢复待实测。

## 最近完成

- 2026-12-20 完成 M2.5→M3 基线收口与建仓：离线三件套（前端 8 项、摘要脚本 4 项、Rust 16 项）与去掉裸文本切换后的全流程隔离桌面回归（`.tmp/desktop-DrYKQZ/`）全部通过，并创建私有仓 `zhangxq0606-ctrl/cli-library` 作为双端同步基线。
- 2026-12-20 新增零依赖摘要生成脚本 `scripts/generate-summaries.mjs`（OpenAI 兼容接口、幂等跳过、`per_page=30` 兼容 Kimi 混杂标签）与 4 项离线单测，附默认仅手动触发的 GitHub Actions 模板；真实联网空跑 4 款全部命中。决定：生成端走海外 CI，国内云服务器仅按需做纯静态 JSON 镜像，不建实时调模型 API 后端。
- 2026-12-20 落地 M3 静态中文摘要契约与阅读视图（commit `7f760c6`）：`src-tauri/src/summaries.rs` 严校验 schema、版本、官方 `sourceUrl`、64 KB 上限及目录防越界；`src/Notes.tsx` 已砍掉易读性差的裸文本「官方原文」切换，无摘要时直接排版展示并只留官方发布页，有摘要时仅切换「中文摘要 / 官方日志」。前端 8 项、Rust 16 项及双主题样例预览通过（`.tmp/summary-preview/`），未重跑全流程 `tests/desktop.mjs`。
- 2026-12-20 修复更新成功/失败瞬态帧闪动（commit `30a016b`），同期核对三款原生 CLI 本机均已是最新。
- 2026-12-20 建立本地 Git 基线（commit `2fcd2cf`）并修补 3 项更新可靠性硬伤（commit `f7799a7`）：命令输出双线程尾部有界捕获并脱敏写入折叠「执行记录」；入口冲突保留只读本机版本并列明冲突来源、仅锁写入；Windows 静态代理支持分段格式、`localhost` 断连与 3xx/403/405 明确提示。离线与隔离桌面回归通过（`.tmp/desktop-EctKmX/`），模拟 Kimi node 进程真实占用拦截通过。
- 2026-12-20 此前已完成详情精简、本机更新历史折叠、单版按需读取官方日志与 GitHub 限流提示（`.tmp/desktop-cVb9eA/`、`.tmp/desktop-SRmV7Y/`、`.tmp/desktop-SEhcRQ/`）；[底座执行记录](goals/20261220-2136-foundation.md) 与 [计划](goals/PLAN.md) 已冻结；旧原型保存在 `.archive/delta-20261220/`。


