import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import {
  formatRangeDates,
  formatShortDate,
  formatTokens,
  type TrailsViewModel,
} from "../trailsModel";
import { CloseIcon } from "../Icons";
import { TOOL_MAP, type ToolId } from "../tools";

type Aspect = "wide" | "portrait";

const RANGE_LABELS: Record<TrailsViewModel["range"], string> = {
  "7d": "近 7 天",
  "30d": "近 30 天",
  "90d": "近 90 天",
  all: "全部记录",
};

function shortHourBand(startHour: number, endHour: number): string {
  return `${String(startHour).padStart(2, "0")}–${String(endHour).padStart(2, "0")}h`;
}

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

function drawPeakStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rgb: readonly [number, number, number],
) {
  ctx.save();
  // Soft concentric halo
  const halo = ctx.createRadialGradient(x, y, 1, x, y, 16);
  halo.addColorStop(0, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.45)`);
  halo.addColorStop(0.5, `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.1)`);
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(x, y, 16, 0, Math.PI * 2);
  ctx.fill();

  // Delicate 4-ray micro star flare
  const rayH = ctx.createLinearGradient(x - 14, y, x + 14, y);
  rayH.addColorStop(0, "rgba(235, 245, 255, 0)");
  rayH.addColorStop(0.5, "rgba(240, 248, 255, 0.85)");
  rayH.addColorStop(1, "rgba(235, 245, 255, 0)");
  ctx.strokeStyle = rayH;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x - 14, y);
  ctx.lineTo(x + 14, y);
  ctx.stroke();

  const rayV = ctx.createLinearGradient(x, y - 14, x, y + 14);
  rayV.addColorStop(0, "rgba(235, 245, 255, 0)");
  rayV.addColorStop(0.5, "rgba(240, 248, 255, 0.85)");
  rayV.addColorStop(1, "rgba(235, 245, 255, 0)");
  ctx.strokeStyle = rayV;
  ctx.beginPath();
  ctx.moveTo(x, y - 14);
  ctx.lineTo(x, y + 14);
  ctx.stroke();

  // Bright stellar core
  ctx.shadowColor = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.9)`;
  ctx.shadowBlur = 10;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(x, y, 2.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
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
  accentRgb: readonly [number, number, number],
) {
  const gap = 4.5;
  const barW = Math.max(3, (w - gap * 23) / 24);
  for (let hr = 0; hr < 24; hr++) {
    const val = hourly[hr] || 0;
    const rawRatio = maxHour > 0 ? val / maxHour : 0;
    const ratio = val > 0 ? Math.max(0.12, rawRatio) : 0.08;
    const bh = ratio * h;
    const bx = x + hr * (barW + gap);
    const by = y + h - bh;
    const isPeak =
      peakStart !== null &&
      val > 0 &&
      (hr === peakStart || hr === (peakStart + 1) % 24 || hr === (peakStart + 2) % 24);
    const isMid = !isPeak && rawRatio >= 0.42;

    ctx.save();
    if (val === 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
    } else if (isPeak) {
      const grad = ctx.createLinearGradient(0, by, 0, y + h);
      grad.addColorStop(0, "#c8e0ff");
      grad.addColorStop(0.55, `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, 0.9)`);
      grad.addColorStop(1, `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, 0.22)`);
      ctx.shadowColor = `rgba(${accentRgb[0]}, ${accentRgb[1]}, ${accentRgb[2]}, 0.45)`;
      ctx.shadowBlur = 10;
      ctx.fillStyle = grad;
    } else if (isMid) {
      const grad = ctx.createLinearGradient(0, by, 0, y + h);
      grad.addColorStop(0, "rgba(148, 188, 245, 0.56)");
      grad.addColorStop(1, "rgba(96, 138, 210, 0.14)");
      ctx.fillStyle = grad;
    } else {
      const grad = ctx.createLinearGradient(0, by, 0, y + h);
      grad.addColorStop(0, "rgba(148, 168, 206, 0.34)");
      grad.addColorStop(1, "rgba(148, 168, 206, 0.09)");
      ctx.fillStyle = grad;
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

  // Deep space layered canvas
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, "#070b15");
  bg.addColorStop(0.55, "#050810");
  bg.addColorStop(1, "#03050a");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const primaryRgb: readonly [number, number, number] = focusTool
    ? TOOL_MAP[focusTool].palette.rgb
    : view.tracks[0]?.rgb || [124, 196, 255];
  const primaryHex = focusTool
    ? TOOL_MAP[focusTool].palette.hex
    : "#9ec2ff";

  // Top center atmospheric zenith glow
  const glowA = ctx.createRadialGradient(
    w * 0.5,
    -h * 0.05,
    24,
    w * 0.5,
    h * 0.06,
    wide ? 560 : 500,
  );
  glowA.addColorStop(
    0,
    `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.14)`,
  );
  glowA.addColorStop(0.58, `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.035)`);
  glowA.addColorStop(1, "rgba(4, 7, 14, 0)");
  ctx.fillStyle = glowA;
  ctx.fillRect(0, 0, w, h);

  // Subtle top horizon starlight reflection line
  const rimGrad = ctx.createLinearGradient(w * 0.08, 0, w * 0.92, 0);
  rimGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
  rimGrad.addColorStop(0.24, `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.24)`);
  rimGrad.addColorStop(0.5, "rgba(235, 245, 255, 0.62)");
  rimGrad.addColorStop(0.76, `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.24)`);
  rimGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = rimGrad;
  ctx.fillRect(w * 0.08, 0.5, w * 0.84, 1.2);

  // Subtle deterministic star dust (restrained density)
  let seed = 4219;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 56; i++) {
    const sx = rand() * w;
    const sy = rand() * h;
    const r = 0.4 + rand() * 0.9;
    const a = 0.05 + rand() * 0.19;
    ctx.fillStyle = `rgba(218, 232, 255, ${a.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const padX = 64;
  const contentW = w - padX * 2;

  // Top header (concise kicker + standalone date span for external sharing)
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "rgba(154, 168, 196, 0.82)";
  ctx.font = '500 13.5px "Segoe UI", "PingFang SC", system-ui, sans-serif';
  const scopeLabel = focusTool
    ? `${TOOL_MAP[focusTool].name} · ${RANGE_LABELS[view.range]}算力吞吐`
    : `${RANGE_LABELS[view.range]} · 算力吞吐`;
  ctx.fillText(scopeLabel, padX, wide ? 60 : 74);

  ctx.textAlign = "right";
  ctx.fillStyle = "rgba(116, 130, 156, 0.82)";
  ctx.font = '500 13px "Cascadia Mono", "Consolas", monospace';
  ctx.fillText(formatRangeDates(view.startDate, view.endDate), w - padX, wide ? 60 : 74);

  // Hero total readout
  ctx.textAlign = "left";
  const heroY = wide ? 124 : 144;
  ctx.save();
  ctx.shadowColor = `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.28)`;
  ctx.shadowBlur = 24;
  ctx.fillStyle = focusTool ? primaryHex : "#f8fbff";
  ctx.font = '600 62px "Cascadia Mono", "Consolas", "PingFang SC", "Microsoft YaHei", sans-serif';
  const totalStr = formatTokens(view.totalTokens);
  ctx.fillText(totalStr, padX, heroY);
  const totalW = ctx.measureText(totalStr).width;
  ctx.restore();

  ctx.fillStyle = "rgba(116, 130, 156, 0.86)";
  ctx.font = '500 15.5px "Segoe UI", system-ui, sans-serif';
  ctx.fillText("Tokens", padX + totalW + 13, heroY - 4);

  // Subtitle row with crisp dot separators and highlighted cache hit rate
  const subSegments: { label: string; value: string; accent?: string }[] = [
    { label: "输入 ", value: formatTokens(view.input) },
    { label: "输出 ", value: formatTokens(view.output) },
  ];
  if (view.cacheRead + view.cacheWrite > 0) {
    subSegments.push({ label: "缓存用量 ", value: formatTokens(view.cacheRead + view.cacheWrite) });
  }
  if (view.cacheHitRate !== null) {
    subSegments.push({
      label: "缓存复用 ",
      value: `${Math.round(view.cacheHitRate * 100)}%`,
      accent: "#4ade9b",
    });
  }
  subSegments.push({ label: "", value: `${view.totalSessions} 场` });

  let subX = padX;
  const subY = heroY + 29;
  subSegments.forEach((seg, idx) => {
    if (idx > 0) {
      ctx.fillStyle = "rgba(255, 255, 255, 0.24)";
      ctx.font = '400 13.5px "Segoe UI", sans-serif';
      ctx.fillText("·", subX + 9, subY);
      subX += 24;
    }
    if (seg.label) {
      ctx.fillStyle = "rgba(167, 180, 204, 0.84)";
      ctx.font = '400 13.5px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(seg.label, subX, subY);
      subX += ctx.measureText(seg.label).width;
    }
    ctx.fillStyle = seg.accent || "#e8f0fc";
    ctx.font = '600 13.5px "Cascadia Mono", "Consolas", "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(seg.value, subX, subY);
    subX += ctx.measureText(seg.value).width;
  });

  // Light-curve stacked ridge plot with halo + peak star flare + peak label
  const plotX = padX;
  const plotY = wide ? 186 : 226;
  const plotW = contentW;
  const plotH = wide ? 198 : 284;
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
      const yBot = baseLineY - (cumPrev[i] / maxDay) * (plotH - 28);
      cumPrev[i] += val;
      const yTop = baseLineY - (cumPrev[i] / maxDay) * (plotH - 28);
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
      `rgba(${ly.tr.rgb[0]}, ${ly.tr.rgb[1]}, ${ly.tr.rgb[2]}, 0.42)`,
    );
    grad.addColorStop(
      0.66,
      `rgba(${ly.tr.rgb[0]}, ${ly.tr.rgb[1]}, ${ly.tr.rgb[2]}, 0.14)`,
    );
    grad.addColorStop(
      1,
      `rgba(${ly.tr.rgb[0]}, ${ly.tr.rgb[1]}, ${ly.tr.rgb[2]}, 0.01)`,
    );

    ctx.beginPath();
    traceMonotone(ctx, ly.topPts, true);
    traceMonotone(ctx, [...ly.botPts].reverse(), false);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  let peakIdx = -1;
  let peakTotal = 0;
  days.forEach((d, i) => {
    if (d.total > peakTotal) {
      peakTotal = d.total;
      peakIdx = i;
    }
  });

  const crestPts: [number, number][] = days.map((day, i) => [
    dayCount === 1 ? plotX + plotW / 2 : plotX + (i / (dayCount - 1)) * plotW,
    baseLineY - (day.total / maxDay) * (plotH - 28),
  ]);
  if (crestPts.length >= 2) {
    // Soft outer stellar halo
    ctx.save();
    ctx.shadowColor = `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.65)`;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.36)`;
    ctx.lineWidth = 4;
    ctx.beginPath();
    traceMonotone(ctx, crestPts, true);
    ctx.stroke();
    ctx.restore();

    // Tapered core highlight filament
    const peakNorm =
      peakIdx >= 0 ? Math.max(0.16, Math.min(0.88, peakIdx / (dayCount - 1))) : 0.5;
    const lineGrad = ctx.createLinearGradient(plotX, 0, plotX + plotW, 0);
    lineGrad.addColorStop(0, `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.22)`);
    lineGrad.addColorStop(0.14, "rgba(216, 231, 255, 0.84)");
    lineGrad.addColorStop(peakNorm, "rgba(255, 255, 255, 0.98)");
    lineGrad.addColorStop(0.9, "rgba(216, 231, 255, 0.84)");
    lineGrad.addColorStop(1, `rgba(${primaryRgb[0]}, ${primaryRgb[1]}, ${primaryRgb[2]}, 0.32)`);
    ctx.save();
    ctx.strokeStyle = lineGrad;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    traceMonotone(ctx, crestPts, true);
    ctx.stroke();
    ctx.restore();

    if (peakIdx >= 0 && peakTotal > 0) {
      const [px, py] = crestPts[peakIdx];
      drawPeakStar(ctx, px, py, primaryRgb);
      const peakDateLbl =
        peakIdx === days.length - 1 ? "今天" : formatShortDate(days[peakIdx].date);
      const peakValStr = formatTokens(peakTotal);
      const peakTail = ` · ${peakDateLbl}`;
      ctx.save();
      ctx.font = '600 12.5px "Cascadia Mono", "PingFang SC", "Microsoft YaHei", monospace';
      const wVal = ctx.measureText(peakValStr).width;
      ctx.font = '500 12px "Cascadia Mono", monospace';
      const wTail = ctx.measureText(peakTail).width;
      const totalLabelW = wVal + wTail;
      const lx = Math.max(plotX, Math.min(plotX + plotW - totalLabelW, px - totalLabelW / 2));
      const ly = Math.max(plotY + 8, py - 15);
      ctx.textAlign = "left";
      ctx.fillStyle = "#f4f8ff";
      ctx.font = '600 12.5px "Cascadia Mono", "PingFang SC", "Microsoft YaHei", monospace';
      ctx.fillText(peakValStr, lx, ly);
      ctx.fillStyle = "rgba(134, 148, 174, 0.88)";
      ctx.font = '500 12px "Cascadia Mono", monospace';
      ctx.fillText(peakTail, lx + wVal, ly);
      ctx.restore();
    }
  } else if (crestPts.length === 1) {
    drawPeakStar(ctx, crestPts[0][0], crestPts[0][1], primaryRgb);
  }

  // Date ticks
  const axisY = baseLineY + 22;
  ctx.fillStyle = "rgba(116, 130, 156, 0.82)";
  ctx.font = '500 11.5px "Cascadia Mono", monospace';
  const tickPos =
    days.length <= 1
      ? [0]
      : [0, Math.floor(days.length / 3), Math.floor((days.length * 2) / 3), days.length - 1];
  tickPos.forEach((idx, k) => {
    const x =
      days.length <= 1 ? plotX + plotW / 2 : plotX + (idx / (days.length - 1)) * plotW;
    ctx.textAlign = k === 0 ? "left" : k === tickPos.length - 1 ? "right" : "center";
    const lbl =
      k === tickPos.length - 1 && days.length > 1
        ? "今天"
        : formatShortDate(view.dates[idx]);
    ctx.fillText(lbl, x, axisY);
  });

  // Subtle hairline divider replacing the harsh full-width bar
  const divY = axisY + (wide ? 22 : 34);
  ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
  ctx.fillRect(padX, divY, contentW, 1);

  const specTracks = focusTool
    ? activeTracks.map((tr) => ({ ...tr, share: 1 }))
    : view.tracks;
  const infoY = divY + (wide ? 32 : 44);
  const tracksShown = specTracks.slice(0, wide ? 4 : 6);
  const peakStart = view.peakWindow ? view.peakWindow.startHour : null;
  const peakBandStr = view.peakWindow
    ? shortHourBand(view.peakWindow.startHour, view.peakWindow.endHour)
    : "—";
  const peakPeriodStr = view.peakWindow ? view.peakWindow.title.slice(0, 2) : "";

  if (wide) {
    const colGap = 64;
    const colW = (contentW - colGap) / 2;
    const c1 = padX;
    const c2 = padX + colW + colGap;

    // Left: Active CLI tracks with subtle micro rails (no clumsy dots)
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(220, 230, 248, 0.9)";
    ctx.font = '600 13.5px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText("轨道分光", c1, infoY);

    const rowStep = tracksShown.length >= 4 ? 34 : 40;
    tracksShown.forEach((tr, i) => {
      const y = infoY + 30 + i * rowStep;
      ctx.fillStyle = tr.hex;
      roundRectPath(ctx, c1, y - 10, 2.5, 11, 1.5);
      ctx.fill();

      ctx.fillStyle = "#eef4ff";
      ctx.font = '500 14px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(tr.name, c1 + 11, y);

      ctx.textAlign = "right";
      ctx.fillStyle = "#c4d2eb";
      ctx.font = '500 13px "Cascadia Mono", "PingFang SC", "Microsoft YaHei", monospace';
      const cacheStr =
        tr.cacheHitRate !== null ? `  ·  缓存 ${Math.round(tr.cacheHitRate * 100)}%` : "";
      ctx.fillText(
        `${formatTokens(tr.total)}  ·  ${Math.round(tr.share * 100)}%${cacheStr}`,
        c1 + colW,
        y,
      );
      ctx.textAlign = "left";

      // Slender 2px proportion filament
      const railY = y + 9;
      ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
      roundRectPath(ctx, c1, railY, colW, 2, 1);
      ctx.fill();
      const fillW = Math.max(10, colW * tr.share);
      const railGrad = ctx.createLinearGradient(c1, 0, c1 + fillW, 0);
      railGrad.addColorStop(0, `rgba(${tr.rgb[0]}, ${tr.rgb[1]}, ${tr.rgb[2]}, 0.3)`);
      railGrad.addColorStop(1, tr.hex);
      ctx.fillStyle = railGrad;
      roundRectPath(ctx, c1, railY, fillW, 2, 1);
      ctx.fill();
      if (i < 2) {
        ctx.save();
        ctx.shadowColor = tr.hex;
        ctx.shadowBlur = 7;
        ctx.fillStyle = "#f2f8ff";
        ctx.beginPath();
        ctx.arc(c1 + fillW, railY + 1, 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    });

    // Right: Rhythm KPIs + 24h spectrum bars
    ctx.fillStyle = "rgba(220, 230, 248, 0.9)";
    ctx.font = '600 13.5px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText("航行节律", c2, infoY);

    const kpis: [string, string, string][] = [
      ["活跃天数", `${view.activeDays}`, ` / ${view.dates.length}`],
      ["最长连航", `${view.longestStreak}`, " 天"],
      ["主力航段", peakBandStr, peakPeriodStr ? ` ${peakPeriodStr}` : ""],
    ];
    const kw = colW / 3;
    kpis.forEach(([k, val, tail], idx) => {
      const x = c2 + idx * kw;
      ctx.fillStyle = "rgba(116, 130, 156, 0.85)";
      ctx.font = '500 11.5px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(k, x, infoY + 25);
      ctx.fillStyle = "#f4f7ff";
      ctx.font = '600 17px "Cascadia Mono", monospace';
      ctx.fillText(val, x, infoY + 48);
      if (tail) {
        const vw = ctx.measureText(val).width;
        ctx.fillStyle = "rgba(116, 130, 156, 0.85)";
        ctx.font = '400 11.5px "Segoe UI", "PingFang SC", sans-serif';
        ctx.fillText(tail, x + vw, infoY + 48);
      }
    });

    drawCircadianBars(
      ctx,
      c2,
      infoY + 64,
      colW,
      62,
      view.hourlyTotals,
      view.maxHourTotal,
      peakStart,
      primaryRgb,
    );
  } else {
    // Portrait 3:4 layout
    const kpiRow: [string, string, string][] = [
      ["活跃天数", `${view.activeDays}`, ` / ${view.dates.length}`],
      ["最长连航", `${view.longestStreak}`, " 天"],
      ["主力航段", peakBandStr, peakPeriodStr ? ` ${peakPeriodStr}` : ""],
      [
        "缓存复用",
        view.cacheHitRate !== null ? `${Math.round(view.cacheHitRate * 100)}%` : "—",
        "",
      ],
    ];
    const kw = contentW / 4;
    kpiRow.forEach(([k, val, tail], idx) => {
      const x = padX + idx * kw;
      ctx.textAlign = "left";
      ctx.fillStyle = "rgba(116, 130, 156, 0.86)";
      ctx.font = '500 12.5px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(k, x, infoY);
      ctx.fillStyle = "#f4f7ff";
      ctx.font = '600 21px "Cascadia Mono", monospace';
      ctx.fillText(val, x, infoY + 31);
      if (tail) {
        const vw = ctx.measureText(val).width;
        ctx.fillStyle = "rgba(116, 130, 156, 0.85)";
        ctx.font = '400 12.5px "Segoe UI", "PingFang SC", sans-serif';
        ctx.fillText(tail, x + vw, infoY + 31);
      }
    });

    const sec2Y = infoY + 84;
    const rowStep = tracksShown.length >= 5 ? 36 : 42;
    ctx.fillStyle = "rgba(220, 230, 248, 0.9)";
    ctx.font = '600 14.5px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText("轨道分光与缓存效率", padX, sec2Y);

    tracksShown.forEach((tr, i) => {
      const y = sec2Y + 34 + i * rowStep;
      ctx.fillStyle = tr.hex;
      roundRectPath(ctx, padX, y - 11, 2.8, 12, 1.5);
      ctx.fill();

      ctx.fillStyle = "#eef4ff";
      ctx.font = '500 15px "Segoe UI", "PingFang SC", sans-serif';
      ctx.fillText(tr.name, padX + 12, y);

      ctx.textAlign = "right";
      ctx.fillStyle = "#c4d2eb";
      ctx.font = '500 14px "Cascadia Mono", "PingFang SC", "Microsoft YaHei", monospace';
      const cacheStr =
        tr.cacheHitRate !== null ? `  ·  缓存 ${Math.round(tr.cacheHitRate * 100)}%` : "";
      ctx.fillText(
        `${formatTokens(tr.total)}  ·  ${Math.round(tr.share * 100)}%${cacheStr}`,
        padX + contentW,
        y,
      );
      ctx.textAlign = "left";

      const railY = y + 10;
      ctx.fillStyle = "rgba(255, 255, 255, 0.05)";
      roundRectPath(ctx, padX, railY, contentW, 2, 1);
      ctx.fill();
      const fillW = Math.max(12, contentW * tr.share);
      const railGrad = ctx.createLinearGradient(padX, 0, padX + fillW, 0);
      railGrad.addColorStop(0, `rgba(${tr.rgb[0]}, ${tr.rgb[1]}, ${tr.rgb[2]}, 0.3)`);
      railGrad.addColorStop(1, tr.hex);
      ctx.fillStyle = railGrad;
      roundRectPath(ctx, padX, railY, fillW, 2, 1);
      ctx.fill();
    });

    const circTop = sec2Y + 34 + Math.max(3, tracksShown.length) * rowStep + 24;
    const barH = tracksShown.length >= 5 ? 82 : 102;
    ctx.fillStyle = "rgba(220, 230, 248, 0.9)";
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
      primaryRgb,
    );

    ctx.fillStyle = "rgba(116, 130, 156, 0.82)";
    ctx.font = '500 12px "Cascadia Mono", monospace';
    ["00:00", "06:00", "12:00", "18:00", "23:00"].forEach((lbl, idx) => {
      const x = padX + (idx / 4) * contentW;
      ctx.textAlign = idx === 0 ? "left" : idx === 4 ? "right" : "center";
      ctx.fillText(lbl, x, circTop + 20 + barH + 22);
    });
  }

  // Footer Orbit mark (privacy-free watermark)
  const fy = h - 38;
  drawOrbitMark(ctx, padX, fy - 14, 24);
  ctx.textAlign = "left";
  ctx.fillStyle = "#e7eefc";
  ctx.font = '600 13.5px "Segoe UI", system-ui, sans-serif';
  ctx.fillText("Orbit", padX + 32, fy + 3);
  ctx.fillStyle = "rgba(130, 146, 174, 0.72)";
  ctx.font = '400 12px "Segoe UI", "PingFang SC", sans-serif';
  ctx.fillText("本地只读星轨 · 不含项目路径与对话隐私", padX + 78, fy + 3);

  ctx.restore();
}

function fileBasename(fullPath: string): string {
  const idx = Math.max(fullPath.lastIndexOf("/"), fullPath.lastIndexOf("\\"));
  return idx >= 0 ? fullPath.slice(idx + 1) : fullPath;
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
  const [saving, setSaving] = useState(false);
  const [savedPath, setSavedPath] = useState("");
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    if (!canvasRef.current) return;
    renderPoster(canvasRef.current, view, focusTool, aspect);
  }, [view, focusTool, aspect]);

  useEffect(() => {
    setSavedPath("");
    setFeedback("");
  }, [aspect]);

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

  async function savePng() {
    const canvas = canvasRef.current;
    if (!canvas || saving) return;
    setSaving(true);
    setFeedback("");
    const suffix = aspect === "portrait" ? "-portrait" : "";
    const filename = `orbit-star-trails-${view.range}-${view.endDate}${suffix}.png`;
    try {
      const blob = await new Promise<Blob | null>((res) =>
        canvas.toBlob(res, "image/png"),
      );
      if (!blob) throw new Error("图片生成失败");
      const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
      if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
        const path = await invoke<string>("save_trail_card", {
          filename,
          bytes,
        });
        setSavedPath(path);
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setSavedPath(filename);
      }
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : String(e) || "保存 PNG 失败");
    } finally {
      setSaving(false);
    }
  }

  async function openSavedFolder() {
    try {
      await invoke("reveal_saved_card");
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : String(e));
    }
  }

  const canReveal =
    Boolean(savedPath) &&
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window;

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
            <CloseIcon />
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

        {savedPath && (
          <div className="share-saved-bar" role="status" aria-live="polite">
            <span className="share-saved-text" title={savedPath}>
              ✓ 已保存：<code>{fileBasename(savedPath)}</code>
            </span>
            {canReveal && (
              <button
                type="button"
                className="share-saved-open"
                onClick={() => void openSavedFolder()}
              >
                在文件夹中查看 →
              </button>
            )}
          </div>
        )}

        {feedback && <p className="status-line err">{feedback}</p>}

        <div className="modal-foot modal-foot-spread">
          <button type="button" className="btn-ghost" onClick={close}>
            关闭
          </button>
          <div className="au-actions">
            <button
              type="button"
              className="btn-ghost"
              disabled={saving}
              onClick={() => void savePng()}
            >
              {saving ? "保存中…" : savedPath ? "再次保存 PNG" : "保存 PNG"}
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
