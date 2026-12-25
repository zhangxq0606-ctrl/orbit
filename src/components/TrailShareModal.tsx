import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  formatRangeDates,
  formatShortDate,
  formatTokens,
  type TrailsViewModel,
} from "../trailsModel";
import { TOOL_MAP, type ToolId } from "../tools";

type Aspect = "wide" | "portrait";

const RANGE_LABELS: Record<TrailsViewModel["range"], string> = {
  "7d": "近 7 天",
  "30d": "近 30 天",
  "90d": "近 90 天",
  all: "全部记录",
};

function drawOrbitMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
) {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 128;
  ctx.scale(s, s);
  const glow = ctx.createRadialGradient(64, 64, 10, 64, 64, 54);
  glow.addColorStop(0, "rgba(138, 180, 255, 0.36)");
  glow.addColorStop(1, "rgba(138, 180, 255, 0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(64, 64, 54, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(64, 64);
  ctx.rotate((-18 * Math.PI) / 180);
  ctx.translate(-64, -64);

  ctx.strokeStyle = "#d9e8ff";
  ctx.lineWidth = 10;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.arc(64, 64, 42, Math.PI * 0.92, Math.PI * 1.92);
  ctx.stroke();

  ctx.strokeStyle = "#8aa9dc";
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.arc(64, 64, 42, Math.PI * 0.02, Math.PI * 0.82);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(101, 34, 6, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#04060b";
  ctx.strokeStyle = "rgba(215,232,255,0.28)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(64, 64, 18, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function traceMonotone(
  ctx: CanvasRenderingContext2D,
  pts: readonly (readonly [number, number])[],
  moveFirst = true,
) {
  const n = pts.length;
  if (n === 0) return;
  if (moveFirst) ctx.moveTo(pts[0][0], pts[0][1]);
  else ctx.lineTo(pts[0][0], pts[0][1]);
  if (n === 1) return;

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
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    ctx.bezierCurveTo(
      pts[i][0] + h,
      pts[i][1] + tang[i] * h,
      pts[i + 1][0] - h,
      pts[i + 1][1] - tang[i + 1] * h,
      pts[i + 1][0],
      pts[i + 1][1],
    );
  }
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawCircadianBars(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  hourly: readonly number[],
  maxHour: number,
  peakStart: number | null,
  accentHex: string,
) {
  const gap = 4;
  const barW = Math.max(3, (w - gap * 23) / 24);
  for (let hr = 0; hr < 24; hr++) {
    const val = hourly[hr] || 0;
    const ratio = maxHour > 0 && val > 0 ? Math.max(0.12, val / maxHour) : 0.08;
    const bh = ratio * h;
    const bx = x + hr * (barW + gap);
    const by = y + h - bh;
    const isPeak =
      peakStart !== null &&
      val > 0 &&
      (hr === peakStart || hr === (peakStart + 1) % 24 || hr === (peakStart + 2) % 24);

    ctx.save();
    if (isPeak) {
      ctx.shadowColor = accentHex;
      ctx.shadowBlur = 10;
      ctx.fillStyle = accentHex;
    } else {
      ctx.fillStyle = val > 0 ? "rgba(154, 184, 240, 0.36)" : "rgba(255, 255, 255, 0.09)";
    }
    roundRectPath(ctx, bx, by, barW, bh, barW / 2);
    ctx.fill();
    ctx.restore();
  }
}

function renderPoster(
  canvas: HTMLCanvasElement,
  view: TrailsViewModel,
  focusTool: ToolId | null,
  aspect: Aspect,
) {
  const wide = aspect === "wide";
  const w = wide ? 1200 : 900;
  const h = wide ? 675 : 1200;
  const dpr = 2;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  // Deep space canvas
  ctx.fillStyle = "#04070e";
  ctx.fillRect(0, 0, w, h);

  const primaryRgb = focusTool
    ? TOOL_MAP[focusTool].palette.rgb
    : view.tracks[0]?.rgb || [138, 180, 255];
  const primaryHex = focusTool
    ? TOOL_MAP[focusTool].palette.hex
    : "#9ec2ff";

  const glowA = ctx.createRadialGradient(
    w * 0.24,
    h * 0.16,
    24,
    w * 0.24,
    h * 0.16,
    wide ? 540 : 480,
  );
  glowA.addColorStop(
    0,
    `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.15)`,
  );
  glowA.addColorStop(0.6, "rgba(70, 108, 198, 0.045)");
  glowA.addColorStop(1, "rgba(4, 7, 14, 0)");
  ctx.fillStyle = glowA;
  ctx.fillRect(0, 0, w, h);

  // Subtle deterministic star dust
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 84; i++) {
    const sx = rand() * w;
    const sy = rand() * h;
    const r = 0.45 + rand() * 1.05;
    const a = 0.07 + rand() * 0.25;
    ctx.fillStyle = `rgba(218, 232, 255, ${a.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const padX = 64;
  const contentW = w - padX * 2;

  // Top header
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "rgba(165, 180, 207, 0.85)";
  ctx.font = '500 14px "Segoe UI", "PingFang SC", system-ui, sans-serif';
  const scopeLabel = focusTool
    ? `${TOOL_MAP[focusTool].name} · 专属轨道`
    : `${RANGE_LABELS[view.range]} · 全轨道算力吞吐`;
  ctx.fillText(scopeLabel, padX, wide ? 64 : 76);

  ctx.textAlign = "right";
  ctx.fillStyle = "rgba(130, 148, 180, 0.88)";
  ctx.font = '500 14px "Cascadia Mono", "Consolas", monospace';
  ctx.fillText(formatRangeDates(view.startDate, view.endDate), w - padX, wide ? 64 : 76);

  // Hero total readout
  ctx.textAlign = "left";
  const heroY = wide ? 130 : 148;
  ctx.fillStyle = focusTool ? primaryHex : "#f8fbff";
  ctx.font = '600 64px "Cascadia Mono", "Consolas", monospace';
  const totalStr = formatTokens(view.totalTokens);
  ctx.fillText(totalStr, padX, heroY);
  const totalW = ctx.measureText(totalStr).width;

  ctx.fillStyle = "rgba(126, 143, 174, 0.86)";
  ctx.font = '500 16px "Segoe UI", system-ui, sans-serif';
  ctx.fillText("Tokens", padX + totalW + 14, heroY - 4);

  const subParts = [
    `输入 ${formatTokens(view.input)}`,
    `输出 ${formatTokens(view.output)}`,
    view.cacheHitRate !== null ? `缓存复用 ${Math.round(view.cacheHitRate * 100)}%` : null,
    `会话 ${view.totalSessions} 场`,
  ].filter(Boolean);
  ctx.fillStyle = "rgba(176, 192, 220, 0.9)";
  ctx.font = '500 14px "Cascadia Mono", "Segoe UI", "PingFang SC", sans-serif';
  ctx.fillText(subParts.join("   ·   "), padX, heroY + 30);

  // Light-curve stacked ridge plot
  const plotX = padX;
  const plotY = wide ? 190 : 226;
  const plotW = contentW;
  const plotH = wide ? 190 : 276;
  const baseLineY = plotY + plotH;

  const days = view.days;
  const dayCount = Math.max(1, days.length);
  const maxDay = Math.max(1, view.maxDayTotal);
  const activeTracks = focusTool
    ? view.tracks.filter((t) => t.id === focusTool)
    : view.tracks;

  const cumPrev = new Array<number>(days.length).fill(0);
  const layers = [...activeTracks].reverse().map((tr) => {
    const topPts: [number, number][] = [];
    const botPts: [number, number][] = [];
    for (let i = 0; i < days.length; i++) {
      const x =
        dayCount === 1 ? plotX + plotW / 2 : plotX + (i / (dayCount - 1)) * plotW;
      const seg = days[i].segments.find((s) => s.tool === tr.id);
      const val = seg ? seg.value : 0;
      const yBot = baseLineY - (cumPrev[i] / maxDay) * (plotH - 16);
      cumPrev[i] += val;
      const yTop = baseLineY - (cumPrev[i] / maxDay) * (plotH - 16);
      topPts.push([x, yTop]);
      botPts.push([x, yBot]);
    }
    return { tr, topPts, botPts };
  });

  for (const ly of layers) {
    if (ly.topPts.length < 2) continue;
    const grad = ctx.createLinearGradient(0, plotY, 0, baseLineY);
    grad.addColorStop(
      0,
      `rgba(${ly.tr.rgb[0]}, ${ly.tr.rgb[1]}, ${ly.tr.rgb[2]}, 0.46)`,
    );
    grad.addColorStop(
      0.7,
      `rgba(${ly.tr.rgb[0]}, ${ly.tr.rgb[1]}, ${ly.tr.rgb[2]}, 0.16)`,
    );
    grad.addColorStop(
      1,
      `rgba(${ly.tr.rgb[0]}, ${ly.tr.rgb[1]}, ${ly.tr.rgb[2]}, 0.02)`,
    );

    ctx.beginPath();
    traceMonotone(ctx, ly.topPts, true);
    traceMonotone(ctx, [...ly.botPts].reverse(), false);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  const crestPts: [number, number][] = days.map((day, i) => [
    dayCount === 1 ? plotX + plotW / 2 : plotX + (i / (dayCount - 1)) * plotW,
    baseLineY - (day.total / maxDay) * (plotH - 16),
  ]);
  if (crestPts.length >= 2) {
    ctx.save();
    ctx.shadowColor = primaryHex;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = focusTool ? primaryHex : "#d8e7ff";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    traceMonotone(ctx, crestPts, true);
    ctx.stroke();
    ctx.restore();
  } else if (crestPts.length === 1) {
    ctx.fillStyle = primaryHex;
    ctx.beginPath();
    ctx.arc(crestPts[0][0], crestPts[0][1], 5, 0, Math.PI * 2);
    ctx.fill();
  }

  const axisY = baseLineY + 22;
  ctx.fillStyle = "rgba(116, 134, 166, 0.85)";
  ctx.font = '500 12px "Cascadia Mono", monospace';
  const tickPos =
    days.length <= 1
      ? [0]
      : [0, Math.floor(days.length / 3), Math.floor((days.length * 2) / 3), days.length - 1];
  tickPos.forEach((idx, k) => {
    const x =
      days.length <= 1 ? plotX + plotW / 2 : plotX + (idx / (days.length - 1)) * plotW;
    ctx.textAlign = k === 0 ? "left" : k === tickPos.length - 1 ? "right" : "center";
    const lbl = k === tickPos.length - 1 && days.length > 1 ? "今天" : formatShortDate(view.dates[idx]);
    ctx.fillText(lbl, x, axisY);
  });

  // Continuous emission spectrum bar (scoped to activeTracks when a single tool is locked,
  // and normalized so minimum-width slices never push trailing segments out of bounds)
  const specTracks = focusTool
    ? activeTracks.map((tr) => ({ ...tr, share: 1 }))
    : view.tracks;
  const specY = axisY + (wide ? 28 : 42);
  const specH = 9;
  const segGap = 3;
  if (specTracks.length > 0) {
    const availW = Math.max(0, contentW - segGap * (specTracks.length - 1));
    const minSegW = Math.min(8, availW / specTracks.length);
    const rawW = specTracks.map((tr) => Math.max(minSegW, tr.share * availW));
    const sumW = rawW.reduce((a, b) => a + b, 0) || 1;
    let bx = padX;
    specTracks.forEach((tr, idx) => {
      const wSeg = (rawW[idx] / sumW) * availW;
      if (wSeg > 0) {
        ctx.fillStyle = tr.hex;
        roundRectPath(ctx, bx, specY, wSeg, specH, 5);
        ctx.fill();
      }
      bx += wSeg + segGap;
    });
  }

  // Bottom details (no model list; tracks + rhythm pulse + cache efficiency)
  const infoY = specY + (wide ? 42 : 54);
  const tracksShown = specTracks.slice(0, wide ? 4 : 6);
  const peakStart = view.peakWindow ? view.peakWindow.startHour : null;

  if (wide) {
    const colGap = 56;
    const colW = (contentW - colGap) / 2;
    const c1 = padX;
    const c2 = padX + colW + colGap;

    // Left: Active CLI tracks
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(154, 170, 198, 0.85)";
    ctx.font = '600 13.5px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText("轨道分光", c1, infoY);
    tracksShown.forEach((tr, i) => {
      const y = infoY + 30 + i * 30;
      ctx.fillStyle = tr.hex;
      ctx.beginPath();
      ctx.arc(c1 + 5, y - 4, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#eaf0fc";
      ctx.font = '500 14.5px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(tr.name, c1 + 19, y);
      ctx.textAlign = "right";
      ctx.fillStyle = "#c0cfe8";
      ctx.font = '500 13.5px "Cascadia Mono", monospace';
      const cacheStr =
        tr.cacheHitRate !== null ? `  ·  缓存 ${Math.round(tr.cacheHitRate * 100)}%` : "";
      ctx.fillText(
        `${formatTokens(tr.total)}  ·  ${Math.round(tr.share * 100)}%${cacheStr}`,
        c1 + colW,
        y,
      );
      ctx.textAlign = "left";
    });

    // Right: Rhythm KPIs + 24h pulse bars
    ctx.fillStyle = "rgba(154, 170, 198, 0.85)";
    ctx.font = '600 13.5px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText("航行节律", c2, infoY);

    const kpis = [
      ["活跃天数", `${view.activeDays} / ${view.dates.length}`],
      ["最长连航", `${view.longestStreak} 天`],
      ["主力航段", view.peakWindow ? view.peakWindow.title : "—"],
    ];
    const kw = colW / 3;
    kpis.forEach(([k, val], idx) => {
      const x = c2 + idx * kw;
      ctx.fillStyle = "rgba(130, 146, 176, 0.82)";
      ctx.font = '500 12px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(k, x, infoY + 26);
      ctx.fillStyle = "#f4f7ff";
      ctx.font = '600 16px "Cascadia Mono", "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(val, x, infoY + 49);
    });

    drawCircadianBars(
      ctx,
      c2,
      infoY + 64,
      colW,
      58,
      view.hourlyTotals,
      view.maxHourTotal,
      peakStart,
      primaryHex,
    );
  } else {
    // Portrait layout
    const kpiRow = [
      ["活跃天数", `${view.activeDays} / ${view.dates.length}`],
      ["最长连航", `${view.longestStreak} 天`],
      ["主力航段", view.peakWindow ? view.peakWindow.title : "—"],
      ["缓存命中", view.cacheHitRate !== null ? `${Math.round(view.cacheHitRate * 100)}%` : "—"],
    ];
    const kw = contentW / 4;
    kpiRow.forEach(([k, val], idx) => {
      const x = padX + idx * kw;
      ctx.textAlign = "left";
      ctx.fillStyle = "rgba(130, 146, 176, 0.85)";
      ctx.font = '500 13px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(k, x, infoY);
      ctx.fillStyle = "#f4f7ff";
      ctx.font = '600 22px "Cascadia Mono", "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(val, x, infoY + 32);
    });

    const sec2Y = infoY + 86;
    const rowStep = tracksShown.length >= 5 ? 30 : 35;
    ctx.fillStyle = "rgba(154, 170, 198, 0.88)";
    ctx.font = '600 14.5px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText("轨道分光与缓存效率", padX, sec2Y);
    tracksShown.forEach((tr, i) => {
      const y = sec2Y + 34 + i * rowStep;
      ctx.fillStyle = tr.hex;
      ctx.beginPath();
      ctx.arc(padX + 5, y - 5, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#eaf0fc";
      ctx.font = '500 15px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(tr.name, padX + 20, y);
      ctx.textAlign = "right";
      ctx.fillStyle = "#c4d2eb";
      ctx.font = '500 14px "Cascadia Mono", monospace';
      const cacheStr =
        tr.cacheHitRate !== null ? `  ·  缓存 ${Math.round(tr.cacheHitRate * 100)}%` : "";
      ctx.fillText(
        `${formatTokens(tr.total)}  ·  ${Math.round(tr.share * 100)}%${cacheStr}`,
        padX + contentW,
        y,
      );
      ctx.textAlign = "left";
    });

    const circTop = sec2Y + 34 + Math.max(3, tracksShown.length) * rowStep + 24;
    const barH = tracksShown.length >= 5 ? 82 : 98;
    ctx.fillStyle = "rgba(154, 170, 198, 0.88)";
    ctx.font = '600 14.5px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText("24 小时昼夜节律", padX, circTop);

    drawCircadianBars(
      ctx,
      padX,
      circTop + 20,
      contentW,
      barH,
      view.hourlyTotals,
      view.maxHourTotal,
      peakStart,
      primaryHex,
    );

    ctx.fillStyle = "rgba(116, 134, 166, 0.82)";
    ctx.font = '500 12px "Cascadia Mono", monospace';
    ["00:00", "06:00", "12:00", "18:00", "23:00"].forEach((lbl, idx) => {
      const x = padX + (idx / 4) * contentW;
      ctx.textAlign = idx === 0 ? "left" : idx === 4 ? "right" : "center";
      ctx.fillText(lbl, x, circTop + 20 + barH + 22);
    });
  }

  // Footer Orbit mark (privacy-free watermark)
  const fy = h - 42;
  drawOrbitMark(ctx, padX, fy - 14, 26);
  ctx.textAlign = "left";
  ctx.fillStyle = "#e7eefc";
  ctx.font = '600 14px "Segoe UI", system-ui, sans-serif';
  ctx.fillText("Orbit", padX + 34, fy + 4);
  ctx.fillStyle = "rgba(146, 162, 192, 0.72)";
  ctx.font = '400 12.5px "Segoe UI", "PingFang SC", sans-serif';
  ctx.fillText("本地只读星轨 · 不含任何项目路径与对话隐私", padX + 84, fy + 4);

  ctx.restore();
}

export function TrailShareModal({
  view,
  focusTool,
  close,
}: {
  view: TrailsViewModel;
  focusTool: ToolId | null;
  close: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [aspect, setAspect] = useState<Aspect>("wide");
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (!canvasRef.current) return;
    renderPoster(canvasRef.current, view, focusTool, aspect);
  }, [view, focusTool, aspect]);

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
        return;
      }
      if (e.key === "Tab" && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      prevFocus?.focus?.();
    };
  }, [close]);

  async function copyImage() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setFeedback("");
    try {
      const blob = await new Promise<Blob | null>((res) =>
        canvas.toBlob(res, "image/png"),
      );
      if (!blob) throw new Error("图片生成失败");
      if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
        throw new Error("当前环境不支持直接复制图片，请点击保存 PNG");
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch (e) {
      setFeedback(
        e instanceof Error ? e.message : "无法写入剪贴板，请直接保存 PNG",
      );
    }
  }

  function savePng() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    a.href = url;
    a.download = `orbit-star-trails-${view.range}-${view.endDate}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  const modalNode = (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        ref={panelRef}
        className="modal-panel trail-share-modal"
        role="dialog"
        aria-modal="true"
        aria-label="导出星轨纪念卡"
      >
        <div className="trail-share-head">
          <h2>星轨纪念卡</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className="trail-share-close"
            aria-label="关闭"
            onClick={close}
          >
            ×
          </button>
        </div>

        <div className="share-aspect-bar">
          <div className="share-aspects" role="group" aria-label="画幅比例">
            <button
              type="button"
              className={"trails-range-btn" + (aspect === "wide" ? " is-on" : "")}
              onClick={() => setAspect("wide")}
            >
              横版社媒 16:9
            </button>
            <button
              type="button"
              className={"trails-range-btn" + (aspect === "portrait" ? " is-on" : "")}
              onClick={() => setAspect("portrait")}
            >
              竖版海报 3:4
            </button>
          </div>
          <span className="share-privacy">零隐私 · 不含路径与对话正文</span>
        </div>

        <div className={"share-preview-box is-" + aspect}>
          <canvas ref={canvasRef} className="share-canvas" />
        </div>

        {feedback && <p className="status-line err">{feedback}</p>}

        <div className="modal-foot modal-foot-spread">
          <button type="button" className="btn-ghost" onClick={close}>
            关闭
          </button>
          <div className="au-actions">
            <button type="button" className="btn-ghost" onClick={savePng}>
              保存 PNG
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={() => void copyImage()}
            >
              {copied ? "已复制 ✓" : "复制图片"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined"
    ? createPortal(modalNode, document.body)
    : modalNode;
}
