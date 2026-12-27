import { describe, expect, test } from "vitest";
import {
  buildTrailsView,
  formatExactTokens,
  formatTokens,
  type TrailsReport,
} from "./trailsModel";

const SAMPLE_REPORT: TrailsReport = {
  generatedAt: 1798200000,
  scanMs: 14,
  cacheHits: 12,
  parsedFiles: 2,
  tokenTools: [
    "codex",
    "claude",
    "opencode",
    "kimi",
    "pi",
    "copilot",
    "gemini",
    "qwen",
    "minimax",
    "qoder",
    "openclaw",
    "hermes",
  ],
  activityTools: ["agy"],
  records: [
    {
      date: "2026-12-23",
      tool: "codex",
      model: "gpt-6.2-sol",
      project: "cli-update",
      input: 100_000,
      output: 12_000,
      cacheRead: 300_000,
      cacheWrite: 0,
      turns: 10,
      sessions: 2,
    },
    {
      date: "2026-12-24",
      tool: "opencode",
      model: "deepseek-v4.1-flash",
      project: "cli-update",
      input: 400_000,
      output: 50_000,
      cacheRead: 200_000,
      cacheWrite: 0,
      turns: 18,
      sessions: 3,
    },
    {
      date: "2026-12-25",
      tool: "codex",
      model: "gpt-6.2-sol",
      project: "~",
      input: 50_000,
      output: 8_000,
      cacheRead: 150_000,
      cacheWrite: 0,
      turns: 6,
      sessions: 1,
    },
    {
      date: "2026-12-25",
      tool: "agy",
      model: "",
      project: "",
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      turns: 0,
      sessions: 4,
    },
  ],
  hourly: [
    { date: "2026-12-23", hour: 22, tool: "codex", project: "cli-update", total: 412_000, sessions: 2 },
    { date: "2026-12-24", hour: 23, tool: "opencode", project: "cli-update", total: 650_000, sessions: 3 },
    { date: "2026-12-25", hour: 22, tool: "codex", project: "~", total: 208_000, sessions: 1 },
  ],
};

describe("trailsModel", () => {
  test("formats token counts cleanly across scales", () => {
    expect(formatTokens(0)).toBe("0");
    expect(formatTokens(842)).toBe("842");
    expect(formatTokens(8_420)).toBe("8,420");
    expect(formatTokens(12_400)).toBe("1.24万");
    expect(formatTokens(1_270_000)).toBe("127万");
    expect(formatTokens(25_800_000)).toBe("2,580万");
    expect(formatTokens(258_000_000)).toBe("2.58亿");
    expect(formatTokens(258_431_902)).toBe("2.58亿");
    expect(formatTokens(2_450_000_000)).toBe("24.5亿");
    expect(formatExactTokens(258_431_902)).toBe("258,431,902 Tokens");
  });

  test("aggregates token tracks, project clusters, circadian hours, and cache rates", () => {
    const view = buildTrailsView(SAMPLE_REPORT, "7d", null, "2026-12-25");
    expect(view.dates.length).toBe(7);
    expect(view.totalTokens).toBe(1_270_000);
    expect(view.activeDays).toBe(3);
    expect(view.longestStreak).toBe(3);
    expect(view.currentStreak).toBe(3);
    expect(view.totalSessions).toBe(10);
    expect(view.cacheHitRate).toBeCloseTo(650_000 / 1_200_000, 4);
    expect(view.tracks.map((t) => t.id)).toEqual(["opencode", "codex"]);
    expect(view.tracks[1].cacheHitRate).toBeCloseTo(450_000 / 600_000, 4);
    expect(view.hourlyTotals[22]).toBe(620_000);
    expect(view.hourlyTotals[23]).toBe(650_000);
    expect(view.maxHourTotal).toBe(650_000);
    expect(view.projects.map((p) => p.label)).toEqual(["cli-update", "主目录 (~)"]);
    expect(view.projects[0].tools.map((t) => t.id)).toEqual(["opencode", "codex"]);
    expect(view.activityOnly).toEqual([
      { id: "agy", name: "Antigravity", hex: "#60C5FF", sessions: 4, activeDays: 1 },
    ]);
    expect(view.peakWindow?.title).toBe("深夜航行");
  });

  test("focusTool and focusProject slice metrics cleanly without losing legends", () => {
    const byTool = buildTrailsView(SAMPLE_REPORT, "7d", "codex", "2026-12-25");
    expect(byTool.tracks.length).toBe(2);
    expect(byTool.totalTokens).toBe(620_000);

    const byProject = buildTrailsView(SAMPLE_REPORT, "7d", null, "2026-12-25", "cli-update");
    expect(byProject.totalTokens).toBe(1_062_000);
    expect(byProject.projects.length).toBe(2);
    expect(byProject.tracks.length).toBe(2);
    // Circadian hourly totals must also filter by focusProject so hourly sum never exceeds project total
    expect(byProject.hourlyTotals[22]).toBe(412_000);
    expect(byProject.hourlyTotals[23]).toBe(650_000);
    expect(byProject.hourlyTotals.reduce((a, b) => a + b, 0)).toBe(1_062_000);
  });

  test("excludes tools without cache fields from cache gauges and global cache denominator", () => {
    const withNoCacheTool: TrailsReport = {
      ...SAMPLE_REPORT,
      records: [
        ...SAMPLE_REPORT.records,
        {
          date: "2026-12-25",
          tool: "hermes",
          model: "hermes-4",
          project: "cli-update",
          input: 1_000_000,
          output: 50_000,
          cacheRead: 0,
          cacheWrite: 0,
          turns: 8,
          sessions: 1,
        },
      ],
    };
    const view = buildTrailsView(withNoCacheTool, "7d", null, "2026-12-25");
    const hermesTrack = view.tracks.find((t) => t.id === "hermes");
    expect(hermesTrack?.cacheHitRate).toBeNull();
    // Global cache hit rate remains unaffected by hermes's 1M uncached input
    expect(view.cacheHitRate).toBeCloseTo(650_000 / 1_200_000, 4);
  });

  test("routes zero-token session-only tools to activityOnly instead of showing 0% tracks", () => {
    const withZeroTokenTool: TrailsReport = {
      ...SAMPLE_REPORT,
      activityTools: [],
      records: [
        ...SAMPLE_REPORT.records.filter((r) => r.tool !== "agy"),
        {
          date: "2026-12-25",
          tool: "qoder",
          model: "",
          project: "",
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          turns: 0,
          sessions: 5,
        },
      ],
    };
    const view = buildTrailsView(withZeroTokenTool, "7d", null, "2026-12-25");
    expect(view.tracks.map((t) => t.id)).toEqual(["opencode", "codex"]);
    expect(view.activityOnly.map((a) => a.id)).toEqual(["qoder"]);
    expect(view.activityOnly[0].sessions).toBe(5);
  });

  test("preserves multi-year history in 'all' range and counts zero-token sessions alongside token sessions", () => {
    const multiYear: TrailsReport = {
      ...SAMPLE_REPORT,
      activityTools: [],
      records: [
        {
          date: "2024-06-15",
          tool: "codex",
          model: "gpt-5",
          project: "legacy",
          input: 100_000,
          output: 20_000,
          cacheRead: 0,
          cacheWrite: 0,
          turns: 4,
          sessions: 2,
        },
        {
          date: "2026-12-25",
          tool: "codex",
          model: "gpt-6",
          project: "cli-update",
          input: 200_000,
          output: 30_000,
          cacheRead: 0,
          cacheWrite: 0,
          turns: 6,
          sessions: 3,
        },
        {
          date: "2026-12-24",
          tool: "codex",
          model: "",
          project: "cli-update",
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          turns: 0,
          sessions: 4,
        },
      ],
      hourly: [],
    };
    const view = buildTrailsView(multiYear, "all", null, "2026-12-25");
    expect(view.startDate).toBe("2024-06-15");
    expect(view.totalTokens).toBe(350_000);
    // 2 (2024) + 3 (token 2026-12-25) + 4 (zero-token 2026-12-24) = 9 sessions, 3 active days
    expect(view.totalSessions).toBe(9);
    expect(view.activeDays).toBe(3);
  });

  test("retains all projects beyond top 8 for filter stability and ranks peakWindow by real tokens first", () => {
    const records = Array.from({ length: 10 }, (_, i) => ({
      date: "2026-12-25",
      tool: "codex",
      model: "gpt-6",
      project: `proj-${i + 1}`,
      input: (10 - i) * 10_000,
      output: 1_000,
      cacheRead: 0,
      cacheWrite: 0,
      turns: 2,
      sessions: 1,
    }));
    const report: TrailsReport = {
      ...SAMPLE_REPORT,
      records,
      hourly: [
        // Hour 2 has 0 tokens but 20 activity sessions; hour 14 has real 500 tokens.
        { date: "2026-12-25", hour: 2, tool: "qoder", project: "", total: 0, sessions: 20 },
        { date: "2026-12-25", hour: 14, tool: "codex", project: "proj-1", total: 500, sessions: 1 },
      ],
    };
    const view = buildTrailsView(report, "7d", null, "2026-12-25", "proj-9");
    expect(view.projects.length).toBe(10);
    expect(view.projects.some((p) => p.key === "proj-9")).toBe(true);
    const full = buildTrailsView(report, "7d", null, "2026-12-25");
    expect(full.peakWindow?.startHour).toBeGreaterThanOrEqual(12);
    expect(full.peakWindow?.startHour).toBeLessThanOrEqual(14);
  });
});
