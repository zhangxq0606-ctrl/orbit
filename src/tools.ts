export type ToolId = "codex" | "claude" | "agy" | "opencode" | "kimi";

export type CelestialPalette = {
  rgb: [number, number, number];
  sec: [number, number, number];
  hex: string;
  multi?: boolean;
};

export type ToolMeta = {
  id: ToolId;
  name: string;
  defaultChannel: string;
  desc: string;
  palette: CelestialPalette;
};

export const TOOL_REGISTRY: readonly ToolMeta[] = [
  {
    id: "codex",
    name: "Codex",
    defaultChannel: "原生安装",
    desc: "OpenAI 的终端编程助手",
    palette: { rgb: [224, 234, 248], sec: [135, 214, 255], hex: "#E2ECF8" },
  },
  {
    id: "claude",
    name: "Claude Code",
    defaultChannel: "原生安装",
    desc: "Anthropic 的终端编程助手",
    palette: { rgb: [251, 138, 52], sec: [254, 212, 130], hex: "#FB923C" },
  },
  {
    id: "agy",
    name: "Antigravity",
    defaultChannel: "原生安装",
    desc: "Google 的命令行智能体",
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
    defaultChannel: "npm · 用户级",
    desc: "支持多模型的开源编程工具",
    palette: { rgb: [148, 163, 255], sec: [56, 189, 248], hex: "#A5B4FC" },
  },
  {
    id: "kimi",
    name: "Kimi Code",
    defaultChannel: "npm · 用户级",
    desc: "月之暗面的终端编程助手",
    palette: { rgb: [59, 142, 252], sec: [110, 230, 255], hex: "#60A5FA" },
  },
] as const;

export const TOOL_MAP: Record<ToolId, ToolMeta> = Object.fromEntries(
  TOOL_REGISTRY.map((t) => [t.id, t]),
) as Record<ToolId, ToolMeta>;

export const TOOL_IDS: ToolId[] = TOOL_REGISTRY.map((t) => t.id);

export const CELESTIAL_PALETTES: Record<ToolId, CelestialPalette> = Object.fromEntries(
  TOOL_REGISTRY.map((t) => [t.id, t.palette]),
) as Record<ToolId, CelestialPalette>;
