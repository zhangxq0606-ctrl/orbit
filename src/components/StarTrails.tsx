import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Logo, RefreshIcon } from "../Icons";
import {
  buildTrailsView,
  formatRangeDates,
  formatShortDate,
  formatTokens,
  type TrailRange,
  type TrailsReport,
} from "../trailsModel";
import { TOOL_MAP, type ToolId } from "../tools";
import { TrailShareModal } from "./TrailShareModal";

const RANGES: readonly { id: TrailRange; label: string }[] = [
  { id: "7d", label: "7 天" },
  { id: "30d", label: "30 天" },
  { id: "90d", label: "90 天" },
  { id: "all", label: "全部" },
];

const SUPPORTED_TOKEN_COUNT = 13;

type Pt = readonly [number, number];

// Monotone cubic Hermite spline (Fritsch-Carlson): strictly overshoot-free
function monotonePath(pts: readonly Pt[]): string {
  const n = pts.length;
  if (n === 0) return "";
  if (n === 1) return `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  const dx: number[] = [];
  const dy: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dxi = pts[i + 1][0] - pts[i][0];
    const dyi = pts[i + 1][1] - pts[i][1];
    dx.push(dxi);
    dy.push(dyi);
    m.push(dxi === 0 ? 0 : dyi / dxi);
  }
  const tang = new Array<number>(n);
  tang[0] = m[0];
  tang[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) {
      tang[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tang[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
    }
  }
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const cp1x = pts[i][0] + h;
    const cp1y = pts[i][1] + tang[i] * h;
    const cp2x = pts[i + 1][0] - h;
    const cp2y = pts[i + 1][1] - tang[i + 1] * h;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${pts[i + 1][0].toFixed(1)} ${pts[i + 1][1].toFixed(1)}`;
  }
  return d;
}

function monotoneRibbon(topPts: readonly Pt[], botPts: readonly Pt[]): string {
  if (topPts.length < 2) return "";
  const topD = monotonePath(topPts);
  const revBot = [...botPts].reverse();
  const botD = monotonePath(revBot).replace(/^M\s+/, "L ");
  return `${topD} ${botD} Z`;
}

// 240-degree open optical arc path for cache efficiency gauges
function gaugeArc(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
): string {
  const sweep = endDeg - startDeg;
  if (sweep <= 0.5) return "";
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const s = toRad(startDeg);
  const e = toRad(endDeg);
  const x1 = cx + Math.cos(s) * r;
  const y1 = cy + Math.sin(s) * r;
  const x2 = cx + Math.cos(e) * r;
  const y2 = cy + Math.sin(e) * r;
  const large = sweep > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function shortHourBand(startHour: number, endHour: number): string {
  return `${String(startHour).padStart(2, "0")}–${String(endHour).padStart(2, "0")}h`;
}

function isPeakHour(h: number, startHour: number): boolean {
  return (
    h === startHour ||
    h === (startHour + 1) % 24 ||
    h === (startHour + 2) % 24
  );
}

export function StarTrails({
  report,
  loading,
  error,
  onRefresh,
  onOpenChart,
}: {
  report: TrailsReport | null;
  loading: boolean;
  error: string;
  onRefresh: (force: boolean) => void;
  onOpenChart: () => void;
}) {
  const [range, setRange] = useState<TrailRange>("30d");
  const [focusTool, setFocusTool] = useState<ToolId | null>(null);
  const [focusProject, setFocusProject] = useState<string | null>(null);
  const [hoverDayIdx, setHoverDayIdx] = useState<number | null>(null);
  const [hoverHour, setHoverHour] = useState<number | null>(null);
  const [shareOpen, setShareOpen] = useState(false);

  const curveSvgRef = useRef<SVGSVGElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const beadRef = useRef<HTMLDivElement | null>(null);

  const view = useMemo(
    () => buildTrailsView(report, range, focusTool, undefined, focusProject),
    [report, range, focusTool, focusProject],
  );
  // Share poster strictly excludes local workspace project names for zero privacy leakage.
  const shareView = useMemo(
    () =>
      focusProject
        ? buildTrailsView(report, range, focusTool, undefined, null)
        : view,
    [report, range, focusTool, focusProject, view],
  );

  const effectiveFocus =
    focusTool && view.tracks.some((t) => t.id === focusTool) ? focusTool : null;
  const effectiveProject =
    focusProject && view.projects.some((p) => p.key === focusProject)
      ? focusProject
      : null;

  // Auto-clear stale filters when switching date ranges leaves the locked tool/project empty.
  useEffect(() => {
    if (focusTool && !view.tracks.some((t) => t.id === focusTool)) {
      setFocusTool(null);
    }
    if (focusProject && !view.projects.some((p) => p.key === focusProject)) {
      setFocusProject(null);
    }
  }, [focusTool, focusProject, view.tracks, view.projects]);

  const lockMeta = effectiveFocus ? TOOL_MAP[effectiveFocus] : null;
  const accentHex = lockMeta ? lockMeta.palette.hex : "#8ab4ff";
  const accentRgb = lockMeta
    ? `${lockMeta.palette.rgb[0]}, ${lockMeta.palette.rgb[1]}, ${lockMeta.palette.rgb[2]}`
    : "138, 180, 255";

  const hoveredDay =
    hoverDayIdx !== null && hoverDayIdx >= 0 && hoverDayIdx < view.days.length
      ? view.days[hoverDayIdx]
      : null;

  // Light-curve geometry
  const W = 980;
  const H = 200;
  const padTop = 18;
  const padBot = 8;
  const plotH = H - padTop - padBot;
  const dayCount = Math.max(1, view.days.length);
  const maxDay = Math.max(1, view.maxDayTotal);

  const curveData = useMemo(() => {
    const activeTracks = effectiveFocus
      ? view.tracks.filter((t) => t.id === effectiveFocus)
      : view.tracks;
    const cumPrev = new Array<number>(view.days.length).fill(0);
    const layers = [...activeTracks].reverse().map((tr) => {
      const topPts: Pt[] = [];
      const botPts: Pt[] = [];
      for (let i = 0; i < view.days.length; i++) {
        const x = dayCount === 1 ? W / 2 : (i / (dayCount - 1)) * W;
        const seg = view.days[i].segments.find((s) => s.tool === tr.id);
        const val = seg ? seg.value : 0;
        const yBot = H - padBot - (cumPrev[i] / maxDay) * plotH;
        cumPrev[i] += val;
        const yTop = H - padBot - (cumPrev[i] / maxDay) * plotH;
        topPts.push([x, yTop]);
        botPts.push([x, yBot]);
      }
      return {
        id: tr.id,
        hex: tr.hex,
        ribbonD: monotoneRibbon(topPts, botPts),
      };
    });

    const crestPts: Pt[] = view.days.map((day, i) => {
      const x = dayCount === 1 ? W / 2 : (i / (dayCount - 1)) * W;
      const y = H - padBot - (day.total / maxDay) * plotH;
      return [x, y];
    });
    const crestD = monotonePath(crestPts);
    return { layers, crestPts, crestD };
  }, [view.days, view.tracks, effectiveFocus, dayCount, maxDay, plotH]);

  const handleCurveMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (!view.hasAnyData || view.days.length === 0) return;
      const svg = curveSvgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const idx =
        dayCount === 1 ? 0 : Math.round(ratio * (dayCount - 1));
      const day = view.days[idx];
      if (!day) return;

      const px =
        dayCount === 1 ? rect.width / 2 : (idx / (dayCount - 1)) * rect.width;
      const py =
        ((H - padBot - (day.total / maxDay) * plotH) / H) * rect.height;

      if (cursorRef.current) {
        cursorRef.current.style.transform = `translate3d(${px.toFixed(1)}px, 0, 0)`;
        cursorRef.current.classList.add("is-show");
      }
      if (beadRef.current) {
        beadRef.current.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0)`;
        beadRef.current.classList.add("is-show");
      }
      setHoverDayIdx((prev) => (prev === idx ? prev : idx));
    },
    [view.hasAnyData, view.days, dayCount, maxDay, plotH],
  );

  const handleCurveLeave = useCallback(() => {
    cursorRef.current?.classList.remove("is-show");
    beadRef.current?.classList.remove("is-show");
    setHoverDayIdx(null);
  }, []);

  const defaultKicker =
    lockMeta && effectiveProject
      ? `${lockMeta.name} · ${effectiveProject === "~" ? "主目录 (~)" : effectiveProject}`
      : effectiveProject
        ? `项目 · ${effectiveProject === "~" ? "主目录 (~)" : effectiveProject}`
        : lockMeta
          ? `${lockMeta.name} · 专属轨道`
          : "全轨道算力吞吐";

  const axisIndices = useMemo(() => {
    if (view.dates.length <= 1) return [0];
    if (view.dates.length <= 4) {
      return view.dates.map((_, i) => i);
    }
    return [
      0,
      Math.floor(view.dates.length / 3),
      Math.floor((view.dates.length * 2) / 3),
      view.dates.length - 1,
    ];
  }, [view.dates]);

  const topDayTool =
    hoveredDay && hoveredDay.segments.length > 0
      ? TOOL_MAP[hoveredDay.segments[0].tool]
      : null;

  const visibleProjects = view.projects.slice(0, 6);
  const maxProjectTotal = visibleProjects[0]?.total || 1;
  const cacheTracks = useMemo(
    () =>
      view.tracks
        .filter((tr) => tr.cacheHitRate !== null)
        .slice(0, 4),
    [view.tracks],
  );

  const refreshTooltip = report
    ? `重新扫描本地账本（上次本机只读耗时 ${report.scanMs} ms，缓存命中 ${report.cacheHits}）`
    : "重新扫描本地账本";

  return (
    <section
      className="star-trails"
      aria-label="星轨本地用量观测"
      style={
        {
          "--trails-accent": accentHex,
          "--trails-accent-rgb": accentRgb,
        } as React.CSSProperties
      }
    >
      <div
        className={
          "trails-inner" +
          (!view.hasAnyData ? " is-empty" : "")
        }
      >
        {/* 第一拍：无框大数字主角 + 轻量控制 */}
        <header className="trails-hero-top">
          <div className="trails-hero-readout" aria-live="polite">
            <div className="trails-kicker-row">
              <span className="trails-kicker">
                {hoveredDay ? "单日脉冲" : defaultKicker}
              </span>
              <span className="trails-date-span">
                {hoveredDay
                  ? hoveredDay.date.replace(/-/g, ".")
                  : formatRangeDates(view.startDate, view.endDate)}
              </span>
              {(effectiveFocus || effectiveProject) && (
                <button
                  type="button"
                  className="trails-lock-chip"
                  onClick={() => {
                    setFocusTool(null);
                    setFocusProject(null);
                  }}
                >
                  恢复全轨 ×
                </button>
              )}
            </div>

            <div className="trails-hero-num-row">
              <strong
                className="trails-hero-num"
                style={lockMeta && !hoveredDay ? { color: lockMeta.palette.hex } : undefined}
              >
                {hoveredDay
                  ? formatTokens(hoveredDay.total)
                  : formatTokens(view.totalTokens)}
              </strong>
              <span className="trails-hero-unit">Tokens</span>
            </div>

            <div className="trails-hero-sub">
              {hoveredDay ? (
                hoveredDay.total > 0 ? (
                  <>
                    <span>
                      输入 <b>{formatTokens(hoveredDay.input)}</b>
                    </span>
                    <span>
                      输出 <b>{formatTokens(hoveredDay.output)}</b>
                    </span>
                    <span>
                      会话 <b>{hoveredDay.sessions} 场</b>
                    </span>
                    {topDayTool && (
                      <span>
                        主力{" "}
                        <b style={{ color: topDayTool.palette.hex }}>
                          {topDayTool.name}
                        </b>
                      </span>
                    )}
                  </>
                ) : hoveredDay.sessions > 0 ? (
                  <span>当日 {hoveredDay.sessions} 场活跃会话（无 Token 记录）</span>
                ) : (
                  <span>当日静默，无算力轨迹</span>
                )
              ) : view.hasAnyData ? (
                <>
                  <span>
                    输入 <b>{formatTokens(view.input)}</b>
                  </span>
                  <span>
                    输出 <b>{formatTokens(view.output)}</b>
                  </span>
                  {view.cacheHitRate !== null && (
                    <span>
                      缓存复用{" "}
                      <b className="is-ok">
                        {Math.round(view.cacheHitRate * 100)}%
                      </b>
                    </span>
                  )}
                  <span>
                    会话 <b>{view.totalSessions} 场</b>
                  </span>
                </>
              ) : (
                <span>
                  {loading
                    ? "正在只读扫描本机 CLI 账本…"
                    : "本地只读统计 · 不读取对话正文"}
                </span>
              )}
            </div>
          </div>

          <div className="trails-controls">
            <div className="trails-ranges" role="tablist" aria-label="时间跨度">
              {RANGES.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  role="tab"
                  aria-selected={range === r.id}
                  className={"trails-range-btn" + (range === r.id ? " is-on" : "")}
                  onClick={() => {
                    setRange(r.id);
                    setHoverDayIdx(null);
                  }}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn-icon-round trails-refresh-btn"
              disabled={loading}
              title={refreshTooltip}
              aria-label="重新扫描本地账本"
              onClick={() => onRefresh(true)}
            >
              <RefreshIcon />
            </button>
            <button
              type="button"
              className="trails-share-cta"
              disabled={!view.hasAnyData}
              onClick={() => setShareOpen(true)}
            >
              导出星轨卡
            </button>
          </div>
        </header>

        {error && (
          <p className="status-line err" role="alert">
            账本扫描异常：{error}
          </p>
        )}

        {loading && !report ? (
          <div className="trails-empty-stage">
            <h2>正在只读扫描本地账本…</h2>
            <p>
              仅统计本地 Token 计数、时间与脱敏目录名，不读取任何对话正文或密钥。
            </p>
          </div>
        ) : !view.hasAnyData && !loading ? (
          <div className="trails-empty-stage">
            <h2>尚未采集到本地轨迹</h2>
            <p>
              当前已支持本机只读解析全部 {SUPPORTED_TOKEN_COUNT} 款 AI CLI 的精确
              Token 与缓存统计。使用对应 CLI 产生本地会话后，点击右上角刷新即可点亮星轨。
            </p>
            <button type="button" className="btn-ghost" onClick={onOpenChart}>
              前往星座安装 CLI →
            </button>
          </div>
        ) : (
          <>
            {/* 全宽深空光变山脊（60fps GPU 游标，零背景坐标网格线） */}
            <div className="trails-curve-wrap">
              <svg
                ref={curveSvgRef}
                className="trails-curve-svg"
                viewBox={`0 0 ${W} ${H}`}
                preserveAspectRatio="none"
                role="img"
                aria-label="每日算力吞吐光变曲线"
                onPointerMove={handleCurveMove}
                onPointerLeave={handleCurveLeave}
              >
                <defs>
                  {curveData.layers.map((ly) => (
                    <linearGradient
                      key={ly.id}
                      id={`trail-g-${ly.id}`}
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="1"
                    >
                      <stop offset="0%" stopColor={ly.hex} stopOpacity="0.46" />
                      <stop offset="68%" stopColor={ly.hex} stopOpacity="0.18" />
                      <stop offset="100%" stopColor={ly.hex} stopOpacity="0.03" />
                    </linearGradient>
                  ))}
                </defs>

                {curveData.layers.map((ly) =>
                  ly.ribbonD ? (
                    <path
                      key={ly.id}
                      d={ly.ribbonD}
                      fill={`url(#trail-g-${ly.id})`}
                    />
                  ) : null,
                )}

                {dayCount === 1 && curveData.crestPts[0] ? (
                  <circle
                    cx={curveData.crestPts[0][0]}
                    cy={curveData.crestPts[0][1]}
                    r="5"
                    fill={lockMeta ? lockMeta.palette.hex : "#d8e7ff"}
                  />
                ) : (
                  curveData.crestD && (
                    <path
                      d={curveData.crestD}
                      fill="none"
                      stroke={lockMeta ? lockMeta.palette.hex : "#d8e7ff"}
                      strokeWidth="2"
                      strokeOpacity="0.92"
                      className="trails-crest-line"
                    />
                  )
                )}
              </svg>

              <div ref={cursorRef} className="trails-curve-cursor" aria-hidden="true" />
              <div ref={beadRef} className="trails-curve-bead" aria-hidden="true" />

              <div
                className={
                  "trails-curve-axis" + (axisIndices.length === 1 ? " is-single" : "")
                }
              >
                {axisIndices.map((idx, k) => (
                  <span key={`${idx}-${k}`}>
                    {k === axisIndices.length - 1 && view.dates.length > 1
                      ? "今天"
                      : formatShortDate(view.dates[idx])}
                  </span>
                ))}
              </div>
            </div>

            {/* 第二拍：连续星色分光带 + 一键锁单轨胶囊 */}
            <section className="trails-spectrum" aria-label="各工具占比分光">
              {view.tracks.length > 0 && (
                <div className="trails-spec-bar">
                  {view.tracks.map((tr) => {
                    const dimmed = Boolean(
                      effectiveFocus && effectiveFocus !== tr.id,
                    );
                    return (
                      <button
                        key={tr.id}
                        type="button"
                        className="trails-spec-seg"
                        title={`${tr.name} · ${formatTokens(tr.total)} (${Math.round(tr.share * 100)}%)`}
                        aria-label={`筛选 ${tr.name}`}
                        style={{
                          flexGrow: Math.max(tr.share, 0.02),
                          background: tr.hex,
                          opacity: dimmed ? 0.2 : 0.94,
                        }}
                        onClick={() =>
                          setFocusTool((prev) => (prev === tr.id ? null : tr.id))
                        }
                      />
                    );
                  })}
                </div>
              )}

              <div className="trails-spec-legend">
                <div className="trails-spec-tools">
                  {view.tracks.map((tr) => {
                    const locked = effectiveFocus === tr.id;
                    const dimmed = Boolean(effectiveFocus && !locked);
                    return (
                      <button
                        key={tr.id}
                        type="button"
                        aria-pressed={locked}
                        className={
                          "trails-tool-chip" +
                          (locked ? " is-locked" : "") +
                          (dimmed ? " is-dim" : "")
                        }
                        style={
                          {
                            "--c": tr.hex,
                            "--c-rgb": `${tr.rgb[0]}, ${tr.rgb[1]}, ${tr.rgb[2]}`,
                          } as React.CSSProperties
                        }
                        onClick={() =>
                          setFocusTool((prev) => (prev === tr.id ? null : tr.id))
                        }
                      >
                        <span className="t-dot" />
                        <span className="t-ico">
                          <Logo id={tr.id} />
                        </span>
                        <span className="t-name">{tr.name}</span>
                        <code>{formatTokens(tr.total)}</code>
                        <em>{Math.round(tr.share * 100)}%</em>
                      </button>
                    );
                  })}
                </div>

                {view.activityOnly.length > 0 && (
                  <div className="trails-companions">
                    {view.activityOnly.map((act) => (
                      <span
                        key={act.id}
                        className="trails-companion-pill"
                        title="仅记录本地活跃场次，不混入 Token 占比"
                      >
                        <i style={{ background: act.hex }} />
                        <span>活跃 · {act.name}</span>
                        <b>{act.sessions} 场</b>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* 第三拍：无框黄金三栏（横细轨项目星群 × 竖脉冲航行节律 × 星环缓存省流） */}
            <section className="trails-triad" aria-label="深度复盘">
              {/* 左栏：项目星群（无框交互列表，单主色细轨 + 工具微珠） */}
              <div className="t-col">
                <div className="t-head">
                  <h3>项目星群</h3>
                  {effectiveProject ? (
                    <button
                      type="button"
                      className="t-head-action"
                      onClick={() => setFocusProject(null)}
                    >
                      清除筛选 ×
                    </button>
                  ) : (
                    <span className="t-head-tag">点击下钻</span>
                  )}
                </div>

                {visibleProjects.length === 0 ? (
                  <p className="t-empty">当前时间窗内暂无带工作区记录的会话</p>
                ) : (
                  <div className="t-proj-list">
                    {visibleProjects.map((p) => {
                      const locked = effectiveProject === p.key;
                      const dimmed = Boolean(effectiveProject && !locked);
                      const primaryHex = p.tools[0]?.hex || accentHex;
                      const widthPct = Math.max(
                        4,
                        Math.round((p.total / maxProjectTotal) * 100),
                      );
                      return (
                        <button
                          key={p.key}
                          type="button"
                          aria-pressed={locked}
                          className={
                            "t-proj-row" +
                            (locked ? " is-locked" : "") +
                            (dimmed ? " is-dim" : "")
                          }
                          style={{ "--p-col": primaryHex } as React.CSSProperties}
                          onClick={() =>
                            setFocusProject((prev) =>
                              prev === p.key ? null : p.key,
                            )
                          }
                        >
                          <div className="t-proj-main">
                            <span className="t-proj-left">
                              <span className="t-proj-name" title={p.label}>
                                {p.label}
                              </span>
                              <span className="t-proj-dots" aria-hidden="true">
                                {p.tools.slice(0, 3).map((t) => (
                                  <i key={t.id} style={{ background: t.hex }} />
                                ))}
                              </span>
                            </span>
                            <span className="t-proj-vals">
                              <b>{formatTokens(p.total)}</b>
                              <small>{Math.round(p.share * 100)}%</small>
                            </span>
                          </div>
                          <span className="t-proj-rail" aria-hidden="true">
                            <i
                              style={{
                                width: `${widthPct}%`,
                                background: primaryHex,
                              }}
                            />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 中栏：航行节律（单行齐底三读数 + 24h 竖向发光脉冲光柱） */}
              <div className="t-col">
                <div className="t-head">
                  <h3>航行节律</h3>
                  <span className="t-head-readout" aria-live="polite">
                    {hoverHour !== null
                      ? `${String(hoverHour).padStart(2, "0")}:00–${String((hoverHour + 1) % 24).padStart(2, "0")}:00 · ${formatTokens(view.hourlyTotals[hoverHour])}`
                      : ""}
                  </span>
                </div>

                <div className="t-rhythm-kpis">
                  <div className="t-kpi">
                    <span>活跃天数</span>
                    <strong>
                      {view.activeDays}
                      <small> / {view.dates.length}</small>
                    </strong>
                  </div>
                  <div className="t-kpi">
                    <span>最长连航</span>
                    <strong>
                      {view.longestStreak}
                      <small> 天</small>
                    </strong>
                  </div>
                  <div className="t-kpi">
                    <span>主力航段</span>
                    <strong className="is-text">
                      {view.peakWindow ? (
                        <>
                          {view.peakWindow.title}
                          <small>
                            {" "}
                            {shortHourBand(
                              view.peakWindow.startHour,
                              view.peakWindow.endHour,
                            )}
                          </small>
                        </>
                      ) : (
                        "—"
                      )}
                    </strong>
                  </div>
                </div>

                <div
                  className="t-pulse-wrap"
                  onMouseLeave={() => setHoverHour(null)}
                >
                  <div
                    className="t-pulse-bars"
                    role="list"
                    aria-label="24 小时昼夜脉冲节律"
                  >
                    {view.hourlyTotals.map((val, h) => {
                      const pct =
                        view.maxHourTotal > 0 && val > 0
                          ? Math.max(10, Math.round((val / view.maxHourTotal) * 100))
                          : 8;
                      const peak = Boolean(
                        view.peakWindow &&
                          view.maxHourTotal > 0 &&
                          val > 0 &&
                          isPeakHour(h, view.peakWindow.startHour),
                      );
                      const hot = hoverHour === h;
                      return (
                        <div
                          key={h}
                          role="listitem"
                          className={
                            "t-pulse-col" +
                            (peak ? " is-peak" : "") +
                            (hot ? " is-hot" : "") +
                            (val === 0 ? " is-zero" : "")
                          }
                          onMouseEnter={() => setHoverHour(h)}
                        >
                          <i style={{ height: `${pct}%` }} />
                        </div>
                      );
                    })}
                  </div>
                  <div className="t-pulse-axis">
                    <span>00</span>
                    <span>06</span>
                    <span>12</span>
                    <span>18</span>
                    <span>23</span>
                  </div>
                </div>
              </div>

              {/* 右栏：缓存省流（无框 240° 星色光学星环仪表，天然缺字段不填 0%） */}
              <div className="t-col">
                <div className="t-head">
                  <h3>缓存省流</h3>
                </div>

                {cacheTracks.length === 0 ? (
                  <p className="t-empty">当前时间窗内暂无支持缓存计量的记录</p>
                ) : (
                  <div
                    className={
                      "t-gauge-grid" +
                      (cacheTracks.length === 1
                        ? " is-single"
                        : cacheTracks.length === 2
                          ? " is-pair"
                          : cacheTracks.length === 3
                            ? " is-triple"
                            : "")
                    }
                  >
                    {cacheTracks.map((tr) => {
                      const rate = tr.cacheHitRate ?? 0;
                      const pct = Math.round(rate * 100);
                      const startDeg = 150;
                      const sweepMax = 240;
                      const endDeg = startDeg + Math.max(2, rate * sweepMax);
                      const dimmed = Boolean(
                        effectiveFocus && effectiveFocus !== tr.id,
                      );
                      return (
                        <div
                          key={tr.id}
                          className={"t-gauge" + (dimmed ? " is-dim" : "")}
                          style={
                            {
                              "--g-col": tr.hex,
                              "--g-rgb": `${tr.rgb[0]}, ${tr.rgb[1]}, ${tr.rgb[2]}`,
                            } as React.CSSProperties
                          }
                        >
                          <div className="t-gauge-dial">
                            <svg
                              viewBox="0 0 88 74"
                              className="t-gauge-svg"
                              aria-hidden="true"
                            >
                              <path
                                d={gaugeArc(44, 44, 33, startDeg, startDeg + sweepMax)}
                                fill="none"
                                stroke="rgba(255,255,255,0.085)"
                                strokeWidth="4.6"
                                strokeLinecap="round"
                              />
                              <path
                                d={gaugeArc(44, 44, 33, startDeg, endDeg)}
                                fill="none"
                                stroke={tr.hex}
                                strokeWidth="4.6"
                                strokeLinecap="round"
                                className="t-gauge-arc"
                              />
                            </svg>
                            <strong className="t-gauge-pct">
                              {pct}
                              <small>%</small>
                            </strong>
                          </div>
                          <div className="t-gauge-label">
                            <span className="t-gauge-ico">
                              <Logo id={tr.id} />
                            </span>
                            <span>{tr.name}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          </>
        )}
      </div>

      {shareOpen && (
        <TrailShareModal
          view={shareView}
          focusTool={effectiveFocus}
          close={() => setShareOpen(false)}
        />
      )}
    </section>
  );
}
