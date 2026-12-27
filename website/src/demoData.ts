import type { InstallPlan, Item, Library } from "@orbit/library";
import type { ToolId } from "@orbit/tools";
import { TOOL_IDS, TOOL_MAP } from "@orbit/tools";
import type {
  TrailDayRecord,
  TrailHourSlot,
  TrailsReport,
} from "@orbit/trailsModel";
import { localTodayIso } from "@orbit/trailsModel";
import { DEMO_TOOLS, type DemoChange, type DemoToolId } from "./data";

export type ExtraToolDetail = {
  channel: string;
  lead: string;
  changes: DemoChange[];
  downloadMb: number;
};

export const EXTRA_LATEST: Record<ToolId, string> = {
  codex: DEMO_TOOLS.codex.latest,
  claude: DEMO_TOOLS.claude.latest,
  agy: DEMO_TOOLS.agy.latest,
  opencode: DEMO_TOOLS.opencode.latest,
  kimi: DEMO_TOOLS.kimi.latest,
  pi: "1.12.0",
  copilot: "1.0.129",
  gemini: "0.74.1",
  qwen: "0.32.0",
  minimax: "0.9.2",
  qoder: "1.2.6",
  openclaw: "2026.12.22",
  hermes: "1.1.1",
};

export const EXTRA_DETAIL: Record<ToolId, ExtraToolDetail> = {
  codex: { channel: "原生安装", lead: DEMO_TOOLS.codex.lead, changes: DEMO_TOOLS.codex.changes, downloadMb: DEMO_TOOLS.codex.downloadMb },
  claude: { channel: "原生安装", lead: DEMO_TOOLS.claude.lead, changes: DEMO_TOOLS.claude.changes, downloadMb: DEMO_TOOLS.claude.downloadMb },
  agy: { channel: "原生安装", lead: DEMO_TOOLS.agy.lead, changes: DEMO_TOOLS.agy.changes, downloadMb: DEMO_TOOLS.agy.downloadMb },
  opencode: { channel: "npm · 用户级", lead: DEMO_TOOLS.opencode.lead, changes: DEMO_TOOLS.opencode.changes, downloadMb: DEMO_TOOLS.opencode.downloadMb },
  kimi: { channel: "npm · 用户级", lead: DEMO_TOOLS.kimi.lead, changes: DEMO_TOOLS.kimi.changes, downloadMb: DEMO_TOOLS.kimi.downloadMb },
  pi: {
    channel: "npm · 用户级",
    lead: "多模型终端智能体底座，技能与扩展包加载路径更稳定。",
    changes: [
      { kind: "feat", text: "**扩展包加载** 支持按项目目录隔离加载技能与提示词模板。" },
      { kind: "fix", text: "**终端兼容** 改善 Windows 下流式输出换行渲染。" },
    ],
    downloadMb: 12.4,
  },
  copilot: {
    channel: "npm · 用户级",
    lead: "与 GitHub Issue、PR 工作流衔接更紧，会话内任务委派响应更快。",
    changes: [
      { kind: "feat", text: "**工作流衔接** 支持在会话内直接引用 Issue 与 PR 上下文。" },
      { kind: "perf", text: "**启动响应** 优化会话初始化与模型列表拉取。" },
    ],
    downloadMb: 18.6,
  },
  gemini: {
    channel: "npm · 用户级",
    lead: "多模态理解与长上下文沙箱执行改进，GEMINI.md 分层加载更准。",
    changes: [
      { kind: "feat", text: "**上下文分层** 优化多层目录下 GEMINI.md 的加载优先级。" },
      { kind: "fix", text: "**沙箱稳定** 修复部分命令在受限沙箱中的权限提示循环。" },
    ],
    downloadMb: 21.3,
  },
  qwen: {
    channel: "npm · 用户级",
    lead: "子智能体并发调度与 MCP 工具调用稳定性提升。",
    changes: [
      { kind: "feat", text: "**MCP 工具** 支持按会话动态开关 MCP 服务。" },
      { kind: "fix", text: "**长任务** 修复超长任务中断后状态恢复异常。" },
    ],
    downloadMb: 17.5,
  },
  minimax: {
    channel: "npm · 用户级",
    lead: "兼顾国内外区域直连与长程执行，自更新流程更顺畅。",
    changes: [
      { kind: "perf", text: "**连接稳定性** 优化长流式响应下的连接保活。" },
      { kind: "fix", text: "**自更新** 改进 Windows 下更新后二进制定位。" },
    ],
    downloadMb: 15.1,
  },
  qoder: {
    channel: "npm · 用户级",
    lead: "多模态理解与工程任务编排增强，仓库索引速度提升。",
    changes: [
      { kind: "perf", text: "**仓库索引** 大型工作区首次索引耗时降低。" },
      { kind: "fix", text: "**终端渲染** 修复窄窗口下表格换行重叠。" },
    ],
    downloadMb: 23.8,
  },
  openclaw: {
    channel: "npm · 用户级",
    lead: "多工具与自动化协作网关稳定性更新，定时任务队列更可靠。",
    changes: [
      { kind: "feat", text: "**自动化编排** 支持跨会话任务结果自动汇总。" },
      { kind: "fix", text: "**网关重连** 修复网络抖动后网关偶发断连。" },
    ],
    downloadMb: 26.2,
  },
  hermes: {
    channel: "官方脚本",
    lead: "修复移动端网关登录鉴权，并合并近期 45 项主分支改进。",
    changes: [
      { kind: "fix", text: "**登录修复** 修复 Hermes Mobile 对 v1.1.0 网关登录失败的问题。" },
      { kind: "change", text: "**版本节奏** 跨桌面、CLI 与容器渠道统一发布窗口。" },
    ],
    downloadMb: 28.4,
  },
};

export function getExtraDetail(id: ToolId) {
  return EXTRA_DETAIL[id];
}

export function initialInstalledVersions(): Partial<Record<ToolId, string>> {
  const out: Partial<Record<ToolId, string>> = {};
  for (const id of ["codex", "claude", "agy", "opencode", "kimi"] as DemoToolId[]) {
    out[id] = DEMO_TOOLS[id].current;
  }
  return out;
}

export function buildInitialLibrary(versions: Partial<Record<ToolId, string>>): Library {
  const entries = TOOL_IDS.map((id) => {
    const v = versions[id];
    const item: Item = {
      id,
      local: v
        ? {
            version: v,
            path: `/Users/dev/.orbit-demo/bin/${TOOL_MAP[id].command}`,
            channel: id === "codex" || id === "claude" || id === "agy" ? "native" : "npm",
          }
        : undefined,
      remote: { version: EXTRA_LATEST[id], checked: Date.now() },
      fresh: true,
      skip: "",
      phase: "",
    };
    return [id, item] as const;
  });
  return Object.fromEntries(entries) as Library;
}

export const DEMO_PLANS: Partial<Record<ToolId, InstallPlan>> = Object.fromEntries(
  TOOL_IDS.map((id) => {
    const native = id === "codex" || id === "claude" || id === "agy" || id === "hermes";
    return [
      id,
      {
        supported: true,
        channel: native ? "manual" : "npm",
        pinVersion: false,
        label: native ? TOOL_MAP[id].defaultChannel : "npm · 用户级",
        targetDir: "~/.local/bin",
      },
    ];
  }),
);

export const DEMO_SUMMARIES: Record<string, { version: string; tldr: string; changes: { kind: string; text: string }[] } | null> =
  Object.fromEntries(
    TOOL_IDS.map((id) => {
      const d = EXTRA_DETAIL[id];
      const v = EXTRA_LATEST[id];
      return [`${id}@${v}@auto`, { version: v, tldr: d.lead, changes: d.changes }];
    }),
  );

// Deterministic 90-day token ledger for StarTrails demo (clearly labeled sample data in UI).
const MODEL_BY_TOOL: Partial<Record<ToolId, string>> = {
  codex: "gpt-5.3-codex",
  claude: "claude-sonnet-4-6",
  agy: "gemini-3-pro",
  opencode: "claude-sonnet-4-6",
  kimi: "kimi-k2-thinking",
  qwen: "qwen3-coder-plus",
};

const PROJECTS = [
  { name: "orbit", weight: 0.42 },
  { name: "dotfiles", weight: 0.22 },
  { name: "captain-dash", weight: 0.18 },
  { name: "server-ops", weight: 0.12 },
  { name: "~", weight: 0.06 },
];

function pickProject(seed: number): string {
  const r = ((seed * 9301 + 49297) % 233280) / 233280;
  let acc = 0;
  for (const p of PROJECTS) {
    acc += p.weight;
    if (r <= acc) return p.name;
  }
  return PROJECTS[0].name;
}

function pseudo(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function createDemoTrailsReport(): TrailsReport {
  const todayIso = localTodayIso();
  const [ty, tm, td] = todayIso.split("-").map(Number);
  const baseUtc = Date.UTC(ty, tm - 1, td);
  const tools: { id: ToolId; base: number; weight: number }[] = [
    { id: "codex", base: 2_600_000, weight: 1 },
    { id: "claude", base: 3_400_000, weight: 1.2 },
    { id: "agy", base: 1_500_000, weight: 0.85 },
    { id: "opencode", base: 1_200_000, weight: 0.7 },
    { id: "kimi", base: 900_000, weight: 0.55 },
  ];

  const records: TrailDayRecord[] = [];
  const hourly: TrailHourSlot[] = [];

  for (let offset = 89; offset >= 0; offset--) {
    const dt = new Date(baseUtc - offset * 86_400_000);
    const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
    const weekday = dt.getUTCDay();
    const weekendFactor = weekday === 0 || weekday === 6 ? 0.52 : 1;
    // Gentle upward trend in recent weeks + natural oscillation
    const trend = 0.72 + (89 - offset) * 0.0055;

    for (let ti = 0; ti < tools.length; ti++) {
      const t = tools[ti];
      const jitter = 0.35 + pseudo(offset * 31 + ti * 17) * 1.45;
      const active = pseudo(offset * 7 + ti * 53) > 0.12 ? 1 : 0;
      if (!active) continue;
      const total = Math.round(t.base * weekendFactor * trend * jitter);
      const cacheRead = Math.round(total * 0.66);
      const input = Math.round(total * 0.22);
      const output = Math.round(total * 0.09);
      const cacheWrite = total - cacheRead - input - output;
      const sessions = Math.max(1, Math.round(jitter * 4 + ti * 0.6));
      const turns = sessions * Math.round(14 + pseudo(offset + ti * 9) * 20);
      const project = pickProject(offset * 19 + ti * 11);

      records.push({
        date: iso,
        tool: t.id,
        model: MODEL_BY_TOOL[t.id] || "default",
        project,
        input,
        output,
        cacheRead,
        cacheWrite,
        turns,
        sessions,
      });

      // Hourly curve peaking at 15:00 and 21:00-23:00
      const weights = Array.from({ length: 24 }, (_, h) => {
        const peakA = Math.exp(-Math.pow(h - 15, 2) / 14) * 1.4;
        const peakB = Math.exp(-Math.pow(h - 22, 2) / 10) * 1.6;
        const small = h >= 8 && h <= 12 ? 0.22 : 0.03;
        return (peakA + peakB + small) * (0.7 + pseudo(offset * 97 + h * 13 + ti) * 0.6);
      });
      const wSum = weights.reduce((a, b) => a + b, 0);
      for (let h = 0; h < 24; h++) {
        const tok = Math.round((total * weights[h]) / wSum);
        if (tok > 0) {
          hourly.push({
            date: iso,
            hour: h,
            tool: t.id,
            project,
            total: tok,
            sessions: 1,
          });
        }
      }
    }
  }

  return {
    generatedAt: Date.now(),
    scanMs: 38,
    cacheHits: 412,
    parsedFiles: 1268,
    tokenTools: tools.map((t) => t.id),
    activityTools: [...tools.map((t) => t.id), "gemini"],
    records,
    hourly,
  };
}
