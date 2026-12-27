import { TOOL_MAP, type ToolId } from "./tools";

export type TrailRange = "7d" | "30d" | "90d" | "all";

export type TrailDayRecord = {
  date: string;
  tool: string;
  model: string;
  project?: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  turns: number;
  sessions: number;
};

export type TrailHourSlot = {
  date: string;
  hour: number;
  tool: string;
  project?: string;
  total: number;
  sessions: number;
};

export type TrailsReport = {
  generatedAt: number;
  scanMs: number;
  cacheHits: number;
  parsedFiles: number;
  tokenTools: string[];
  activityTools: string[];
  records: TrailDayRecord[];
  hourly: TrailHourSlot[];
};

export type TrackSummary = {
  id: ToolId;
  name: string;
  hex: string;
  rgb: [number, number, number];
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheHitRate: number | null;
  total: number;
  share: number;
  sessions: number;
  turns: number;
  dailyTotals: number[];
  maxDaily: number;
};

export type ActivityOnlySummary = {
  id: ToolId;
  name: string;
  hex: string;
  sessions: number;
  activeDays: number;
};

export type ModelSummary = {
  model: string;
  tool: ToolId;
  hex: string;
  total: number;
  share: number;
  turns: number;
};

export type ProjectSummary = {
  key: string;
  label: string;
  total: number;
  share: number;
  sessions: number;
  turns: number;
  tools: { id: ToolId; hex: string; total: number }[];
};

export type DayColumn = {
  date: string;
  total: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  sessions: number;
  turns: number;
  segments: { tool: ToolId; hex: string; value: number }[];
};

export type PeakWindow = {
  startHour: number;
  endHour: number;
  label: string;
  title: string;
};

export type TrailsViewModel = {
  range: TrailRange;
  dates: string[];
  startDate: string;
  endDate: string;
  totalTokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheHitRate: number | null;
  activeDays: number;
  longestStreak: number;
  currentStreak: number;
  totalSessions: number;
  totalTurns: number;
  peakWindow: PeakWindow | null;
  hourlyTotals: number[];
  maxHourTotal: number;
  tracks: TrackSummary[];
  activityOnly: ActivityOnlySummary[];
  models: ModelSummary[];
  projects: ProjectSummary[];
  days: DayColumn[];
  maxDayTotal: number;
  hasAnyData: boolean;
};

function trimDecimal(v: string): string {
  return v.replace(/\.?0+$/, "");
}

function formatGroupedScaled(n: number): string {
  const [intPart, decPart] = n.toFixed(2).split(".");
  const intGrouped = Number(intPart).toLocaleString("en-US");
  const decTrimmed = decPart.replace(/0+$/, "");
  return decTrimmed ? `${intGrouped}.${decTrimmed}` : intGrouped;
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 100_000_000) return `${trimDecimal((n / 100_000_000).toFixed(2))}亿`;
  if (n >= 10_000) return `${formatGroupedScaled(n / 10_000)}万`;
  return Math.round(n).toLocaleString("en-US");
}

export function formatExactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 Tokens";
  return `${Math.round(n).toLocaleString("en-US")} Tokens`;
}

export function formatShortDate(date: string): string {
  if (!date || date.length < 10) return date;
  return `${date.slice(5, 7)}.${date.slice(8, 10)}`;
}

export function formatRangeDates(startDate: string, endDate: string): string {
  if (!startDate || !endDate) return "";
  const fmt = (d: string) => d.replace(/-/g, ".");
  return startDate === endDate ? fmt(endDate) : `${fmt(startDate)} – ${fmt(endDate)}`;
}

export function localTodayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysIso(iso: string, delta: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + delta));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function diffDaysIso(a: string, b: string): number {
  const pa = a.split("-").map(Number);
  const pb = b.split("-").map(Number);
  const ta = Date.UTC(pa[0], (pa[1] || 1) - 1, pa[2] || 1);
  const tb = Date.UTC(pb[0], (pb[1] || 1) - 1, pb[2] || 1);
  return Math.round((tb - ta) / 86_400_000);
}

function enumerateDates(start: string, end: string): string[] {
  // Generous 10-year safety cap so multi-year "all" ledgers are never truncated at 366 days.
  const span = Math.max(0, Math.min(3650, diffDaysIso(start, end)));
  const out: string[] = [];
  for (let i = 0; i <= span; i++) {
    out.push(addDaysIso(start, i));
  }
  return out;
}

function peakTitleForHour(startHour: number): string {
  if (startHour < 5) return "凌晨深空";
  if (startHour < 9) return "晨曦巡航";
  if (startHour < 12) return "上午巡航";
  if (startHour < 17) return "午后航段";
  if (startHour < 21) return "黄昏加速";
  return "深夜航行";
}

function isKnownTool(id: string): id is ToolId {
  return Object.prototype.hasOwnProperty.call(TOOL_MAP, id);
}

export function buildTrailsView(
  report: TrailsReport | null,
  range: TrailRange,
  focusTool: ToolId | null = null,
  today = localTodayIso(),
  focusProject: string | null = null,
): TrailsViewModel {
  const activitySet = new Set(report?.activityTools || []);
  const rawRecords = (report?.records || []).filter((r) => isKnownTool(r.tool));
  const rawHourly = (report?.hourly || []).filter((h) => isKnownTool(h.tool));

  const endDate = today;
  let startDate: string;
  if (range === "7d") {
    startDate = addDaysIso(endDate, -6);
  } else if (range === "30d") {
    startDate = addDaysIso(endDate, -29);
  } else if (range === "90d") {
    startDate = addDaysIso(endDate, -89);
  } else {
    const earliest = rawRecords.reduce(
      (min, r) => (r.date && (!min || r.date < min) ? r.date : min),
      "",
    );
    if (earliest && earliest <= endDate) {
      const span = diffDaysIso(earliest, endDate);
      startDate = span > 3650 ? addDaysIso(endDate, -3650) : earliest;
    } else {
      startDate = addDaysIso(endDate, -29);
    }
  }

  const dates = enumerateDates(startDate, endDate);
  const dateIdx = new Map<string, number>(dates.map((d, i) => [d, i]));

  const inWindowRecords = rawRecords.filter(
    (r) => r.date >= startDate && r.date <= endDate,
  );
  const inWindowHourly = rawHourly.filter(
    (h) => h.date >= startDate && h.date <= endDate,
  );

  // Separate activity-only records (zero token count) from token-bearing records
  const activityMap = new Map<ToolId, { sessions: number; days: Set<string> }>();
  const allTokenRecords: TrailDayRecord[] = [];
  for (const r of inWindowRecords) {
    const tool = r.tool as ToolId;
    const tok = r.input + r.output + r.cacheRead + r.cacheWrite;
    if (tok === 0) {
      if (r.sessions > 0) {
        const slot = activityMap.get(tool) || { sessions: 0, days: new Set<string>() };
        slot.sessions += r.sessions;
        slot.days.add(r.date);
        activityMap.set(tool, slot);
      }
      continue;
    }
    allTokenRecords.push(r);
  }

  const tokenToolIds = new Set<ToolId>(allTokenRecords.map((r) => r.tool as ToolId));
  const activityOnly: ActivityOnlySummary[] = Array.from(activityMap.entries())
    .filter(([id]) => !tokenToolIds.has(id) || activitySet.has(id))
    .map(([id, s]) => ({
      id,
      name: TOOL_MAP[id].name,
      hex: TOOL_MAP[id].palette.hex,
      sessions: s.sessions,
      activeDays: s.days.size,
    }))
    .filter((a) => a.sessions > 0)
    .sort((a, b) => b.sessions - a.sessions);

  // Project summaries (scoped by focusTool if set, kept stable when locking a project)
  const projRecords = focusTool
    ? allTokenRecords.filter((r) => r.tool === focusTool)
    : allTokenRecords;
  const projAgg = new Map<
    string,
    { total: number; sessions: number; turns: number; byTool: Map<ToolId, number> }
  >();
  let projTotalSum = 0;
  for (const r of projRecords) {
    const key = (r.project || "").trim();
    if (!key) continue;
    const tok = r.input + r.output + r.cacheRead + r.cacheWrite;
    if (tok <= 0 && r.sessions <= 0) continue;
    projTotalSum += tok;
    let slot = projAgg.get(key);
    if (!slot) {
      slot = { total: 0, sessions: 0, turns: 0, byTool: new Map() };
      projAgg.set(key, slot);
    }
    slot.total += tok;
    slot.sessions += r.sessions;
    slot.turns += r.turns;
    const tid = r.tool as ToolId;
    slot.byTool.set(tid, (slot.byTool.get(tid) || 0) + tok);
  }
  const projects: ProjectSummary[] = Array.from(projAgg.entries())
    .map(([key, s]) => ({
      key,
      label: key === "~" ? "主目录 (~)" : key,
      total: s.total,
      share: projTotalSum > 0 ? s.total / projTotalSum : 0,
      sessions: s.sessions,
      turns: s.turns,
      tools: Array.from(s.byTool.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([id, total]) => ({
          id,
          hex: TOOL_MAP[id].palette.hex,
          total,
        })),
    }))
    .sort((a, b) => b.total - a.total || b.sessions - a.sessions);

  const projectFilteredRecords = focusProject
    ? allTokenRecords.filter((r) => (r.project || "") === focusProject)
    : allTokenRecords;

  // Per-tool token summaries (respect focusProject so dial tracks reflect that project)
  const toolAgg = new Map<
    ToolId,
    {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      total: number;
      sessions: number;
      turns: number;
      daily: number[];
    }
  >();

  for (const r of projectFilteredRecords) {
    const tool = r.tool as ToolId;
    const tok = r.input + r.output + r.cacheRead + r.cacheWrite;
    const idx = dateIdx.get(r.date);
    let agg = toolAgg.get(tool);
    if (!agg) {
      agg = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
        sessions: 0,
        turns: 0,
        daily: new Array<number>(dates.length).fill(0),
      };
      toolAgg.set(tool, agg);
    }
    agg.input += r.input;
    agg.output += r.output;
    agg.cacheRead += r.cacheRead;
    agg.cacheWrite += r.cacheWrite;
    agg.total += tok;
    agg.sessions += r.sessions;
    agg.turns += r.turns;
    if (idx !== undefined) agg.daily[idx] += tok;
  }

  const allToolsTokenSum = Array.from(toolAgg.values()).reduce(
    (sum, a) => sum + a.total,
    0,
  );

  const tracks: TrackSummary[] = Array.from(toolAgg.entries())
    .filter(([, a]) => a.total > 0)
    .map(([id, a]) => {
      const denom = a.input + a.cacheRead;
      const hasCacheSignal = a.cacheRead > 0 || a.cacheWrite > 0;
      return {
        id,
        name: TOOL_MAP[id].name,
        hex: TOOL_MAP[id].palette.hex,
        rgb: TOOL_MAP[id].palette.rgb,
        input: a.input,
        output: a.output,
        cacheRead: a.cacheRead,
        cacheWrite: a.cacheWrite,
        cacheHitRate: hasCacheSignal && denom > 0 ? a.cacheRead / denom : null,
        total: a.total,
        share: allToolsTokenSum > 0 ? a.total / allToolsTokenSum : 0,
        sessions: a.sessions,
        turns: a.turns,
        dailyTotals: a.daily,
        maxDaily: a.daily.reduce((m, v) => (v > m ? v : m), 0),
      };
    })
    .sort((a, b) => b.total - a.total || b.sessions - a.sessions);

  const scopedTokenRecords = focusTool
    ? projectFilteredRecords.filter((r) => r.tool === focusTool)
    : projectFilteredRecords;

  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalSessions = 0;
  let totalTurns = 0;

  const dayColumns: DayColumn[] = dates.map((date) => ({
    date,
    total: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    sessions: 0,
    turns: 0,
    segments: [],
  }));
  const dayToolSums: Map<ToolId, number>[] = dates.map(() => new Map());
  const modelAgg = new Map<string, { model: string; tool: ToolId; total: number; turns: number }>();

  for (const r of scopedTokenRecords) {
    const tool = r.tool as ToolId;
    const tok = r.input + r.output + r.cacheRead + r.cacheWrite;
    input += r.input;
    output += r.output;
    cacheRead += r.cacheRead;
    cacheWrite += r.cacheWrite;
    totalSessions += r.sessions;
    totalTurns += r.turns;

    const idx = dateIdx.get(r.date);
    if (idx !== undefined) {
      const col = dayColumns[idx];
      col.total += tok;
      col.input += r.input;
      col.output += r.output;
      col.cacheRead += r.cacheRead;
      col.cacheWrite += r.cacheWrite;
      col.sessions += r.sessions;
      col.turns += r.turns;
      if (tok > 0) {
        dayToolSums[idx].set(tool, (dayToolSums[idx].get(tool) || 0) + tok);
      }
    }

    if (tok > 0 && r.model) {
      const key = `${tool}::${r.model}`;
      const existing = modelAgg.get(key) || {
        model: r.model,
        tool,
        total: 0,
        turns: 0,
      };
      existing.total += tok;
      existing.turns += r.turns;
      modelAgg.set(key, existing);
    }
  }

  const activeDayFlags = dayColumns.map((d) => d.total > 0 || d.sessions > 0);
  // Count zero-token activity sessions for ALL tools (including tools that also have token-bearing
  // sessions) so mixed sessions are never dropped from totalSessions, activeDays, or streaks.
  for (const r of inWindowRecords) {
    const tok = r.input + r.output + r.cacheRead + r.cacheWrite;
    if (tok !== 0 || r.sessions <= 0) continue;
    if (focusTool && r.tool !== focusTool) continue;
    if (focusProject && (r.project || "") !== focusProject) continue;
    totalSessions += r.sessions;
    const idx = dateIdx.get(r.date);
    if (idx !== undefined) {
      dayColumns[idx].sessions += r.sessions;
      activeDayFlags[idx] = true;
    }
  }

  const trackRank = new Map<ToolId, number>(tracks.map((t, i) => [t.id, i]));
  let maxDayTotal = 0;
  for (let i = 0; i < dayColumns.length; i++) {
    const col = dayColumns[i];
    if (col.total > maxDayTotal) maxDayTotal = col.total;
    col.segments = Array.from(dayToolSums[i].entries())
      .sort((a, b) => (trackRank.get(a[0]) ?? 99) - (trackRank.get(b[0]) ?? 99))
      .map(([tool, value]) => ({
        tool,
        hex: TOOL_MAP[tool].palette.hex,
        value,
      }));
  }

  const totalTokens = input + output + cacheRead + cacheWrite;
  // Global cache hit rate aggregates only tools that actually expose cache accounting,
  // avoiding tools without cache fields artificially dragging down the denominator.
  const cacheCapableTools = new Set<ToolId>(
    tracks.filter((t) => t.cacheHitRate !== null).map((t) => t.id),
  );
  let cacheEligibleIn = 0;
  let cacheEligibleRead = 0;
  for (const r of scopedTokenRecords) {
    if (cacheCapableTools.has(r.tool as ToolId)) {
      cacheEligibleIn += r.input;
      cacheEligibleRead += r.cacheRead;
    }
  }
  const cacheDenom = cacheEligibleIn + cacheEligibleRead;
  const cacheHitRate = cacheDenom > 0 ? cacheEligibleRead / cacheDenom : null;

  let activeDays = 0;
  let longestStreak = 0;
  let run = 0;
  for (const active of activeDayFlags) {
    if (active) {
      activeDays++;
      run++;
      if (run > longestStreak) longestStreak = run;
    } else {
      run = 0;
    }
  }
  let currentStreak = 0;
  for (let i = activeDayFlags.length - 1; i >= 0; i--) {
    if (activeDayFlags[i]) currentStreak++;
    else if (i === activeDayFlags.length - 1) continue;
    else break;
  }

  // 24-hour circadian totals & peak 3-hour window (respecting both focusTool and focusProject)
  // Always rank peak window by real tokens when any token data exists; fall back to session count only when zero tokens exist.
  const hourlyTotals = new Array<number>(24).fill(0);
  const hourlySessions = new Array<number>(24).fill(0);
  for (const h of inWindowHourly) {
    if (focusTool && h.tool !== focusTool) continue;
    if (focusProject && (h.project || "") !== focusProject) continue;
    if (h.hour >= 0 && h.hour < 24) {
      hourlyTotals[h.hour] += h.total;
      hourlySessions[h.hour] += h.sessions;
    }
  }
  const maxHourTotal = hourlyTotals.reduce((m, v) => (v > m ? v : m), 0);
  const scoreSource = maxHourTotal > 0 ? hourlyTotals : hourlySessions;
  let bestHour = -1;
  let bestScore = 0;
  for (let start = 0; start < 24; start++) {
    const sum =
      scoreSource[start] +
      scoreSource[(start + 1) % 24] +
      scoreSource[(start + 2) % 24];
    if (sum > bestScore) {
      bestScore = sum;
      bestHour = start;
    }
  }
  const peakWindow: PeakWindow | null =
    bestHour >= 0 && bestScore > 0
      ? {
          startHour: bestHour,
          endHour: (bestHour + 3) % 24,
          label: `${String(bestHour).padStart(2, "0")}:00–${String((bestHour + 3) % 24).padStart(2, "0")}:00`,
          title: peakTitleForHour(bestHour),
        }
      : null;

  const models: ModelSummary[] = Array.from(modelAgg.values())
    .sort((a, b) => b.total - a.total)
    .slice(0, 6)
    .map((m) => ({
      model: m.model,
      tool: m.tool,
      hex: TOOL_MAP[m.tool].palette.hex,
      total: m.total,
      share: totalTokens > 0 ? m.total / totalTokens : 0,
      turns: m.turns,
    }));

  return {
    range,
    dates,
    startDate,
    endDate,
    totalTokens,
    input,
    output,
    cacheRead,
    cacheWrite,
    cacheHitRate,
    activeDays,
    longestStreak,
    currentStreak,
    totalSessions,
    totalTurns,
    peakWindow,
    hourlyTotals,
    maxHourTotal,
    tracks,
    activityOnly,
    models,
    projects,
    days: dayColumns,
    maxDayTotal,
    hasAnyData: totalTokens > 0 || totalSessions > 0,
  };
}
