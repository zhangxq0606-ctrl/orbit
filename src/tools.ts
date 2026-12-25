export type ToolId =
  | "codex"
  | "claude"
  | "agy"
  | "opencode"
  | "kimi"
  | "pi"
  | "copilot"
  | "gemini"
  | "qwen"
  | "minimax"
  | "qoder"
  | "openclaw"
  | "hermes";

export type ToolGroup = "global" | "china" | "agent";

export type PlanetSurface =
  | "codex"
  | "claude"
  | "agy"
  | "opencode"
  | "kimi"
  | "emerald"
  | "crimson"
  | "gold"
  | "sapphire";

export type CelestialPalette = {
  rgb: [number, number, number];
  sec: [number, number, number];
  hex: string;
  multi?: boolean;
};

export type ToolMeta = {
  id: ToolId;
  name: string;
  vendor: string;
  group: ToolGroup;
  command: string;
  defaultChannel: string;
  channels: string;
  desc: string;
  surface: PlanetSurface;
  hue?: number;
  palette: CelestialPalette;
};

export const TOOL_GROUPS: readonly { id: "all" | ToolGroup; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "global", label: "海外大厂" },
  { id: "china", label: "国产主力" },
  { id: "agent", label: "开源与智能体" },
] as const;

export const TOOL_REGISTRY: readonly ToolMeta[] = [
  {
    id: "codex",
    name: "Codex",
    vendor: "OpenAI",
    group: "global",
    command: "codex",
    defaultChannel: "原生安装",
    channels: "原生 · npm · Homebrew",
    desc: "OpenAI 官方终端编程助手，支持本地与云端沙箱协作",
    surface: "codex",
    palette: { rgb: [224, 234, 248], sec: [135, 214, 255], hex: "#E2ECF8" },
  },
  {
    id: "claude",
    name: "Claude Code",
    vendor: "Anthropic",
    group: "global",
    command: "claude",
    defaultChannel: "原生安装",
    channels: "WinGet · npm · Homebrew · 原生",
    desc: "Anthropic 官方终端编程助手，擅长深度代码理解与长程重构",
    surface: "claude",
    palette: { rgb: [251, 138, 52], sec: [254, 212, 130], hex: "#FB923C" },
  },
  {
    id: "agy",
    name: "Antigravity",
    vendor: "Google",
    group: "global",
    command: "agy",
    defaultChannel: "原生安装",
    channels: "原生 · Homebrew",
    desc: "Google 命令行智能体，面向个人与高阶订阅的终端代理",
    surface: "agy",
    palette: {
      rgb: [72, 188, 255],
      sec: [54, 214, 152],
      hex: "#60C5FF",
      multi: true,
    },
  },
  {
    id: "opencode",
    name: "OpenCode",
    vendor: "开源社区",
    group: "agent",
    command: "opencode",
    defaultChannel: "npm · 用户级",
    channels: "npm · Homebrew · 原生",
    desc: "支持多模型与 LSP 的开源终端编程助手",
    surface: "opencode",
    palette: { rgb: [148, 163, 255], sec: [56, 189, 248], hex: "#A5B4FC" },
  },
  {
    id: "kimi",
    name: "Kimi Code",
    vendor: "月之暗面",
    group: "china",
    command: "kimi",
    defaultChannel: "npm · 用户级",
    channels: "npm · Homebrew · 原生",
    desc: "月之暗面终端编程助手，直连友好且擅长长上下文任务",
    surface: "kimi",
    palette: { rgb: [59, 142, 252], sec: [110, 230, 255], hex: "#60A5FA" },
  },
  {
    id: "pi",
    name: "Pi Coding Agent",
    vendor: "Earendil Works",
    group: "agent",
    command: "pi",
    defaultChannel: "npm · 用户级",
    channels: "npm · 原生",
    desc: "轻量可扩展的多模型终端智能体底座，支持技能与包扩展",
    surface: "emerald",
    palette: { rgb: [52, 211, 153], sec: [110, 231, 183], hex: "#34D399" },
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    vendor: "GitHub",
    group: "global",
    command: "copilot",
    defaultChannel: "npm · 用户级",
    channels: "npm · WinGet · Homebrew",
    desc: "GitHub 官方终端编程代理，原生衔接 Issue、PR 与工作流",
    surface: "sapphire",
    hue: 22,
    palette: { rgb: [129, 140, 248], sec: [192, 132, 252], hex: "#818CF8" },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    vendor: "Google",
    group: "global",
    command: "gemini",
    defaultChannel: "npm · 用户级",
    channels: "npm",
    desc: "Google 开源终端编程代理，支持 API Key 与企业 Code Assist",
    surface: "sapphire",
    palette: { rgb: [122, 167, 255], sec: [167, 139, 250], hex: "#7AA7FF" },
  },
  {
    id: "qwen",
    name: "Qwen Code",
    vendor: "阿里云通义",
    group: "china",
    command: "qwen",
    defaultChannel: "npm · 用户级",
    channels: "npm · Homebrew · 原生",
    desc: "通义千问开源终端编程助手，支持多模型、子智能体与 MCP",
    surface: "opencode",
    hue: 16,
    palette: { rgb: [167, 139, 250], sec: [129, 140, 248], hex: "#A78BFA" },
  },
  {
    id: "minimax",
    name: "MiniMax Code",
    vendor: "MiniMax",
    group: "china",
    command: "mcode",
    defaultChannel: "npm · 用户级",
    channels: "npm · 原生",
    desc: "MiniMax 官方终端编码代理，兼顾国内外区域直连与长程执行",
    surface: "crimson",
    palette: { rgb: [251, 113, 133], sec: [253, 164, 175], hex: "#FB7185" },
  },
  {
    id: "qoder",
    name: "Qoder CLI",
    vendor: "阿里云 Qoder",
    group: "china",
    command: "qodercli",
    defaultChannel: "npm · 用户级",
    channels: "npm · Homebrew · 原生",
    desc: "Qoder 终端编程智能体，支持多模态理解与工程任务编排",
    surface: "emerald",
    hue: 18,
    palette: { rgb: [45, 212, 191], sec: [103, 232, 249], hex: "#2DD4BF" },
  },
  {
    id: "openclaw",
    name: "OpenClaw",
    vendor: "开源社区",
    group: "agent",
    command: "openclaw",
    defaultChannel: "npm · 用户级",
    channels: "npm",
    desc: "高活跃度的开源自主 AI Agent 终端，支持多工具与自动化协作",
    surface: "crimson",
    hue: -14,
    palette: { rgb: [248, 113, 113], sec: [251, 146, 60], hex: "#F87171" },
  },
  {
    id: "hermes",
    name: "Hermes Agent",
    vendor: "Nous Research",
    group: "agent",
    command: "hermes",
    defaultChannel: "原生安装",
    channels: "原生安装 · 自更新",
    desc: "Nous Research 开源自主终端智能体，支持持久记忆与多模型接入",
    surface: "gold",
    palette: { rgb: [251, 191, 36], sec: [253, 224, 71], hex: "#FBBF24" },
  },
] as const;

export const TOOL_MAP: Record<ToolId, ToolMeta> = Object.fromEntries(
  TOOL_REGISTRY.map((t) => [t.id, t]),
) as Record<ToolId, ToolMeta>;

export const TOOL_IDS: ToolId[] = TOOL_REGISTRY.map((t) => t.id);

export const CELESTIAL_PALETTES: Record<ToolId, CelestialPalette> = Object.fromEntries(
  TOOL_REGISTRY.map((t) => [t.id, t.palette]),
) as Record<ToolId, CelestialPalette>;
