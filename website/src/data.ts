import pkg from "../../package.json";
import { ORBIT_CHANGELOG } from "@orbit/changelog";
import type { ToolId } from "@orbit/tools";

export { ORBIT_CHANGELOG };
export const APP_VERSION = pkg.version;

export const REPO_URL = "https://github.com/zhangxq0606-ctrl/orbit";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const ISSUES_URL = `${REPO_URL}/issues`;
export const TAG_DOWNLOAD_BASE = `${REPO_URL}/releases/download/v${APP_VERSION}`;

export const DOWNLOADS = {
  windows: {
    label: "Windows x64",
    short: "Windows",
    file: `Orbit_${APP_VERSION}_x64-setup.exe`,
    url: `${TAG_DOWNLOAD_BASE}/Orbit_${APP_VERSION}_x64-setup.exe`,
    note: "Windows 10 / 11 · 用户级安装，免管理员权限",
  },
  macos: {
    label: "macOS Apple Silicon",
    short: "macOS",
    file: `Orbit_${APP_VERSION}_aarch64.dmg`,
    url: `${TAG_DOWNLOAD_BASE}/Orbit_${APP_VERSION}_aarch64.dmg`,
    note: "macOS 11+ (M 系列芯片) · 拖入应用程序即可",
  },
} as const;

export type DemoChange = {
  kind: "breaking" | "feat" | "perf" | "fix" | "change";
  text: string;
};

export type DemoTool = {
  id: ToolId;
  name: string;
  channel: string;
  current: string;
  latest: string;
  date: string;
  lead: string;
  changes: DemoChange[];
  downloadMb: number;
};

export const DEMO_TOOLS: Record<ToolId, DemoTool> = {
  codex: {
    id: "codex",
    name: "Codex",
    channel: "原生安装",
    current: "0.179.0",
    latest: "0.179.0",
    date: "2026.12.21",
    lead: "多步任务执行提速，独立模型清单与沙箱权限校验进一步加固。",
    changes: [
      {
        kind: "feat",
        text: "**独立模型目录** 支持在 `config.toml` 顶层挂载独立模型清单，自由调校各模型上下文上限。",
      },
      {
        kind: "perf",
        text: "**工具并发执行** 同轮只读工具调用并行派发，长代码库检索耗时显著下降。",
      },
      {
        kind: "fix",
        text: "**Windows 路径修复** 解决深层工作区符号链接与中文目录在终端补全时的截断问题。",
      },
    ],
    downloadMb: 24.6,
  },
  claude: {
    id: "claude",
    name: "Claude Code",
    channel: "原生安装",
    current: "2.1.355",
    latest: "2.1.355",
    date: "2026.12.21",
    lead: "子代理协作与 Hook 生命周期更稳健，长会话自动压缩更平滑。",
    changes: [
      {
        kind: "feat",
        text: "**便携式 Hook 规范** 完整支持 `PreToolUse` 与 `PostToolUse` 参数改写与权限回显。",
      },
      {
        kind: "fix",
        text: "**CRLF 差异渲染** 修复 Windows 换行符文件在终端行内 diff 中高亮错位的问题。",
      },
      {
        kind: "fix",
        text: "**会话恢复** 断线重连后保留草稿输入，避免意外丢失正在编辑的多行提示词。",
      },
    ],
    downloadMb: 31.2,
  },
  agy: {
    id: "agy",
    name: "Antigravity",
    channel: "原生安装",
    current: "1.6.1",
    latest: "1.6.2",
    date: "2026.12.22",
    lead: "远程会话支持 `/rewind` 随时回退，同轮最多 16 路并行工具调用大幅提速。",
    changes: [
      {
        kind: "breaking",
        text: "**权限收紧** `ask` 规则优先级高于已保存的 `allow`，严控敏感操作放行边界。",
      },
      {
        kind: "feat",
        text: "**远程回退** `--remote-agent` 支持 `/rewind` 与双击 `Esc` 回退对话并保留草稿。",
      },
      {
        kind: "perf",
        text: "**16 路并发加速** 同轮只读工具并行执行，个人账号多图/PDF 媒体上限提升至 64 MiB。",
      },
      {
        kind: "fix",
        text: "**文件防误删** 模型漏填替换内容时自动拒绝对话编辑，同时保持 CRLF 换行不变。",
      },
    ],
    downloadMb: 19.4,
  },
  opencode: {
    id: "opencode",
    name: "OpenCode",
    channel: "npm · 用户级",
    current: "2.6.5",
    latest: "2.6.6",
    date: "2026.12.21",
    lead: "多模型切换与 JSONC 压缩策略更稳，修复高并发流式输出截断。",
    changes: [
      {
        kind: "feat",
        text: "**缓冲比例细调** `compaction.buffer` 支持百分比与 token 精细控制触发时机。",
      },
      {
        kind: "perf",
        text: "**冷启动加速** 精简插件预加载路径，终端首次唤醒延迟降低约 30%。",
      },
      {
        kind: "fix",
        text: "**代理兼容** 修正自定义反代网关在长上下文流式响应中的连接复用异常。",
      },
    ],
    downloadMb: 16.8,
  },
  kimi: {
    id: "kimi",
    name: "Kimi Code",
    channel: "npm · 用户级",
    current: "2.10.2",
    latest: "2.10.2",
    date: "2026.12.21",
    lead: "优化 `kimi upgrade` 自动升级稳定性，长输出预留空间调控更精准。",
    changes: [
      {
        kind: "feat",
        text: "**循环控制参数** `[loop_control]` 支持灵活调节压缩触发比例与输出安全余量。",
      },
      {
        kind: "fix",
        text: "**升级路径修复** 修复 Windows 环境下带空格用户目录的自升级路径转义问题。",
      },
    ],
    downloadMb: 14.2,
  },
};

export const TRUST_RULES = [
  {
    num: "01",
    title: "只认官方渠道与真实复核",
    lead: "不走野路子镜像，更新结束必重查本机真实版本。",
    detail:
      "沿用各 CLI 原始安装渠道（原生自更新器、官方脚本、Homebrew、WinGet 与用户级 npm，兼容 Windows nvm-windows / fnm / 自定义前缀）；绝不把退出码 0 当成成功。",
  },
  {
    num: "02",
    title: "冲突与占用主动拦截",
    lead: "CLI 正在运行或存在多份同名入口，立刻停写并指明位置。",
    detail:
      "动手前先扫描进程树与全部 PATH 入口；发现终端正在执行任务或多版本并存时保持只读并列明冲突路径，绝不强杀或覆盖你的工作现场。",
  },
  {
    num: "03",
    title: "原地无损调校，绝不碰密钥",
    lead: "保留原文件注释与钩子，改完不满意当场一键撤回。",
    detail:
      "Codex 仅读写独立模型目录不碰 config.toml；OpenCode 无损修补 JSONC 保留行尾注释；Kimi 保钩子写入 TOML。跨进程文件锁 + 原子替换，绝不读取或上传任何 API Key。",
  },
  {
    num: "04",
    title: "零账号、零遥测、纯本机运行",
    lead: "打开即用，卸载本体绝不碰你的个人配置目录。",
    detail:
      "查版、测速、更新全部从本机直连官方源（内置本机纯透传回环测速代理，不解密 TLS）；无云端账号，无遥测上报，源码 MIT 协议完全公开可审计。",
  },
] as const;
