import pkg from "../../package.json";
import { ORBIT_CHANGELOG } from "@orbit/changelog";

export { ORBIT_CHANGELOG };
export const APP_VERSION = pkg.version;

export const REPO_URL = "https://github.com/zhangxq0606-ctrl/orbit";
export const RELEASES_URL = `${REPO_URL}/releases`;
export const ISSUES_URL = `${REPO_URL}/issues`;
export const TAG_DOWNLOAD_BASE = `${REPO_URL}/releases/download/v${APP_VERSION}`;

export const DOWNLOADS = {
  windows: {
    short: "Windows",
    arch: "x64",
    url: `${TAG_DOWNLOAD_BASE}/Orbit_${APP_VERSION}_x64-setup.exe`,
    note: "Win 10 / 11 · 免管理员权限",
  },
  macos: {
    short: "macOS",
    arch: "Apple Silicon",
    url: `${TAG_DOWNLOAD_BASE}/Orbit_${APP_VERSION}_aarch64.dmg`,
    note: "macOS 11+ · 拖入应用程序",
  },
} as const;

export type DemoChange = {
  kind: "breaking" | "feat" | "perf" | "fix" | "change";
  text: string;
};

export type DemoToolId = "codex" | "claude" | "agy" | "opencode" | "kimi";

export const DEMO_TOOL_IDS: readonly DemoToolId[] = [
  "codex",
  "claude",
  "agy",
  "opencode",
  "kimi",
] as const;

export type DemoTool = {
  id: DemoToolId;
  name: string;
  channel: string;
  current: string;
  latest: string;
  date: string;
  lead: string;
  changes: DemoChange[];
  downloadMb: number;
};

export const DEMO_TOOLS: Record<DemoToolId, DemoTool> = {
  codex: {
    id: "codex",
    name: "Codex",
    channel: "原生安装",
    current: "0.179.0",
    latest: "0.180.0",
    date: "2026.12.26",
    lead: "`codex exec` 与 `review` 支持推理强度等参数，并改进审批、MCP 任务与导出修复。",
    changes: [
      {
        kind: "feat",
        text: "**推理参数** `codex exec` 与 `codex review` 支持 `--effort`，本地运行另支持 `--verbosity` 与 `--reasoning-summary`。",
      },
      {
        kind: "feat",
        text: "**执行控制** 本地 `codex exec` 可直接设置服务层级、审批审阅者、网页搜索与记忆读取。",
      },
      {
        kind: "feat",
        text: "**MCP 任务** 可跟踪长时间运行的 MCP 任务至完成，并在 TUI 与 `codex exec` 显示实时进度。",
      },
      {
        kind: "fix",
        text: "**导出修复** 修复历史仅部分加载时 `/export` 静默遗漏消息的问题。",
      },
    ],
    downloadMb: 24.6,
  },
  claude: {
    id: "claude",
    name: "Claude Code",
    channel: "原生安装",
    current: "2.1.355",
    latest: "2.1.358",
    date: "2026.12.26",
    lead: "改进 Windows 自动模式对 Git Bash 中 `rm` 命令的安全检查，权限边界控制更细。",
    changes: [
      {
        kind: "change",
        text: "**自动模式检查** Windows 下自动模式会检查 Git Bash 中目标未显式写出的 `rm`（如 `cd out && rm -rf *`）。",
      },
      {
        kind: "feat",
        text: "**权限边界** 自动模式下的路径越界与管道拼接写入触发更明确的风险拦截与解释。",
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
    latest: "1.6.4",
    date: "2026.12.26",
    lead: "新增终端标题与无头会话显示设置，收紧插件与 MCP 安全校验，修复多处会话问题。",
    changes: [
      {
        kind: "breaking",
        text: "**嵌套深度** 本地会话子代理默认最大嵌套深度由 10 降为 5，超限的 `invoke_subagent` 调用将报错。",
      },
      {
        kind: "feat",
        text: "**终端标题** `/config` 新增 `Terminal Title`（默认关闭），可在标签页显示状态、会话名与项目。",
      },
      {
        kind: "feat",
        text: "**无头会话** 新增 `Show Headless Sessions` 设置，控制 `-p` 等无头运行是否出现在 `/resume` 与 Agent View。",
      },
      {
        kind: "fix",
        text: "**会话与提示** 修复多处会话恢复与提示渲染异常。",
      },
    ],
    downloadMb: 19.4,
  },
  opencode: {
    id: "opencode",
    name: "OpenCode",
    channel: "npm · 用户级",
    current: "2.6.5",
    latest: "2.6.7",
    date: "2026.12.25",
    lead: "核心扩展模型目录与多云登录方式，并下线三项实验功能、提升 shell 输出上限。",
    changes: [
      {
        kind: "breaking",
        text: "**实验功能下线** 移除 `env_secrets`、`idle_compaction` 和 `wait` 三项实验开关。",
      },
      {
        kind: "feat",
        text: "**多云决策** `decision()` 与 `decisions` 支持 Azure OpenAI 和 Google Vertex AI，复用现有认证配置。",
      },
      {
        kind: "change",
        text: "**输出上限** Code Mode 的 `tools.shell` 输出上限提高到 1 MiB，并取消行数限制。",
      },
      {
        kind: "fix",
        text: "**运行修复** `opencode run` 遇排队提示未被唤醒时，经 2 秒宽限后不再挂起。",
      },
    ],
    downloadMb: 16.8,
  },
  kimi: {
    id: "kimi",
    name: "Kimi Code",
    channel: "npm · 用户级",
    current: "2.10.2",
    latest: "2.11.0",
    date: "2026.12.26",
    lead: "新增 ACP 中途引导、独立模型审批复核与插件 Git 安装，并退役旧版 WaitFor 工具。",
    changes: [
      {
        kind: "breaking",
        text: "**退役 WaitFor** 新会话不再注册 `WaitFor`，等待与读取输出统一由 `TaskOutput` 承担。",
      },
      {
        kind: "feat",
        text: "**审批复核** 实验性 `auto_review` 由独立模型复核 Bash 与 MCP 调用，直接拦截明确拒绝项。",
      },
      {
        kind: "feat",
        text: "**ACP 中途引导** `kimi acp` 支持在运行中的回合内直接注入后续消息。",
      },
      {
        kind: "feat",
        text: "**插件 Git 安装** `/plugins install` 支持 Git 仓库及 GitHub/GitLab monorepo 子目录地址。",
      },
    ],
    downloadMb: 14.2,
  },
};

export const TRUST_RULES = [
  {
    title: "只认官方渠道与真实复核",
    lead: "不走野路子镜像，更新结束必重查本机真实版本。",
    detail:
      "沿用各 CLI 原始安装渠道（原生自更新器、官方脚本、Homebrew、WinGet 与用户级 npm，兼容 Windows nvm-windows / fnm / 自定义前缀）；绝不把退出码 0 当成成功。",
  },
  {
    title: "冲突与占用主动拦截",
    lead: "CLI 正在运行或存在多份同名入口，立刻停写并指明位置。",
    detail:
      "动手前先扫描进程树与全部 PATH 入口；发现终端正在执行任务或多版本并存时保持只读并列明冲突路径，绝不强杀或覆盖你的工作现场。",
  },
  {
    title: "原地无损调校，绝不碰密钥",
    lead: "保留原文件注释与钩子，改完不满意当场一键撤回。",
    detail:
      "Codex 仅读写独立模型目录不碰 config.toml；OpenCode 无损修补 JSONC 保留行尾注释；Kimi 保钩子写入 TOML。跨进程文件锁 + 原子替换，绝不读取或上传任何 API Key。",
  },
  {
    title: "零账号、零遥测，用量账本不出本机",
    lead: "打开即用，星轨只读扫描，不上传 Token 或对话正文。",
    detail:
      "星轨账本纯本地只读解析，缓存中的路径经 SHA-256 脱敏且不落明文；查版与更新从本机直连官方源（内置纯透传测速代理，不解密 TLS），无云端账号、无遥测上报。",
  },
] as const;
